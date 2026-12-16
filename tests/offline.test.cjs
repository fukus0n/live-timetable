const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
require("../js/shared/validation.js");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file));
const json = file => JSON.parse(read(file));
const catalog = EventValidation.validateCatalog(json("data/event-catalog.json"));
const template = "templates/event-template.json";

test("収録イベントと雛形はインポート可能な形式になっている", () => {
  for (const item of catalog) {
    const data = json(item.dataUrl);
    assert.deepEqual(EventValidation.validate(data), [], item.key);
    assert.equal(data.event.key, item.key);
  }
  assert.deepEqual(EventValidation.validate(json(template)), []);
});

const malformedSlots = [
  ["artistKey", "のartistKeyがartistsにありません。"],
  ["start", "の時刻はHH:mm形式で指定してください。"],
];

function eventWithMalformedSlot(field) {
  const data = json(template);
  const slots = data.schedule.day1["main-stage"];
  slots.unshift({ ...slots[0], [field]: [slots[0][field]] });
  return data;
}

for (const [field, error] of malformedSlots) {
  test(`出演枠の${field}が配列の場合は先頭の枠の誤りだけを報告する`, () => {
    assert.deepEqual(EventValidation.validate(eventWithMalformedSlot(field)), [
      `schedule.day1.main-stage[0]${error}`,
    ]);
  });
}

test("同じ日とステージにある同じ出演者・開始時刻の枠だけが重複になる", () => {
  const data = json(template);
  const slots = data.schedule.day1["main-stage"];
  const original = slots[0];
  const second = { ...original, end: "10:30" };
  slots.push(second);
  assert.deepEqual(EventValidation.validate(data), [
    "schedule.day1.main-stage[1]は同じ出演者の開始時刻が重複しています。",
  ]);

  second.start = "10:05";
  assert.deepEqual(EventValidation.validate(data), [], "同じ日とステージで別の開始時刻");

  slots.pop();
  second.start = original.start;
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = { "main-stage": [second] };
  assert.deepEqual(EventValidation.validate(data), [], "別の日で同じステージ");

  data.event.days.pop();
  delete data.schedule.day2;
  data.stages.push({ key: "sub-stage", name: "サブステージ", category: "live" });
  data.schedule.day1["sub-stage"] = [second];
  assert.deepEqual(EventValidation.validate(data), [], "同じ日で別のステージ");
});

const types = {
  ".html": "text/html;charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

// GitHub Pagesと同様にサブディレクトリで配信し、テスト中の変更はメモリ内だけで行う。
async function startServer(t, overrides) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const file = decodeURIComponent(url.pathname.slice("/app/".length)) || "index.html";
    const type = types[path.extname(file)];
    if (!url.pathname.startsWith("/app/") || !type ||
        !path.resolve(root, file).startsWith(root + path.sep) ||
        (!overrides.has(file) && !fs.existsSync(path.join(root, file)))) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", type);
    res.end(overrides.get(file) ?? read(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/app/`;
}

test("取込画面は不正な先頭枠だけを指摘し、イベントを保存しない", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base + "events.html");

  const storageKeys = [];
  for (const [field, error] of malformedSlots) {
    const data = eventWithMalformedSlot(field);
    data.event.key = `test-malformed-${field.toLowerCase()}`;
    const storageKey = `morimori.custom-event.${data.event.key}`;
    storageKeys.push(storageKey);
    await page.setInputFiles("#json-file-input", {
      name: `${data.event.key}.json`,
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
    const message = page.locator("#import-message");
    await message.filter({ hasText: `schedule.day1.main-stage[0]${error}` }).waitFor();
    assert.equal(await message.textContent(), `JSONを取り込めません。\n・schedule.day1.main-stage[0]${error}`);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null);
  }

  await page.reload();
  assert.deepEqual(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), storageKeys), [null, null]);
});

test("オフライン起動、★の復元、更新失敗時の復旧、JSONの入出力", async t => {
  // 収録ライブを差し替えても、旧形式の★と更新処理を同じ条件で確認する。
  const sample = json(template);
  sample.event.key = "test-first";
  const events = [
    ...catalog,
    { key: "test-first", name: sample.event.name, dataUrl: "./data/test-first.json" },
    { key: "test-last", name: sample.event.name, dataUrl: "./data/test-last.json" },
  ];
  const second = structuredClone(sample);
  second.event.key = "test-last";
  const overrides = new Map([
    ["data/event-catalog.json", JSON.stringify({ events })],
    ["data/test-first.json", JSON.stringify(sample)],
    ["data/test-last.json", JSON.stringify(second)],
  ]);
  const base = await startServer(t, overrides);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(base + "events.html");
  const summary = page.locator("#offline-storage-summary");
  await summary.filter({ hasText: `${events.length}/${events.length} 件のデータをオフライン保存済み` }).waitFor();
  await context.setOffline(true);
  for (const { key, name } of events) {
    await page.goto(base + "?event=" + key);
    await page.locator("#data-load-error").waitFor({ state: "hidden" });
    assert.equal(await page.title(), name + " マイタイテ");
  }

  const { artistKey, start } = sample.schedule.day1["main-stage"][0];
  const [hour, minute] = start.split(":").map(Number);
  await page.evaluate(id => {
    localStorage.setItem("gg_fes_acts_test-first", JSON.stringify({ [id]: 1 }));
  }, `d1_0_${artistKey}_${hour}${minute}`);
  await page.goto(base + "index.html?event=test-first");
  await page.locator("#stage-columns .cursor-pointer").first().tap();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("gg_fes_acts_test-first")));
  assert.deepEqual(saved, { [`day1:main-stage:${artistKey}:${start}`]: 2 });

  const title = await page.title();
  sample.event.name = "更新後のイベント名";
  overrides.set("data/test-first.json", JSON.stringify(sample));
  overrides.set("data/test-last.json", "{}");
  await context.setOffline(false);
  await page.locator("#check-event-updates").click();
  await page.getByText("更新を確認できませんでした", { exact: false }).waitFor();
  await context.setOffline(true);
  await page.reload();
  await page.locator("#stage-columns .cursor-pointer").first().waitFor();
  assert.equal(await page.title(), title);

  overrides.set("data/test-last.json", JSON.stringify(second));
  await context.setOffline(false);
  await page.locator("#check-event-updates").click();
  await page.locator("#reload-updated-event").waitFor();
  await context.setOffline(true);
  await page.reload();
  await page.locator("#stage-columns .cursor-pointer").first().waitFor();
  assert.equal(await page.title(), sample.event.name + " マイタイテ");

  await page.goto(base + "events.html");
  await page.setInputFiles("#json-file-input", path.join(root, template));
  const download = page.waitForEvent("download");
  await page.getByText("JSONを書き出す", { exact: true }).click();
  assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path())), json(template));
  assert.deepEqual(errors, []);
});
