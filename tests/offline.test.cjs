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
async function startServer(t, overrides, cacheControl = {}) {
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
    if (cacheControl[file]) res.setHeader("Cache-Control", cacheControl[file]);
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

const legacyRanges = [false, 0, ""];
const customRange = { start: "09:00", end: "21:00" };

function rangeEvent(key, timeRange) {
  const data = json(template);
  Object.assign(data.event, { key, name: key, timeRange });
  return data;
}

test("timeRange は省略・null または正しい時刻の範囲だけを受理する", () => {
  for (const range of [undefined, null, { start: "00:00", end: "23:59" }]) {
    assert.deepEqual(EventValidation.validate(rangeEvent("test", range)), []);
  }
  for (const range of [
    ...legacyRanges, true, 1, "09:00", {}, [], { start: "09:00" }, { end: "10:00" },
    { start: "09:00", end: "09:00" }, { start: "10:00", end: "09:00" },
    { start: "00:00", end: "24:00" },
  ]) {
    const errors = EventValidation.validate(rangeEvent("test", range));
    assert.ok(errors.some(error => error.startsWith("event.timeRange")), JSON.stringify(range));
  }
});

async function rangePage(t, overrides, serviceWorkers = "block", cacheControl) {
  const base = await startServer(t, overrides, cacheControl);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base + "events.html");
  return { page, base };
}

async function importEvent(page, data) {
  await page.setInputFiles("#json-file-input", {
    name: data.event.key + ".json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
}

async function checkTimetable(page, data, min = 600, max = 1320) {
  await page.locator("#stage-columns .cursor-pointer, #data-load-error[role=alert]").first().waitFor();
  assert.equal(await page.locator("#data-load-error").isVisible(), false,
    await page.locator("#data-load-error").textContent());
  assert.equal(await page.title(), data.event.name + " マイタイテ");
  assert.equal(await page.evaluate(async () => (await import("./js/timetable/model.js")).state.activeEventKey),
    data.event.key);
  assert.deepEqual(await page.locator("#time-slider").evaluate(el => [+el.min, +el.max]), [min, max]);
}

test("イベント一覧の長い名称と結果通知が収まり、カードをタップして操作できる", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 680 }, isMobile: true, hasTouch: true, serviceWorkers: "block",
  });
  page.setDefaultTimeout(10000);
  const listUrl = base + "events.html";
  await page.goto(listUrl);
  const long = rangeEvent("test-long-card", null);
  long.event.name = "ResponsiveName".repeat(20);
  long.event.shortName = "W".repeat(48);
  const normal = rangeEvent("test-normal-card", null);
  normal.event.name = "イベント名";
  const cards = page.locator("#imported-events article");
  const longCard = cards.filter({ has: page.getByRole("heading", { name: long.event.name, exact: true }) });
  const normalCard = cards.filter({ has: page.getByRole("heading", { name: normal.event.name, exact: true }) });
  const message = page.locator("#import-message");
  const checkMessage = async expected => {
    await message.filter({ hasText: expected }).waitFor();
    assert.equal(await message.textContent(), expected);
    assert.ok(await message.evaluate(el => el.scrollWidth <= el.clientWidth), "通知の文字が横に溢れない");
  };
  const checkCards = async width => {
    assert.equal(await cards.count(), 2);
    assert.equal(await longCard.locator("h3").textContent(), long.event.name);
    assert.equal(await longCard.locator("h3 + p").textContent(), long.event.shortName);
    const layout = await cards.evaluateAll(items => {
      const boxes = items.map(card => card.getBoundingClientRect());
      const textInside = items.every((card, index) => {
        const box = boxes[index];
        return [...card.querySelectorAll("h3, h3 + p")].every(label => {
          const range = document.createRange();
          range.selectNodeContents(label);
          return [...range.getClientRects()].every(rect =>
            rect.left >= box.left && rect.right <= box.right && rect.top >= box.top && rect.bottom <= box.bottom);
        });
      });
      return {
        width: document.documentElement.scrollWidth,
        sameRow: boxes[0].top === boxes[1].top,
        separateColumns: boxes[0].right <= boxes[1].left || boxes[1].right <= boxes[0].left,
        textInside,
      };
    });
    assert.equal(layout.textInside, true, `${width}pxで名称が自分のカードの内側に収まる`);
    assert.equal(layout.width, width, `${width}pxで文書が横に溢れない`);
    assert.equal(layout.sameRow, width >= 640, `${width}pxで列数を切り替える`);
    if (width >= 640) assert.ok(layout.separateColumns);
  };

  await importEvent(page, normal);
  await normalCard.waitFor();
  await importEvent(page, long);
  await checkMessage(`「${long.event.name}」を追加しました。タイテを開くから表示できます。`);
  for (const width of [320, 639, 640, 1024]) {
    await page.setViewportSize({ width, height: 680 });
    await checkCards(width);
  }
  await page.setViewportSize({ width: 320, height: 680 });
  await page.reload();
  await longCard.waitFor();
  await checkCards(320);

  for (const [card, data] of [[longCard, long], [normalCard, normal]]) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      card.getByRole("button", { name: "JSONを書き出す" }).tap(),
    ]);
    assert.equal(download.suggestedFilename(), data.event.key + ".json");
    assert.deepEqual(JSON.parse(fs.readFileSync(await download.path())), data);
    await checkMessage(`「${data.event.name}」のJSONを書き出しました。`);
    await card.getByRole("link", { name: "タイテを開く" }).tap();
    await page.waitForURL(base + `index.html?event=${data.event.key}&source=imported`);
    await checkTimetable(page, data);
    await page.goto(listUrl);
  }

  const builtin = catalog[0];
  const builtinCard = page.locator("#builtin-events article").filter({
    has: page.getByRole("heading", { name: builtin.name, exact: true }),
  });
  await builtinCard.getByRole("link", { name: "タイテを開く" }).tap();
  await page.waitForFunction(name => document.title === name + " マイタイテ", builtin.name);
  assert.equal(new URL(page.url()).searchParams.get("event"), builtin.key);
  await page.goto(listUrl);

  page.once("dialog", dialog => dialog.accept());
  await normalCard.getByRole("button", { name: "取込JSONを削除", exact: true }).tap();
  await checkMessage("取込JSONを削除しました。");
  await page.reload();
  await longCard.waitFor();
  assert.equal(await normalCard.count(), 0);
});

test("timeRange が不正なら新規取込と同キーの置換を拒否する", async t => {
  const { page, base } = await rangePage(t, new Map());
  const good = rangeEvent("test-import", customRange);
  const stored = () => page.evaluate(key => localStorage.getItem("morimori.custom-event." + key), good.event.key);
  const message = page.locator("#import-message");
  for (const replace of [false, true]) {
    if (replace) {
      await importEvent(page, good);
      await message.filter({ hasText: "追加しました" }).waitFor();
    }
    const before = await stored();
    assert.equal(before, replace ? JSON.stringify(good) : null);
    for (const range of legacyRanges) {
      await page.reload();
      await importEvent(page, rangeEvent(good.event.key, range));
      await message.waitFor();
      assert.match(await message.textContent(), /取り込めません。\s*・event\.timeRange/);
      assert.equal(await stored(), before);
      assert.equal(await page.locator("#imported-events article").count(), Number(replace));
    }
  }
  await page.goto(base + "?event=" + good.event.key);
  await checkTimetable(page, good, 540, 1260);
});

test("timeRange の省略・null・正常範囲は取込と収録で開け、不正な収録分は直接読込でも拒否する", async t => {
  const builtin = { key: "test-builtin", name: "収録", dataUrl: "./data/test.json" };
  const overrides = new Map([["data/event-catalog.json", JSON.stringify({ events: [builtin] })]]);
  const { page, base } = await rangePage(t, overrides);
  for (const [i, range] of [undefined, null, customRange, ...legacyRanges].entries()) {
    const data = rangeEvent(builtin.key, range);
    overrides.set("data/test.json", JSON.stringify(data));
    await page.goto(base + "?event=" + builtin.key);
    if (legacyRanges.includes(range)) {
      await page.locator("#data-load-error[role=alert]").filter({ hasText: "event.timeRange" }).waitFor();
      continue;
    }
    const minutes = range ? [540, 1260] : [600, 1320];
    await checkTimetable(page, data, ...minutes);
    const imported = rangeEvent("test-import-" + i, range);
    await page.goto(base + "events.html");
    await importEvent(page, imported);
    await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
    await page.goto(base + "?event=" + imported.event.key);
    await checkTimetable(page, imported, ...minutes);
  }
});

test("旧 timeRange は元のJSONを書き出し、表示だけ既定範囲にし、同キー置換でも★を保つ", async t => {
  const { page, base } = await rangePage(t, new Map());
  for (const [i, range] of legacyRanges.entries()) {
    const key = "test-legacy-" + i;
    const original = rangeEvent(key, range);
    const storageKey = "morimori.custom-event." + key;
    const raw = JSON.stringify(original, null, 2);
    await page.evaluate(([key, text]) => localStorage.setItem(key, text), [storageKey, raw]);
    await page.goto(base + "events.html");
    await page.reload();
    const card = page.locator("#imported-events article").filter({ hasText: key });
    const checkExport = async () => {
      const download = page.waitForEvent("download");
      await card.getByText("JSONを書き出す").click();
      assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path())), original);
      assert.match(await page.locator("#import-message").textContent(), /再.*取.*event\.timeRange.*null/);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), raw);
    };
    await checkExport();
    await card.getByText("タイテを開く").click();
    await checkTimetable(page, original);
    await page.locator("#stage-columns .cursor-pointer").first().click();
    await page.locator("#stage-columns .fa-star").waitFor();
    const url = base + "index.html?event=" + key;
    await page.goto(url);
    await checkTimetable(page, original);
    await page.reload();
    await checkTimetable(page, original);
    const stars = page.locator("#stage-columns .fa-star");
    assert.equal(await stars.count(), 1);

    const replacement = rangeEvent(key, customRange);
    replacement.event.name += " 更新後";
    await page.goto(base + "events.html");
    for (const accept of [false, true]) {
      const dialog = page.waitForEvent("dialog");
      const upload = importEvent(page, replacement);
      const confirm = await dialog;
      assert.equal(confirm.type(), "confirm");
      assert.ok(confirm.message().includes(key));
      await (accept ? confirm.accept() : confirm.dismiss());
      await upload;
      if (!accept) await checkExport();
    }
    await card.filter({ hasText: "更新後" }).getByText("タイテを開く").click();
    await checkTimetable(page, replacement, 540, 1260);
    await page.reload();
    await checkTimetable(page, replacement, 540, 1260);
    assert.equal(await stars.count(), 1);
  }
});

function rangeCatalog(...events) {
  const entries = events.map(({ event: { key, name } }) => ({ key, name, dataUrl: "./data/" + key + ".json" }));
  return new Map([
    ["data/event-catalog.json", JSON.stringify({ events: entries })],
    ...events.map(data => ["data/" + data.event.key + ".json", JSON.stringify(data)]),
  ]);
}

const selectionA = "day1:main-stage:artist-a:01:12";
const selectionC = "day1:main-stage:artist-a:10:00";

function selectionEvent(version) {
  const data = rangeEvent("selection", { start: "01:00", end: "22:00" });
  data.event.name += " " + version;
  if (version !== "削除") {
    data.schedule.day1["main-stage"].unshift({
      artistKey: "artist-a",
      start: version === "開始変更" ? "01:15" : "01:12",
      end: version === "終了変更" ? "01:45" : "01:32",
    });
  }
  return data;
}

const savedSelections = page => page.evaluate(() => JSON.parse(localStorage.gg_fes_acts_selection));

async function changeSelection(page, id, level) {
  const badge = page.locator(`#artist-directory [data-act-id="${id}"]`);
  await badge.click();
  await page.waitForFunction(([id, level]) =>
    document.querySelectorAll(`#artist-directory [data-act-id="${id}"] .fa-star`).length === level, [id, level]);
}

for (const change of ["開始変更", "削除", "終了変更"]) {
  test(`取込置換で${change}後も別枠の★保存で未照合の★を失わず、元版で復元する`, async t => {
    const { page, base } = await rangePage(t, new Map());
    const original = selectionEvent("元版");
    const updated = selectionEvent(change);
    page.on("dialog", dialog => dialog.accept());
    const open = async (data, a, c) => {
      await page.goto(base + "events.html");
      await importEvent(page, data);
      await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
      await checkTimetable(page, data, 60);
      const ids = [...(a ? [selectionA] : []), ...(c ? [selectionC] : [])];
      assert.equal(await page.locator("#check-counter").textContent(), `選択中: ${ids.length}枠`);
      await page.locator("#schedule-mode-my").click();
      assert.deepEqual(await page.locator("#my-schedule-list [data-act-id]").evaluateAll(
        items => items.map(item => item.dataset.actId)), ids);
      await page.locator("#tab-list").click();
      await page.locator("#artist-directory").getByText("出演者名", { exact: true }).click();
      const rows = page.locator("#modal-schedule-list > div");
      await rows.first().waitFor();
      assert.equal(await rows.filter({ hasText: "01:12" }).locator(".fa-star").count(), a);
      assert.equal(await rows.filter({ hasText: "10:00" }).locator(".fa-star").count(), c);
      assert.equal(await rows.locator(".fa-star").count(), a + c);
      await page.locator("#artist-detail-modal button[aria-label=閉じる]").click();
      await page.locator("#artist-detail-modal").waitFor({ state: "hidden" });
    };
    await open(original, 0, 0);
    await changeSelection(page, selectionA, 1);
    await changeSelection(page, selectionA, 2);
    const visibleA = change === "終了変更" ? 2 : 0;
    await open(updated, visibleA, 0);
    await open(original, 2, 0);
    await open(updated, visibleA, 0);
    for (const level of [1, 2]) {
      await changeSelection(page, selectionC, level);
      assert.deepEqual(await savedSelections(page), { [selectionA]: 2, [selectionC]: level });
    }
    await open(original, 2, 2);
    await changeSelection(page, selectionA, 0);
    await open(updated, 0, 2);
    await open(original, 0, 2);
    assert.deepEqual(await savedSelections(page), { [selectionC]: 2 });
  });
}

test("未照合の旧★と現行★を保持し、一意な旧★の移行・解除で無関係な★を消さない", async t => {
  const original = selectionEvent("元版");
  const overrides = rangeCatalog(selectionEvent("削除"));
  const { page, base } = await rangePage(t, overrides);
  const legacy = "d1_0_artist-a_112";
  const other = { "day1:main-stage:artist-a:12:00": 1 };
  const initial = { ...other, [selectionA]: 2, [legacy]: 1 };
  const open = async saved => {
    if (saved) await page.evaluate(value => localStorage.gg_fes_acts_selection = JSON.stringify(value), saved);
    await page.goto(base + "?event=selection");
    await page.locator("#stage-columns .cursor-pointer").first().waitFor();
    await page.locator("#tab-list").click();
  };
  await open(initial);
  await changeSelection(page, selectionC, 1);
  assert.deepEqual(await savedSelections(page), { ...initial, [selectionC]: 1 });
  overrides.set("data/selection.json", JSON.stringify(original));
  await open();
  await changeSelection(page, selectionA, 0);
  assert.deepEqual(await savedSelections(page), { ...other, [selectionC]: 1 });
  await open({ ...other, [legacy]: 2 });
  await changeSelection(page, selectionC, 1);
  assert.deepEqual(await savedSelections(page), { ...other, [selectionA]: 2, [selectionC]: 1 });
  await open({ ...other, [legacy]: 2 });
  await changeSelection(page, selectionA, 0);
  assert.deepEqual(await savedSelections(page), other);
});

test("収録の更新とオフライン再読込を往復しても未照合の★を別枠の保存で失わない", async t => {
  const original = selectionEvent("元版");
  const overrides = rangeCatalog(original);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  await page.goto(base + "?event=selection");
  await checkTimetable(page, original, 60);
  await page.locator("#stage-columns .cursor-pointer").first().click();
  const update = async data => {
    overrides.set("data/selection.json", JSON.stringify(data));
    await page.context().setOffline(false);
    await page.locator("#check-event-updates").click();
    await page.locator("#reload-updated-event").waitFor();
    await page.context().setOffline(true);
    await Promise.all([page.waitForEvent("domcontentloaded"), page.locator("#reload-updated-event").click()]);
    await checkTimetable(page, data, 60);
  };
  await update(selectionEvent("開始変更"));
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
  const card = page.locator("#stage-columns .cursor-pointer").last();
  await card.scrollIntoViewIfNeeded();
  // スクロール通知が押下中に届くと押下が取り消されるため、先に描画を待つ。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await card.click();
  assert.deepEqual(await savedSelections(page), { [selectionA]: 1, [selectionC]: 1 });
  await update(original);
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 2枠");
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 2);
});

const selectionB = "day1:main-stage:artist-a:11:02";
const legacySelection = "d1_0_artist-a_112";

function ambiguousSelectionEvent() {
  const data = selectionEvent("複数候補");
  data.schedule.day1["main-stage"].push({ artistKey: "artist-a", start: "11:02", end: "11:22" });
  return data;
}

async function openSelections(page, base, data, saved) {
  const raw = JSON.stringify(saved, null, 2);
  if (raw) await page.evaluate(value => localStorage.gg_fes_acts_selection = value, raw);
  await page.goto(base + "?event=selection");
  await checkTimetable(page, data, 60);
  if (raw) assert.equal(await page.evaluate(() => localStorage.gg_fes_acts_selection), raw);
}

test("複数候補の旧★は全日程で保留し、別枠の保存後も候補を案内して各画面の選択から除く", async t => {
  const data = ambiguousSelectionEvent();
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = data.schedule.day1;
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const saved = { [legacySelection]: 2, "d2_0_artist-a_112": 1 };
  await openSelections(page, base, data, saved);
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
  const notice = page.locator("#legacy-selection-notice");
  const checkCandidates = async () => {
    assert.match(await notice.locator("summary").innerText(), /2件.*選び直/);
    await notice.locator("summary").click();
    const rows = await notice.locator("li").allInnerTexts();
    assert.equal(rows.length, 2);
    for (const [i, row] of rows.entries()) {
      assert.ok(row.includes(`${i + 1}日`) && row.includes("★".repeat(2 - i)));
      for (const label of ["出演者名", "メインステージ", "01:12", "11:02"]) assert.ok(row.includes(label));
    }
  };
  await checkCandidates();
  await page.locator("#day-day2-btn").click();
  await page.locator('[data-action="toggleFilterAccordion"]').click();
  await page.locator("#live-stage-filters button").first().click();
  assert.equal(await page.locator("#stage-columns .cursor-pointer").count(), 0);
  assert.equal(await notice.locator("li").count(), 2);
  await page.locator("#day-day1-btn").click();
  await page.locator("#tab-list").click();
  await changeSelection(page, selectionC, 1);
  assert.deepEqual(await savedSelections(page), { ...saved, [selectionC]: 1 });
  assert.ok(await notice.isVisible());
  await openSelections(page, base, data);
  await checkCandidates();
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 1枠");
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 1);
  await page.locator("#schedule-mode-my").click();
  assert.deepEqual(await page.locator("#my-schedule-list [data-act-id]").evaluateAll(
    items => items.map(item => item.dataset.actId)), [selectionC]);
  await page.locator("#my-style-grid-btn").click();
  assert.equal(await page.locator("#my-stage-columns .cursor-pointer").count(), 1);
  assert.match(await page.locator("#my-stage-columns").innerText(), /10:00/);
  await page.locator("#tab-list").click();
  await page.locator("#artist-directory").getByText("出演者名", { exact: true }).click();
  const rows = page.locator("#modal-schedule-list > div");
  await rows.first().waitFor();
  assert.equal(await rows.locator(".fa-star").count(), 1);
  assert.equal(await rows.filter({ hasText: "10:00" }).locator(".fa-star").count(), 1);
});

test("複数候補の旧★は両方の現行値と併存し、片方だけ選択済みでも通常解除で他方を選ばない", async t => {
  const data = ambiguousSelectionEvent();
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const both = { [legacySelection]: 2, [selectionA]: 1, [selectionB]: 1 };
  await openSelections(page, base, data, both);
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 2枠");
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 2);
  await page.locator("#tab-list").click();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name !== "gg_fes_acts_selection") return original.call(this, name, value);
      Storage.prototype.setItem = original;
      throw new DOMException("test", "QuotaExceededError");
    };
  });
  await page.locator(`#artist-directory [data-act-id="${selectionC}"]`).click();
  assert.match(await page.locator("#alert-text").innerText(), /空き容量/);
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 2枠");
  assert.equal(await page.evaluate(() => localStorage.gg_fes_acts_selection), JSON.stringify(both, null, 2));
  assert.ok(await page.locator("#legacy-selection-notice").isVisible());
  await changeSelection(page, selectionC, 1);
  assert.deepEqual(await savedSelections(page), { ...both, [selectionC]: 1 });
  await openSelections(page, base, data, { [legacySelection]: 1, [selectionA]: 2 });
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 1枠");
  await page.locator("#tab-list").click();
  await changeSelection(page, selectionA, 0);
  assert.deepEqual(await savedSelections(page), { [legacySelection]: 1 });
  await openSelections(page, base, data);
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
});

test("複数候補の旧★は時刻変更・個別中止・ステージ中止で絞り込まず、同キー保護と同時に案内する", async t => {
  const data = ambiguousSelectionEvent();
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const notice = page.locator("#legacy-selection-notice");
  const saved = { [legacySelection]: 2 };
  for (const stage of [false, true]) {
    const adjustments = {
      acts: { "day1:main-stage:artist-a:1:12:1:32": { startOffset: 5, endOffset: 5, cancelled: !stage } },
      stages: { "day1:main-stage": { cancelled: stage } },
    };
    await page.evaluate(value => localStorage.morimori_adjustments_selection = JSON.stringify(value), adjustments);
    await openSelections(page, base, data, { ...saved, [selectionA]: 1 });
    assert.equal(await page.locator("#check-counter").textContent(), "選択中: 1枠");
    assert.match(await page.locator("#stage-columns").textContent(), /01:17/);
    await notice.locator("summary").click();
    assert.match(await notice.innerText(), /01:12[\s\S]*11:02/);
    await page.locator("#tab-list").click();
    await changeSelection(page, selectionA, 0);
    await page.locator(`#artist-directory [data-act-id="${stage ? selectionB : selectionA}"]`).click();
    assert.match(await page.locator("#alert-text").innerText(), /中止/);
    assert.deepEqual(await savedSelections(page), saved);
  }
  await page.evaluate(data => {
    localStorage.removeItem("morimori_adjustments_selection");
    localStorage.setItem("morimori.custom-event.selection", JSON.stringify(data));
  }, data);
  await openSelections(page, base, data);
  await page.locator("#stage-columns .cursor-pointer").first().click();
  assert.match(await page.locator("#setting-notice").innerText(), collisionNotice);
  assert.ok(await notice.isVisible());
  assert.deepEqual(await savedSelections(page), saved);
});

test("保留中の旧★が一意になれば現行優先で移行し、日付・ステージ逆順後も同じ枠を選ぶ", async t => {
  const data = ambiguousSelectionEvent();
  const overrides = rangeCatalog(data);
  const { page, base } = await rangePage(t, overrides);
  await openSelections(page, base, data, { [legacySelection]: 2 });
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
  data.schedule.day1["main-stage"].pop();
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.stages.push({ key: "sub", name: "サブ", category: "live" });
  data.schedule.day1.sub = data.schedule.day1["main-stage"];
  data.schedule.day2 = data.schedule.day1;
  overrides.set("data/selection.json", JSON.stringify(data));
  for (const level of [2, 1]) {
    await openSelections(page, base, data, level === 2 ? undefined : { [legacySelection]: 2, [selectionA]: 1 });
    assert.equal(await page.locator("#legacy-selection-notice").isVisible(), false);
    assert.equal(await page.locator("#stage-columns .fa-star").count(), level);
    await page.locator("#tab-list").click();
    await changeSelection(page, selectionC, 1);
    assert.deepEqual(await savedSelections(page), { [selectionA]: level, [selectionC]: 1 });
  }
  data.event.days.reverse();
  data.stages.reverse();
  overrides.set("data/selection.json", JSON.stringify(data));
  await openSelections(page, base, data);
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 0);
  await page.locator("#day-day1-btn").click();
  await page.locator("#tab-list").click();
  assert.equal(await page.locator(`#artist-directory [data-act-id="${selectionA}"] .fa-star`).count(), 1);
});

async function openLegacyActions(page) {
  const notice = page.locator("#legacy-selection-notice");
  await notice.locator("summary").click();
  assert.equal(await notice.locator("li").first().getByRole("button").count(), 3);
  return notice;
}

test("旧★の専用操作で指定の候補へ移し、他の保留・未照合・現行★と各画面の表示を保つ", async t => {
  const data = ambiguousSelectionEvent();
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = data.schedule.day1;
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const keep = { "day1:main-stage:artist-a:17:00": 2, [selectionC]: 1 };
  const initial = { [legacySelection]: 2, "d2_0_artist-a_112": 1, ...keep };
  await openSelections(page, base, data, initial);
  const notice = await openLegacyActions(page);
  await page.locator("#tab-list").click();
  await changeSelection(page, selectionA, 1);
  assert.deepEqual(await savedSelections(page), { ...initial, [selectionA]: 1 });
  const messages = [];
  page.on("dialog", dialog => { messages.push(dialog.message()); return dialog.accept(); });
  await notice.locator("li").first().getByRole("button", { name: "11:02に移す" }).click();
  await notice.locator("summary").filter({ hasText: "1件" }).waitFor();
  assert.match(messages[0], /★★[\s\S]*11:02/);
  assert.match(await notice.locator("li").innerText(), /2日/);
  const moved = { ...keep, [selectionA]: 1, [selectionB]: 2 };
  assert.deepEqual(await savedSelections(page), { ...moved, "d2_0_artist-a_112": 1 });
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 3枠");
  assert.equal(await page.locator(`#artist-directory [data-act-id="${selectionB}"] .fa-star`).count(), 2);
  await page.locator("#artist-directory").getByText("出演者名", { exact: true }).click();
  assert.equal(await page.locator("#modal-schedule-list > div").filter({ hasText: "11:02" }).locator(".fa-star").count(), 2);
  await page.locator("#artist-detail-modal button[aria-label=閉じる]").click();
  await page.locator("#tab-schedule").click();
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 4);
  await page.locator("#schedule-mode-my").click();
  assert.equal(await page.locator(`#my-schedule-list [data-act-id="${selectionB}"] .fa-star`).count(), 2);
  await page.locator("#my-style-grid-btn").click();
  assert.equal(await page.locator("#my-stage-columns .fa-star").count(), 4);
  await notice.getByRole("button", { name: "旧★を解除" }).click();
  await notice.waitFor({ state: "hidden" });
  assert.deepEqual(await savedSelections(page), moved);
  assert.equal(await page.locator("#my-stage-columns .fa-star").count(), 4);
});

test("旧★の専用操作は同名の出演者を案内と確認で区別し、選んだ旧★だけを移動・解除する", async t => {
  const data = ambiguousSelectionEvent();
  data.artists[0].note = "Member A";
  data.artists.push({ ...data.artists[0], key: "artist-b", note: "Member B" });
  const slots = data.schedule.day1["main-stage"];
  slots.unshift(...slots.map(slot => ({ ...slot, artistKey: "artist-b" })));
  const { page, base } = await rangePage(t, rangeCatalog(data));
  await page.setViewportSize({ width: 375, height: 667 });
  const legacyB = "d1_0_artist-b_112";
  const messages = [];
  page.on("dialog", dialog => { messages.push(dialog.message()); return dialog.accept(); });
  for (const [target, other, action, expected] of [
    ["Member A", "Member B", "11:02に移す", { [legacyB]: 2, [selectionB]: 2 }],
    ["Member B", "Member A", "旧★を解除", { [legacySelection]: 2 }],
  ]) {
    await openSelections(page, base, data, { [legacySelection]: 2, [legacyB]: 2 });
    const rows = (await openLegacyActions(page)).locator("li");
    const row = rows.filter({ hasText: target });
    assert.equal(await row.count(), 1);
    assert.equal(await rows.filter({ hasText: other }).count(), 1);
    await row.getByRole("button", { name: action }).click();
    await row.waitFor({ state: "detached" });
    const message = messages.pop();
    assert.ok(message.includes(target) && !message.includes(other));
    assert.deepEqual(await savedSelections(page), expected);
    await openSelections(page, base, data);
    await openLegacyActions(page);
    assert.ok((await rows.innerText()).includes(other));
    assert.deepEqual(await savedSelections(page), expected);
  }
});

test("旧★の専用操作は日付・ステージ名・出演者名と備考が同じでもキーで保留対象を区別する", async t => {
  const data = ambiguousSelectionEvent();
  data.artists.push({ ...data.artists[0], key: "artist-b" });
  data.stages.push({ ...data.stages[0], key: "sub" });
  data.event.days.push({ ...data.event.days[0], key: "day2" });
  const slots = data.schedule.day1["main-stage"];
  data.schedule.day1.sub = slots;
  data.schedule.day2 = { "main-stage": slots };
  slots.push(...slots.map(slot => ({ ...slot, artistKey: "artist-b" })));
  slots.push({ artistKey: "artist-a", start: "01:13", end: "01:33" },
    { artistKey: "artist-a", start: "11:03", end: "11:23" });
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const keep = { "d1_0_artist-b_112": 2, "d1_1_artist-a_112": 2, "d2_0_artist-a_112": 2, "d1_0_artist-a_113": 2 };
  await openSelections(page, base, data, { [legacySelection]: 2, ...keep });
  const rows = (await openLegacyActions(page)).locator("li");
  assert.equal(new Set(await rows.allInnerTexts()).size, 5);
  const target = rows.filter({ hasText: "day1" }).filter({ hasText: "main-stage" })
    .filter({ hasText: "artist-a" }).filter({ hasText: "01:12" });
  let message;
  page.once("dialog", dialog => { message = dialog.message(); return dialog.accept(); });
  await target.getByRole("button", { name: "旧★を解除" }).click();
  await target.waitFor({ state: "detached" });
  for (const label of ["day1", "main-stage", "artist-a", "01:12", "11:02"]) assert.ok(message.includes(label), label);
  assert.deepEqual(await savedSelections(page), keep);
  await openSelections(page, base, data);
  await openLegacyActions(page);
  assert.equal(await target.count(), 0);
  assert.equal(new Set(await rows.allInnerTexts()).size, 4);
});

test("旧★の専用操作は空白を含むステージ名と出演者名を別行に示し、掲載順によらず同じ対象を選べる", async t => {
  const data = ambiguousSelectionEvent();
  data.stages[0].name = "BLUE";
  data.stages.push({ ...data.stages[0], key: "sky", name: "BLUE SKY" });
  data.artists = [{ key: "artist-a", name: "SKY BAND" }, { key: "artist-b", name: "BAND" }];
  const slots = data.schedule.day1["main-stage"];
  const sky = slots.map(slot => ({ ...slot, artistKey: "artist-b" }));
  const overrides = rangeCatalog(data);
  const { page, base } = await rangePage(t, overrides);
  await page.setViewportSize({ width: 375, height: 667 });
  const legacyB = "d1_1_artist-b_112";
  const a = "ステージ BLUE\n出演者 SKY BAND";
  const b = "ステージ BLUE SKY\n出演者 BAND";
  for (const reverse of [false, true]) {
    data.schedule.day1 = reverse ? { sky, "main-stage": slots } : { "main-stage": slots, sky };
    overrides.set("data/selection.json", JSON.stringify(data));
    await openSelections(page, base, data, { [legacySelection]: 2, [legacyB]: 2 });
    const notice = await openLegacyActions(page);
    const rows = notice.locator("li");
    const labels = await rows.allInnerTexts();
    assert.equal(new Set(labels).size, 2);
    const index = labels.findIndex(label => label.includes(a));
    assert.ok(index >= 0 && labels[1 - index].includes(b));
    const action = reverse ? "旧★を解除" : "11:02に移す";
    let message;
    page.once("dialog", dialog => { message = dialog.message(); return dialog.dismiss(); });
    await rows.nth(1 - index).getByRole("button", { name: action }).click();
    assert.ok(message.includes(b) && !message.includes(a));
    page.once("dialog", dialog => { message = dialog.message(); return dialog.accept(); });
    await rows.nth(index).getByRole("button", { name: action }).click();
    await notice.locator("summary").filter({ hasText: "1件" }).waitFor();
    assert.ok(message.includes(a) && !message.includes(b));
    const expected = reverse ? { [legacyB]: 2 } : { [legacyB]: 2, [selectionB]: 2 };
    assert.deepEqual(await savedSelections(page), expected);
    await openSelections(page, base, data);
    await openLegacyActions(page);
    assert.ok((await rows.innerText()).includes(b));
    assert.deepEqual(await savedSelections(page), expected);
  }
});

test("旧★の専用操作は空白を整えキーを添えた表示が別の名称と重なっても旧IDで区別できる", async t => {
  const data = ambiguousSelectionEvent();
  data.artists = [
    { key: "artist-a", name: "SKY\n BAND" },
    { key: "artist-b", name: "SKY BAND" },
    { key: "artist-c", name: "SKY BAND［artist-a］" },
  ];
  const slots = data.schedule.day1["main-stage"];
  slots.push(...slots.map(slot => ({ ...slot, artistKey: "artist-c" })));
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const legacyC = "d1_0_artist-c_112";
  const saved = { [legacySelection]: 2, [legacyC]: 2 };
  await openSelections(page, base, data, saved);
  const rows = (await openLegacyActions(page)).locator("li");
  assert.equal(new Set(await rows.allInnerTexts()).size, 2);
  const messages = [];
  page.on("dialog", dialog => { messages.push(dialog.message()); return dialog.dismiss(); });
  for (const id of Object.keys(saved)) {
    const row = rows.filter({ hasText: id });
    const label = `出演者 SKY BAND［artist-a］\n旧ID ${id}\n`;
    assert.ok((await row.innerText()).includes(label));
    for (const action of ["11:02に移す", "旧★を解除"]) {
      await row.getByRole("button", { name: action }).click();
      assert.ok(messages.pop().includes(label));
    }
  }
  assert.deepEqual(await savedSelections(page), saved);
});

test("旧★の専用操作で高い方の段階を残し、解除・移動後に版を往復しても旧★を復活させない", async t => {
  const data = ambiguousSelectionEvent();
  const unique = selectionEvent("元版");
  const overrides = rangeCatalog(data);
  const { page, base } = await rangePage(t, overrides);
  page.on("dialog", dialog => dialog.accept());
  for (const [saved, action, expected] of [
    [{ [legacySelection]: 1 }, "11:02に移す", { [selectionB]: 1 }],
    [{ [legacySelection]: 2, [selectionB]: 1 }, "11:02に移す", { [selectionB]: 2 }],
    [{ [legacySelection]: 1, [selectionA]: 1, [selectionB]: 2 }, "11:02に移す", { [selectionA]: 1, [selectionB]: 2 }],
    [{ [legacySelection]: 2, [selectionB]: 1 }, "旧★を解除", { [selectionB]: 1 }],
  ]) {
    await openSelections(page, base, data, saved);
    const notice = await openLegacyActions(page);
    await notice.getByRole("button", { name: action }).click();
    await notice.waitFor({ state: "hidden" });
    for (const version of [data, unique, data]) {
      overrides.set("data/selection.json", JSON.stringify(version));
      await openSelections(page, base, version);
      assert.deepEqual(await savedSelections(page), expected);
      assert.equal(await notice.isVisible(), false);
      assert.equal(await page.locator("#stage-columns .fa-star").count(),
        (expected[selectionA] || 0) + (version === data ? expected[selectionB] : 0));
    }
  }
});

test("旧★の専用操作は全候補中止中の移動を拒み、取消・書込失敗後も保留して再試行できる", async t => {
  const data = ambiguousSelectionEvent();
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const initial = { [legacySelection]: 2, [selectionA]: 1 };
  await page.evaluate(() => localStorage.morimori_adjustments_selection = JSON.stringify({
    acts: {}, stages: { "day1:main-stage": { cancelled: true } },
  }));
  await openSelections(page, base, data, initial);
  const notice = await openLegacyActions(page);
  assert.equal(await notice.locator("button:disabled").count(), 2);
  await page.locator("#tab-list").click();
  await changeSelection(page, selectionA, 0);
  const pending = { [legacySelection]: 2 };
  assert.deepEqual(await savedSelections(page), pending);
  page.once("dialog", dialog => dialog.dismiss());
  await notice.getByRole("button", { name: "旧★を解除" }).click();
  await openSelections(page, base, data);
  await openLegacyActions(page);
  assert.deepEqual(await savedSelections(page), pending);
  await page.locator("#schedule-adjust-toggle").click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await page.locator('[data-action="toggleStageCancellation"]').click();
  await page.locator('button[data-action="closeStageAdjustment"]').click();
  const move = notice.getByRole("button", { name: "01:12に移す" });
  await move.waitFor();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.selectionWrites = [];
    Storage.prototype.setItem = function (name, value) {
      if (name === "gg_fes_acts_selection" && selectionWrites.push(value) === 1) {
        throw new DOMException("test", "QuotaExceededError");
      }
      return original.call(this, name, value);
    };
  });
  page.on("dialog", dialog => dialog.accept());
  await move.click();
  await page.locator("#alert-text").filter({ hasText: "空き容量" }).waitFor();
  assert.deepEqual(await savedSelections(page), pending);
  assert.ok(await move.isVisible());
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
  await move.click();
  await notice.waitFor({ state: "hidden" });
  const moved = { [selectionA]: 2 };
  assert.deepEqual(await savedSelections(page), moved);
  assert.deepEqual(await page.evaluate(() => selectionWrites.map(value => JSON.parse(value))), [moved, moved]);
});

test("閉じたエリアパネルを操作できず、開閉と選択が画面を往復しても揃う", async t => {
  const data = rangeEvent("area-test");
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = data.schedule.day1;
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const original = {
    "gg_fes_acts_area-test": '{ "day1:main-stage:artist-a:10:00": 1 }',
    "morimori_adjustments_area-test": '{ "acts": {}, "stages": {} }',
    "morimori_manual_area-test": "[ ]",
    "morimori_memos_area-test": "[\n]",
  };
  await page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, original);
  await page.goto(base + "?event=area-test");
  await checkTimetable(page, data);

  const toggle = page.locator('[data-action="toggleFilterAccordion"]');
  const panel = page.locator("#filter-content");
  const live = panel.locator("#live-stage-filters button");
  const category = (name, enable) => panel.locator(`[data-category="${name}"][data-enable="${enable}"]`);
  const columns = page.locator("#stage-columns .stage-header-sticky");
  const selection = async () => ({
    columns: await columns.allTextContents(),
    count: await page.locator("#filter-summary-count").textContent(),
  });
  const initial = await selection();
  const manualOnly = { columns: [initial.columns[1]], count: "(1/2 エリア選択中)" };
  const stored = () => page.evaluate(keys =>
    Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), Object.keys(original));
  const focusInPanel = () => panel.evaluate(el => el.contains(document.activeElement));
  const checkPanel = async open => {
    await panel.evaluate(async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished));
    });
    assert.equal((await panel.boundingBox()).height > 0, open);
    assert.equal(await panel.evaluate(el => el.inert), !open);
    assert.equal(await toggle.getAttribute("aria-expanded"), String(open));
    assert.equal(await toggle.getAttribute("aria-controls"), "filter-content");
    assert.equal(await page.locator("#filter-chevron").evaluate(el => el.classList.contains("rotate-180")), open);
  };
  const checkClosedKeyboard = async expected => {
    await toggle.focus();
    const focusedInside = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      focusedInside.push(await focusInPanel());
    }
    await page.keyboard.press("Enter");
    assert.deepEqual(await selection(), expected, "閉じたパネルで Enter を押しても列と件数は同じ");
    assert.deepEqual(await stored(), original);
    assert.ok(focusedInside.every(inside => !inside), "Tab で閉じたパネルに入らない");
    await page.locator("#stage-columns").getByRole("button", { name: "+追加", exact: true }).focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await focusInPanel(), false, "Shift+Tab で閉じたパネルに入らない");
  };
  const roundTrip = async (open, expected) => {
    for (const selector of ["#day-day2-btn", "#day-day1-btn", "#tab-list", "#tab-memos", "#tab-schedule",
      "#schedule-mode-my", "#my-style-grid-btn", "#my-style-list-btn", "#schedule-mode-all"]) {
      await page.locator(selector).click();
      if (await toggle.isVisible()) {
        await checkPanel(open);
        assert.deepEqual(await selection(), expected);
      }
    }
  };
  const pressEnter = async element => {
    await element.focus();
    assert.equal(await focusInPanel(), true);
    await page.keyboard.press("Enter");
  };

  assert.equal(initial.columns.length, 2);
  assert.equal(initial.count, "(2/2 エリア選択中)");
  await checkClosedKeyboard(initial);
  await checkPanel(false);

  await toggle.press("Enter");
  await checkPanel(true);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
  assert.equal(await live.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.deepEqual(await selection(), manualOnly);
  for (const button of [panel.locator("#manual-stage-filters button"), category("manual", false),
    category("tokuten", true), category("ennichi", false)]) {
    await pressEnter(button);
    assert.deepEqual(await selection(), manualOnly);
  }
  await roundTrip(true, manualOnly);
  await pressEnter(category("live", true));
  assert.deepEqual(await selection(), initial);
  await pressEnter(category("live", false));
  assert.deepEqual(await selection(), manualOnly);

  await toggle.evaluate(el => { el.click(); el.click(); });
  await checkPanel(true);
  const hitTests = await toggle.evaluate(el => {
    const panel = document.getElementById(el.getAttribute("aria-controls"));
    const button = panel.querySelector('[data-category="live"][data-enable="true"]');
    const rect = button.getBoundingClientRect();
    const hitsButton = () => button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    const before = hitsButton();
    el.click();
    return [before, hitsButton()];
  });
  assert.deepEqual(hitTests, [true, false], "閉じるアニメーション中もポインターが分類ボタンを指さない");
  await checkPanel(false);
  await checkClosedKeyboard(manualOnly);
  await roundTrip(false, manualOnly);
  await checkClosedKeyboard(manualOnly);

  await page.reload();
  await checkTimetable(page, data);
  await checkPanel(false);
  await checkClosedKeyboard(initial);
});

async function cardPage(t, touch = false) {
  const data = rangeEvent("card-test");
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.artists.push({ key: "artist-b", name: "2日目の出演者", yomi: "ふつかめ" });
  data.schedule.day2 = { "main-stage": [{ artistKey: "artist-b", start: "10:00", end: "10:25" }] };
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block", hasTouch: touch, isMobile: touch, viewport: { width: 375, height: 812 },
  });
  page.setDefaultTimeout(10000);
  await page.goto(base + "?event=card-test");
  await checkTimetable(page, data);
  // 入力や画面切替の実行速度に依存せず、500msの前後を検査する。
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  const card = page.locator("#stage-columns .cursor-pointer");
  const myCard = page.locator("#my-stage-columns .cursor-pointer");
  const down = async (target = card, edge = false) => {
    const rect = await target.boundingBox();
    const x = rect.x + rect.width / 2;
    const y = rect.y + (edge ? rect.height - 2 : rect.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (edge) await page.mouse.move(x, y + 5);
  };
  const stored = () => page.evaluate(() => ({ ...localStorage }));
  const press = selector => page.locator(selector).press("Enter");
  const dialogs = () => page.getByRole("dialog").evaluateAll(elements =>
    elements.map(el => el.querySelector("h2").textContent));
  return { page, card, myCard, down, stored, press, dialogs };
}

for (const adjusting of [false, true]) {
  test(`出演枠の枠外解放と日付切替で旧カードの長押し・★を取り消す（${adjusting ? "調整" : "通常"}）`, async t => {
    const { page, card, down, stored, press, dialogs } = await cardPage(t);
    const before = await stored();
    const results = [];
    for (const action of ["枠外解放", "枠外解放後に日付変更", "押したまま日付変更"]) {
      if (adjusting) await press("#schedule-adjust-toggle");
      if (action === "押したまま日付変更") {
        await down();
        await press("#day-day2-btn");
        await page.mouse.up();
      } else {
        await down(card, true);
        await page.mouse.up();
        if (action === "枠外解放後に日付変更") await page.locator("#day-day2-btn").click();
      }
      assert.match(await card.textContent(), action === "枠外解放" ? /出演者名/ : /2日目の出演者/);
      await page.clock.fastForward(600);
      results.push({ action, dialogs: await dialogs(), stored: await stored() });
      await page.reload();
      await card.waitFor();
    }
    assert.deepEqual(results, results.map(({ action }) => ({ action, dialogs: [], stored: before })));
    assert.equal(await card.locator(".fa-star").count(), 0);
  });
}

test("狭幅のエリア矢印・現在時刻・スライダーをそれぞれ座標で操作できる", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const key of ["tif-2016", "ggf-2026"]) {
    await t.test(key, async t => {
      const page = await browser.newPage({
        serviceWorkers: "block", hasTouch: true, isMobile: true, timezoneId: "Asia/Tokyo",
        viewport: { width: 320, height: 640 },
      });
      t.after(() => page.close());
      await page.clock.setFixedTime(new Date("2026-01-01T12:34:00+09:00"));
      await page.goto(base + `?event=${key}`);
      await page.locator("#data-load-error").waitFor({ state: "hidden" });
      await page.evaluate(() => document.fonts.ready);

      const area = page.locator("#filter-toggle");
      const chevron = page.locator("#filter-chevron");
      const panel = page.locator("#filter-content");
      const count = page.locator("#filter-summary-count");
      const clock = page.locator("#realtime-btn");
      const clockText = page.locator("#realtime-btn-text");
      const slider = page.locator("#time-slider");
      const time = page.locator("#simulation-time-display");

      const tap = async (control, target, fraction = 0.5) => {
        const box = await target.boundingBox();
        const x = box.x + box.width * fraction;
        const y = box.y + box.height / 2;
        const hit = await control.evaluate((el, [x, y]) => {
          const target = document.elementFromPoint(x, y);
          return { matches: el.contains(target), id: target?.closest("button, input")?.id };
        }, [x, y]);
        await page.touchscreen.tap(x, y);
        return hit;
      };
      const checkLayout = async width => {
        const boxes = await Promise.all([area, clock, slider, time].map(control => control.boundingBox()));
        assert.ok(boxes.every(box => box.width > 0 && box.x >= 0 && box.x + box.width <= width), `${width}pxの操作領域`);
        for (const [index, first] of boxes.entries()) {
          for (const second of boxes.slice(index + 1)) {
            assert.ok(first.x + first.width <= second.x || first.y + first.height <= second.y,
              `${width}pxの操作領域が重ならない`);
          }
        }
        if (width === 1024) assert.ok(Math.abs(boxes[0].y - boxes[1].y) < boxes[0].height, "広幅では同じ行");
        await panel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
        const table = await page.locator("#timeline-scroll-container").boundingBox();
        assert.ok(table.height > 22 && table.y + table.height <= 640, `${width}pxの全体表が表示される`);
      };

      let changedCount;
      for (const [index, width] of [320, 340, 360, 1024, 320].entries()) {
        await page.setViewportSize({ width, height: 640 });
        const previousTime = await time.textContent();
        const areaHit = await tap(area, chevron);
        assert.deepEqual({
          hit: areaHit.id,
          expanded: await area.getAttribute("aria-expanded"),
          mode: await clockText.textContent(),
          time: await time.textContent(),
        }, { hit: "filter-toggle", expanded: "true", mode: "現在時刻", time: previousTime }, `${width}pxのエリア矢印`);

        if (index === 0) {
          const selected = await count.textContent();
          await panel.locator("#live-stage-filters button").first().tap();
          changedCount = await count.textContent();
          assert.notEqual(changedCount, selected);
        }
        assert.equal(await count.textContent(), changedCount);
        await checkLayout(width);

        assert.equal((await tap(clock, clock)).matches, true, `${width}pxの現在時刻ボタン`);
        assert.equal(await clockText.textContent(), "同期中");
        assert.equal(await time.textContent(), "12:34");
        assert.equal(await area.getAttribute("aria-expanded"), "true");
        await checkLayout(width);

        assert.equal((await tap(area, chevron)).matches, true, `${width}pxの同期中のエリア矢印`);
        assert.equal(await area.getAttribute("aria-expanded"), "false");
        assert.equal(await clockText.textContent(), "同期中");
        assert.equal(await time.textContent(), "12:34");

        if (index === 0) {
          assert.equal((await tap(clock, clock)).matches, true, "同期中の現在時刻ボタン");
          assert.equal(await clockText.textContent(), "現在時刻");
          assert.equal(await time.textContent(), "12:34");
          assert.equal(await area.getAttribute("aria-expanded"), "false");
          assert.equal((await tap(clock, clock)).matches, true, "解除後の現在時刻ボタン");
          assert.equal(await clockText.textContent(), "同期中");
        }
        assert.equal((await tap(slider, slider, 0.85)).matches, true, `${width}pxのスライダー`);
        assert.equal(await clockText.textContent(), "現在時刻");
        assert.equal(await area.getAttribute("aria-expanded"), "false");
        const minute = Number(await slider.inputValue());
        assert.notEqual(minute, 12 * 60 + 34);
        const expected = [Math.floor(minute / 60), minute % 60].map(value => String(value).padStart(2, "0")).join(":");
        assert.equal(await time.textContent(), expected);
      }
    });
  }
});

test("多日程の取込を320pxで開き、日付とイベント一覧を操作できる", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const narrow = { width: 320, height: 640 };
  const longName = "ResponsiveName".repeat(20);

  for (const [label, name, shortName] of [
    ["短名", "短いイベント"],
    ["短縮名あり", longName, "短縮名"],
    ["短縮名なし", longName],
  ]) {
    await t.test(label, async t => {
      const page = await browser.newPage({ viewport: narrow, isMobile: true, hasTouch: true, serviceWorkers: "block" });
      t.after(() => page.close());
      page.setDefaultTimeout(10000);
      await page.goto(base + "events.html");
      const nameDisplay = page.locator("#event-name-display");
      const link = page.getByRole("link", { name: "イベント一覧" });
      const counter = page.locator("#check-counter");
      const daySwitcher = page.locator("#day-switcher");
      const days = daySwitcher.getByRole("button");
      const table = page.locator("#timeline-scroll-container");

      const checkHeader = async () => {
        for (const control of [link, counter]) {
          const { x, width } = await control.boundingBox();
          assert.ok(x >= 0 && width > 0 && x + width <= page.viewportSize().width,
            `${await control.textContent()}が画面内に収まる: x=${x}, 幅=${width}`);
        }
        assert.deepEqual(await page.evaluate(() => [scrollX, document.body.scrollLeft, document.documentElement.scrollLeft]), [0, 0, 0]);
      };
      const isVisible = async day => {
        const [clip, button] = await Promise.all([daySwitcher.boundingBox(), day.boundingBox()]);
        return button.x >= clip.x && button.x + button.width <= clip.x + clip.width;
      };
      const checkDay = async index => {
        assert.equal(await daySwitcher.getByRole("button", { pressed: true }).getAttribute("id"), `day-day${index + 1}-btn`);
        assert.equal(await table.locator("[title^='出演日']").count(), 1);
        assert.equal(await table.getByText(`出演日${index + 1}`, { exact: true }).count(), 1);
      };

      for (let count = 1; count <= 8; count++) {
        const data = rangeEvent(`header-days-${count}`, customRange);
        Object.assign(data.event, { name, shortName });
        data.event.days = [];
        data.artists = [];
        data.schedule = {};
        for (let day = 1; day <= count; day++) {
          const key = `day${day}`;
          data.event.days.push({ key, date: { day: day + 10, weekday: "土" } });
          data.artists.push({ key, name: `出演日${day}` });
          data.schedule[key] = { "main-stage": [{ artistKey: key, start: "10:00", end: "10:25" }] };
        }
        await importEvent(page, data);
        // 長名の一覧カードには別の幅の問題があるため、取込リンクをEnterで開く。
        await page.locator(`#imported-events a[href*="event=${data.event.key}&"]`).press("Enter");
        await checkTimetable(page, data, 540, 1260);
        await checkHeader();
        assert.equal(await nameDisplay.textContent(), shortName || name);
        assert.equal(await nameDisplay.getAttribute("title"), name);
        assert.ok((await nameDisplay.boundingBox()).width > 0);
        assert.equal(await days.count(), count);

        const last = days.last();
        if (count === 8) {
          assert.equal(await isVisible(last), false);
          const session = await page.context().newCDPSession(page);
          const box = await daySwitcher.boundingBox();
          for (let swipe = 0; swipe < 8 && !(await isVisible(last)); swipe++) {
            const touch = (type, x) => session.send("Input.dispatchTouchEvent", {
              type, touchPoints: x === undefined ? [] : [{ x, y: box.y + 8 }],
            });
            await touch("touchStart", box.x + box.width - 6);
            await touch("touchMove", box.x + box.width * 0.5);
            await touch("touchMove", box.x + 6);
            await new Promise(resolve => setTimeout(resolve, 180));
            await touch("touchEnd");
          }
          assert.ok(await isVisible(last), "日付群のタッチスクロールで最終日を表示できる");
          await session.detach();
          await checkHeader();
        }
        await last.tap();
        await checkDay(count - 1);
        await checkHeader();

        if (count === 8) {
          for (const size of [{ width: 1024, height: 640 }, narrow]) {
            await page.setViewportSize(size);
            await checkHeader();
            await checkDay(7);
            assert.ok(await isVisible(last), "幅が変わっても選択中の日付を表示する");
          }
          const left = (await table.boundingBox()).x;
          const checkFocus = async day => {
            assert.equal(await day.evaluate(el => el === document.activeElement), true);
            assert.equal(await isVisible(day), true, `フォーカスした ${await day.textContent()} 全体が見える`);
            await checkHeader();
            assert.equal((await table.boundingBox()).x, left);
          };
          await days.first().focus();
          for (let index = 0; index < count; index++) {
            await checkFocus(days.nth(index));
            await page.keyboard.press("Enter");
            await checkDay(index);
            await page.keyboard.press("Tab");
          }
          assert.ok(await link.evaluate(el => el === document.activeElement));
          for (let index = count - 1; index >= 0; index--) {
            await page.keyboard.press("Shift+Tab");
            await checkFocus(days.nth(index));
          }
          await page.keyboard.press("Enter");
          await checkDay(0);
          const filter = page.locator("#filter-toggle");
          await filter.tap();
          await page.locator("#live-stage-filters button").first().tap();
          assert.equal(await table.getByText("出演日1", { exact: true }).count(), 0);
        }

        await link.tap();
        await page.waitForURL(base + "events.html");
      }
    });
  }
});

test("低い横画面でエリアの末尾をタッチ操作して全体表を確認できる", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const portrait = { width: 390, height: 844 };
  const landscape = { width: 640, height: 320 };
  const tallerLandscape = { width: 667, height: 375 };

  const openPage = async (t, serviceWorkers) => {
    const page = await browser.newPage({ viewport: portrait, isMobile: true, hasTouch: true, serviceWorkers });
    t.after(() => page.close());
    page.setDefaultTimeout(10000);
    return page;
  };

  const controls = async page => {
    const area = page.locator("#filter-toggle");
    const panel = page.locator("#filter-content");
    const filters = page.locator("#filter-categories-container");
    const table = page.locator("#timeline-scroll-container");
    const columns = page.locator("#stage-columns .stage-header-sticky");
    const session = await page.context().newCDPSession(page);
    const tap = async control => {
      const { x, y, width, height } = await control.boundingBox();
      const point = [x + width / 2, y + height / 2];
      assert.equal(await control.evaluate((el, point) => el.contains(document.elementFromPoint(...point)), point),
        true, `座標で操作可能: ${await control.textContent()}`);
      await page.touchscreen.tap(...point);
    };
    const toggle = async open => {
      await tap(area);
      await panel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      assert.equal(await area.getAttribute("aria-expanded"), String(open));
      assert.equal(await panel.evaluate(el => el.inert), !open);
    };
    const checkTable = async () => {
      const { height, y } = await table.boundingBox();
      const header = await columns.first().boundingBox();
      assert.ok(height >= header.height + 24, `見出しと行の高さが必要: ${height}px`);
      assert.ok(header.y >= y && y + height <= page.viewportSize().height);
      await table.evaluate(el => el.scrollTo({ top: 120, behavior: "instant" }));
      const stickyHeader = await columns.first().boundingBox();
      assert.equal(stickyHeader.y, y);
      assert.ok(await table.evaluate(el => el.scrollTop > 0));
      assert.deepEqual(await page.evaluate(() => [scrollX, scrollY]), [0, 0]);
    };
    const reach = async control => {
      const box = await filters.boundingBox();
      const scroll = await filters.evaluate(el => ({ visible: el.clientHeight, content: el.scrollHeight }));
      assert.ok(scroll.visible > 0 && scroll.content > scroll.visible,
        `エリア内にスクロールできる高さが必要: ${JSON.stringify(scroll)}`);
      const visible = async () => {
        const target = await control.boundingBox();
        return target.y >= box.y && target.y + target.height <= box.y + box.height + 1;
      };
      for (let swipe = 0; swipe < 12 && !(await visible()); swipe++) {
        const target = await control.boundingBox();
        const direction = target.y < box.y ? 1 : -1;
        const x = box.x + box.width / 2;
        const y = direction > 0 ? box.y + 8 : box.y + box.height - 8;
        const centerDistance = Math.abs(target.y + target.height / 2 - (box.y + box.height / 2));
        const distance = Math.min(60, Math.max(20, centerDistance + 8));
        const touch = (type, at) => session.send("Input.dispatchTouchEvent", {
          type, touchPoints: at === undefined ? [] : [{ x, y: at }],
        });
        await touch("touchStart", y);
        await touch("touchMove", y + direction * 12);
        await touch("touchMove", y + direction * distance);
        // 指を止めてから離し、慣性スクロールを止めるタップと区別する。
        await new Promise(resolve => setTimeout(resolve, 180));
        await touch("touchEnd");
      }
      const top = await filters.evaluate(el => el.scrollTop);
      assert.ok(await visible(), `タッチスクロールで末尾のボタンに届く: ${JSON.stringify({
        box, scroll, top, target: await control.boundingBox(),
      })}`);
      assert.ok(top > 0);
      assert.deepEqual(await page.evaluate(() => [scrollX, scrollY]), [0, 0]);
    };
    const selection = async () => ({
      columns: await columns.allTextContents(),
      count: await page.locator("#filter-summary-count").textContent(),
    });
    return { tap, toggle, checkTable, reach, selection, table, panel };
  };

  await t.test("TIF 2016の縦横往復とオフライン再読込", async t => {
    const page = await openPage(t, "allow");
    await page.goto(base + "index.html?event=tif-2016");
    await page.locator("#data-load-error").waitFor({ state: "hidden" });
    await page.locator("#offline-event-cache-text").filter({ hasText: "オフライン保存済み" }).waitFor();
    const { toggle, tap, checkTable, reach, selection, table } = await controls(page);
    const manual = page.locator("#manual-stage-filters button");
    const timeState = async () => ({
      mode: await page.locator("#realtime-btn-text").textContent(),
      slider: await page.locator("#time-slider").inputValue(),
      time: await page.locator("#simulation-time-display").textContent(),
    });
    const initial = await selection();
    const withoutManual = {
      columns: initial.columns.slice(0, -1),
      count: `(${initial.columns.length - 1}/${initial.columns.length} エリア選択中)`,
    };
    assert.match(initial.columns.at(-1), /手入力/);
    const checkLandscape = async (expected, before) => {
      await checkTable();
      const tableTop = await table.evaluate(el => el.scrollTop);
      await reach(manual);
      assert.equal(await table.evaluate(el => el.scrollTop), tableTop);
      await tap(manual);
      assert.deepEqual(await selection(), expected);
      assert.deepEqual(await timeState(), before);
      await checkTable();
    };

    await toggle(true);
    for (const [size, expected] of [[landscape, withoutManual], [tallerLandscape, initial]]) {
      await page.setViewportSize(size);
      await checkLandscape(expected, await timeState());
      await page.setViewportSize(portrait);
      await checkTable();
    }
    await page.setViewportSize(landscape);
    await page.context().setOffline(true);
    await page.reload();
    await page.locator("#data-load-error").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#event-name-display").textContent(), "TIF 2016");
    await toggle(true);
    await checkLandscape(withoutManual, await timeState());
  });

  await t.test("多数の取込エリアの個別・分類選択と閉じたときのTab", async t => {
    const page = await openPage(t, "block");
    const data = rangeEvent("landscape-many-stages", customRange);
    for (const [category, count] of [["live", 24], ["ennichi", 8]]) {
      for (let index = 1; index <= count; index++) {
        data.stages.push({ key: `${category}-${index}`, name: `${category} エリア ${index}`, category });
      }
    }
    await page.goto(base + "events.html");
    await importEvent(page, data);
    await page.locator("#imported-events a").click();
    await checkTimetable(page, data, 540, 1260);
    const { panel, toggle, tap, reach, selection, checkTable } = await controls(page);
    const last = panel.locator("#ennichi-stage-filters button").last();
    const category = enabled => panel.locator(`[data-category=ennichi][data-enable="${enabled}"]`);
    const initial = await selection();
    assert.equal(initial.columns.length, data.stages.length + 1 - 8);
    const count = visible => `(${visible}/${data.stages.length + 1} エリア選択中)`;
    await page.setViewportSize(tallerLandscape);
    await toggle(true);
    await reach(last);
    await tap(last);
    const withLast = await selection();
    assert.equal(withLast.columns.length, initial.columns.length + 1);
    assert.match(withLast.columns.at(-2), /ennichi エリア 8$/);
    assert.equal(withLast.count, count(initial.columns.length + 1));
    await checkTable();
    await toggle(false);
    const slider = page.locator("#time-slider");
    await slider.focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "+追加");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await slider.evaluate(el => el === document.activeElement), true);
    assert.deepEqual(await selection(), withLast);
    await toggle(true);
    await page.setViewportSize(landscape);
    await reach(category(false));
    await tap(category(false));
    assert.deepEqual(await selection(), initial);
    await reach(category(true));
    await tap(category(true));
    const all = await selection();
    assert.equal(all.columns.length, data.stages.length + 1);
    assert.equal(all.columns.filter(name => name.includes("ennichi エリア")).length, 8);
    assert.equal(all.count, count(all.columns.length));
    await checkTable();
  });

  await t.test("GGF 2026とTIF 2016の日付切替後に横画面でエリア末尾と全体表を操作", async t => {
    const page = await openPage(t, "block");
    const { toggle, tap, reach, selection, checkTable } = await controls(page);
    for (const item of catalog) {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(base + `index.html?event=${item.key}`);
      await page.locator("#data-load-error").waitFor({ state: "hidden" });
      const lastDay = page.locator("#day-switcher button").last();
      const link = page.getByRole("link", { name: "イベント一覧" });
      assert.equal(await page.locator("#event-name-display").textContent(), item.shortName);
      const linkBox = await link.boundingBox();
      assert.ok(linkBox.x >= 0 && linkBox.x + linkBox.width <= 320);
      await lastDay.tap();
      assert.equal(await lastDay.getAttribute("aria-pressed"), "true");
      await page.setViewportSize(landscape);
      await toggle(true);
      const manual = page.locator("#manual-stage-filters button");
      const before = await selection();
      await reach(manual);
      await tap(manual);
      assert.deepEqual((await selection()).columns, before.columns.slice(0, -1));
      await checkTable();
      await tap(link);
      await page.waitForURL(base + "events.html");
    }
  });
});

test("出演枠の押下中にタブ・表示モード・日付・調整・エリアを切り替えても旧操作が残らない", async t => {
  const { page, card, myCard, down, stored, press, dialogs } = await cardPage(t);
  await card.click();
  const before = await stored();
  const switchDuringPress = async (target, ...buttons) => {
    await down(target);
    for (const selector of buttons) await press(selector);
    await page.clock.fastForward(600);
    assert.deepEqual(await dialogs(), [], buttons.join(" → "));
    await page.mouse.up();
    assert.deepEqual(await dialogs(), []);
    assert.deepEqual(await stored(), before);
  };
  await switchDuringPress(card, "#tab-list");
  assert.equal(await card.count(), 1);
  assert.equal(await card.isVisible(), false);
  await press("#tab-schedule");
  await switchDuringPress(card, "#tab-memos", "#tab-schedule");
  await switchDuringPress(card, "#day-day2-btn", "#day-day1-btn");
  await switchDuringPress(card, "#schedule-adjust-toggle", "#schedule-adjust-toggle");
  await switchDuringPress(card, "#schedule-mode-my", "#schedule-mode-all");
  await press("#filter-toggle");
  await page.locator("#filter-content").evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await switchDuringPress(card, "#manual-stage-filters button");
  assert.equal(await page.locator("#stage-columns > div").count(), 1);
  await press("#schedule-mode-my");
  await press("#my-style-grid-btn");
  await switchDuringPress(myCard, "#my-style-list-btn");
  assert.equal(await myCard.count(), 1);
  assert.equal(await myCard.isVisible(), false);
  await press("#my-style-grid-btn");
  await switchDuringPress(myCard, "#my-style-list-btn", "#my-style-grid-btn");
  await switchDuringPress(myCard, "#schedule-mode-all");
});

test("出演枠の短押しと長押しは全体・調整・マイタイテ表で一度だけ反映する", async t => {
  const { page, card, myCard, down, stored, press, dialogs } = await cardPage(t);
  const hold = async (target, expected) => {
    const before = await stored();
    await down(target);
    // 別ポインターの解放は、押下中の操作を確定も中断もしない。
    await target.dispatchEvent("pointerup", { pointerId: 42 });
    await page.clock.fastForward(499);
    assert.deepEqual(await dialogs(), []);
    await page.clock.fastForward(1);
    assert.match((await dialogs())[0], expected);
    await page.mouse.up();
    assert.match((await dialogs())[0], expected);
    assert.deepEqual(await stored(), before);
    await page.getByRole("dialog").locator('button[data-action^="close"]').first().press("Enter");
    await page.clock.fastForward(200);
    assert.deepEqual(await dialogs(), []);
  };
  const artist = /^出演者名/;
  await hold(card, artist);
  await card.click();
  assert.equal(await card.locator(".fa-star").count(), 1);
  await press("#schedule-mode-my");
  await press("#my-style-grid-btn");
  await hold(myCard, artist);
  await myCard.click();
  assert.equal(await myCard.locator(".fa-star").count(), 2);
  await press("#schedule-mode-all");
  await press("#day-day2-btn");
  await press("#schedule-adjust-toggle");
  const adjustment = /^2日 · メインステージ · 2日目の出演者$/;
  await hold(card, adjustment);
  await card.click();
  assert.match((await dialogs())[0], adjustment);
  await page.reload();
  await card.waitFor();
  assert.equal(await card.locator(".fa-star").count(), 2);
  assert.deepEqual(await stored(), { "gg_fes_acts_card-test": '{"day1:main-stage:artist-a:10:00":2}' });
});

test("出演枠の押下中の移動・スクロールで取り消した後にもう一度選択できる", async t => {
  const { page, card, down, stored, dialogs } = await cardPage(t);
  const rect = await card.boundingBox();
  await down();
  await page.mouse.move(rect.x + rect.width / 2 + 11, rect.y + rect.height / 2);
  await page.mouse.up();
  await down();
  await page.locator("#timeline-scroll-container").evaluate(el => new Promise(resolve => {
    el.addEventListener("scroll", () => resolve(), { once: true });
    el.scrollTop = 2;
  }));
  await page.clock.fastForward(600);
  await page.mouse.up();
  assert.deepEqual(await dialogs(), []);
  assert.deepEqual(await stored(), {});
  await card.click();
  assert.equal(await card.locator(".fa-star").count(), 1);
});

test("出演枠のタッチでキャンセル・枠外解放・短押し・長押し・スクロールを区別する", async t => {
  const { page, card, stored, press, dialogs } = await cardPage(t, true);
  const session = await page.context().newCDPSession(page);
  const rect = await card.boundingBox();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  const touch = (type, at) => session.send("Input.dispatchTouchEvent", {
    type, touchPoints: at === undefined ? [] : [{ x, y: at }],
  });
  await touch("touchStart", y);
  await touch("touchCancel");
  await page.clock.fastForward(600);
  assert.deepEqual(await dialogs(), []);
  await touch("touchStart", rect.y + rect.height - 2);
  await touch("touchMove", rect.y + rect.height + 3);
  await touch("touchEnd");
  await page.clock.fastForward(600);
  assert.deepEqual(await dialogs(), []);
  assert.deepEqual(await stored(), {});
  await card.tap();
  assert.equal(await card.locator(".fa-star").count(), 1);
  const selected = await stored();
  await touch("touchStart", y);
  await page.clock.fastForward(600);
  await touch("touchEnd");
  assert.match((await dialogs())[0], /^出演者名/);
  assert.deepEqual(await stored(), selected);
  await press("#artist-detail-modal button[aria-label=閉じる]");
  await page.clock.fastForward(200);
  await touch("touchStart", y);
  await touch("touchMove", y - 40);
  await touch("touchMove", y - 80);
  await touch("touchEnd");
  await page.clock.fastForward(600);
  assert.ok(await page.locator("#timeline-scroll-container").evaluate(el => el.scrollTop > 0));
  assert.deepEqual(await dialogs(), []);
  assert.deepEqual(await stored(), selected);
  await card.tap();
  assert.equal(await card.locator(".fa-star").count(), 2);
});

async function cardCenter(card) {
  await card.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await card.boundingBox();
  return [x + width / 2, y + height / 2];
}

test("出演枠の調整を開くタッチは中止・解除・背景に重なっても一度で保存や閉鎖を行わない", async t => {
  const eventKey = "act-adjustment-touch";
  const data = rangeEvent(eventKey, { start: "09:00", end: "22:00" });
  data.stages.push({ key: "sub-stage", name: "サブステージ", category: "live" });
  data.artists.push({ key: "artist-b", name: "変更済みの出演者" }, { key: "artist-c", name: "遅い出演者" });
  data.schedule.day1["main-stage"] = [
    { artistKey: "artist-a", start: "10:15", end: "10:40" },
    { artistKey: "artist-c", start: "11:30", end: "11:55" },
  ];
  data.schedule.day1["sub-stage"] = [{ artistKey: "artist-b", start: "10:15", end: "10:40" }];
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block", hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 },
  });
  page.setDefaultTimeout(10000);
  const session = await page.context().newCDPSession(page);
  const storageKey = "morimori_adjustments_" + eventKey;
  await page.addInitScript(key => {
    window.adjustmentWrites = [];
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      setItem.call(this, name, value);
      if (name === key) window.adjustmentWrites.push(value);
    };
  }, storageKey);
  const state = () => page.evaluate(key => ({
    raw: localStorage.getItem(key), writes: window.adjustmentWrites,
  }), storageKey);
  const leftKey = "day1:main-stage:artist-a:10:15:10:40";
  const rightKey = "day1:sub-stage:artist-b:10:15:10:40";
  const adjusted = { startOffset: 5, endOffset: 5, cancelled: true };
  const expected = { acts: { [rightKey]: adjusted }, stages: {} };
  await page.goto(base + "?event=" + eventKey);
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw),
    [storageKey, JSON.stringify(expected, null, 2)]);

  const adjust = page.locator("#schedule-adjust-toggle");
  const modal = page.locator("#act-adjustment-modal");
  const cancel = modal.locator("#act-adjustment-cancel");
  const clear = modal.getByRole("button", { name: "変更を解除" });
  const close = modal.getByRole("button", { name: "閉じる", exact: true });
  const card = name => page.locator(`#stage-columns [title^="${name}"]`);
  const left = card("出演者名");
  const right = card("変更済みの出演者");
  const later = card("遅い出演者");

  const reload = async () => {
    await page.reload();
    await checkTimetable(page, data, 540, 1320);
    assert.deepEqual(JSON.parse((await state()).raw), expected);
    await adjust.click();
  };
  const hits = (target, at, exact = false) => target.evaluate((el, { at: [x, y], exact }) => {
    const hit = document.elementFromPoint(x, y);
    return exact ? hit === el : el.contains(hit);
  }, { at, exact });
  const expectOpen = async (target, action, name) => {
    const center = await cardCenter(target);
    await page.mouse.click(...center);
    await modal.waitFor();
    let at = center;
    if (action !== modal) {
      const a = await target.boundingBox();
      const b = await action.boundingBox();
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      const rightEdge = Math.min(a.x + a.width, b.x + b.width);
      const bottomEdge = Math.min(a.y + a.height, b.y + b.height);
      assert.ok(x < rightEdge && y < bottomEdge, `${name}の枠と操作先が重なる`);
      at = [(x + rightEdge) / 2, (y + bottomEdge) / 2];
    }
    assert.equal(await hits(action, at, action === modal), true);
    await close.click();

    const before = await state();
    for (const longPress of [false, true]) {
      if (longPress) await close.click();
      assert.equal(await hits(target, at), true);
      if (longPress) {
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at[0], y: at[1] }] });
        await modal.waitFor();
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await page.touchscreen.tap(...at);
      }
      assert.deepEqual(await state(), before, `${name}を開くタッチの保存有無`);
      assert.equal(await modal.isVisible(), true, `${name}を開くタッチの表示状態`);
      assert.match(await modal.getByRole("heading").textContent(), new RegExp(name + "$"));
      assert.equal(await hits(action, at, action === modal), true);
    }
    return at;
  };
  const save = async (action, update) => {
    await action.tap();
    await modal.waitFor({ state: "hidden" });
    update();
    const { raw, writes } = await state();
    assert.deepEqual(writes, [raw]);
    assert.deepEqual(JSON.parse(raw), expected);
    await reload();
  };

  await reload();
  await expectOpen(left, cancel, "出演者名");
  await save(cancel, () => {
    expected.acts[leftKey] = { startOffset: 0, endOffset: 0, cancelled: true };
  });
  assert.match(await left.innerText(), /中止/);
  await expectOpen(right, clear, "変更済みの出演者");
  await save(cancel, () => {
    expected.acts[rightKey] = { ...adjusted, cancelled: false };
  });
  assert.match(await right.innerText(), /10:20-10:45/);
  assert.doesNotMatch(await right.innerText(), /中止/);
  await right.tap();
  await save(cancel, () => {
    expected.acts[rightKey] = adjusted;
  });
  await expectOpen(right, clear, "変更済みの出演者");
  await save(clear, () => {
    delete expected.acts[rightKey];
  });
  assert.match(await right.innerText(), /10:15-10:40/);
  assert.doesNotMatch(await right.innerText(), /中止/);
  const background = await expectOpen(later, modal, "遅い出演者");
  await page.touchscreen.tap(...background);
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await state(), { raw: JSON.stringify(expected), writes: [] });
});

async function checkActStart(card, minutesFromAxisStart) {
  const offset = await card.evaluate(el =>
    el.getBoundingClientRect().top -
    document.querySelector("#time-axis > div:nth-child(2)").getBoundingClientRect().top);
  assert.ok(Math.abs(offset - (minutesFromAxisStart * 2.4 + 2)) < 0.05,
    `開始位置 ${await card.getAttribute("title")}: ${offset}px`);
}

async function checkActSeparation(first, second) {
  const a = await first.boundingBox();
  const b = await second.boundingBox();
  assert.ok(a.x + a.width <= b.x || a.y + a.height <= b.y,
    `矩形が交差: ${await first.getAttribute("title")} / ${await second.getAttribute("title")}`);
}

test("全体表の短い出演枠は隣接・調整・再読込後も中央で対象を操作できる", async t => {
  const data = rangeEvent("short-acts", { start: "10:00", end: "23:59" });
  const acts = [
    ["one", "1分枠", "10:00", "10:01"],
    ["after-one", "1分枠の次", "10:01", "10:21"],
    ["two", "2分枠", "10:25", "10:27"],
    ["after-two", "2分枠の次", "10:27", "10:40"],
    ["solo", "単独の1分枠", "10:45", "10:46"],
    ["adjusted", "短縮する枠", "11:00", "11:20"],
    ["after-adjusted", "短縮する枠の次", "11:01", "11:21"],
    ["ordinary", "通常枠", "11:25", "11:45"],
    ["after-ordinary", "通常枠の次", "11:45", "12:05"],
    ["overlap", "重複枠", "12:10", "12:30"],
    ["after-overlap", "重複枠の次", "12:29", "12:49"],
    ["late", "終端の1分枠", "23:58", "23:59"],
    ["fifteen", "15分枠", "13:03", "13:18"],
    ["after-fifteen", "15分枠の次", "13:18", "13:33"],
  ];
  data.stages.push({ key: "sub-stage", name: "サブステージ", category: "live" });
  data.artists = acts.map(([key, name]) => ({ key, name }));
  data.schedule.day1["main-stage"] = acts.map(([artistKey, , start, end]) => ({ artistKey, start, end }));
  assert.deepEqual(EventValidation.validate(data), []);
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(10000);
  await page.goto(base + "?event=short-acts");
  await checkTimetable(page, data, 600, 1439);

  const actCard = (name, columns = "stage-columns") => page.locator(`#${columns} [title="${name}"]`);
  const adjustToggle = page.locator("#schedule-adjust-toggle");
  const actModal = page.locator("#act-adjustment-modal");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("gg_fes_acts_short-acts") ?? "{}"));
  const selections = {};
  const select = async ([key, name, start], kind) => {
    const at = await cardCenter(actCard(name));
    if (kind === "touch") await page.touchscreen.tap(...at);
    else await page.mouse.click(...at);
    const id = `day1:main-stage:${key}:${start}`;
    selections[id] = (selections[id] || 0) + 1;
    assert.deepEqual(await stored(), selections, `${name}の中央を${kind}で操作`);
  };
  for (const act of acts.slice(0, 4)) {
    await select(act, "mouse");
    await select(act, "touch");
  }
  const [, , , , solo, adjusted, afterAdjusted, ordinary, afterOrdinary, overlap, afterOverlap, late] = acts;
  for (const [index, minutes] of [[0, 0], [1, 1], [2, 25], [3, 27], [4, 45], [11, 838]]) {
    await checkActStart(actCard(acts[index][1]), minutes);
  }
  for (const [first, second] of [[acts[0], acts[1]], [acts[2], acts[3]], [overlap, afterOverlap]]) {
    await checkActSeparation(actCard(first[1]), actCard(second[1]));
    assert.ok((await actCard(first[1]).boundingBox()).x < (await actCard(second[1]).boundingBox()).x);
  }
  const fullWidth = (await actCard(solo[1]).boundingBox()).width;
  for (const [, name] of [ordinary, afterOrdinary, ...acts.slice(-2)]) {
    assert.equal((await actCard(name).boundingBox()).width, fullWidth);
  }
  await select(solo, "mouse");
  await select(ordinary, "mouse");
  assert.match(await actCard(ordinary[1]).innerText(), /11:25-11:45/);
  assert.equal(await actCard(ordinary[1]).locator(".fa-star").count(), 1);
  await select(late, "touch");

  const shortAdjusted = page.locator(`#stage-columns [title^="${adjusted[1]}"][title*="変更後"]`);
  const openAdjustment = async (card, name) => {
    await page.mouse.click(...await cardCenter(card));
    await actModal.waitFor();
    assert.equal(await actModal.locator("h2").innerText(), `1日 · メインステージ · ${name}`);
  };
  await adjustToggle.click();
  await openAdjustment(actCard(adjusted[1]), adjusted[1]);
  await page.locator("#act-adjustment-end").fill("11:01");
  await actModal.locator("[type=submit]").click();
  for (const reload of [false, true]) {
    if (reload) {
      await page.reload();
      await shortAdjusted.waitFor();
      assert.deepEqual(await stored(), selections);
      await adjustToggle.click();
    }
    await checkActStart(shortAdjusted, 60);
    await checkActSeparation(shortAdjusted, actCard(afterAdjusted[1]));
    for (const [card, name] of [[shortAdjusted, adjusted[1]], [actCard(afterAdjusted[1]), afterAdjusted[1]]]) {
      await openAdjustment(card, name);
      await actModal.getByRole("button", { name: "閉じる", exact: true }).click();
    }
  }
  await adjustToggle.click();
  await page.mouse.click(...await cardCenter(shortAdjusted));
  selections["day1:main-stage:adjusted:11:00"] = 1;
  assert.deepEqual(await stored(), selections);
  await select(afterAdjusted, "mouse");

  await page.locator("#schedule-mode-my").click();
  await page.locator("#my-style-grid-btn").click();
  const myShort = actCard(acts[0][1], "my-stage-columns");
  const myLong = actCard(ordinary[1], "my-stage-columns");
  assert.match(await myShort.innerText(), /1分枠/);
  assert.equal(await myShort.locator(".fa-star").count(), 2);
  assert.match(await myLong.innerText(), /11:25-11:45/);
  await myLong.click();
  selections["day1:main-stage:ordinary:11:25"] = 2;
  assert.deepEqual(await stored(), selections);
  await page.locator("#my-style-list-btn").click();
  const myList = page.locator("#my-schedule-list");
  await myList.getByText(acts[0][1], { exact: true }).waitFor();
  await myList.locator('[data-act-id="day1:main-stage:one:10:00"]').click();
  delete selections["day1:main-stage:one:10:00"];
  assert.deepEqual(await stored(), selections);
});

test("全体表の収録5分枠は名前と時刻と中止・変更を枠内に表示する", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.goto(base + "?event=tif-2016");
  const name = "クロスコラボ+寺嶋由芙";
  const card = page.locator(`#stage-columns [title^="${name}"]`);
  await card.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const checkContent = async (end, status) => {
    const { clip, contents } = await card.evaluate(el => {
      const cardRect = el.getBoundingClientRect();
      const clip = {
        top: cardRect.top + el.clientTop,
        left: cardRect.left + el.clientLeft,
        bottom: cardRect.bottom - el.clientTop,
        right: cardRect.right - el.clientLeft,
      };
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const contents = {};
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const range = new Range();
        range.selectNodeContents(node);
        contents[node.textContent] = [...range.getClientRects()].map(rect => rect.toJSON());
      }
      return { clip, contents };
    });
    for (const label of [name, "14:50", end, ...(status ? [status] : [])]) {
      const rects = contents[label];
      assert.ok(rects?.length, `${label}の文字領域がある`);
      for (const rect of rects) {
        assert.ok(rect.width > 0 && rect.height > 0 &&
          rect.top >= clip.top && rect.bottom <= clip.bottom &&
          rect.left >= clip.left && rect.right <= clip.right,
          `${label}の文字領域 ${JSON.stringify(rect)} が枠 ${JSON.stringify(clip)} に収まる`);
      }
    }
    assert.deepEqual(await card.locator(".slot-status").allTextContents(), status ? [status] : []);
  };
  await checkContent("14:55");
  await page.locator("#schedule-adjust-toggle").click();
  for (const status of ["中止", undefined]) {
    await page.mouse.click(...await cardCenter(card));
    await page.locator("#act-adjustment-cancel").click();
    await checkContent("14:55", status);
  }
  await page.mouse.click(...await cardCenter(card));
  await page.locator("#act-adjustment-end").fill("14:54");
  await page.locator("#act-adjustment-modal [type=submit]").click();
  await checkContent("14:54", "変更");
  await card.locator("..").getByRole("button", { name: "調整", exact: true }).click();
  for (const status of ["中止", "変更"]) {
    await page.locator("#stage-adjustment-cancel").click();
    await checkContent("14:54", status);
  }
  await page.reload();
  await card.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await checkContent("14:54", "変更");
});

async function checkOverlapCard(card, labels, starCount = 0, fullName = false) {
  const { bounds, nameBounds, nameLineHeight, name, timeAndStatus, stars } = await card.evaluate((el, { labels, fullName }) => {
    const rect = el.getBoundingClientRect();
    const nameElement = el.querySelector(".line-clamp-2");
    const nameNode = nameElement.firstChild;
    const range = new Range();
    range.setStart(nameNode, 0);
    range.setEnd(nameNode, fullName ? nameNode.length : Math.min(6, nameNode.length));
    const name = [...range.getClientRects()].map(rect => rect.toJSON());
    const timeAndStatus = labels.map(label => {
      const span = [...el.querySelectorAll("span")].find(span => span.textContent === label);
      range.selectNodeContents(span);
      return [...range.getClientRects()].map(rect => rect.toJSON());
    });
    return {
      bounds: {
        left: rect.left + el.clientLeft, right: rect.right - el.clientLeft,
        top: rect.top + el.clientTop, bottom: rect.bottom - el.clientTop,
      },
      nameBounds: nameElement.getBoundingClientRect().toJSON(),
      nameLineHeight: parseFloat(getComputedStyle(nameElement).lineHeight),
      name,
      timeAndStatus,
      stars: [...el.querySelectorAll(".fa-star")].map(star => star.getBoundingClientRect().toJSON()),
    };
  }, { labels, fullName });
  if (fullName) {
    const title = await card.getAttribute("title");
    assert.equal(name.length, 2, `${title} は2行に折り返す`);
    assert.ok(nameBounds.height >= 2 * nameLineHeight, `${title} の名前欄に2行分の高さがある`);
    for (const rect of name) {
      // フォントの文字矩形は行ボックスより上下に最大1px張り出す場合がある。
      assert.ok(rect.left >= nameBounds.left && rect.right <= nameBounds.right &&
        rect.top >= nameBounds.top - 1 && rect.bottom <= nameBounds.bottom + 1,
      `${title} の表示が名前欄外: ${JSON.stringify(rect)} / ${JSON.stringify(nameBounds)}`);
    }
  }
  assert.equal(stars.length, starCount);
  for (const rects of [name, ...timeAndStatus, ...stars.map(star => [star])]) {
    assert.ok(rects.length > 0);
    for (const rect of rects) {
      assert.ok(rect.width > 0 && rect.height > 0 && rect.left >= bounds.left && rect.right <= bounds.right &&
        rect.top >= bounds.top && rect.bottom <= bounds.bottom,
      `${await card.getAttribute("title")} の表示が枠外: ${JSON.stringify(rect)} / ${JSON.stringify(bounds)}`);
    }
  }
}

test("重複する20分前後の出演枠は日本語・英数字の名前を2行目の末尾まで表示する", async t => {
  const data = rangeEvent("overlap-name");
  const acts = [
    ["jp-19", "東京スペシャルゲスト公演第１部", "10:00", "10:19"],
    ["jp-20", "東京スペシャルゲスト公演第２部", "10:00", "10:20"],
    ["jp-21", "東京スペシャルゲスト公演第３部", "10:00", "10:21"],
    ["ascii-20", "ABCDEFGHIJKLMNOg1g", "10:30", "10:50"],
    ["ascii-22", "ABCDEFGHIJKLMNOg1p", "10:30", "10:52"],
    ["ascii-23", "ABCDEFGHIJKLMNOg1q", "10:30", "10:53"],
  ];
  data.artists = acts.map(([key, name]) => ({ key, name }));
  data.schedule.day1["main-stage"] = acts.map(([artistKey, , start, end]) => ({ artistKey, start, end }));
  assert.deepEqual(EventValidation.validate(data), []);
  const { page, base } = await rangePage(t, rangeCatalog(data));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "?event=overlap-name");
  await checkTimetable(page, data);
  await page.evaluate(() => document.fonts.ready);
  const card = name => page.locator(`#stage-columns [title^="${name}"]`);

  for (const [key, name, start, end] of acts) {
    const times = key === "jp-19" ? [start, end] : [`${start}-${end}`];
    await checkOverlapCard(card(name), times, 0, true);
  }

  for (const index of [1, 3]) {
    const target = card(acts[index][1]);
    for (let click = 0; click < 2; click++) await page.mouse.click(...await cardCenter(target));
    await checkOverlapCard(target, [`${acts[index][2]}-${acts[index][3]}`], 2, true);
  }
  await page.locator("#schedule-adjust-toggle").click();
  const target = card(acts[3][1]);
  const adjust = page.locator("#act-adjustment-modal");
  await page.mouse.click(...await cardCenter(target));
  await adjust.locator("#act-adjustment-start").fill("10:31");
  await adjust.locator("#act-adjustment-end").fill("10:51");
  await adjust.locator("[type=submit]").click();
  await checkOverlapCard(target, ["10:31-10:51", "変更"], 2, true);
  await page.mouse.click(...await cardCenter(target));
  await adjust.locator("#act-adjustment-cancel").click();
  await checkOverlapCard(target, ["10:31-10:51", "中止"], 2, true);

  await page.reload();
  await checkTimetable(page, data);
  await page.evaluate(() => document.fonts.ready);
  await checkOverlapCard(card(acts[1][1]), ["10:00-10:20"], 2, true);
  await checkOverlapCard(target, ["10:31-10:51", "中止"], 2, true);
});

async function checkGridWidths(page, my = false) {
  const ids = my
    ? ["my-timeline-grid", "my-stage-columns", "my-current-time-line", "my-grid-scroll-container"]
    : ["timeline-grid", "stage-columns", "current-time-line", "timeline-scroll-container"];
  if (my) {
    await page.waitForFunction(([grid, , line]) =>
      document.getElementById(grid).getBoundingClientRect().width ===
      document.getElementById(line).getBoundingClientRect().width, ids);
  }
  const { columns, body, grid, line, viewport } = await page.evaluate(ids => {
    const [grid, body, line, scroll] = ids.map(id => document.getElementById(id));
    const width = el => el.getBoundingClientRect().width;
    return {
      columns: [...body.children].map(col => width(col)),
      body: width(body), grid: width(grid), line: width(line), viewport: scroll.clientWidth,
    };
  }, ids);
  assert.ok(Math.abs(columns.reduce((sum, width) => sum + width, 0) - body) < 1);
  assert.equal(grid, body + 40);
  assert.equal(line, grid);
  assert.ok(grid >= viewport);
  return { columns, grid, viewport };
}

test("マイタイテ表の短い出演枠は中央タップと長押しが自枠だけに届く", async t => {
  const data = rangeEvent("my-short-acts", { start: "10:00", end: "23:59" });
  const acts = [
    ["shorten", "短縮枠", "10:00", "10:20"],
    ["neighbor", "隣の枠", "10:01", "10:21"],
    ["one", "連続1分枠", "10:30", "10:31"],
    ["two", "連続2分枠", "10:31", "10:33"],
    ["five", "連続5分枠", "10:33", "10:38"],
    ["solo", "単独1分枠", "10:50", "10:51"],
    ["normal", "通常枠", "11:10", "11:30"],
    ["next", "次の通常枠", "11:30", "11:50"],
    ["late", "日末1分枠", "23:58", "23:59"],
  ];
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.artists = acts.map(([key, name]) => ({ key, name }));
  data.schedule.day1["main-stage"] = acts.map(([artistKey, , start, end]) => ({ artistKey, start, end }));
  data.schedule.day2 = { "main-stage": [data.schedule.day1["main-stage"][0]] };
  assert.deepEqual(EventValidation.validate(data), []);
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block", hasTouch: true, isMobile: true, viewport: { width: 320, height: 660 },
  });
  page.setDefaultTimeout(10000);
  const press = selector => page.locator(selector).tap();
  const fullCard = index => page.locator(`#stage-columns [title^="${acts[index][1]}"]`);
  const card = index => page.locator(`#my-stage-columns [title^="${acts[index][1]}"]`);
  const keys = acts.map(([key, , start]) => `day1:main-stage:${key}:${start}`);
  const list = page.locator("#my-schedule-list");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("gg_fes_acts_my-short-acts") ?? "{}"));

  for (const level of [2, 1]) {
    await page.goto(base + "?event=my-short-acts");
    await fullCard(0).waitFor();
    const selected = Object.fromEntries(keys.map((key, i) => [key, i === 1 ? 2 : 1]));
    selected[keys[0]] = level;
    await page.evaluate(selections => {
      localStorage.setItem("gg_fes_acts_my-short-acts", JSON.stringify(selections));
      localStorage.removeItem("morimori_adjustments_my-short-acts");
    }, selected);
    await page.reload();
    await fullCard(0).waitFor();
    await press("#schedule-adjust-toggle");
    await page.touchscreen.tap(...await cardCenter(fullCard(0)));
    const adjustment = page.locator("#act-adjustment-modal");
    await adjustment.waitFor();
    await adjustment.locator("#act-adjustment-end").fill("10:01");
    await adjustment.locator("[type=submit]").tap();
    await press("#schedule-adjust-toggle");
    await press("#schedule-mode-my");
    assert.equal(await list.getByText("重複", { exact: true }).count(), 0);
    await press("#my-style-grid-btn");

    const centers = [];
    for (const index of [0, 1]) {
      const point = await cardCenter(card(index));
      centers.push(await card(index).evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), point));
    }
    const [left, right] = level === 2 ? [0, 1] : [1, 0];
    const leftRect = await card(left).boundingBox();
    const rightRect = await card(right).boundingBox();
    // 座標から操作し、描画順にかかわらず元の枠IDだけが変わることを検査する。
    await page.touchscreen.tap(...await cardCenter(card(0)));
    if (level === 2) delete selected[keys[0]];
    else selected[keys[0]] = 2;
    assert.deepEqual(await stored(), selected, `短縮枠が${level}段階のときの保存値`);
    assert.deepEqual(centers, [true, true]);
    assert.ok(leftRect.x + leftRect.width <= rightRect.x, "短縮枠と隣の枠が別列に収まる");
    await page.reload();
    await fullCard(1).waitFor();
    await press("#schedule-mode-my");
    assert.deepEqual(await list.locator("[data-act-id]").evaluateAll(buttons =>
      Object.fromEntries(buttons.map(button => [button.dataset.actId, button.querySelectorAll(".fa-star").length]))),
      selected);
    await press("#my-style-grid-btn");
    for (const [index, key] of keys.entries()) {
      assert.equal(await card(index).count(), Number(key in selected), acts[index][1]);
      assert.equal(await card(index).locator(".fa-star").count(), selected[key] ?? 0, acts[index][1]);
    }
    assert.deepEqual(await stored(), selected);
  }

  const actualStarts = [0, 1, 30, 31, 33, 50, 70, 90, 838];
  const scroll = page.locator("#my-grid-scroll-container");
  for (const [index, minutes] of actualStarts.entries()) {
    const offset = await card(index).evaluate(el =>
      el.getBoundingClientRect().top -
      document.querySelector("#my-time-axis > div:nth-child(2)").getBoundingClientRect().top);
    assert.ok(Math.abs(offset - (minutes * 2.4 + 2)) < 0.05, acts[index][1]);
  }
  for (const [first, second] of [[0, 1], [2, 3], [2, 4], [3, 4]]) {
    await checkActSeparation(card(first), card(second));
  }
  assert.equal((await card(6).boundingBox()).x, (await card(7).boundingBox()).x, "通常枠の隣接は同列");
  assert.equal((await card(5).boundingBox()).x, (await card(6).boundingBox()).x, "単独枠も同じ列を使える");
  assert.equal((await checkGridWidths(page, true)).columns.length, 3);
  const expected = await stored();
  for (const index of [2, 3, 4, 5]) {
    await page.touchscreen.tap(...await cardCenter(card(index)));
    expected[keys[index]] = 2;
    assert.deepEqual(await stored(), expected, acts[index][1]);
  }
  await cardCenter(card(8));
  await scroll.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: "instant" }));
  const late = await card(8).evaluate(el => {
    const rect = el.getBoundingClientRect();
    const scroll = document.querySelector("#my-grid-scroll-container");
    const visibleBottom = scroll.getBoundingClientRect().top + scroll.clientHeight;
    return { bottom: rect.bottom, visibleBottom, scrollTop: scroll.scrollTop };
  });
  assert.ok(late.scrollTop > 0 && late.bottom <= late.visibleBottom, JSON.stringify(late));
  await page.touchscreen.tap(...await cardCenter(card(8)));
  expected[keys[8]] = 2;
  assert.deepEqual(await stored(), expected);

  const session = await page.context().newCDPSession(page);
  for (const index of [0, 1]) {
    const [x, y] = await cardCenter(card(index));
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.locator("#artist-detail-modal").waitFor();
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    assert.equal(await page.locator("#modal-artist-name").textContent(), acts[index][1]);
    assert.deepEqual(await stored(), expected);
    await press("#artist-detail-modal button[aria-label=閉じる]");
    await page.locator("#artist-detail-modal").waitFor({ state: "hidden" });
  }
  await press("#day-day2-btn");
  await page.locator("#my-empty-state").waitFor();
  assert.equal(await scroll.isVisible(), false);
  await press("#my-style-list-btn");
  await page.locator("#my-empty-state").waitFor();
  assert.equal(await list.locator("[data-act-id]").count(), 0);
  assert.deepEqual(await stored(), expected);
});

test("マイタイテ表の短枠は狭い列で名前・時刻・状態・★を枠内に表示する", async t => {
  const data = rangeEvent("my-short-labels");
  const names = ["東京スペシャルゲスト公演第１部", "東京スペシャルゲスト公演第２部", "20分の出演枠"];
  data.stages[0].name = "TOKYO SPECIAL FESTIVAL GARDEN STAGE";
  data.artists = names.map((name, i) => ({ key: `artist-${i}`, name }));
  data.schedule.day1["main-stage"] = ["10:19", "10:19", "10:20"].map((end, i) => ({
    artistKey: `artist-${i}`, start: "10:00", end,
  }));
  assert.deepEqual(EventValidation.validate(data), []);
  const tif = json("data/tif2016-data.json");
  const base = await startServer(t, rangeCatalog(tif, data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", hasTouch: true, viewport: { width: 320, height: 660 } });
  page.setDefaultTimeout(10000);
  const press = selector => page.locator(selector).tap();
  const openGrid = async (key, selections, acts = {}) => {
    await page.goto(base + "?event=" + key);
    await page.locator("#stage-columns .cursor-pointer").first().waitFor();
    await page.evaluate(({ key, selections, acts }) => {
      localStorage.setItem("gg_fes_acts_" + key, JSON.stringify(selections));
      localStorage.setItem("morimori_adjustments_" + key, JSON.stringify({ acts, stages: {} }));
    }, { key, selections, acts });
    await page.reload();
    await page.locator("#stage-columns .cursor-pointer").first().waitFor();
    await press("#schedule-mode-my");
    await press("#my-style-grid-btn");
    await page.evaluate(() => document.fonts.ready);
  };
  const card = name => page.locator(`#my-stage-columns [title^="${name}"]`);
  const checkShort = async (name, times, stars, status) => {
    const target = card(name);
    await cardCenter(target);
    await checkOverlapCard(target, status ? [...times, status] : times, stars);
    const { text, clips } = await target.evaluate((el, name) => {
      const label = el.querySelector(".line-clamp-2");
      const node = label.firstChild;
      const start = node.textContent.indexOf(name);
      const range = new Range();
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const clips = [];
      for (let parent = label; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflow === "hidden") {
          const rect = parent.getBoundingClientRect();
          const left = rect.left + parent.clientLeft;
          const top = rect.top + parent.clientTop;
          clips.push({ left, top, right: left + parent.clientWidth, bottom: top + parent.clientHeight });
        }
        if (parent === el) break;
      }
      return { text: range.getBoundingClientRect().toJSON(), clips };
    }, name);
    for (const clip of clips) {
      assert.ok(text.width > 0 && text.height > 0 &&
        text.left >= clip.left && text.right <= clip.right &&
        text.top >= clip.top && text.bottom <= clip.bottom,
      `${name} の先頭文字がクリップ領域外: ${JSON.stringify(text)} / ${JSON.stringify(clip)}`);
    }
  };
  const tifKeys = [
    "day1:doll-factory:tif16-053:14:45",
    "day1:sky-stage:tif16-074:14:50",
    "day1:smile-garden:tif16-068:14:50",
  ];
  const tifNames = ["プティパ -petit pas!-", "クロスコラボ+寺嶋由芙", "桜エビ〜ず"];
  const tifStars = Object.fromEntries(tifKeys.map(key => [key, 2]));
  await openGrid(tif.event.key, tifStars);
  assert.deepEqual((await checkGridWidths(page, true)).columns, [125, 125, 125]);
  await checkShort(tifNames[0], ["14:45", "15:00"], 2);
  await checkShort(tifNames[1], ["14:50", "14:55"], 2);
  await checkShort(tifNames[2], ["14:50", "15:05"], 2);
  await openGrid(tif.event.key, tifStars, {
    "day1:doll-factory:tif16-053:14:45:15:0": { startOffset: 1, endOffset: 1 },
    "day1:smile-garden:tif16-068:14:50:15:5": { cancelled: true },
  });
  await checkShort(tifNames[0], ["14:46", "15:01"], 2, "【変更】");
  await checkShort(tifNames[2], ["14:50", "15:05"], 2, "【中止】");
  await press("#my-style-list-btn");
  assert.equal(await page.locator("#my-schedule-list").getByText("重複", { exact: true }).count(), 1);

  const ids = names.map((_, i) => `day1:main-stage:artist-${i}:10:00`);
  const selected = { [ids[0]]: 2, [ids[1]]: 1, [ids[2]]: 2 };
  await openGrid(data.event.key, selected, { "day1:main-stage:artist-0:10:0:10:19": { cancelled: true } });
  await checkShort(names[0], ["10:00", "10:19"], 2, "【中止】");
  await checkShort(names[1], ["10:00", "10:19"], 1);
  assert.equal(await card(names[2]).getByText("10:00-10:20", { exact: true }).count(), 1);
  assert.equal(await card(names[2]).locator(".fa-star").count(), 2);
  const scroll = page.locator("#my-grid-scroll-container");
  const axis = page.locator("#my-time-axis");
  await scroll.evaluate(el => el.scrollTo({ left: 0, behavior: "instant" }));
  const axisLeft = (await axis.boundingBox()).x;
  const right = await cardCenter(card(names[1]));
  assert.ok(await scroll.evaluate(el => el.scrollLeft > 0));
  assert.equal((await axis.boundingBox()).x, axisLeft);
  const initial = await checkGridWidths(page, true);
  assert.deepEqual(initial.columns, [125, 125, 125]);
  await page.touchscreen.tap(...right);
  selected[ids[1]] = 2;
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("gg_fes_acts_my-short-labels"))),
    selected);
  for (const width of [540, 320]) {
    await page.setViewportSize({ width, height: 660 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await checkGridWidths(page, true);
    assert.equal(layout.columns.length, 3);
    assert.equal(layout.grid, Math.max(initial.grid, layout.viewport));
    assert.equal((await axis.boundingBox()).x, axisLeft);
    const offset = await card(names[0]).evaluate(el => el.getBoundingClientRect().top -
      document.querySelector("#my-time-axis > div:nth-child(2)").getBoundingClientRect().top);
    assert.equal(offset, 2);
  }
});

test("マイタイテ表は20分前後の出演名を2行目の末尾まで表示する", async t => {
  const ggf = json("data/festival-data.json");
  const data = rangeEvent("my-two-line-names");
  data.stages[0].name = "TOKYO SPECIAL FESTIVAL GARDEN STAGE";
  const slots = [
    ["twenty", "東京スペシャルゲスト公演第１部", "10:00", "10:20", 20, 2, "【中止】"],
    ["twenty-one", "東京スペシャルゲスト公演第２部", "10:01", "10:22", 21, 1, "【変更】"],
    ["twenty-two", "東京スペシャルゲスト公演第３部", "10:00", "10:22", 22, 2],
    ["nineteen", "東京スペシャルゲスト公演第４部前編", "10:30", "10:49", 19, 2],
    ["twenty-three", "東京スペシャルゲスト公演第５部", "10:30", "10:53", 23, 2],
    ["long", "東京スペシャルゲスト公演に出演するグループの長い名前をここまで読める", "10:30", "10:50", 20, 2],
  ];
  data.artists = slots.map(([key, name]) => ({ key, name }));
  data.schedule.day1["main-stage"] = slots.map(([artistKey, , start, end]) => ({ artistKey, start, end }));
  assert.deepEqual(EventValidation.validate(data), []);
  const base = await startServer(t, rangeCatalog(ggf, data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", hasTouch: true, viewport: { width: 320, height: 660 } });
  page.setDefaultTimeout(10000);
  const press = selector => page.locator(selector).tap();
  const card = name => page.locator(`#my-stage-columns [title^="${name}"]`);
  const readSelections = () => page.evaluate(key =>
    JSON.parse(localStorage.getItem("gg_fes_acts_" + key)), data.event.key);
  const listSelections = () => page.locator("#my-schedule-list [data-act-id]").evaluateAll(buttons =>
    Object.fromEntries(buttons.map(button => [button.dataset.actId, button.querySelectorAll(".fa-star").length])));
  const seed = async (key, selections, adjustments = {}) => {
    await page.goto(base + "?event=" + key);
    await page.locator("#stage-columns .cursor-pointer").first().waitFor();
    await page.evaluate(({ key, selections, adjustments }) => {
      localStorage.setItem("gg_fes_acts_" + key, JSON.stringify(selections));
      localStorage.setItem("morimori_adjustments_" + key, JSON.stringify({ acts: adjustments, stages: {} }));
    }, { key, selections, adjustments });
    await page.reload();
    await page.locator("#stage-columns .cursor-pointer").first().waitFor();
  };
  const openGrid = async () => {
    await press("#schedule-mode-my");
    await press("#my-style-grid-btn");
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual((await checkGridWidths(page, true)).columns, [125, 125, 125]);
  };
  const measure = (name, times, status) => card(name).evaluate((el, { name, times, status }) => {
    const label = el.querySelector(".line-clamp-2");
    const rect = node => node.getBoundingClientRect().toJSON();
    const clip = node => {
      const { left, top } = rect(node);
      return {
        left: left + node.clientLeft, right: left + node.clientLeft + node.clientWidth,
        top: top + node.clientTop, bottom: top + node.clientTop + node.clientHeight,
      };
    };
    const textRange = (parent, text) => {
      const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const offset = node.textContent.indexOf(text);
        if (offset < 0) continue;
        const range = new Range();
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        return range;
      }
      throw new Error(`文字が存在しない: ${text}`);
    };
    const nameRange = textRange(label, name);
    const nameRows = [...nameRange.getClientRects()].map(row => row.toJSON());
    nameRange.setStart(nameRange.endContainer, nameRange.endOffset - 1);
    const header = el.firstElementChild;
    return {
      bounds: rect(el),
      offset: rect(el).top - rect(document.querySelector("#my-time-axis > div:nth-child(2)")).top,
      cardClip: clip(el),
      nameClip: clip(label),
      nameOverflow: getComputedStyle(label).overflow,
      lineClamp: getComputedStyle(label).webkitLineClamp,
      nameRows,
      tail: rect(nameRange),
      timeRects: times.flatMap(time => [...textRange(header, time).getClientRects()].map(box => box.toJSON())),
      stage: rect(header.children[1]),
      statusRects: status ? [...textRange(el, status).getClientRects()].map(box => box.toJSON()) : [],
      stars: [...el.querySelectorAll(".fa-star")].map(rect),
    };
  }, { name, times, status });
  const inside = (box, clip) => box.width > 0 && box.height > 0 &&
    box.left >= clip.left && box.right <= clip.right && box.top >= clip.top && box.bottom <= clip.bottom;
  // 文字矩形は行高や字間からサブピクセル分だけはみ出すことがある。
  const separate = (a, b) =>
    a.right <= b.left + 0.5 || b.right <= a.left + 0.5 ||
    a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
  const checkLabels = (name, layout, stars, clipped = false) => {
    assert.equal(layout.nameOverflow, "hidden");
    assert.equal(layout.lineClamp, "2");
    if (clipped) {
      assert.ok(layout.nameRows.length > 2, name);
      assert.ok(!inside(layout.tail, layout.nameClip), name);
    } else {
      assert.equal(layout.nameRows.length, 2, name);
      assert.ok(inside(layout.tail, layout.nameClip) && inside(layout.tail, layout.cardClip),
        `${name} の末尾が枠外: ${JSON.stringify(layout.tail)} / ${JSON.stringify(layout.nameClip)}`);
    }
    const { timeRects, stars: starRects, statusRects, stage, nameRows } = layout;
    assert.equal(starRects.length, stars, name);
    for (const box of [...timeRects, ...starRects, ...statusRects, stage]) {
      assert.ok(inside(box, layout.cardClip), `${name} の時刻・ステージ・状態・★が枠外`);
    }
    const groups = [timeRects, [stage], statusRects, starRects, nameRows.slice(0, 2)];
    for (const [i, group] of groups.entries()) {
      for (const box of group) {
        const overlap = groups.slice(i + 1).flat().find(other => !separate(box, other));
        assert.equal(overlap, undefined,
          `${name} の時刻・ステージ・状態・★・名前が重なる: ${JSON.stringify({ box, overlap })}`);
      }
    }
  };

  await seed(ggf.event.key, {
    "day2:forest:nankini:12:50": 2,
    "day2:leaf:hananami:12:50": 2,
    "day2:adventure:utage:12:50": 2,
  });
  await press("#day-day2-btn");
  await openGrid();
  const recordedName = "はななみ（ex.ベンジャス！）";
  checkLabels(recordedName, await measure(recordedName, ["12:50-13:10"]), 2);

  const ids = slots.map(([key, , start]) => `day1:main-stage:${key}:${start}`);
  const selected = Object.fromEntries(slots.map((slot, i) => [ids[i], slot[5]]));
  await seed(data.event.key, selected, {
    "day1:main-stage:twenty:10:0:10:20": { cancelled: true },
    "day1:main-stage:twenty-one:10:1:10:22": { startOffset: -1, endOffset: -1 },
  });
  await openGrid();
  for (const [key, name, start, end, duration, stars, status] of slots) {
    const times = key === "twenty-one" ? ["10:00-10:21"] :
      duration === 19 ? [start, end] : [`${start}-${end}`];
    const layout = await measure(name, times, status);
    checkLabels(name, layout, stars, key === "long");
    assert.ok(Math.abs(layout.bounds.height - (duration * 2.4 - 4)) < 0.05, name);
    assert.equal(layout.bounds.width, 116, name);
    assert.equal(layout.offset, start === "10:30" ? 74 : 2, name);
  }

  const scroll = page.locator("#my-grid-scroll-container");
  assert.equal(await scroll.evaluate(el => el.scrollLeft), 0);
  const target = card(slots[1][1]);
  const point = await cardCenter(target);
  assert.ok(await scroll.evaluate(el => el.scrollLeft > 0));
  assert.ok(await target.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), point));
  await page.touchscreen.tap(...point);
  selected[ids[1]] = 2;
  assert.deepEqual(await readSelections(), selected);
  await press("#my-style-list-btn");
  assert.deepEqual(await listSelections(), selected);
  await page.reload();
  await page.locator("#stage-columns .cursor-pointer").first().waitFor();
  await openGrid();
  checkLabels(slots[1][1], await measure(slots[1][1], ["10:00-10:21"], "【変更】"), 2);
  await press("#my-style-list-btn");
  assert.deepEqual(await listSelections(), selected);
  assert.deepEqual(await readSelections(), selected);
});

async function checkClockScroll(t, page, { lineTop, move, my = false, edge, horizontal = false }) {
  const [scrollId, lineId] = my
    ? ["my-grid-scroll-container", "my-current-time-line"]
    : ["timeline-scroll-container", "current-time-line"];
  const scroll = page.locator("#" + scrollId);
  await scroll.evaluate((el, lineId) => {
    window.clockScrollRequest = null;
    const original = el.scrollTo;
    el.scrollTo = function (options) {
      const max = this.scrollHeight - this.clientHeight;
      const browserTarget = Math.round(Math.min(max, Math.max(0, options.top)));
      window.clockScrollRequest = {
        requested: options.top,
        behavior: options.behavior,
        animatedLineTop: document.getElementById(lineId).offsetTop,
        height: this.clientHeight,
        max,
        left: this.scrollLeft,
        settled: this.scrollTop === browserTarget,
      };
      if (!window.clockScrollRequest.settled) {
        this.addEventListener("scrollend", () => { window.clockScrollRequest.settled = true; }, { once: true });
      }
      delete this.scrollTo;
      original.call(this, options);
    };
  }, lineId);
  await move();
  const { requested, behavior, animatedLineTop, height, max, left } =
    await (await page.waitForFunction(() => window.clockScrollRequest)).jsonValue();
  const expected = Math.min(max, Math.max(0, lineTop - height / 2));
  const browserTarget = Math.min(max, Math.max(0, requested));
  // Blink can round both the rendered line and the settled scroll position to whole CSS pixels.
  await page.waitForFunction(({ scrollId, lineId, lineTop, browserTarget }) =>
    window.clockScrollRequest.settled &&
    Math.abs(document.getElementById(lineId).offsetTop - lineTop) <= 1 &&
    Math.abs(document.getElementById(scrollId).scrollTop - browserTarget) <= 1,
  { scrollId, lineId, lineTop, browserTarget });
  const { top, left: actualLeft } = await scroll.evaluate(el => ({ top: el.scrollTop, left: el.scrollLeft }));
  t.diagnostic(`線の途中 ${animatedLineTop} / 確定 ${lineTop}、表示高 ${height}、縦目標 ${expected} / 要求 ${requested} / 移動後 ${top}px`);
  assert.ok(height > 0 && max > 0, "表示中でスクロール可能な表");
  if (edge === "start") assert.equal(expected, 0);
  if (edge === "end") assert.equal(expected, max);
  if (horizontal) assert.ok(left > 0, "横に移動した状態から同期");
  assert.equal(actualLeft, left);
  assert.equal(behavior, "smooth");
  assert.ok(Math.abs(requested - expected) < 0.01, `要求座標 ${requested}px、期待値 ${expected}px`);
  assert.ok(Math.abs(top - expected) <= 1, `移動後 ${top}px、期待値 ${expected}px`);
}

test("エリア名は文字参照を平文で区別し、選択した列と丸印が一致する", async t => {
  const data = rangeEvent("literal-area-names", null);
  data.stages[0].name = "A &amp; B STAGE";
  data.stages.push(
    { key: "plain-amp", name: "A & B STAGE", category: "live" },
    { key: "benefits", name: "特典会 C &amp; D", category: "tokuten" },
    { key: "fair", name: "縁日 E & F", category: "ennichi" },
  );
  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator("#imported-events a").click();
  await checkTimetable(page, data);

  const toggle = page.locator("#filter-toggle");
  const panel = page.locator("#filter-content");
  const live = panel.locator("#live-stage-filters button");
  const columns = page.locator("#stage-columns .stage-header-sticky");
  const areas = [
    { buttons: live, index: 0, label: "A &amp; B", color: "bg-orange-500", heading: "🎤 A &amp; B" },
    { buttons: live, index: 1, label: "A & B", color: "bg-emerald-500", heading: "🎤 A & B" },
    { buttons: panel.locator("#tokuten-stage-filters button"), index: 0, label: "C &amp; D", color: "bg-rose-500", heading: "🤝 特典会 C &amp; D" },
    { buttons: panel.locator("#ennichi-stage-filters button"), index: 0, label: "E & F", color: "bg-amber-500", heading: "🏮 縁日 E & F" },
  ];
  const checkAreas = async (...selected) => {
    for (const [id, { buttons, index, label, color }] of areas.entries()) {
      const button = buttons.nth(index);
      const visible = selected.includes(id);
      assert.equal(await button.textContent(), label);
      assert.equal(await button.evaluate((el, accent) => el.classList.contains(accent), color), visible);
      assert.equal(await button.locator("span").getAttribute("class"),
        `w-1 h-1 rounded-full ${visible ? "bg-white" : color}`);
    }
    assert.deepEqual(await columns.allTextContents(), [...selected.map(id => areas[id].heading), "✍ 手入力+追加"]);
  };

  await toggle.click();
  await checkAreas(0, 1);
  await live.first().click();
  await checkAreas(1);
  await live.first().click();
  await live.last().click();
  await checkAreas(0);
  await live.last().click();
  const category = (name, enabled) => panel.locator(`[data-category="${name}"][data-enable="${enabled}"]`);
  await category("tokuten", true).click();
  await category("ennichi", true).click();
  await category("live", false).click();
  await checkAreas(2, 3);
  await toggle.click();
  await toggle.click();
  await checkAreas(2, 3);
  await category("live", true).click();
  await checkAreas(0, 1, 2, 3);
});

test("マイタイテのリストと両表は名称中の文字参照を原文どおり表示する", async t => {
  const data = rangeEvent("literal-names", null);
  const note = "LOVE&notte";
  const stageName = "MUSIC&copycat";
  data.stages[0].name = stageName + " STAGE";
  const slots = [
    { key: "entity-prefix", name: "LOVE&notte", start: "10:00", end: "10:25", shownStart: "10:01", status: "変更" },
    { key: "real-symbol", name: "LOVE¬te", start: "11:00", end: "11:15", shownStart: "11:00", status: "中止", short: true },
    { key: "plain-amp", name: "A&B", start: "12:00", end: "12:25", shownStart: "12:00", status: "" },
    { key: "literal-entity", name: "&amp;", start: "13:00", end: "13:15", shownStart: "13:00", status: "", short: true },
  ];
  data.artists = slots.map(({ key, name }) => ({ key, name, note }));
  data.schedule.day1["main-stage"] = slots.map(({ key, start, end }) => ({ artistKey: key, start, end }));
  assert.deepEqual(EventValidation.validate(data), []);

  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
  await checkTimetable(page, data);

  const readStorage = key => page.evaluate(key => localStorage.getItem(key), key);
  const checkJson = async () => assert.equal(await readStorage("morimori.custom-event.literal-names"), JSON.stringify(data));
  await checkJson();
  const card = (columns, name) => page.locator(`#${columns} [title^="${name}（"]`);
  const slotId = ({ key, start }) => `day1:main-stage:${key}:${start}`;
  const selections = {};
  const checkSelections = async () =>
    assert.deepEqual(JSON.parse(await readStorage("gg_fes_acts_literal-names")), selections);
  const changeSelection = async (target, slot, level) => {
    await target.click();
    await page.waitForFunction(([id, level]) =>
      JSON.parse(localStorage.getItem("gg_fes_acts_literal-names"))?.[id] === level, [slotId(slot), level]);
    selections[slotId(slot)] = level;
    await checkSelections();
  };
  for (const slot of slots) await changeSelection(card("stage-columns", slot.name), slot, 1);

  await page.evaluate(() => {
    localStorage.setItem("morimori_adjustments_literal-names", JSON.stringify({
      acts: {
        "day1:main-stage:entity-prefix:10:0:10:25": { startOffset: 1 },
        "day1:main-stage:real-symbol:11:0:11:15": { cancelled: true },
      },
      stages: {},
    }));
  });
  await page.reload();
  await checkTimetable(page, data);

  const click = selector => page.locator(selector).click();
  const checkStage = async (label, expected, uppercase) => {
    assert.equal(await label.textContent(), expected);
    if (uppercase) assert.equal(await label.evaluate(el => getComputedStyle(el).textTransform), "uppercase");
  };
  const checkTitle = async (entry, { name, shownStart, end, status }) => {
    const titleStatus = status === "変更" ? `\n変更後: ${shownStart}-${end}` : status === "中止" ? "\n中止" : "";
    assert.equal(await entry.getAttribute("title"), `${name}（${note}）${titleStatus}`);
  };
  const checkAll = async adjusting => {
    const header = page.locator("#stage-columns .stage-header-sticky").first();
    await checkStage(header.locator(":scope > div"), "🎤 " + stageName, false);
    assert.equal(await header.getByRole("button", { name: "調整" }).count(), Number(adjusting));
    for (const slot of slots) {
      const { name, shownStart, end, status, short } = slot;
      const entry = card("stage-columns", name);
      assert.equal(await entry.locator(".short-act-name").count(), Number(Boolean(short)));
      assert.equal(await entry.locator(".line-clamp-2").textContent(), name);
      assert.deepEqual(await entry.locator(".slot-status").allTextContents(), status ? [status] : []);
      assert.match(await entry.textContent(), new RegExp(`${shownStart}-?\\s*${end}`));
      await checkTitle(entry, slot);
    }
  };
  await checkAll(false);
  await click("#schedule-adjust-toggle");
  await checkAll(true);
  await click("#schedule-adjust-toggle");

  const checkMyViews = async () => {
    await click("#schedule-mode-my");
    await click("#my-style-list-btn");
    const list = page.locator("#my-schedule-list");
    assert.deepEqual(await list.locator("h4").allTextContents(), slots.map(({ name }) => name));
    for (const slot of slots) {
      const { shownStart, end, status } = slot;
      const button = list.locator(`[data-act-id="${slotId(slot)}"]`);
      const row = button.locator("..");
      await checkStage(row.locator(".uppercase"), "🎤 " + stageName, true);
      assert.equal(await row.locator("h4 + div").textContent(), note);
      assert.deepEqual(await row.locator(".font-outfit, .text-slate-400").allTextContents(), [shownStart, "〜 " + end]);
      if (status) assert.equal(await row.getByText(status, { exact: true }).count(), 1);
      assert.equal(await button.locator(".fa-star").count(), selections[slotId(slot)]);
    }
    await click("#my-style-grid-btn");
    for (const slot of slots) {
      const { name, shownStart, end, status, short } = slot;
      const entry = card("my-stage-columns", name);
      await checkStage(entry.locator(".uppercase"), "🎤" + stageName, true);
      assert.equal(await entry.locator(".short-act-name").count(), Number(Boolean(short)));
      const expectedName = status && !short ? `【${status}】${name}` : name;
      assert.equal(await entry.locator(".line-clamp-2").textContent(), expectedName);
      assert.equal(await entry.locator(".font-outfit").textContent(), `${shownStart}-${end}`);
      if (status) assert.match(await entry.textContent(), new RegExp(`【${status}】`));
      await checkTitle(entry, slot);
    }
  };
  await checkMyViews();
  await click("#my-style-list-btn");
  await changeSelection(page.locator(`#my-schedule-list [data-act-id="${slotId(slots[0])}"]`), slots[0], 2);
  await page.reload();
  await checkTimetable(page, data);
  await checkMyViews();
  await checkSelections();
  await checkJson();
});

test("出演者一覧と詳細は名称中の文字参照を原文どおり表示する", async t => {
  const data = rangeEvent("literal-artist-names", null);
  const stageName = "MUSIC&copycat";
  const yomi = "！ｶﾅ&copycat";
  const note = "NOTE&amp;";
  data.stages[0].name = stageName + " STAGE";
  data.artists = [
    { key: "entity-prefix", name: "LOVE&notte", yomi, note },
    { key: "real-symbol", name: "LOVE¬te" },
    { key: "plain-amp", name: "A&B" },
    { key: "literal-entity", name: "&amp;" },
  ];
  data.schedule.day1["main-stage"] = data.artists.map(({ key }, index) => ({
    artistKey: key, start: `${10 + index}:00`, end: `${10 + index}:15`,
  }));
  assert.deepEqual(EventValidation.validate(data), []);

  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
  await checkTimetable(page, data);

  const directory = page.locator("#artist-directory");
  const search = page.locator("#artist-search");
  const names = directory.locator("span.truncate");
  const badges = directory.locator("[data-act-id]");
  const id = "day1:main-stage:entity-prefix:10:00";
  const badge = directory.locator(`[data-act-id="${id}"]`);
  const firstSection = directory.locator(":scope > div").first();
  const detail = page.locator("#modal-schedule-list > div");
  const readStorage = key => page.evaluate(key => localStorage.getItem(key), key);
  const checkSelections = async level => {
    await page.waitForFunction(([id, level]) =>
      JSON.parse(localStorage.getItem("gg_fes_acts_literal-artist-names"))?.[id] === level, [id, level]);
    assert.deepEqual(JSON.parse(await readStorage("gg_fes_acts_literal-artist-names")), { [id]: level });
  };
  const checkFirstArtist = async () => {
    assert.equal(await firstSection.locator(":scope > div:first-child > span:first-child").textContent(), "か行");
    assert.equal(await firstSection.locator(".leading-none").first().textContent(), yomi);
    assert.equal(await firstSection.getByText(`備考: ${note}`, { exact: true }).textContent(), `備考: ${note}`);
    assert.equal(await badge.locator(":scope > span").filter({ hasText: stageName }).textContent(), `🎤${stageName}`);
  };

  await page.locator("#tab-list").click();
  assert.deepEqual((await names.allTextContents()).sort(), data.artists.map(({ name }) => name).sort());
  await checkFirstArtist();
  assert.deepEqual(await badges.locator(":scope > span").filter({ hasText: stageName }).allTextContents(),
    Array(4).fill(`🎤${stageName}`));

  await search.fill("love¬te");
  assert.deepEqual(await names.allTextContents(), ["LOVE¬te"]);
  assert.deepEqual(await badges.evaluateAll(items => items.map(item => item.dataset.actId)),
    ["day1:main-stage:real-symbol:11:00"]);
  await search.fill("  LoVe&Notte  ");
  assert.deepEqual(await names.allTextContents(), ["LOVE&notte"]);
  assert.deepEqual(await badges.evaluateAll(items => items.map(item => item.dataset.actId)), [id]);
  await checkFirstArtist();

  await badge.click();
  await checkSelections(1);
  await badge.locator(".fa-star").waitFor();
  await checkFirstArtist();
  await names.click();
  const checkDetail = async level => {
    assert.equal(await page.locator("#modal-artist-name").textContent(), `LOVE&notte（${note}）`);
    assert.equal(await detail.locator(".uppercase").textContent(), `🎤 ${stageName}`);
    assert.equal(await detail.locator(".fa-star").count(), level);
  };
  await checkDetail(1);
  await detail.click();
  await checkSelections(2);
  await detail.locator(".fa-star").nth(1).waitFor();
  await checkDetail(2);

  await page.reload();
  await checkTimetable(page, data);
  await page.locator("#tab-list").click();
  await checkFirstArtist();
  assert.equal(await badge.locator(".fa-star").count(), 2);
  await checkSelections(2);
  assert.equal(await readStorage("morimori.custom-event.literal-artist-names"), JSON.stringify(data));
});

test("出演者の通常出番は長いステージ名でも時刻と★が収まり、タップで対象だけ選べる", async t => {
  const data = rangeEvent("artist-long-stage", null);
  const longName = "W".repeat(48);
  data.stages[0].name = longName + " STAGE";
  data.stages.push({ key: "short-stage", name: "Radio STAGE", category: "live" });
  data.artists[0].note = "";
  data.artists.push({ key: "artist-b", name: "短い出番" });
  data.schedule.day1["short-stage"] = [{ artistKey: "artist-b", start: "11:00", end: "11:25" }];

  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 667 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
  });
  page.setDefaultTimeout(10000);
  await page.goto(base + "events.html");
  await importEvent(page, data);
  await page.locator('#imported-events a[href*="event=artist-long-stage&"]').tap();
  const directory = page.locator("#artist-directory");
  const listTab = page.locator("#tab-list");
  const id = "day1:main-stage:artist-a:10:00";
  const badge = directory.locator(`[data-act-id="${id}"]`);
  const badgeName = badge.getByText(longName, { exact: false });
  const badgeTime = badge.getByText("10:00〜10:25", { exact: true });
  const artist = directory.getByText(data.artists[0].name, { exact: true });
  const detail = page.locator("#artist-detail-modal");
  const body = detail.locator("[data-dialog-body]");
  const schedule = detail.locator("#modal-schedule-list");
  const row = schedule.locator(":scope > div");
  const star = row.getByRole("button");
  const close = detail.getByRole("button", { name: "閉じる", exact: true }).first();
  const storageKey = `gg_fes_acts_${data.event.key}`;
  const checkSaved = async level => {
    await page.waitForFunction(([key, id, level]) => JSON.parse(localStorage.getItem(key))?.[id] === level,
      [storageKey, id, level]);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey), { [id]: level });
  };
  const checkLayout = async (container, name, left, right) => {
    assert.equal(await container.evaluate(el => el.scrollWidth <= el.clientWidth), true,
      `${await container.getAttribute("id")} の横幅に収まる`);
    const [bounds, leftBox, rightBox] = await Promise.all([container, left, right].map(el => el.boundingBox()));
    for (const box of [leftBox, rightBox]) {
      assert.ok(box.width > 0 && box.x >= bounds.x - 0.5 && box.x + box.width <= bounds.x + bounds.width + 0.5);
    }
    const lines = await name.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Array.from(range.getClientRects(), ({ left, right, top }) => ({ left, right, top }));
    });
    assert.ok(lines.length > 0 && lines.every(line =>
      line.left >= leftBox.x + leftBox.width - 0.5 && line.right <= rightBox.x + 0.5),
    "ステージ名が隣の時刻・★に重ならない");
    assert.ok(new Set(lines.map(({ top }) => top)).size > 1);
  };
  const checkBadge = level => checkLayout(directory, badgeName,
    level ? badge.locator(".fa-star").last() : badge.locator(":scope > span").first(), badgeTime);
  const openDetail = async name => {
    await name.tap();
    await body.and(detail.locator(".scale-100")).waitFor();
    await body.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  };
  const closeDetail = async () => {
    await close.tap();
    await detail.waitFor({ state: "hidden" });
  };
  const checkDetail = async () => {
    const start = row.getByText("10:00", { exact: true });
    const end = row.getByText("〜 10:25", { exact: true });
    await checkLayout(schedule, row.getByText(longName, { exact: false }), start.locator(".."), star);
    await end.waitFor();
    const [bounds, closeBox] = await Promise.all([body, close].map(el => el.boundingBox()));
    assert.ok(closeBox.x >= bounds.x && closeBox.x + closeBox.width <= bounds.x + bounds.width);
  };

  await checkTimetable(page, data);
  await listTab.tap();
  await openDetail(artist);
  await checkDetail();
  await closeDetail();
  assert.equal(await badgeName.textContent(), `🎤${longName}`);
  await checkBadge(0);
  await badgeName.tap();
  await checkSaved(1);
  await checkBadge(1);
  await openDetail(artist);
  await checkDetail();
  await page.touchscreen.tap(...await cardCenter(star));
  await checkSaved(2);
  assert.equal(await star.locator(".fa-star").count(), 2);
  await checkDetail();
  await closeDetail();

  await page.reload();
  await checkTimetable(page, data);
  await listTab.tap();
  await checkSaved(2);
  assert.equal(await badge.locator(".fa-star").count(), 2);
  await checkBadge(2);
  await openDetail(artist);
  assert.equal(await star.locator(".fa-star").count(), 2);
  await closeDetail();
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 667 });
    const short = directory.locator('[data-act-id="day1:short-stage:artist-b:11:00"]');
    assert.equal(await short.textContent(), "🎤Radio11:00〜11:25");
    await openDetail(directory.getByText("短い出番", { exact: true }));
    assert.equal(await row.locator(".uppercase").innerText(), "🎤 RADIO");
    await closeDetail();
  }
});

test("出演者一覧の長い備考とヨミは個別に折り返して出番欄に重ならない", async t => {
  const data = rangeEvent("artist-long-metadata", null);
  const note = "W".repeat(48);
  const yomi = "M".repeat(64);
  Object.assign(data.artists[0], { name: "備考を確認", note, yomi: "" });
  data.artists.push({ key: "artist-b", name: "ヨミを確認", yomi });
  data.schedule.day1["main-stage"].push({ artistKey: "artist-b", start: "11:00", end: "11:25" });

  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator('#imported-events a[href*="event=artist-long-metadata&"]').click();
  await checkTimetable(page, data);
  await page.setViewportSize({ width: 320, height: 667 });
  await page.locator("#tab-list").click();
  const directory = page.locator("#artist-directory");
  for (const label of [`備考: ${note}`, yomi]) {
    await t.test(label.startsWith("備考") ? "備考" : "ヨミ", async () => {
      const text = directory.getByText(label, { exact: true });
      const checks = await text.evaluate(el => {
        const column = el.parentElement.getBoundingClientRect();
        const count = el.parentElement.nextElementSibling.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects());
        return {
          wraps: lines.length > 1,
          fits: lines.every(line => line.left >= column.left - 0.5 && line.right <= column.right + 0.5),
          separate: lines.every(line => line.right <= count.left || line.top >= count.bottom || line.bottom <= count.top),
        };
      });
      assert.deepEqual(checks, { wraps: true, fits: true, separate: true });
    });
  }
  assert.equal(await directory.evaluate(el => el.scrollWidth <= el.clientWidth), true);
});

test("出演者の出番は表示が重なる枠だけ曜日とステージ正式名を出す", async t => {
  const data = rangeEvent("artist-slot-labels", null);
  data.event.days = [["third", "木"], ["first", "土"], ["second", "月"]].map(([key, weekday]) =>
    ({ key, date: { day: 1, weekday } }));
  data.stages = [["music", "MUSIC"], ["music-stage", "MUSIC STAGE"], ["radio", "radio"],
    ["radio-stage", "RADIO STAGE"]].map(([key, name]) => ({ key, name, category: "live" }));
  const slot = (start, end) => ({ artistKey: "artist-a", start, end });
  data.schedule = {
    first: { "music-stage": [slot("10:00", "10:25"), slot("12:00", "12:25")],
      music: [slot("10:00", "10:25")], radio: [slot("11:00", "11:25")] },
    second: { music: [slot("10:00", "10:25")], "radio-stage": [slot("11:00", "11:25")] },
    third: { music: [slot("10:00", "10:25")] },
  };
  assert.deepEqual(EventValidation.validate(data), []);

  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
  await checkTimetable(page, data);
  const directory = page.locator("#artist-directory");
  const badges = directory.locator("[data-act-id]");
  const artist = directory.getByText(data.artists[0].name, { exact: true });
  const modal = page.locator("#artist-detail-modal");
  const rows = modal.locator("#modal-schedule-list > div");
  const close = modal.getByRole("button", { name: "閉じる", exact: true }).first();
  const storedKey = `gg_fes_acts_${data.event.key}`;
  const expected = {};
  const checkSaved = async (id, level) => {
    expected[id] = level;
    await page.waitForFunction(([key, id, level]) => JSON.parse(localStorage.getItem(key))?.[id] === level,
      [storedKey, id, level]);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storedKey), expected);
  };

  await page.locator("#tab-list").click();
  assert.deepEqual(await badges.allTextContents(), ["🎤MUSIC10:00〜10:25"]);
  await page.locator("#day-first-btn").click();
  const labels = await badges.allTextContents();
  assert.match(labels[0], /1日\(土\).*MUSIC STAGE.*10:00〜10:25/s);
  assert.match(labels[1], /1日\(土\).*MUSIC(?! STAGE).*10:00〜10:25/s);
  assert.deepEqual(labels.slice(2), ["🎤radio11:00〜11:25", "🎤MUSIC12:00〜12:25"]);
  await badges.filter({ hasText: "MUSIC STAGE" }).click();
  await checkSaved("first:music-stage:artist-a:10:00", 1);
  assert.deepEqual(await badges.allTextContents(), labels);
  await artist.click();
  const detail = await rows.allInnerTexts();
  assert.deepEqual(detail.map(text => text.match(/\[.*?\]/)[0]),
    ["[1日(木)]", "[1日(土)]", "[1日(土)]", "[1日(土)]", "[1日]", "[1日(月)]", "[1日(月)]"]);
  assert.match(detail[1], /MUSIC STAGE/);
  assert.match(detail[3], /radio/);
  assert.match(detail[6], /RADIO STAGE/);
  assert.doesNotMatch(detail[4], /MUSIC STAGE/);
  await rows.filter({ hasText: "[1日(月)]" }).filter({ hasText: "10:00" }).click();
  await checkSaved("second:music:artist-a:10:00", 1);
  await close.click();
  await modal.waitFor({ state: "hidden" });

  const checkDays = async () => {
    for (const [key, selected] of [["third", []], ["second", ["second:music:artist-a:10:00"]],
      ["first", ["first:music-stage:artist-a:10:00"]]]) {
      await page.locator(`#day-${key}-btn`).click();
      assert.deepEqual(await badges.evaluateAll(items => items.filter(el => el.querySelector(".fa-star"))
        .map(el => el.dataset.actId)), selected);
    }
  };
  await checkDays();
  await page.reload();
  await checkTimetable(page, data);
  await page.locator("#tab-list").click();
  await checkDays();
  assert.equal(await page.evaluate(key => localStorage.getItem(`morimori.custom-event.${key}`), data.event.key),
    JSON.stringify(data));
});

test("出演者のキーボード操作で詳細を開き、一覧と詳細の同じ出番に戻る", async t => {
  const data = rangeEvent("artist-keyboard", null);
  const artistName = "出演者A";
  const stageName = "WA".repeat(24);
  data.artists = [
    { key: "artist-a", name: artistName, yomi: "あ" },
    { key: "artist-b", name: "出演者B", yomi: "い" },
  ];
  data.stages = [
    { key: "main-stage", name: stageName, category: "live" },
    { key: "another-stage", name: stageName, category: "live" },
  ];
  const slot = (artistKey, start, end) => ({ artistKey, start, end });
  data.event.days.push({ key: "day2", date: { day: 1, weekday: "日" } });
  data.schedule = {
    day1: {
      "main-stage": [slot("artist-a", "10:00", "10:25"), slot("artist-a", "11:00", "11:25"),
        slot("artist-b", "12:00", "12:25")],
      "another-stage": [slot("artist-a", "10:00", "10:25")],
    },
    day2: { "main-stage": [slot("artist-a", "10:00", "10:25")] },
  };
  assert.deepEqual(EventValidation.validate(data), []);
  const { page } = await rangePage(t, new Map());
  await page.setViewportSize({ width: 320, height: 640 });
  await importEvent(page, data);
  await page.locator("#imported-events a").click();
  await checkTimetable(page, data);
  const ids = ["day1:main-stage:artist-a:10:00", "day1:another-stage:artist-a:10:00",
    "day1:main-stage:artist-a:11:00", "day2:main-stage:artist-a:10:00"];
  const adjustment = "day1:main-stage:artist-a:11:0:11:25";
  await page.evaluate(([key, adjustment]) => localStorage.setItem(`morimori_adjustments_${key}`,
    JSON.stringify({ acts: { [adjustment]: { cancelled: true } }, stages: {} })), [data.event.key, adjustment]);
  await page.reload();
  await checkTimetable(page, data);

  const directory = page.locator("#artist-directory");
  const modal = page.locator("#artist-detail-modal");
  const schedule = page.locator("#modal-schedule-list");
  const search = page.locator("#artist-search");
  const alert = page.locator("#custom-alert");
  const opener = directory.getByRole("button", { name: `${artistName}の詳細を開く`, exact: true });
  const nextOpener = directory.getByRole("button", { name: "出演者Bの詳細を開く", exact: true });
  const close = modal.locator("button[aria-label=閉じる]");
  const star = (scope, id) => scope.locator(`button[data-act-id="${id}"]`);
  const press = key => page.keyboard.press(key);
  const checkFocus = async control => {
    assert.equal(await control.count(), 1, "対象のネイティブボタンが1つある");
    assert.deepEqual(await control.evaluate(el => ({
      active: el === document.activeElement,
      outlined: el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none",
    })), { active: true, outlined: true });
  };
  const checkSelected = expected => page.waitForFunction(([key, selected]) => {
    const actual = JSON.parse(localStorage.getItem(`gg_fes_acts_${key}`)) || {};
    return Object.keys(actual).length === Object.keys(selected).length &&
      Object.entries(selected).every(([id, level]) => actual[id] === level);
  }, [data.event.key, expected]);
  const changeStar = async (scope, id, key, expected) => {
    const control = star(scope, id);
    const before = await scope.evaluate(el => el.scrollTop);
    await press(key);
    await checkSelected(expected);
    await checkFocus(control);
    assert.equal(await scope.evaluate(el => el.scrollTop), before);
    assert.equal(await control.locator(".fa-star").count(), expected[id] || 0);
    assert.equal(await modal.isVisible(), scope === schedule);
    assert.equal(await scope.evaluate(el => el.clientWidth >= el.scrollWidth), true);
  };

  await page.locator("#tab-list").click();
  await search.fill("出演者");
  for (let i = 0; i < 5 && !await opener.evaluateAll(els => els.includes(document.activeElement)); i++) {
    await press("Tab");
  }
  await checkFocus(opener);
  for (const control of [...ids.slice(0, 3).map(id => star(directory, id)), nextOpener]) {
    await press("Tab");
    await checkFocus(control);
  }
  for (const id of ids.slice(0, 3).reverse()) {
    await press("Shift+Tab");
    await checkFocus(star(directory, id));
  }
  assert.equal(await directory.getByRole("button", { name: /当初 10:00.*未選択/ }).count(), 2);
  await press("Shift+Tab");
  await checkFocus(opener);
  await press("Enter");
  await checkFocus(close);
  await press("Escape");
  await checkFocus(close);
  assert.equal(await page.locator("main").evaluate(el => el.inert), true);
  await press("Enter");
  await modal.waitFor({ state: "hidden" });
  await checkFocus(opener);

  await press("Tab");
  const first = ids[0];
  const duplicate = ids[1];
  await changeStar(directory, first, "Space", { [first]: 1 });
  await changeStar(directory, first, "Enter", { [first]: 2 });
  await changeStar(directory, first, "Space", {});
  await press("Tab");
  await checkFocus(star(directory, duplicate));
  await changeStar(directory, duplicate, "Enter", { [duplicate]: 1 });
  await press("Tab");
  await checkFocus(star(directory, ids[2]));
  await press("Space");
  assert.match(await alert.innerText(), /中止された出演枠/);
  await checkSelected({ [duplicate]: 1 });
  await checkFocus(star(directory, ids[2]));
  await alert.getByRole("button", { name: "閉じる" }).click();
  for (let i = 0; i < 3; i++) await press("Shift+Tab");
  await checkFocus(opener);
  await press("Space");
  await checkFocus(close);
  for (const id of ids) {
    await press("Tab");
    await checkFocus(star(schedule, id));
  }
  const otherDay = ids[3];
  await changeStar(schedule, otherDay, "Enter", { [duplicate]: 1, [otherDay]: 1 });
  await changeStar(schedule, otherDay, "Space", { [duplicate]: 1, [otherDay]: 2 });
  await changeStar(schedule, otherDay, "Enter", { [duplicate]: 1 });
  await changeStar(schedule, otherDay, "Space", { [duplicate]: 1, [otherDay]: 1 });
  await press("Tab");
  await checkFocus(modal.getByRole("button", { name: "閉じる", exact: true }).last());
  await press("Space");
  await modal.waitFor({ state: "hidden" });
  await checkFocus(opener);

  await page.reload();
  await checkTimetable(page, data);
  await checkSelected({ [duplicate]: 1, [otherDay]: 1 });
  await page.locator("#tab-list").click();
  await opener.click();
  assert.deepEqual(await Promise.all(ids.map(id => star(schedule, id).locator(".fa-star").count())), [0, 1, 0, 1]);
});

test("出演者の出番は正式名と曜日が同じ調整枠も320pxで区別できる", async t => {
  const data = rangeEvent("artist-slot-keys", null);
  const name = `MUSIC | &copycat ${"LONGSTAGENAME".repeat(5)} STAGE`;
  const otherStage = "music_stage-" + "longkey".repeat(10);
  data.stages = [{ key: "main-stage", name, category: "live" }, { key: otherStage, name, category: "live" }];
  data.event.days = ["day1", "day2"].map(key => ({ key, date: { day: 1, weekday: "土" } }));
  const slot = (start, end) => ({ artistKey: "artist-a", start, end });
  data.schedule = {
    day1: { "main-stage": [slot("10:00", "10:25"), slot("11:00", "11:25")],
      [otherStage]: [slot("10:00", "10:25")] },
    day2: { "main-stage": [slot("10:00", "10:25")] },
  };
  assert.deepEqual(EventValidation.validate(data), []);

  const { page } = await rangePage(t, new Map());
  await importEvent(page, data);
  await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
  await checkTimetable(page, data);
  await page.locator("#schedule-adjust-toggle").click();
  const cards = page.locator("#stage-columns .cursor-pointer");
  const adjust = page.locator("#act-adjustment-modal");
  await cards.filter({ hasText: "10:00-10:25" }).first().click();
  await adjust.locator("#act-adjustment-cancel").click();
  await adjust.waitFor({ state: "hidden" });
  await cards.filter({ hasText: "11:00-11:25" }).click();
  await adjust.locator("#act-adjustment-start").fill("10:00");
  await adjust.locator("#act-adjustment-end").fill("10:25");
  await adjust.locator("[type=submit]").click();
  await adjust.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 320, height: 667 });
  await page.locator("#tab-list").click();
  const directory = page.locator("#artist-directory");
  const modal = page.locator("#artist-detail-modal");
  const schedule = modal.locator("#modal-schedule-list");
  const mainKey = "day1:main-stage";
  const longKey = `day1:${otherStage}`;
  const badge = directory.locator("[data-act-id]").filter({ hasText: longKey });
  const assertContained = async (container, control) => {
    assert.equal(await container.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    const bounds = await container.boundingBox();
    const rect = await control.boundingBox();
    assert.ok(rect.width > 0 && rect.height > 0);
    assert.ok(rect.x >= bounds.x - 1 && rect.x + rect.width <= bounds.x + bounds.width + 1);
  };
  const checkStored = async expected => {
    await page.waitForFunction(([key, count]) =>
      Object.keys(JSON.parse(localStorage.getItem(`gg_fes_acts_${key}`)) || {}).length === count,
    [data.event.key, Object.keys(expected).length]);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(`gg_fes_acts_${key}`)), data.event.key),
      expected);
  };

  assert.deepEqual((await directory.locator("[data-act-id]").allInnerTexts())
    .map(text => [text.includes(name), text.includes("1日(土)"), text.includes("10:00〜10:25")]),
    Array.from({ length: 3 }, () => [true, true, true]));
  await assertContained(directory, badge.getByText(longKey, { exact: false }));
  await assertContained(directory, badge.getByText("10:00〜10:25", { exact: true }));
  for (const [start, status] of [["10:00", "中止"], ["11:00", "変更"]]) {
    const statusBadge = directory.locator(`[data-act-id="${mainKey}:artist-a:${start}"]`);
    const time = statusBadge.getByText("10:00〜10:25", { exact: true });
    const label = statusBadge.getByText(status, { exact: true });
    await assertContained(directory, label);
    const timeBox = await time.boundingBox();
    assert.ok(timeBox.x + timeBox.width <= (await label.boundingBox()).x);
  }
  await badge.getByText(name, { exact: false }).click();
  const selected = { [`${longKey}:artist-a:10:00`]: 1 };
  await checkStored(selected);
  await assertContained(directory, badge.locator(".fa-star"));

  await directory.getByText(data.artists[0].name, { exact: true }).click();
  const rows = schedule.locator(":scope > div");
  const byKey = (key, start) => rows.filter({ hasText: key }).filter({ hasText: `当初 ${start}` });
  const original = byKey(mainKey, "10:00");
  const adjusted = byKey(mainKey, "11:00");
  const otherDay = byKey("day2:main-stage", "10:00");
  const longStage = byKey(longKey, "10:00");
  for (const row of [original, adjusted, longStage, otherDay]) {
    for (const label of ["[1日(土)]", name, "10:00", "〜 10:25"]) {
      await assertContained(schedule, row.getByText(label, { exact: !["[1日(土)]", name].includes(label) }));
    }
    await assertContained(schedule, row.getByText("当初", { exact: false }));
    await assertContained(schedule, row.getByRole("button"));
  }
  await assertContained(schedule, original.getByText("[1日(土)] 中止", { exact: true }));
  await assertContained(schedule, adjusted.getByText("[1日(土)] 変更", { exact: true }));
  await adjusted.click();
  selected[`${mainKey}:artist-a:11:00`] = 1;
  await checkStored(selected);
  await otherDay.click();
  selected["day2:main-stage:artist-a:10:00"] = 1;
  await checkStored(selected);
  await page.reload();
  await checkTimetable(page, data);
  await page.locator("#tab-list").click();
  await directory.getByText(data.artists[0].name, { exact: true }).click();
  assert.deepEqual(await Promise.all([original, adjusted, longStage, otherDay].map(row => row.locator(".fa-star").count())),
    [0, 1, 1, 1]);
});

test("同期スクロールは両表のNOW線の確定位置を使う", async t => {
  const allDay = rangeEvent("clock-all-day", { start: "00:00", end: "23:59" });
  for (const key of ["second", "third", "fourth"]) {
    allDay.stages.push({ key, name: key, category: "live" });
  }
  const daytime = rangeEvent("clock-daytime", { start: "10:00", end: "22:00" });
  const base = await startServer(t, rangeCatalog(allDay, daytime));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    serviceWorkers: "block", timezoneId: "Asia/Tokyo", viewport: { width: 390, height: 480 },
  });
  page.setDefaultTimeout(10000);
  const slider = page.locator("#time-slider");
  const realtime = page.locator("#realtime-btn");
  const allScroll = page.locator("#timeline-scroll-container");
  const setTime = time => page.clock.setFixedTime(new Date(`2026-01-01T${time}:00+09:00`));
  const open = async (data, min, max) => {
    await page.goto(base + "?event=" + data.event.key);
    await checkTimetable(page, data, min, max);
  };
  const settleLine = lineTop => page.waitForFunction(lineTop =>
    Math.abs(document.getElementById("current-time-line").offsetTop - lineTop) <= 1, lineTop);

  await t.test("全日イベントで00:00から21:00へ移動", async t => {
    await open(allDay, 0, 1439);
    await slider.press("Home");
    await settleLine(22);
    await setTime("21:00");
    await allScroll.evaluate(el => el.scrollTo({ left: 60, behavior: "instant" }));
    await checkClockScroll(t, page, { lineTop: 3046, move: () => realtime.click(), horizontal: true });
  });

  await t.test("00:00と23:59ではスクロールの両端に収める", async t => {
    await open(allDay, 0, 1439);
    await slider.press("End");
    assert.equal(await slider.inputValue(), "1439");
    await settleLine(3475.6);
    await setTime("23:59");
    await checkClockScroll(t, page, { lineTop: 3475.6, move: () => realtime.click(), edge: "end" });
    await realtime.click();
    await slider.press("Home");
    await settleLine(22);
    await setTime("00:00");
    await checkClockScroll(t, page, { lineTop: 22, move: () => realtime.click(), edge: "start" });
  });

  await t.test("20:30から11:50へ逆方向に移動し、同時刻で再同期", async t => {
    await open(daytime, 600, 1320);
    await setTime("20:30");
    await realtime.click();
    await settleLine(1534);
    await slider.press("ArrowLeft");
    assert.equal(await slider.inputValue(), "1229");
    assert.equal(await page.locator("#realtime-btn-text").textContent(), "現在時刻");
    await slider.press("ArrowRight");
    await settleLine(1534);
    await setTime("11:50");
    await checkClockScroll(t, page, { lineTop: 286, move: () => realtime.click() });
    await realtime.click();
    await allScroll.evaluate(el => el.scrollTo({ top: 0, behavior: "instant" }));
    await checkClockScroll(t, page, { lineTop: 286, move: () => realtime.click() });
  });

  await t.test("同期中のタブ復帰ではマイタイテ表の原点を使う", async t => {
    await open(daytime, 600, 1320);
    await page.locator("#stage-columns .cursor-pointer").first().click();
    await setTime("17:35");
    await realtime.click();
    await settleLine(1114);
    await page.locator("#schedule-mode-my").click();
    await page.locator("#my-style-grid-btn").click();
    await checkGridWidths(page, true);
    await page.locator("#tab-list").click();
    await checkClockScroll(t, page, { lineTop: 1092, move: () => page.locator("#tab-schedule").click(), my: true });
  });
});

test("同期スクロールの予約は解除・離脱・置き換えで取り消す", async t => {
  const data = rangeEvent("clock-cancel");
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = {};
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function open(t) {
    const page = await browser.newPage({
      serviceWorkers: "block", timezoneId: "Asia/Tokyo", viewport: { width: 390, height: 650 },
    });
    t.after(() => page.close());
    page.setDefaultTimeout(10000);
    await page.goto(base + "?event=clock-cancel");
    await checkTimetable(page, data);
    await page.clock.install({ time: new Date("2026-01-01T17:34:00+09:00") });
    await page.clock.pauseAt(new Date("2026-01-01T17:35:58+09:00"));
    await page.evaluate(() => {
      const start = Date.now();
      const calls = [];
      const active = new Set();
      let peak = 0;
      const { setInterval, clearInterval } = window;
      window.setInterval = (fn, ms, ...args) => {
        const id = setInterval(fn, ms, ...args);
        if (ms === 1000) active.add(id);
        peak = Math.max(peak, active.size);
        return id;
      };
      window.clearInterval = id => {
        active.delete(id);
        clearInterval(id);
      };
      for (const [name, id] of [["all", "timeline-scroll-container"], ["my", "my-grid-scroll-container"]]) {
        const el = document.getElementById(id);
        const scrollTo = el.scrollTo.bind(el);
        el.scrollTo = options => {
          calls.push([name, Date.now() - start, el.clientHeight > 0]);
          scrollTo(options);
        };
      }
      window.clockStatus = () => ({
        calls, peak, timers: active.size,
        mode: document.getElementById("realtime-btn-text").textContent,
        slider: document.getElementById("time-slider").value,
        time: document.getElementById("simulation-time-display").textContent,
      });
    });
    const click = (...ids) => page.evaluate(ids => {
      for (const id of ids) document.getElementById(id).click();
    }, ids);
    const check = async (calls, manualTime) => {
      await page.clock.runFor(2100);
      const time = manualTime || "17:36";
      const [hours, minutes] = time.split(":").map(Number);
      assert.deepEqual(await page.evaluate(() => window.clockStatus()), {
        calls, peak: 1, timers: manualTime ? 0 : 1,
        mode: manualTime ? "現在時刻" : "同期中", time, slider: String(hours * 60 + minutes),
      });
    };
    return { page, click, check };
  }

  for (const button of [true, false]) {
    await t.test(button ? "ボタンで解除" : "スライダーで解除", async t => {
      const { page, check } = await open(t);
      await page.locator("#realtime-btn").click();
      if (button) await page.locator("#realtime-btn").click();
      else await page.locator("#time-slider").press("ArrowLeft");
      await check([], button ? "17:35" : "17:34");
    });
  }

  for (const next of ["realtime-btn", "tab-list", "tab-memos"]) {
    await t.test("復帰直後の " + next + " で復帰予約を破棄", async t => {
      const { page, click, check } = await open(t);
      await click("realtime-btn");
      await page.clock.runFor(300);
      await click("tab-list", "tab-schedule", next);
      await check([["all", 200, true]], next === "realtime-btn" ? "17:35" : undefined);
    });
  }

  await t.test("解除して再開した場合は新しい開始予約だけを実行", async t => {
    const { page, click, check } = await open(t);
    await click("realtime-btn");
    await page.clock.runFor(50);
    await click("realtime-btn", "realtime-btn");
    await check([["all", 250, true]]);
  });

  await t.test("調整で全体表に戻るとマイタイテ表の予約を破棄し、再読込後も★を保持", async t => {
    const { page, click, check } = await open(t);
    const card = page.locator("#stage-columns .cursor-pointer").first();
    await card.click();
    const saved = await page.evaluate(() => ({ ...localStorage }));
    await click("schedule-mode-my", "my-style-grid-btn", "schedule-mode-all");
    await click("realtime-btn", "schedule-mode-my", "schedule-adjust-toggle");
    assert.equal(await page.locator("#timeline-scroll-container").isVisible(), true);
    await check([]);
    await page.reload();
    await checkTimetable(page, data);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), saved);
    assert.equal(await card.locator(".fa-star").count(), 1);
    assert.equal(await page.locator("#realtime-btn-text").textContent(), "現在時刻");
    assert.equal(await page.locator("#time-slider").inputValue(), "720");
  });

  for (const [action, steps, visible] of [
    ["マイタイテ表へ切替", [], true],
    ["リストへ離脱", ["my-style-list-btn"], false],
    ["リストを経て再表示", ["my-style-list-btn", "my-style-grid-btn"], true],
    ["★なしの日へ離脱", ["day-day2-btn"], false],
    ["★なしの日を経て再表示", ["day-day2-btn", "day-day1-btn"], true],
  ]) {
    await t.test(action, async t => {
      const { page, click, check } = await open(t);
      await page.locator("#stage-columns .cursor-pointer").first().click();
      await click("schedule-mode-my", "my-style-grid-btn", "schedule-mode-all");
      await click("realtime-btn", "schedule-mode-my", ...steps);
      assert.equal(await page.locator("#my-grid-scroll-container").isVisible(), visible);
      await check(steps.length ? [] : [["my", 100, true]]);
      await click("tab-list", "tab-schedule");
      await page.clock.runFor(150);
      const calls = await page.evaluate(() => window.clockStatus().calls);
      assert.deepEqual(calls.filter(([, at]) => at >= 2100), visible ? [["my", 2200, true]] : []);
    });
  }
});

test("時間軸変更は直ちに同期し、手動時刻は範囲内に保つ", async t => {
  const data = rangeEvent("clock-axis", { start: "10:00", end: "22:00" });
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function open(t) {
    const page = await browser.newPage({
      serviceWorkers: "block", timezoneId: "Asia/Tokyo", viewport: { width: 390, height: 650 },
    });
    t.after(() => page.close());
    page.setDefaultTimeout(10000);
    await page.goto(base + "?event=clock-axis");
    await checkTimetable(page, data);
    await page.clock.install({ time: new Date("2026-01-01T09:29:00+09:00") });
    await page.clock.pauseAt(new Date("2026-01-01T09:30:00+09:00"));

    const edit = () => page.locator("#stage-columns .cursor-pointer").first().click();
    const realtime = page.locator("#realtime-btn");
    const slider = page.locator("#time-slider");
    const adjust = page.locator("#act-adjustment-modal");
    await page.locator("#schedule-adjust-toggle").click();

    async function moveEarly() {
      await edit();
      await adjust.locator("#act-adjustment-start").fill("08:30");
      await adjust.locator("#act-adjustment-end").fill("08:55");
      await adjust.locator('[type="submit"]').click();
    }
    async function clear() {
      await edit();
      await adjust.locator('[data-action="clearActAdjustment"]').click();
    }
    async function check(expected) {
      assert.deepEqual(await page.evaluate(() => {
        const slider = document.getElementById("time-slider");
        const badge = document.getElementById("simulation-time-display");
        return {
          min: Number(slider.min), value: Number(slider.value), time: badge.textContent,
          purple: badge.classList.contains("text-purple-600"), gray: badge.classList.contains("text-slate-400"),
          allTop: document.getElementById("current-time-line").style.top,
          myTop: document.getElementById("my-current-time-line").style.top,
        };
      }), expected);
    }
    return { page, realtime, slider, moveEarly, clear, check };
  }

  const atLowerBound = { min: 600, value: 600, time: "10:00", purple: false, gray: true, allTop: "22px", myTop: "0px" };
  const atCurrentTime = { min: 480, value: 570, time: "09:30", purple: true, gray: false, allTop: "238px", myTop: "216px" };

  await t.test("同期中の拡張直後に現在時刻を表示し、解除後もその分を保つ", async t => {
    const { page, realtime, moveEarly, check } = await open(t);
    await realtime.click();
    await check(atLowerBound);
    await moveEarly();
    await check(atCurrentTime);
    await realtime.click();
    await page.clock.runFor(1100);
    assert.equal(await page.locator("#realtime-btn-text").textContent(), "現在時刻");
    await check(atCurrentTime);
  });

  await t.test("同期中の縮小直後に端点と色を更新し、開始時の副作用を繰り返さない", async t => {
    const { page, realtime, moveEarly, clear, check } = await open(t);
    await moveEarly();
    await realtime.click();
    await check(atCurrentTime);
    await page.clock.runFor(200); // 同期開始時のスクロール予約だけを消化する。

    await page.evaluate(() => {
      const effects = window.axisChangeEffects = { intervals: 0, scrolls: 0, toasts: [] };
      const { setInterval } = window;
      window.setInterval = (fn, delay, ...args) => {
        effects.intervals++;
        return setInterval(fn, delay, ...args);
      };
      for (const id of ["timeline-scroll-container", "my-grid-scroll-container"]) {
        const container = document.getElementById(id);
        const scrollTo = container.scrollTo.bind(container);
        container.scrollTo = (...args) => {
          effects.scrolls++;
          scrollTo(...args);
        };
      }
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) effects.toasts.push(node.textContent);
        }
      });
      observer.observe(document.getElementById("alert-text"), { childList: true });
    });

    await clear();
    await check(atLowerBound);
    await page.clock.runFor(300); // 新規のスクロール予約があれば実行されるが、同期周期には達しない。
    assert.equal(await page.locator("#realtime-btn-text").textContent(), "同期中");
    assert.deepEqual(await page.evaluate(() => window.axisChangeEffects), {
      intervals: 0, scrolls: 0, toasts: ["出演枠の個別調整を解除しました"],
    });
  });

  await t.test("手動時は拡張前の分を保ち、縮小で範囲外なら端点に収める", async t => {
    const { slider, moveEarly, clear, check } = await open(t);
    await slider.press("Home");
    await moveEarly();
    await check({ ...atCurrentTime, value: 600, time: "10:00", allTop: "310px", myTop: "288px" });
    await slider.press("Home");
    assert.equal(await slider.inputValue(), "480");
    await clear();
    await check({ ...atLowerBound, purple: true, gray: false });
  });
});

test("収録GGFの9件重複は各出演者を判別して選べ、スクロール後も見出しと時間軸が固定される", async t => {
  const base = await startServer(t, new Map());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.goto(base + "?event=ggf-2026");
  await page.locator("#day-day2-btn").click();
  const initial = await checkGridWidths(page);
  await page.locator("#filter-toggle").click();
  const toggleTokuten = enable => page.locator(`[data-category="tokuten"][data-enable="${enable}"]`).click();
  await toggleTokuten(true);
  const column = page.locator("#stage-columns > div").filter({ has: page.locator(".stage-header-sticky", { hasText: "特典会 B" }) });
  const cards = column.locator("[title]").filter({ hasText: "20:00-21:00" });
  assert.equal(await cards.count(), 9);
  await page.evaluate(() => document.fonts.ready);
  await page.locator("#filter-toggle").click();
  for (const card of await cards.all()) {
    await checkOverlapCard(card, ["20:00-21:00"]);
    const center = await cardCenter(card);
    assert.equal(await card.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), center), true);
  }
  const representative = cards.filter({ hasText: "ROOKEY♡ROOKEYS" });
  for (let count = 1; count <= 2; count++) {
    await page.mouse.click(...await cardCenter(representative));
    await checkOverlapCard(representative, ["20:00-21:00"], count);
  }
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("gg_fes_acts_ggf-2026"))),
    { "day2:tk_b:ruukiiruukiizu:20:00": 2 });

  await checkGridWidths(page);
  const scroll = page.locator("#timeline-scroll-container");
  await scroll.evaluate(el => el.scrollTo({ left: el.scrollWidth, top: 180, behavior: "instant" }));
  const scrollBox = await scroll.boundingBox();
  const last = page.locator("#stage-columns .stage-header-sticky").last();
  const lastBox = await last.boundingBox();
  const lastColumn = await last.locator("..").boundingBox();
  assert.equal(lastBox.width, lastColumn.width - 1);
  assert.equal(lastBox.y, scrollBox.y);
  assert.ok(lastBox.x >= scrollBox.x && lastBox.x + lastBox.width <= scrollBox.x + scrollBox.width);
  const timeTitle = await page.locator(".timeline-axis-title").boundingBox();
  assert.equal(timeTitle.y, scrollBox.y);
  assert.equal(timeTitle.x, scrollBox.x);
  assert.equal((await page.locator("#time-axis").boundingBox()).x, scrollBox.x);
  await page.locator("#filter-toggle").click();
  await toggleTokuten(false);
  assert.equal(await column.count(), 0);
  assert.deepEqual(await checkGridWidths(page), initial);
});

test("重複幅は日付と調整に追従し、マイタイテ切替・リサイズでも列幅が揃う", async t => {
  const data = rangeEvent("overlap-width");
  const longName = "SilverlightFestivalPerformanceSpecialEdition".repeat(3);
  const acts = [
    ["first", "出演者A", "10:00", "10:30"],
    ["second", "出演者B", "10:00", "10:30"],
    ["third", longName, "10:00", "10:40"],
    ["next", "空いたレーン", "10:30", "10:50"],
    ["solo", "重複後の単独枠", "10:50", "11:10"],
    ["short", "短い出演枠A", "10:00", "10:01"],
    ["adjacent", "短い出演枠B", "10:01", "10:02"],
  ];
  const slots = acts.map(([artistKey, , start, end]) => ({ artistKey, start, end }));
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.stages.push({ key: "short-stage", name: "短枠ステージ", category: "live" });
  data.artists = acts.map(([key, name]) => ({ key, name }));
  data.schedule = {
    day1: { "main-stage": slots.slice(0, 5) },
    day2: { "main-stage": [slots[4]], "short-stage": slots.slice(5) },
  };
  assert.deepEqual(EventValidation.validate(data), []);
  const base = await startServer(t, rangeCatalog(data));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.goto(base + "?event=overlap-width");
  await checkTimetable(page, data);
  await page.evaluate(() => document.fonts.ready);

  const card = index => page.locator(`#stage-columns [title^="${acts[index][1]}"]`);
  const narrow = await checkGridWidths(page);
  assert.deepEqual(narrow.columns.slice(1), [125, 125]);
  assert.ok(narrow.columns[0] > 125);
  const lane = await card(0).boundingBox();
  const reusedLane = await card(3).boundingBox();
  assert.equal(reusedLane.x, lane.x);
  assert.equal(reusedLane.width, lane.width);
  assert.equal((await card(4).boundingBox()).width, narrow.columns[0] - 9);
  await page.mouse.click(...await cardCenter(card(2)));
  await page.mouse.click(...await cardCenter(card(2)));
  await checkOverlapCard(card(2), ["10:00-10:40"], 2);
  assert.equal(await card(2).getAttribute("title"), longName);
  await page.mouse.move(...await cardCenter(card(2)));
  await page.mouse.down();
  await page.locator("#artist-detail-modal").waitFor();
  await page.mouse.up();
  assert.equal(await page.locator("#modal-artist-name").textContent(), longName);
  await page.locator("#artist-detail-modal button[data-action=closeArtistDetailModal]").first().click();

  await page.locator("#schedule-adjust-toggle").click();
  const adjust = page.locator("#act-adjustment-modal");
  await page.mouse.click(...await cardCenter(card(2)));
  await adjust.locator("#act-adjustment-start").fill("10:01");
  await adjust.locator("[type=submit]").click();
  await checkOverlapCard(card(2), ["10:01-10:40", "変更"], 2);
  await card(2).locator("..").getByRole("button", { name: "調整", exact: true }).click();
  await page.locator("#stage-adjustment-cancel").click();
  await checkOverlapCard(card(2), ["10:01-10:40", "中止"], 2);
  await page.locator("#stage-adjustment-cancel").click();
  await page.locator("button[data-action=closeStageAdjustment]").click();
  for (const [index, start, end] of [[0, "11:20", "11:40"], [1, "11:50", "12:10"]]) {
    await page.mouse.click(...await cardCenter(card(index)));
    await adjust.locator("#act-adjustment-start").fill(start);
    await adjust.locator("#act-adjustment-end").fill(end);
    await adjust.locator("[type=submit]").click();
  }
  assert.ok((await checkGridWidths(page)).columns[0] < narrow.columns[0]);
  await page.mouse.click(...await cardCenter(card(2)));
  await adjust.locator("#act-adjustment-end").fill("10:30");
  await adjust.locator("[type=submit]").click();
  assert.deepEqual((await checkGridWidths(page)).columns, [125, 125, 125]);
  for (const index of [0, 1, 2]) {
    await page.mouse.click(...await cardCenter(card(index)));
    await adjust.locator("[data-action=clearActAdjustment]").click();
  }
  assert.deepEqual(await checkGridWidths(page), narrow);

  await page.locator("#day-day2-btn").click();
  const day2 = await checkGridWidths(page);
  assert.equal(day2.columns[0], 125);
  assert.ok(day2.columns[1] > 125);
  await checkOverlapCard(card(5), ["10:00", "10:01"]);
  await checkActSeparation(card(5), card(6));
  await page.locator("#day-day1-btn").click();
  assert.deepEqual(await checkGridWidths(page), narrow);

  const wide = { width: 1200, height: 844 };
  const resize = async (viewport, my = false) => {
    await page.setViewportSize(viewport);
    await page.waitForFunction(width => innerWidth === width, viewport.width);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return checkGridWidths(page, my);
  };
  const expanded = await resize(wide);
  assert.equal(expanded.grid, expanded.viewport);
  const mobile = { width: 390, height: 844 };
  assert.deepEqual(await resize(mobile), narrow);
  await page.locator("#schedule-mode-my").click();
  await page.locator("#my-style-grid-btn").click();
  const my = await resize(wide, true);
  assert.deepEqual(my.columns, [my.viewport - 40]);
  assert.equal(await page.locator("#my-stage-columns .fa-star").count(), 2);
  await page.locator("#my-style-list-btn").click();
  await page.locator("#my-schedule-list").getByText(longName, { exact: true }).waitFor();
  await page.setViewportSize(mobile);
  await page.locator("#schedule-mode-all").click();
  assert.deepEqual(await checkGridWidths(page), narrow);
  await page.locator("#schedule-mode-my").click();
  await page.locator("#my-schedule-list").getByText(longName, { exact: true }).waitFor();
});

test("取込の同キーに原文があれば、読めない保存値でも置換を確認する", async t => {
  const { page, base } = await rangePage(t, new Map());
  const key = "test-replace";
  const storageKey = "morimori.custom-event." + key;
  const replacement = rangeEvent(key, customRange);
  replacement.event.name = "置換後のイベント";
  const originals = [
    ["構文不正", "{"],
    ["空文字", ""],
    ["検証不合格", JSON.stringify(rangeEvent(key, true))],
    ["格納キーと本文キーの不一致", JSON.stringify(rangeEvent("other-key", null))],
    ["正常値", JSON.stringify(rangeEvent(key, null), null, 2)],
  ];
  const untouched = [
    ["morimori.custom-event.other-import", JSON.stringify(rangeEvent("other-import", null))],
    [`gg_fes_acts_${key}`, "{ }"],
    [`morimori_adjustments_${key}`, "{ }"],
    [`morimori_manual_${key}`, "[ ]"],
    [`morimori_memos_${key}`, "[ ]"],
  ];
  const storedValues = () => page.evaluate(keys => keys.map(key => localStorage.getItem(key)),
    [storageKey, ...untouched.map(([key]) => key)]);
  let dialogs = 0;
  page.on("dialog", () => { dialogs += 1; });

  for (const [label, raw] of originals) {
    await page.evaluate(entries => entries.forEach(([key, value]) => localStorage.setItem(key, value)),
      [[storageKey, raw], ...untouched]);
    await page.goto(base + "events.html");
    const untouchedValues = untouched.map(([, value]) => value);
    for (const accept of [false, true]) {
      const beforeDialogs = dialogs;
      const pending = page.waitForEvent("dialog");
      const upload = importEvent(page, replacement);
      const dialog = await pending;
      assert.equal(dialog.type(), "confirm", label);
      assert.ok(dialog.message().includes(key), label);
      await (accept ? dialog.accept() : dialog.dismiss());
      await upload;
      if (accept) await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
      assert.equal(dialogs, beforeDialogs + 1, label);
      assert.deepEqual(await storedValues(), [accept ? JSON.stringify(replacement) : raw, ...untouchedValues], label);
    }

    const card = page.locator("#imported-events article").filter({ hasText: replacement.event.name });
    await card.getByText("タイテを開く").click();
    await checkTimetable(page, replacement, 540, 1260);
    await page.reload();
    await checkTimetable(page, replacement, 540, 1260);
  }
});

test("取込の存在確認や書込が失敗したら原文を保ち、再試行で置換できる", async t => {
  const builtin = rangeEvent("test-builtin", null);
  const { page } = await rangePage(t, rangeCatalog(builtin));
  const original = rangeEvent("test-storage-error", null);
  const replacement = rangeEvent(original.event.key, customRange);
  const storageKey = "morimori.custom-event." + original.event.key;
  const stored = () => page.evaluate(key => localStorage.getItem(key), storageKey);
  const message = page.locator("#import-message");
  let dialogs = 0;
  page.on("dialog", async dialog => {
    dialogs += 1;
    await dialog.accept();
  });

  const builtinStorageKey = "morimori.custom-event." + builtin.event.key;
  await page.evaluate(key => localStorage.setItem(key, "{"), builtinStorageKey);
  await importEvent(page, builtin);
  await message.waitFor();
  assert.match(await message.textContent(), /収録済みイベントと重複/);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), builtinStorageKey), "{");
  assert.equal(dialogs, 0);

  await importEvent(page, original);
  await message.filter({ hasText: "追加しました" }).waitFor();
  assert.equal(await stored(), JSON.stringify(original));
  assert.equal(dialogs, 0);

  for (const method of ["getItem", "setItem"]) {
    const raw = JSON.stringify(original, null, 2);
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, raw]);
    await page.reload();
    await page.evaluate(({ storageKey, method }) => {
      const getItem = Storage.prototype.getItem;
      const setItem = Storage.prototype.setItem;
      window.importStorageWrites = 0;
      let failed = false;
      Storage.prototype.getItem = function (key) {
        if (key === storageKey && method === "getItem" && !failed) {
          failed = true;
          throw new DOMException("test read failure", "SecurityError");
        }
        return getItem.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === storageKey) {
          window.importStorageWrites += 1;
          if (method === "setItem" && !failed) {
            failed = true;
            throw new DOMException("test write failure", "QuotaExceededError");
          }
        }
        return setItem.call(this, key, value);
      };
    }, { storageKey, method });

    const beforeDialogs = dialogs;
    const writeFailure = method === "setItem";
    await importEvent(page, replacement);
    await message.waitFor();
    assert.match(await message.textContent(), writeFailure ? /保存できませんでした/ : /既存の取込データの有無を確認できませんでした/);
    assert.equal(dialogs - beforeDialogs, Number(writeFailure));
    assert.equal(await page.evaluate(() => window.importStorageWrites), Number(writeFailure));
    assert.equal(await stored(), raw);

    await importEvent(page, replacement);
    await message.filter({ hasText: "追加しました" }).waitFor();
    assert.equal(dialogs - beforeDialogs, Number(writeFailure) + 1);
    assert.equal(await stored(), JSON.stringify(replacement));
  }

  const beforeDialogs = dialogs;
  await page.setInputFiles("#json-file-input", {
    name: replacement.event.key + ".json", mimeType: "application/json", buffer: Buffer.from("{"),
  });
  await message.filter({ hasText: "ファイルの書式を確認してください" }).waitFor();
  assert.equal(await stored(), JSON.stringify(replacement));
  assert.equal(dialogs, beforeDialogs);
});

async function importTabs(t) {
  const overrides = new Map();
  const base = await startServer(t, overrides);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(10000);
  const a = await context.newPage();
  const b = await context.newPage();
  const original = rangeEvent("test-import-tabs", null);
  const key = "morimori.custom-event." + original.event.key;
  const raw = JSON.stringify(original, null, 2);
  const otherKey = "morimori.custom-event.other";
  const otherRaw = JSON.stringify(rangeEvent("other", null));
  const starKey = "gg_fes_acts_" + original.event.key;
  await b.goto(base + "events.html");
  const setRaw = value => b.evaluate(([key, value]) => {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }, [key, value]);
  const reset = async (initial = raw) => {
    await setRaw(initial);
    await b.evaluate(([otherKey, otherRaw, starKey]) => {
      localStorage.setItem(otherKey, otherRaw);
      localStorage.setItem(starKey, "{ }");
    }, [otherKey, otherRaw, starKey]);
    await b.reload();
    await a.goto(base + "events.html");
  };
  const checkStored = async (expected, star = "{ }") => {
    assert.deepEqual(await b.evaluate(keys => keys.map(key => localStorage.getItem(key)),
      [key, otherKey, starKey]), [expected, otherRaw, star]);
  };
  const card = page => page.locator("#imported-events article").filter({ hasText: original.event.name });
  const remove = page => card(page).getByRole("button", { name: "取込JSONを削除", exact: true });
  const replace = async (sameName = true) => {
    const data = structuredClone(original);
    data.artists[0].name = "別タブの出演者";
    if (!sameName) data.event.name = "変更後のイベント";
    b.once("dialog", dialog => dialog.accept());
    await importEvent(b, data);
    await b.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
    await checkStored(JSON.stringify(data));
    return data;
  };
  const message = a.locator("#import-message");
  return { a, b, key, raw, original, starKey, reset, setRaw, checkStored, card, remove, replace, message, overrides };
}

for (const during of [false, true]) {
  test(`取込削除の確認${during ? "中" : "前"}に別タブが異名・同名で置換または本文を消したら削除しない`, async t => {
    const { a, raw, reset, setRaw, remove, replace, checkStored, message } = await importTabs(t);
    let dialogs = 0;
    if (!during) a.on("dialog", dialog => { dialogs++; return dialog.dismiss(); });
    for (const change of [
      async () => JSON.stringify(await replace(false)),
      async () => JSON.stringify(await replace(true)),
      async () => { await setRaw(raw + " "); return raw + " "; },
      async () => { await setRaw(null); return null; },
    ]) {
      await reset();
      let expected;
      if (during) {
        const pending = a.waitForEvent("dialog");
        const click = remove(a).click();
        const dialog = await pending;
        try {
          expected = await change();
        } finally {
          await dialog.accept();
          await click;
        }
      } else {
        expected = await change();
        await remove(a).click();
        assert.equal(dialogs, 0);
      }
      await message.waitFor();
      await checkStored(expected);
      assert.match(await message.textContent(), /中止.*再読み込み/);
      await a.reload();
      assert.equal(await a.locator("#imported-events article").count(), expected === null ? 1 : 2);
    }
  });
}

test("取込置換の確認中に別タブで保存・削除された本文を上書き・復活しない", async t => {
  const { a, b, reset, original, starKey, replace, remove, message, checkStored, setRaw } = await importTabs(t);
  for (const [change, initial] of [["置換"], ["削除"], ["空文字の消失", ""], ["破損値の変更", "{"]]) {
    await reset(initial);
    const pending = a.waitForEvent("dialog");
    const upload = importEvent(a, rangeEvent(original.event.key, customRange));
    const dialog = await pending;
    let expected = null;
    if (change === "置換") {
      expected = JSON.stringify(await replace());
    } else if (change === "削除") {
      b.once("dialog", dialog => dialog.accept());
      await remove(b).click();
      await b.locator("#import-message").filter({ hasText: "削除しました" }).waitFor();
    } else if (change === "空文字の消失") {
      await setRaw(null);
    } else {
      expected = "{ ";
      await setRaw(expected);
    }
    const star = await b.evaluate(key => localStorage.getItem(key), starKey);
    await checkStored(expected, star);
    await dialog.accept();
    await upload;
    await message.waitFor();
    await checkStored(expected, star);
    assert.match(await message.textContent(), /中止.*再読み込み/);
  }
});

test("取込置換の承認後に収録重複とカタログ取得中の変更を確認する", async t => {
  const { a, reset, original, raw, setRaw, checkStored, message, overrides } = await importTabs(t);
  for (const scenario of ["重複", "取得失敗", "待機中の変更"]) {
    overrides.clear();
    await reset();
    let approved = false;
    const changed = scenario === "待機中の変更";
    if (changed) {
      await a.route("**/data/event-catalog.json", async route => {
        if (approved) await setRaw(raw + " ");
        await route.continue();
      });
    }
    const pending = a.waitForEvent("dialog");
    const upload = importEvent(a, rangeEvent(original.event.key, customRange));
    const dialog = await pending;
    if (scenario === "重複") overrides.set("data/event-catalog.json", rangeCatalog(original).get("data/event-catalog.json"));
    if (scenario === "取得失敗") overrides.set("data/event-catalog.json", "{");
    approved = true;
    await dialog.accept();
    await upload;
    await message.waitFor();
    await checkStored(changed ? raw + " " : raw);
    assert.doesNotMatch(await message.textContent(), /追加しました/);
    if (scenario === "重複") assert.match(await message.textContent(), /収録済みイベントと重複/);
  }
});

test("取込削除の確認前と削除・置換の承認後に読取失敗なら中止し、取消と再試行ができる", async t => {
  const { a, key, raw, original, reset, remove, message, checkStored } = await importTabs(t);
  for (const action of ["確認前", "削除", "置換"]) {
    await reset();
    await a.evaluate(({ key, failAt }) => {
      const getItem = Storage.prototype.getItem;
      let reads = 0;
      Storage.prototype.getItem = function (name) {
        if (name === key && ++reads === failAt) throw new DOMException("test", "SecurityError");
        return getItem.call(this, name);
      };
    }, { key, failAt: action === "確認前" ? 1 : 2 });
    let dialogs = 0;
    const accept = dialog => { dialogs++; return dialog.accept(); };
    a.on("dialog", accept);
    if (action === "置換") await importEvent(a, rangeEvent(original.event.key, customRange));
    else await remove(a).click();
    await message.waitFor();
    assert.equal(dialogs, Number(action !== "確認前"));
    assert.match(await message.textContent(), /確認でき.*中止/);
    await checkStored(raw);
    a.off("dialog", accept);
  }
  await a.reload();
  a.once("dialog", dialog => dialog.dismiss());
  await remove(a).click();
  await checkStored(raw);
  a.once("dialog", dialog => dialog.accept());
  await remove(a).click();
  await message.filter({ hasText: "削除しました" }).waitFor();
  await a.reload();
  assert.equal(await remove(a).count(), 0);
});

test("取込の旧カードは現在の本文・名前で書き出し、無効な本文や取得失敗時は書き出さない", async t => {
  const { a, key, reset, replace, setRaw, card, message } = await importTabs(t);
  await reset();
  const current = await replace(false);
  const button = card(a).getByText("JSONを書き出す");
  const pending = a.waitForEvent("download");
  await button.click();
  const download = await pending;
  assert.equal(download.suggestedFilename(), current.event.key + ".json");
  assert.deepEqual(JSON.parse(fs.readFileSync(await download.path())), current);
  assert.ok((await message.textContent()).includes(current.event.name));
  await a.evaluate(() => {
    window.downloadAttempts = 0;
    HTMLAnchorElement.prototype.click = () => { window.downloadAttempts++; };
  });
  const valid = JSON.stringify(current);
  for (const value of [null, "{", JSON.stringify(rangeEvent("other", null)), valid]) {
    await setRaw(value);
    if (value === valid) {
      await a.evaluate(key => {
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name === key) throw new DOMException("test", "SecurityError");
          return getItem.call(this, name);
        };
      }, key);
    }
    await button.click();
    assert.match(await message.textContent(), /読み込めません/);
    assert.equal(await a.evaluate(() => window.downloadAttempts), 0);
  }
});

async function activeCache(page) {
  return page.evaluate(async () => (await caches.match(new URL("./active-data", location.href))).text());
}

const personalViews = {
  manual: { tab: "#tab-schedule", cards: "#stage-columns", add: "+追加" },
  memos: { tab: "#tab-memos", cards: "#schedule-memo-list", add: "＋予定を追加" },
};

function personalEntry(id, name, start, end, dayKey = "day1") {
  return { id, dayKey, name, start, end, note: "" };
}

function importedRemovalFixture() {
  const original = rangeEvent("test-remove", null);
  const other = rangeEvent("other-import", null);
  const key = original.event.key;
  const bodyKey = "morimori.custom-event." + key;
  const originalRaw = JSON.stringify(original, null, 2);
  const retained = {
    "morimori.custom-event.other-import": JSON.stringify(other, null, 2),
    [`gg_fes_acts_${key}`]: '{ "day1:main-stage:artist-a:10:00": 1 }',
    [`morimori_adjustments_${key}`]: JSON.stringify({ acts: { [firstAdjustment]: { startOffset: 5 } }, stages: {} }, null, 2),
    [`morimori_manual_${key}`]: JSON.stringify([personalEntry("manual", "手入力の予定", "12:00", "12:30")], null, 2),
    [`morimori_memos_${key}`]: JSON.stringify([personalEntry("memo", "保存したメモ", "13:00", "13:30")], null, 2),
    "gg_fes_acts_other-import": "{ }",
    "morimori_memos_other-import": "[ ]",
  };
  const seed = async page => {
    await page.evaluate(values => Object.assign(localStorage, values), { ...retained, [bodyKey]: originalRaw });
    await page.reload();
  };
  const checkStorage = async (page, raw) => {
    const expected = raw === null ? retained : { ...retained, [bodyKey]: raw };
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), expected);
  };
  const card = page => page.locator("#imported-events article").filter({ hasText: key });
  const removeAll = page => card(page).getByRole("button", { name: "取込JSONと個人設定を削除する" });
  const confirm = async (page, accept, includeSettings = false) => {
    const pending = page.waitForEvent("dialog");
    const click = (includeSettings ? removeAll(page) : card(page).getByRole("button", { name: /削除$/ })).click();
    const dialog = await pending;
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    await click;
    return dialog.message();
  };
  const values = { ...retained, [bodyKey]: originalRaw };
  const targets = Object.keys(values).filter(name => name.endsWith(key));
  return { original, originalRaw, card, seed, checkStorage, confirm, removeAll, values, targets };
}

for (const [failure, response] of [
  ["HTTP 503", { status: 503 }],
  ["不正JSON", { body: "{" }],
  ["空カタログ", { json: { events: [] } }],
  ["オフライン", null],
]) {
  test(`取込時のカタログ障害（${failure}）で取込を中止し再試行を案内する`, async t => {
    const catalogPath = "data/event-catalog.json";
    const overrides = rangeCatalog(rangeEvent("builtin", null));
    const healthyCatalog = overrides.get(catalogPath);
    const { page } = await rangePage(t, overrides);
    const { original, originalRaw, card, checkStorage, values } = importedRemovalFixture();
    const bodyKey = "morimori.custom-event." + original.event.key;
    const replacement = rangeEvent(original.event.key, customRange);
    replacement.event.name = "再試行で保存するイベント";
    const message = page.locator("#import-message");
    const context = page.context();
    let failing = false;
    let failAfterApproval = false;
    let dialogs = 0;
    await page.route(`**/${catalogPath}`, async route => {
      if (failing) {
        if (response) return route.fulfill({ contentType: "application/json", ...response });
        await context.setOffline(true);
      }
      await route.continue();
    });
    page.on("dialog", dialog => {
      dialogs += 1;
      if (failAfterApproval) failing = true;
      return dialog.accept();
    });
    await page.evaluate(values => Object.assign(localStorage, values), values);

    const phases = ["新規取込", "置換確認前", "置換承認後"];
    const notices = [];
    for (const phase of phases) {
      const before = phase === "新規取込" ? null : originalRaw;
      await page.evaluate(([key, raw]) => {
        if (raw === null) localStorage.removeItem(key);
        else localStorage.setItem(key, raw);
      }, [bodyKey, before]);
      await page.reload();
      await page.locator("#builtin-events article").first().waitFor();
      const beforeDialogs = dialogs;
      failAfterApproval = phase === "置換承認後";
      failing = !failAfterApproval;
      await importEvent(page, replacement);
      await message.waitFor();
      notices.push({ phase, text: await message.textContent() });
      assert.equal(dialogs - beforeDialogs, Number(failAfterApproval), phase);
      if (!response) assert.equal(await page.evaluate(() => navigator.onLine), false, phase);
      await checkStorage(page, before);
      assert.equal(await card(page).count(), Number(before !== null), phase);

      failing = false;
      failAfterApproval = false;
      if (!response) await context.setOffline(false);
      if (phase === "新規取込" && response?.status === 503) {
        overrides.set(catalogPath, rangeCatalog(original).get(catalogPath));
        await importEvent(page, replacement);
        await message.filter({ hasText: "収録済みイベントと重複しています" }).waitFor();
        await checkStorage(page, before);
        assert.equal(dialogs, beforeDialogs);
        overrides.set(catalogPath, healthyCatalog);
      }
      await importEvent(page, replacement);
      await message.filter({ hasText: "追加しました" }).waitFor();
      assert.equal(dialogs - beforeDialogs, Number(phase === "置換承認後") + Number(before !== null), phase);
      await page.reload();
      await page.locator("#imported-events article").filter({ hasText: replacement.event.name }).waitFor();
      await checkStorage(page, JSON.stringify(replacement));
    }
    assert.deepEqual(notices, phases.map(phase => ({
      phase,
      text: "収録済みイベントとの重複を確認できなかったため、取込を中止しました。時間をおいて、もう一度ファイルを選択してください。",
    })));
  });
}

test("取込JSONの通常削除は取消・再取込を通じて個人設定4種の原文を残す", async t => {
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin", null)));
  const { original, originalRaw, card, seed, checkStorage, confirm } = importedRemovalFixture();
  const message = page.locator("#import-message");
  await seed(page);
  await confirm(page, false);
  await checkStorage(page, originalRaw);

  const label = await card(page).getByRole("button", { name: /削除$/ }).textContent();
  const prompt = await confirm(page, true);
  await message.filter({ hasText: "削除しました" }).waitFor();
  await checkStorage(page, null);
  assert.equal(label, "取込JSONを削除");
  assert.match(prompt, /test-remove.*取込JSON.*削除しますか？/);
  assert.match(prompt, /★・調整・手入力・予定メモ.*残ります/);
  await page.reload();
  assert.equal(await card(page).count(), 0);

  const changed = structuredClone(original);
  changed.event.name = "test-remove 更新版";
  Object.assign(changed.schedule.day1["main-stage"][0], { start: "11:00", end: "11:25" });
  for (const [data, matched] of [[original, true], [changed, false]]) {
    await importEvent(page, data);
    await message.filter({ hasText: "追加しました" }).waitFor();
    await card(page).getByRole("link", { name: "タイテを開く" }).click();
    await checkTimetable(page, data);
    const act = page.locator("#stage-columns .cursor-pointer").first();
    assert.equal(await act.locator(".fa-star").count(), Number(matched));
    assert.match(await act.textContent(), matched ? /10:05-10:25/ : /11:00-11:25/);
    await page.locator("#stage-columns").getByText("手入力の予定", { exact: true }).waitFor();
    await page.locator("#tab-memos").click();
    await page.locator("#schedule-memo-list").getByText("保存したメモ", { exact: true }).waitFor();
    await checkStorage(page, JSON.stringify(data));
    if (matched) {
      await page.goto(base + "events.html");
      await confirm(page, true);
      await message.filter({ hasText: "削除しました" }).waitFor();
      await checkStorage(page, null);
    }
  }
});

for (const catalogAvailable of [true, false]) {
  const scenario = catalogAvailable ? "同キー収録" : "カタログ取得不能";
  test(`取込JSONの通常削除は${scenario}でも個人設定を残す`, async t => {
    const { original, card, seed, checkStorage, confirm, removeAll } = importedRemovalFixture();
    const builtin = rangeEvent(original.event.key, null);
    builtin.event.name = "同じキーの収録イベント";
    const { page } = await rangePage(t, rangeCatalog(builtin));
    const builtinCard = page.locator("#builtin-events article").filter({ hasText: builtin.event.name });
    if (!catalogAvailable) {
      await page.route("**/data/event-catalog.json", route => route.fulfill({ status: 503 }));
    }
    await seed(page);
    if (catalogAvailable) await builtinCard.waitFor();
    else await page.locator("#builtin-events").getByText("イベント一覧を読み込めません。").waitFor();
    assert.equal(await removeAll(page).count(), 0);
    await confirm(page, true);
    await page.locator("#import-message").filter({ hasText: "削除しました" }).waitFor();
    await checkStorage(page, null);
    await page.reload();
    assert.equal(await card(page).count(), 0);
    if (catalogAvailable) {
      await builtinCard.getByRole("link", { name: "タイテを開く" }).click();
      await checkTimetable(page, builtin);
      await checkStorage(page, null);
    }
  });
}

async function traceRemoval(page, failAt) {
  await page.evaluate(failAt => {
    window.removals = [];
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      removals.push(key);
      if (removals.length === failAt) throw new DOMException("test", "SecurityError");
      return remove.call(this, key);
    };
  }, failAt);
}

test("取込削除の例外時はその場で止め、残ったカードから再承認して完了できる", async t => {
  const { page } = await rangePage(t, rangeCatalog(rangeEvent("builtin", null)));
  const { seed, card, confirm, values, targets } = importedRemovalFixture();
  const message = page.locator("#import-message");
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [includeSettings, failAt] of [[false, 1], [true, 1], [true, 3], [true, 5]]) {
    await seed(page);
    const order = includeSettings ? targets : targets.slice(-1);
    await traceRemoval(page, failAt);
    await confirm(page, true, includeSettings);
    await page.waitForFunction(() => removals.length > 0);
    assert.deepEqual(errors, []);
    await message.waitFor();
    const text = await message.innerText();
    assert.doesNotMatch(text, /削除しました/);
    assert.match(text, /残っている.*取込JSON.*再試行/);
    if (failAt > 1) assert.match(text, /削除済み.*★・調整/);
    assert.deepEqual(await page.evaluate(() => removals), order.slice(0, failAt));
    const expected = { ...values };
    for (const key of order.slice(0, failAt - 1)) delete expected[key];
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), expected);
    await card(page).waitFor();
    await page.reload();
    await card(page).waitFor();
    await confirm(page, false, includeSettings);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), expected);
    await confirm(page, true, includeSettings);
    await message.filter({ hasText: "削除しました" }).waitFor();
    for (const key of order) delete expected[key];
    await page.reload();
    assert.equal(await card(page).count(), 0);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), expected);
  }
});

test("取込JSONと個人設定の明示削除は取消可能で、再取込でも4設定が戻らない", async t => {
  const { page } = await rangePage(t, rangeCatalog(rangeEvent("builtin", null)));
  const { original, seed, confirm, card, removeAll, values, targets } = importedRemovalFixture();
  await seed(page);
  await page.locator("#builtin-events article").waitFor();
  assert.equal(await removeAll(page).count(), 1);
  const prompt = await confirm(page, false, true);
  assert.match(prompt, /test-remove.*取込JSON.*★・調整・手入力・予定メモ.*削除/);
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), values);
  await traceRemoval(page);
  await confirm(page, true, true);
  await page.locator("#import-message").filter({ hasText: "削除しました" }).waitFor();
  assert.deepEqual(await page.evaluate(() => removals), targets);
  for (const key of targets) delete values[key];
  await page.reload();
  assert.equal(await card(page).count(), 0);
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), values);
  const changed = structuredClone(original);
  changed.artists[0].name = "更新した出演者";
  for (const data of [original, changed]) {
    if (data === changed) page.once("dialog", dialog => dialog.accept());
    await importEvent(page, data);
    await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
    await page.reload();
    await card(page).getByRole("link", { name: "タイテを開く" }).click();
    await checkTimetable(page, data);
    const act = page.locator("#stage-columns .cursor-pointer").first();
    assert.equal(await act.locator(".fa-star").count(), 0);
    assert.match(await act.textContent(), /10:00-10:25/);
    assert.equal(await page.locator("#stage-columns").getByText("手入力の予定", { exact: true }).count(), 0);
    await page.locator("#tab-memos").click();
    assert.equal(await page.locator("#schedule-memo-list").getByText("保存したメモ", { exact: true }).count(), 0);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { ...values, [targets.at(-1)]: JSON.stringify(data) });
    await page.goBack();
  }
});

test("明示削除の承認後に収録重複や判定不能になったら通常削除へ切り替えない", async t => {
  const { original, seed, removeAll, confirm, values, checkStorage } = importedRemovalFixture();
  const path = "data/event-catalog.json";
  const overrides = rangeCatalog(rangeEvent("builtin"));
  const initial = overrides.get(path);
  const { page } = await rangePage(t, overrides);
  for (const catalog of [rangeCatalog(original).get(path), "{", '{"events":[]}']) {
    overrides.set(path, initial);
    await seed(page);
    await removeAll(page).waitFor();
    await traceRemoval(page);
    overrides.set(path, catalog);
    await confirm(page, true, true);
    const message = page.locator("#import-message");
    await message.filter({ hasText: "中止" }).waitFor();
    assert.match(await message.innerText(), catalog.includes("test-remove") ? /重複して/ : /確認できない/);
    assert.equal(await removeAll(page).count(), 0);
    assert.deepEqual(await page.evaluate(() => removals), []);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), values);
    await confirm(page, true);
    await message.filter({ hasText: "削除しました" }).waitFor();
    await checkStorage(page, null);
  }
});

test("明示削除の確認中・収録再照合中に別タブが本文や4設定を変更すると何も消さない", async t => {
  const { seed, removeAll, values, targets } = importedRemovalFixture();
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  const other = await page.context().newPage();
  await other.goto(base + "events.html");
  const update = (key, value) => other.evaluate(([key, value]) => {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }, [key, value]);
  for (const [index, key] of [...targets, targets[0], targets[1]].entries()) {
    await seed(page);
    if (index === 5) await update(key, null);
    await traceRemoval(page);
    const expected = { ...values, [key]: values[key] + " " };
    if (index === 6) delete expected[key];
    const change = () => update(key, expected[key] ?? null);
    await removeAll(page).waitFor();
    if (index % 2 === 0) await page.route("**/data/event-catalog.json", async route => {
      await change();
      await route.continue();
    }, { times: 1 });
    const pending = page.waitForEvent("dialog");
    const click = removeAll(page).click();
    const dialog = await pending;
    if (index % 2) await change();
    await dialog.accept();
    await click;
    await page.locator("#import-message").filter({ hasText: /変更.*中止.*再試行/ }).waitFor();
    assert.deepEqual(await page.evaluate(() => removals), []);
    assert.deepEqual(await other.evaluate(() => ({ ...localStorage })), expected);
  }
});

test("明示削除は承認前・承認直後・収録再照合後の設定読取例外で全件を保護する", async t => {
  const { seed, removeAll, values, targets } = importedRemovalFixture();
  const { page } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  for (const failAt of [1, 2, 3]) {
    await seed(page);
    await traceRemoval(page);
    await page.evaluate(([key, failAt]) => {
      const get = Storage.prototype.getItem;
      let count = 0;
      Storage.prototype.getItem = function (name) {
        if (key === name && ++count === failAt) throw new DOMException("test", "SecurityError");
        return get.call(this, name);
      };
    }, [targets[3], failAt]);
    let dialogs = 0;
    const accept = dialog => { dialogs++; return dialog.accept(); };
    page.on("dialog", accept);
    await removeAll(page).click();
    await page.locator("#import-message").filter({ hasText: /確認でき.*中止/ }).waitFor();
    page.off("dialog", accept);
    assert.equal(dialogs, Number(failAt !== 1));
    assert.deepEqual(await page.evaluate(() => removals), []);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), values);
  }
});

test("明示削除の途中で本文変更・設定再作成を検知したら次の設定も削除しない", async t => {
  const { seed, confirm, values, targets } = importedRemovalFixture();
  const { page } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  for (const key of [targets[0], targets.at(-1)]) {
    await seed(page);
    await traceRemoval(page);
    const newRaw = values[key] + " ";
    await page.evaluate(([key, raw]) => {
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (name) {
        remove.call(this, name);
        if (removals.length === 1) localStorage.setItem(key, raw);
      };
    }, [key, newRaw]);
    await confirm(page, true, true);
    await page.locator("#import-message").filter({ hasText: /変更.*中止.*再試行/ }).waitFor();
    const expected = { ...values };
    delete expected[targets[0]];
    expected[key] = newRaw;
    assert.deepEqual(await page.evaluate(() => removals), targets.slice(0, 1));
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), expected);
  }
});

test("取込削除後に列挙・個別読取が失敗したら空表示と成功通知を出さず読めるカードを残す", async t => {
  const { seed, confirm, card, values, targets } = importedRemovalFixture();
  const { page } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  for (const mode of ["列挙", "個別", "削除後"]) {
    await seed(page);
    await traceRemoval(page, mode === "削除後" ? undefined : 1);
    await page.evaluate(([mode, bodyKey]) => {
      const key = Storage.prototype.key;
      const get = Storage.prototype.getItem;
      Storage.prototype.key = function (index) {
        if (removals.length && mode !== "個別") throw new DOMException("test", "SecurityError");
        return key.call(this, index);
      };
      Storage.prototype.getItem = function (name) {
        if (removals.length && mode === "個別" && name === bodyKey) throw new DOMException("test", "SecurityError");
        return get.call(this, name);
      };
    }, [mode, targets.at(-1)]);
    await confirm(page, true);
    await page.locator("#imported-events [role=alert]").waitFor();
    assert.equal(await page.locator("#no-imported-events").isVisible(), false);
    assert.equal(await card(page).count(), 0);
    assert.equal(await page.locator("#imported-events article").count(), Number(mode === "個別"));
    const text = await page.locator("#import-message").innerText();
    assert.doesNotMatch(text, /削除しました/);
    assert.match(text, /確認できない項目.*取込一覧.*再読み込み/);
    if (mode === "個別") assert.match(text, /確認できない項目.*取込JSON/);
    if (mode === "削除後") delete values[targets.at(-1)];
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), values);
    await page.reload();
    assert.equal(await card(page).count(), Number(mode !== "削除後"));
  }
});

test("明示削除で本文だけが残ったときは別タブの編集中の予定メモが復活しない", async t => {
  const { original, seed, confirm, targets, values } = importedRemovalFixture();
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  await seed(page);
  const other = await page.context().newPage();
  await other.goto(base + "?event=" + original.event.key + "&source=imported");
  await checkTimetable(other, original);
  await fillPersonalDraft(other, "memos", "未保存", "保存したメモ");
  await traceRemoval(page, 5);
  await confirm(page, true, true);
  await page.locator("#import-message").filter({ hasText: /削除済み.*予定メモ.*残っている.*取込JSON/ }).waitFor();
  await submitPersonal(other);
  await other.locator("#alert-text").filter({ hasText: /別のタブ.*再読み込み/ }).waitFor();
  await checkPersonalDraft(other, "未保存");
  for (const key of targets.slice(0, 4)) delete values[key];
  assert.deepEqual(await other.evaluate(() => ({ ...localStorage })), values);
  await confirm(page, true, true);
  await page.locator("#import-message").filter({ hasText: "削除しました" }).waitFor();
  assert.deepEqual(await page.evaluate(() => removals), [...targets, targets.at(-1)]);
});

async function personalPage(t, entries) {
  const event = rangeEvent("personal-test", customRange);
  event.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  event.schedule.day2 = event.schedule.day1;
  const { page, base } = await rangePage(t, rangeCatalog(event));
  const keys = Object.keys(personalViews).map(kind => `morimori_${kind}_${event.event.key}`);
  const originals = entries.map(list => JSON.stringify(list, null, 2));
  await page.evaluate(({ keys, originals }) => {
    keys.forEach((key, i) => localStorage.setItem(key, originals[i]));
  }, { keys, originals });
  await page.goto(base + "?event=" + event.event.key);
  const ready = () => checkTimetable(page, event, 540, 1260);
  await ready();
  return {
    page, keys, originals, ready,
    stored: () => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys),
  };
}

async function shortManualPage(t, entries = [[], []]) {
  const { page, ready, stored } = await personalPage(t, entries);
  await page.setViewportSize({ width: 320, height: 844 });
  const columns = page.locator("#stage-columns");
  const addButton = columns.getByRole("button", { name: "+追加", exact: true });
  const card = name => columns.locator(`button[title^="${name} ("]`);
  const modal = page.locator("#manual-entry-modal");
  const nameInput = page.locator("#manual-entry-name");
  const startInput = page.locator("#manual-entry-start");
  const endInput = page.locator("#manual-entry-end");
  const noteInput = page.locator("#manual-entry-note");
  const cancel = modal.getByRole("button", { name: "キャンセル", exact: true });
  const save = async () => {
    await modal.getByRole("button", { name: "保存", exact: true }).click();
    await modal.waitFor({ state: "hidden" });
  };
  const add = async ({ name, start, end, note = "" }) => {
    await addButton.click();
    await nameInput.fill(name);
    await startInput.fill(start);
    await endInput.fill(end);
    await noteInput.fill(note);
    await save();
    await card(name).waitFor();
  };
  const open = async (entry, lower = false) => {
    const target = card(entry.name);
    const [x, y] = await cardCenter(target);
    const rect = await target.boundingBox();
    await page.mouse.click(x, lower ? rect.y + rect.height - 2 : y);
    await modal.waitFor();
    assert.deepEqual(await Promise.all([nameInput.inputValue(), startInput.inputValue(), endInput.inputValue()]),
      [entry.name, entry.start, entry.end], `${entry.name}の${lower ? "下部" : "中央"}を押した編集対象`);
  };
  return { page, ready, stored, columns, card, add, open, cancel, save, nameInput, noteInput };
}

async function checkManualText(card, entry) {
  for (const label of [entry.name, `${entry.start}–${entry.end}`]) {
    const { bounds, textBounds, rects } = await card.getByText(label, { exact: true }).evaluate(el => {
      const range = new Range();
      range.selectNodeContents(el);
      return {
        bounds: el.closest("button").getBoundingClientRect().toJSON(),
        textBounds: el.getBoundingClientRect().toJSON(),
        rects: [...range.getClientRects()].map(rect => rect.toJSON()),
      };
    });
    assert.ok(textBounds.height > 0 && rects.length > 0 && rects.every(rect =>
      rect.width > 0 && rect.height > 0 && rect.left >= textBounds.left - 1 && rect.right <= textBounds.right + 1 &&
      rect.left > bounds.left && rect.right < bounds.right && rect.top > bounds.top && rect.bottom < bounds.bottom),
    `${label}の文字が枠内に表示される: ${JSON.stringify({ bounds, textBounds, rects })}`);
  }
}

test("全体表の単独の短い手入力予定は狭幅と再読込後も名前・時刻を枠内に表示する", async t => {
  const { page, ready, card, add, open, cancel, noteInput } = await shortManualPage(t);
  const entries = [
    { name: "帰りの集合", start: "20:55", end: "21:00", note: "出口前に集合" },
    { name: "休憩場所", start: "10:20", end: "10:30" },
    { name: "移動予定", start: "10:45", end: "11:00" },
  ];
  for (const entry of entries) await add(entry);
  for (const reload of [false, true]) {
    if (reload) {
      await page.reload();
      await ready();
    }
    await page.evaluate(() => document.fonts.ready);
    for (const [i, entry] of entries.entries()) {
      const target = card(entry.name);
      await checkActStart(target, [715, 80, 105][i]);
      await checkManualText(target, entry);
      await open(entry, i === 0);
      assert.equal(await noteInput.inputValue(), entry.note ?? "");
      if (entry.note) assert.ok((await target.getAttribute("title")).includes(entry.note));
      await cancel.click();
    }
  }
});

test("全体表の隣接・同時開始の短い手入力予定は中央と下部で押した予定を編集できる", async t => {
  const otherDay = personalEntry("next-day", "別日の予定", "10:00", "10:05", "day2");
  const memo = personalEntry("memo", "予定メモの本文", "10:00", "10:05");
  const { page, ready, stored, columns, card, add, open, cancel, save, nameInput } =
    await shortManualPage(t, [[otherDay], [memo]]);
  const [first, next, sameStartA, sameStartB, normal, nextNormal] = [
    { name: "朝の集合", start: "10:00", end: "10:05" },
    { name: "入場待ち", start: "10:05", end: "10:10" },
    { name: "特典交換", start: "10:30", end: "10:35" },
    { name: "受付確認", start: "10:30", end: "10:40" },
    { name: "昼食休憩", start: "11:00", end: "11:20" },
    { name: "移動時間", start: "11:20", end: "11:40" },
  ];
  for (const entry of [normal, nextNormal]) await add(entry);
  const beforeOverlap = await checkGridWidths(page);
  for (const entry of [first, next, sameStartA, sameStartB]) await add(entry);
  const [originals, originalMemos] = await stored();
  await page.evaluate(() => document.fonts.ready);
  for (const [a, b] of [[first, next], [sameStartA, sameStartB]]) {
    for (const entry of [a, b]) {
      for (const lower of [false, true]) {
        await open(entry, lower);
        await cancel.click();
      }
      await checkManualText(card(entry.name), entry);
    }
    await checkActSeparation(card(a.name), card(b.name));
  }
  await checkActSeparation(card(normal.name), card(nextNormal.name));
  const afterOverlap = await checkGridWidths(page);
  const manualWidth = afterOverlap.columns.at(-1);
  assert.ok(manualWidth > beforeOverlap.columns.at(-1));
  for (const entry of [normal, nextNormal]) {
    const rect = await card(entry.name).boundingBox();
    assert.ok(rect.width >= manualWidth - 5);
    await checkManualText(card(entry.name), entry);
  }
  assert.equal(await columns.locator(".cursor-pointer").count(), 1);

  const renamed = { ...first, name: "変更後の集合" };
  await open(first, true);
  await nameInput.fill(renamed.name);
  await save();
  await page.reload();
  await ready();
  const [saved, savedMemos] = await stored();
  assert.deepEqual(JSON.parse(saved), JSON.parse(originals).map(entry =>
    entry.name === first.name ? { ...entry, name: renamed.name } : entry));
  assert.equal(savedMemos, originalMemos);
  await open(renamed, true);
  await cancel.click();

  await page.locator("#day-day2-btn").click();
  await card(otherDay.name).waitFor();
  assert.equal(await columns.locator("button[title]").count(), 1);
  await page.locator("#day-day1-btn").click();
  await card(renamed.name).waitFor();
  assert.equal(await columns.locator("button[title]").count(), 6);
  assert.equal(await card(otherDay.name).count(), 0);
  await page.locator("#tab-memos").click();
  await page.locator("#schedule-memo-list").getByText(memo.name, { exact: true }).waitFor();
});

for (const [kind, { tab, cards, add }] of Object.entries(personalViews)) {
  for (const action of ["追加", "改名", "削除"]) {
    test(`縮小版で予定を${action}しても非表示の予定を保ち、元版の再取込で復元する（${kind}）`, async t => {
      const { page, base } = await rangePage(t, new Map());
      const original = rangeEvent("personal-import", { start: "09:00", end: "22:00" });
      original.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
      original.schedule.day2 = original.schedule.day1;
      const reduced = rangeEvent(original.event.key, { start: "10:00", end: "12:00" });
      reduced.event.name = "縮小版";
      const current = { ...personalEntry("current", "対象", "10:00", "10:25"), note: "本文" };
      const entries = [
        { ...personalEntry("early", "開始前", "09:00", "10:05"), note: "保持する\n本文" },
        current,
        { id: "later", dayKey: "day2", name: "翌日", start: "10:35", end: "10:55" },
        personalEntry("late", "終了後", "11:55", "12:05"),
      ];
      const key = name => `morimori_${name}_${original.event.key}`;
      const raw = JSON.stringify(entries, null, 2);
      const expected = { [key("manual")]: raw, [key("memos")]: raw };
      const stored = () => page.evaluate(keys => Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)])),
        Object.keys(expected));
      const open = async data => {
        await page.goto(base + "events.html");
        page.once("dialog", dialog => dialog.accept());
        await importEvent(page, data);
        await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
        await page.locator("#imported-events article").getByText("タイテを開く").click();
        await checkTimetable(page, data, ...(data === reduced ? [600, 720] : [540, 1320]));
      };
      const list = page.locator(cards);
      const checkCards = async names => {
        await page.locator(tab).click();
        const labels = list.locator(kind === "manual" ? "button[title*='タップして編集・削除'] .font-black" : "button .font-black");
        assert.deepEqual((await labels.allTextContents()).sort(), names.sort());
      };
      await importEvent(page, original);
      await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
      await page.evaluate(values => Object.assign(localStorage, values), expected);
      await open(reduced);
      await checkCards(["対象"]);
      assert.deepEqual(await stored(), expected);

      const modal = page.locator("#manual-entry-modal");
      const next = [...entries];
      if (action === "追加") {
        await page.getByRole("button", { name: add, exact: true }).click();
        await page.locator("#manual-entry-name").fill("新規");
        await page.locator("#manual-entry-start").fill("11:45");
        await page.locator("#manual-entry-end").fill("12:00");
        await submitPersonal(page);
        await modal.waitFor({ state: "hidden" });
        const { id } = JSON.parse((await stored())[key(kind)]).at(-1);
        assert.ok(id && !entries.some(entry => entry.id === id));
        next.push(personalEntry(id, "新規", "11:45", "12:00"));
      } else {
        await list.getByText("対象", { exact: true }).click();
        if (action === "改名") {
          await page.locator("#manual-entry-name").fill("変更後");
          await submitPersonal(page);
          next[1] = { ...current, name: "変更後" };
        } else {
          page.once("dialog", dialog => dialog.accept());
          await page.locator("#manual-entry-delete").click();
          next.splice(1, 1);
        }
        await modal.waitFor({ state: "hidden" });
      }
      expected[key(kind)] = JSON.stringify(next);
      assert.deepEqual(await stored(), expected);
      const visible = next.filter(entry => ["対象", "変更後", "新規"].includes(entry.name));
      await checkCards(visible.map(entry => entry.name));
      if (action === "追加") {
        await list.getByText("新規", { exact: true }).click();
        await page.locator("#manual-entry-note").fill("連続変更");
        await submitPersonal(page);
        await modal.waitFor({ state: "hidden" });
        next.at(-1).note = "連続変更";
        expected[key(kind)] = JSON.stringify(next);
        await page.reload();
        await checkTimetable(page, reduced, 600, 720);
        await checkCards(["対象", "新規"]);
        assert.deepEqual(await stored(), expected);
      }
      await open(original);
      await checkCards(next.filter(entry => entry.dayKey === "day1").map(entry => entry.name));
      await page.locator("#day-day2-btn").click();
      await checkCards(["翌日"]);
      assert.deepEqual(await stored(), expected);
    });
  }

  test(`予定の書込失敗と再試行後も非表示の重複IDを残し、編集・削除を拒否する（${kind}）`, async t => {
    const entries = [
      personalEntry("duplicate", "重複", "10:00", "10:25"),
      personalEntry("unique", "変更対象", "11:00", "11:25"),
      personalEntry("duplicate", "非表示", "21:00", "21:25"),
    ];
    const { page, keys, originals, stored } = await personalPage(t, [entries, entries]);
    const index = Object.keys(personalViews).indexOf(kind);
    const list = page.locator(cards);
    await page.locator(tab).click();
    const checkDuplicate = async () => {
      await list.getByText("重複", { exact: true }).click();
      await page.locator("#alert-text").filter({ hasText: "予定を特定できない" }).waitFor();
      assert.equal(await page.locator("#manual-entry-modal").isVisible(), false);
      await page.locator('[data-action="dismissAlert"]').click();
    };
    await checkDuplicate();
    await fillPersonalDraft(page, kind, "再試行", "変更対象");
    await page.evaluate(key => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (name, value) {
        if (name !== key) return setItem.call(this, name, value);
        Storage.prototype.setItem = setItem;
        throw new DOMException("full", "QuotaExceededError");
      };
    }, keys[index]);
    await submitPersonal(page);
    await page.locator("#alert-text").filter({ hasText: "保存できませんでした" }).waitFor();
    await checkPersonalDraft(page, "再試行");
    assert.equal(await list.getByText("変更対象", { exact: true }).count(), 1);
    assert.deepEqual(await stored(), originals);
    await submitPersonal(page);
    await page.locator("#manual-entry-modal").waitFor({ state: "hidden" });
    await list.getByText("再試行", { exact: true }).waitFor();
    const expected = [...originals];
    const updated = { ...personalEntry("unique", "再試行", "12:05", "12:30"), note: "入力中の本文" };
    expected[index] = JSON.stringify([entries[0], updated, entries[2]]);
    assert.deepEqual(await stored(), expected);
    await checkDuplicate();
    assert.deepEqual(await stored(), expected);
  });
}

test("手入力・予定メモの空IDや重複IDは選択したカードの操作を中断し原文を保つ", async t => {
  const entries = [
    personalEntry("same", "one", "10:00", "10:25"),
    personalEntry("same", "two", "11:00", "11:25"),
    personalEntry("cross-day", "前日の予定", "12:00", "12:25"),
    personalEntry("cross-day", "翌日の予定", "12:00", "12:25", "day2"),
    personalEntry("", "空IDの予定", "13:00", "13:25"),
    personalEntry("range", "表示時間内の予定", "14:00", "14:25"),
    personalEntry("range", "表示時間外の予定", "21:00", "21:25"),
  ];
  const { page, originals, ready, stored } = await personalPage(t, [entries, entries]);
  const modal = page.locator("#manual-entry-modal");
  const nameInput = page.locator("#manual-entry-name");
  const toast = page.locator("#custom-alert.opacity-100");

  for (const kind of ["memos", "manual"]) {
    const { tab, cards } = personalViews[kind];
    await page.locator(tab).click();
    const list = page.locator(cards);
    assert.equal(await list.getByText("表示時間外の予定", { exact: true }).count(), 0);
    for (const [name, day] of [["two", "day1"], ["空IDの予定", "day1"], ["表示時間内の予定", "day1"], ["翌日の予定", "day2"]]) {
      await page.locator(`#day-${day}-btn`).click();
      await list.getByText(name, { exact: true }).click();
      assert.equal(await modal.isVisible() ? await nameInput.inputValue() : null, null, `${kind} ${name}`);
      await toast.filter({ hasText: "予定を特定できないため、編集・削除できません。" }).waitFor();
      await toast.locator('[data-action="dismissAlert"]').click();
      assert.deepEqual(await stored(), originals);
    }
  }
  await page.reload();
  await ready();
  assert.deepEqual(await stored(), originals);
});

test("手入力と予定メモのIDが一致していても種類ごとに追加・編集・削除できる", async t => {
  const entries = Object.keys(personalViews).map(kind => [
    personalEntry("shared", `${kind}の予定`, "10:00", "10:25"),
    personalEntry("day2", `${kind}の別日の予定`, "11:00", "11:25", "day2"),
  ]);
  const { page, originals, ready, stored } = await personalPage(t, entries);
  const expected = [...originals];
  const modal = page.locator("#manual-entry-modal");
  const nameInput = page.locator("#manual-entry-name");
  const save = modal.getByRole("button", { name: "保存", exact: true });
  const remove = modal.getByRole("button", { name: "削除", exact: true });

  for (const [i, [kind, { tab, cards, add }]] of Object.entries(personalViews).entries()) {
    await page.locator(tab).click();
    const list = page.locator(cards);
    const [existing, otherDay] = entries[i];
    await list.getByText(existing.name, { exact: true }).click();
    assert.equal(await nameInput.inputValue(), existing.name);
    const edited = { ...existing, name: `${kind}の更新後` };
    await nameInput.fill(edited.name);
    await save.click();
    await modal.waitFor({ state: "hidden" });
    await list.getByText(edited.name, { exact: true }).waitFor();
    expected[i] = JSON.stringify([edited, otherDay]);
    assert.deepEqual(await stored(), expected);

    await page.reload();
    await ready();
    await page.locator(tab).click();
    assert.equal(await list.getByText(otherDay.name, { exact: true }).count(), 0);
    await list.getByText(edited.name, { exact: true }).click();
    for (const accept of [false, true]) {
      const pending = page.waitForEvent("dialog");
      const click = remove.click();
      const dialog = await pending;
      assert.equal(dialog.message(), "この予定を削除しますか？");
      await (accept ? dialog.accept() : dialog.dismiss());
      await click;
      if (accept) {
        await modal.waitFor({ state: "hidden" });
        expected[i] = JSON.stringify([otherDay]);
      }
      assert.equal(await modal.isVisible(), !accept);
      assert.deepEqual(await stored(), expected);
    }

    await page.getByRole("button", { name: add, exact: true }).click();
    assert.equal(await remove.isVisible(), false);
    await nameInput.fill(`${kind}の新規追加`);
    await save.click();
    await modal.waitFor({ state: "hidden" });
    await list.getByText(`${kind}の新規追加`, { exact: true }).waitFor();
    expected[i] = (await stored())[i];
    const [remaining, added, ...extra] = JSON.parse(expected[i]);
    assert.deepEqual(remaining, otherDay);
    assert.deepEqual(extra, []);
    assert.ok(added.id && !["shared", otherDay.id].includes(added.id));
    assert.equal(added.dayKey, "day1");
    assert.equal(added.name, `${kind}の新規追加`);
    assert.deepEqual(await stored(), expected);
  }

  await page.reload();
  await ready();
  assert.deepEqual(await stored(), expected);
});

for (const [kind, { tab, cards, add }] of Object.entries(personalViews)) {
  test(`低い画面で共通フォームをホイールとクリックで操作できる (${kind})`, async t => {
    const entries = Object.keys(personalViews).map(key => [
      personalEntry("keep", `${key}の残す予定`, "10:00", "10:25"),
    ]);
    const { page, originals, ready, stored } = await personalPage(t, entries);
    const index = Object.keys(personalViews).indexOf(kind);
    const otherIndex = 1 - index;
    const tabButton = page.locator(tab);
    const addButton = page.getByRole("button", { name: add, exact: true });
    const card = name => page.locator(cards).getByRole("button").filter({ hasText: name });
    const modal = page.locator("#manual-entry-modal");
    const form = modal.locator("form");
    const nameInput = form.locator("#manual-entry-name");
    const noteInput = form.locator("#manual-entry-note");
    const button = name => form.getByRole("button", { name, exact: true });
    const checkFocus = async opener => {
      await modal.waitFor({ state: "hidden" });
      assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    };
    const openDraft = async (opener, name, height = 256) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await tabButton.click();
      await opener.click();
      await nameInput.fill(name);
      await noteInput.fill("入力中の本文");
      const tall = await form.boundingBox();
      assert.ok(tall.y >= 0 && tall.y + tall.height <= 844);
      assert.equal(await form.evaluate(el => el.scrollHeight - el.clientHeight), 0);
      await page.setViewportSize({ width: 568, height });
      const low = await form.boundingBox();
      assert.ok(low.y > 0 && low.y + low.height < height,
        `フォームは余白を含めて表示領域に収まる: ${JSON.stringify(low)}`);
    };
    const wheel = async direction => {
      const { x, y, width, height } = await form.boundingBox();
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.wheel(0, direction * 600);
      await page.waitForFunction(direction => {
        const el = document.getElementById("manual-entry-form");
        return direction > 0
          ? el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 1
          : el.scrollTop === 0;
      }, direction);
    };
    const clickVisible = async name => {
      const target = button(name);
      const { x, y, width, height } = await target.boundingBox();
      const bounds = await form.boundingBox();
      assert.ok(y >= bounds.y && y + height <= bounds.y + bounds.height, name);
      const point = { x: x + width / 2, y: y + height / 2 };
      assert.equal(await target.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point),
        true, name);
      await page.mouse.click(point.x, point.y);
    };

    await openDraft(addButton, "閉じて破棄");
    assert.equal(await page.locator("main").evaluate(el => el.inert), true);
    await tabButton.focus();
    assert.equal(await tabButton.evaluate(el => el === document.activeElement), false);
    await wheel(1);
    await wheel(-1);
    await clickVisible("閉じる");
    await checkFocus(addButton);
    assert.deepEqual(await stored(), originals);

    await openDraft(addButton, "低画面で追加");
    await wheel(1);
    await clickVisible("保存");
    await modal.waitFor({ state: "hidden" });
    const added = card("低画面で追加");
    await added.waitFor();
    const afterAdd = await stored();
    const [kept, created, ...extra] = JSON.parse(afterAdd[index]);
    assert.deepEqual(kept, entries[index][0]);
    assert.equal(created.name, "低画面で追加");
    assert.equal(created.note, "入力中の本文");
    assert.deepEqual(extra, []);
    assert.equal(afterAdd[otherIndex], originals[otherIndex]);
    await page.reload();
    await ready();
    await tabButton.click();
    await added.waitFor();
    assert.deepEqual(await stored(), afterAdd);

    await openDraft(added, "キャンセルで破棄");
    await wheel(1);
    await clickVisible("キャンセル");
    await checkFocus(added);
    assert.deepEqual(await stored(), afterAdd);

    await openDraft(added, "編集を閉じて破棄");
    await wheel(1);
    await wheel(-1);
    await clickVisible("閉じる");
    await checkFocus(added);
    assert.deepEqual(await stored(), afterAdd);

    await openDraft(added, "背景クリックで破棄", 320);
    await page.mouse.click(5, 5);
    await checkFocus(added);
    assert.equal(await page.locator("main").evaluate(el => el.inert), false);
    assert.deepEqual(await stored(), afterAdd);

    await openDraft(added, "低画面で改名");
    await wheel(1);
    await clickVisible("保存");
    await checkFocus(tabButton);
    const renamed = card("低画面で改名");
    await renamed.waitFor();
    const afterRename = [...afterAdd];
    afterRename[index] = JSON.stringify([kept, { ...created, name: "低画面で改名" }]);
    assert.deepEqual(await stored(), afterRename);
    await page.reload();
    await ready();
    await tabButton.click();
    await renamed.waitFor();
    assert.deepEqual(await stored(), afterRename);

    await openDraft(renamed, "削除確認中の下書き");
    await wheel(1);
    for (const accept of [false, true]) {
      const confirmation = page.waitForEvent("dialog").then(async dialog => {
        const message = dialog.message();
        await (accept ? dialog.accept() : dialog.dismiss());
        assert.equal(message, "この予定を削除しますか？");
      });
      await Promise.all([confirmation, clickVisible("削除")]);
      if (!accept) {
        assert.equal(await modal.isVisible(), true);
        assert.equal(await nameInput.inputValue(), "削除確認中の下書き");
        assert.equal(await noteInput.inputValue(), "入力中の本文");
        assert.deepEqual(await stored(), afterRename);
      }
    }
    await checkFocus(tabButton);
    assert.equal(await renamed.count(), 0);
    await card(kept.name).waitFor();
    const afterDelete = [...originals];
    afterDelete[index] = JSON.stringify([kept]);
    assert.deepEqual(await stored(), afterDelete);
  });
}

for (const [kind, { tab, cards, add }] of Object.entries(personalViews)) {
  test(`分単位の予定を有効な初期値と任意の分で追加し、再読込で復元する（${kind}）`, async t => {
    const ranges = [
      { start: "09:02", end: "21:03", axis: [540, 1320], initial: ["12:00", "12:25"] },
      { start: "12:02", end: "12:32", axis: [720, 780], initial: ["12:02", "12:30"] },
      { start: "09:00", end: "12:03", axis: [540, 780], initial: ["11:45", "12:03"] },
      { start: "00:00", end: "00:01", axis: [0, 60], initial: ["00:00", "00:01"] },
      { start: "23:55", end: "23:59", axis: [1380, 1439], initial: ["23:55", "23:59"] },
      { start: "09:00", end: "22:00", axis: [540, 1320], initial: ["12:00", "12:25"] },
    ];
    const events = ranges.map(({ start, end }, i) => {
      const event = rangeEvent(`personal-minute-${i}`, { start, end });
      Object.assign(event.schedule.day1["main-stage"][0], { start, end });
      return event;
    });
    const { page, base } = await rangePage(t, rangeCatalog(...events));
    const modal = page.locator("#manual-entry-modal");
    const nameInput = modal.locator("#manual-entry-name");
    const startInput = modal.locator("#manual-entry-start");
    const endInput = modal.locator("#manual-entry-end");
    const timeValues = () => Promise.all([startInput.inputValue(), endInput.inputValue()]);
    const addButton = page.getByRole("button", { name: add, exact: true });

    for (const [i, event] of events.entries()) {
      const { start, end, axis, initial } = ranges[i];
      await page.goto(base + "?event=" + event.event.key);
      await checkTimetable(page, event, ...axis);
      await page.locator(tab).click();
      await addButton.click();
      assert.deepEqual(await timeValues(), initial, `${start}〜${end}の初期値`);
      const expected = [{ name: "初期値で追加", start: initial[0], end: initial[1] }];
      await nameInput.fill(expected[0].name);
      await submitPersonal(page);
      assert.deepEqual(await Promise.all([startInput, endInput].map(input =>
        input.evaluate(el => el.validity.stepMismatch))), [false, false], `${start}〜${end}の初期値で送信`);
      await modal.waitFor({ state: "hidden" });

      if (start === "09:00" && end === "22:00") {
        const entry = { name: "任意の分で追加", start: "12:01", end: "12:24" };
        await addButton.click();
        await nameInput.fill(entry.name);
        await startInput.fill(entry.start);
        await endInput.fill(entry.end);
        await submitPersonal(page);
        await modal.waitFor({ state: "hidden" });
        expected.push(entry);
      }

      await page.reload();
      await checkTimetable(page, event, ...axis);
      const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)),
        `morimori_${kind}_${event.event.key}`);
      assert.deepEqual(saved.map(({ name, start, end }) => ({ name, start, end })), expected);
      await page.locator(tab).click();
      for (const entry of expected) {
        await page.locator(cards).getByText(entry.name, { exact: true }).click();
        assert.deepEqual(await timeValues(), [entry.start, entry.end]);
        await modal.getByRole("button", { name: "キャンセル" }).click();
      }
    }
  });

  test(`分単位の予定は同キー再取込後も改名でき、不正な時刻は保存しない（${kind}）`, async t => {
    const { page, base } = await rangePage(t, new Map());
    const original = rangeEvent("personal-minute-import", { start: "09:02", end: "21:03" });
    const replacement = rangeEvent(original.event.key, { start: "09:00", end: "22:00" });
    replacement.event.name = "時刻範囲を変更した版";
    const openVersion = async event => {
      await page.goto(base + "events.html");
      if (event === replacement) page.once("dialog", dialog => dialog.accept());
      await importEvent(page, event);
      await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
      await page.locator("#imported-events article").getByText("タイテを開く").click();
      await checkTimetable(page, event, 540, 1320);
      await page.locator(tab).click();
    };
    const modal = page.locator("#manual-entry-modal");
    const nameInput = modal.locator("#manual-entry-name");
    const startInput = modal.locator("#manual-entry-start");
    const endInput = modal.locator("#manual-entry-end");
    const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)),
      `morimori_${kind}_${original.event.key}`);
    const card = name => page.locator(cards).getByText(name, { exact: true });

    await openVersion(original);
    await page.getByRole("button", { name: add, exact: true }).click();
    await nameInput.fill("旧版で追加");
    await startInput.fill("10:02");
    await endInput.fill("10:27");
    await submitPersonal(page);
    await modal.waitFor({ state: "hidden" });
    const [entry] = await stored();
    assert.deepEqual([entry.start, entry.end], ["10:02", "10:27"]);

    await openVersion(replacement);
    await card(entry.name).click();
    assert.deepEqual([await startInput.inputValue(), await endInput.inputValue()], [entry.start, entry.end]);
    const renamed = { ...entry, name: "新版で改名" };
    await nameInput.fill(renamed.name);
    await submitPersonal(page);
    assert.deepEqual(await Promise.all([startInput, endInput].map(input =>
      input.evaluate(el => el.validity.stepMismatch))), [false, false], "時刻を変えずに改名");
    await modal.waitFor({ state: "hidden" });
    await page.reload();
    await checkTimetable(page, replacement, 540, 1320);
    assert.deepEqual(await stored(), [renamed]);
    await page.locator(tab).click();
    await card(renamed.name).click();
    assert.deepEqual([await startInput.inputValue(), await endInput.inputValue()], [entry.start, entry.end]);

    await nameInput.fill("拒否する更新");
    for (const [start, end] of [
      ["08:59", "10:27"], ["10:02", "22:01"], ["", "10:27"], ["10:02", ""],
      ["10:02", "10:02"], ["10:27", "10:02"],
    ]) {
      await startInput.fill(start);
      await endInput.fill(end);
      await submitPersonal(page);
      assert.equal(await modal.isVisible(), true, `${start}〜${end}の編集を拒否`);
      assert.deepEqual(await stored(), [renamed]);
    }
  });
}

test("予定メモの編集開始後に保存先でIDが重複した場合も更新と削除を中断する", async t => {
  const entry = personalEntry("one", "編集中", "10:00", "10:25");
  const { page, keys, originals, stored } = await personalPage(t, [[], [entry]]);
  await page.locator("#tab-memos").click();
  await page.locator("#schedule-memo-list").getByText(entry.name, { exact: true }).click();
  await page.locator("#manual-entry-name").fill("更新しない");
  const raw = JSON.stringify([entry, { ...entry, name: "別日の重複", dayKey: "day2" }], null, 2);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [keys[1], raw]);
  const modal = page.locator("#manual-entry-modal");
  const toast = page.locator("#custom-alert.opacity-100");
  let dialogs = 0;
  page.on("dialog", async dialog => {
    dialogs += 1;
    await dialog.accept();
  });

  for (const name of ["保存", "削除"]) {
    await modal.getByRole("button", { name, exact: true }).click();
    assert.deepEqual(await stored(), [originals[0], raw]);
    await toast.filter({ hasText: "予定を特定できないため、編集・削除できません。" }).waitFor();
    await toast.locator('[data-action="dismissAlert"]').click();
    assert.equal(await modal.isVisible(), true);
    assert.equal(dialogs, 0);
  }
});

test("格納キーと本文キーが違う取込を一覧とタイテから除外し、保存原文を保つ", async t => {
  const builtin = rangeEvent("first", null);
  const { page, base } = await rangePage(t, rangeCatalog(builtin, rangeEvent("second", null)));
  const right = rangeEvent("b", null);
  right.event.name = "right";
  const wrong = rangeEvent("b", null);
  wrong.event.name = "wrong";
  const saved = [
    ["morimori.custom-event.a", JSON.stringify(wrong, null, 2)],
    ["morimori.custom-event.b", JSON.stringify(right, null, 2)],
    ["gg_fes_acts_b", '{ "day1:main-stage:artist-a:10:00": 2 }'],
  ];
  await page.evaluate(entries => entries.forEach(([key, value]) => localStorage.setItem(key, value)), saved);
  const checkStorage = async () => assert.deepEqual(
    await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), saved.map(([key]) => key)),
    saved.map(([, value]) => value),
  );

  await page.reload();
  const cards = page.locator("#imported-events article");
  assert.deepEqual(await cards.locator("a").evaluateAll(links => links.map(link => link.getAttribute("href"))),
    ["./index.html?event=b&source=imported"]);
  const rightCard = cards.filter({ hasText: "right" });
  assert.equal(await rightCard.getByRole("button", { name: "取込JSONを削除", exact: true }).count(), 1);
  const pendingDownload = page.waitForEvent("download");
  await rightCard.getByRole("button", { name: "JSONを書き出す" }).click();
  const download = await pendingDownload;
  assert.equal(download.suggestedFilename(), "b.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(await download.path())), right);

  await rightCard.getByRole("link", { name: "タイテを開く" }).click();
  await checkTimetable(page, right);
  await page.reload();
  await checkTimetable(page, right);
  const stars = page.locator("#stage-columns .fa-star");
  assert.equal(await stars.count(), 2);

  await page.goto(base + "index.html?event=a");
  await checkTimetable(page, builtin);
  assert.equal(await stars.count(), 0);
  await checkStorage();

  await page.goto(base + "events.html");
  const pendingDialog = page.waitForEvent("dialog");
  const upload = importEvent(page, rangeEvent("a", null));
  const dialog = await pendingDialog;
  assert.equal(dialog.type(), "confirm");
  assert.match(dialog.message(), /「a」.*置き換え/);
  await dialog.dismiss();
  await upload;
  await checkStorage();
});

for (const offline of [true, false]) {
  const failure = offline ? "オフラインでカタログだけが未保存" : "カタログが503・不正JSON・検証エラー";
  test(`${failure}でも取込カードから開け、再読込でも★を復元する`, async t => {
    const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin", null)), offline ? "allow" : "block");
    if (offline) {
      await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
    }
    assert.equal(await page.locator("#builtin-events a").getAttribute("href"), "./index.html?event=builtin");
    const data = rangeEvent("my-test", null);
    await importEvent(page, data);
    const link = page.locator("#imported-events a");
    await link.click();
    await checkTimetable(page, data);
    await page.locator("#stage-columns .cursor-pointer").first().click();
    await page.locator("#stage-columns .fa-star").waitFor();
    const saved = () => page.evaluate(() => [
      localStorage.getItem("morimori.custom-event.my-test"), localStorage.getItem("gg_fes_acts_my-test"),
    ]);
    const before = await saved();
    assert.equal(before[0], JSON.stringify(data));
    assert.ok(before[1]);

    if (offline) {
      assert.ok(await page.evaluate(async name => (await caches.open(name)).delete("./data/event-catalog.json"),
        await activeCache(page)));
      await page.context().setOffline(true);
    }
    const failures = offline ? [null] : [{ status: 503 }, { body: "{" }, { json: { events: [] } }];
    for (const response of failures) {
      if (response) await page.route("**/data/event-catalog.json", route => route.fulfill(response));
      await page.goto(base + "events.html");
      await page.locator("#offline-storage-summary").filter({ hasText: "保存状態を確認できませんでした" }).waitFor();
      assert.match(await page.locator("#imported-events").innerText(), /重複を確認でき.*個人設定.*復旧/);
      const download = page.waitForEvent("download");
      await page.getByText("JSONを書き出す", { exact: true }).click();
      assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path())), data);
      await link.click();
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await checkTimetable(page, data);
        assert.equal(new URL(page.url()).searchParams.get("source"), "imported");
        const imported = await page.evaluate(async () => (await import("./js/timetable/model.js")).state.activeEventIsImported);
        assert.equal(imported, true);
        assert.equal(await page.locator("#stage-columns .fa-star").count(), 1);
        assert.equal(await page.locator("#check-event-updates").evaluate(button => button.hidden), true);
        assert.match(await page.locator("#setting-notice").innerText(), /重複を確認でき.*個人設定.*復旧/);
        await page.locator("#stage-columns .cursor-pointer").first().click();
        await page.locator("#alert-text").filter({ hasText: /確認でき.*個人設定/ }).waitFor();
        assert.equal(await page.locator("#stage-columns .fa-star").count(), 1);
        assert.deepEqual(await saved(), before);
      }
      if (response) await page.unroute("**/data/event-catalog.json");
    }
    if (!offline) {
      await page.locator("#stage-columns .cursor-pointer").first().click();
      await page.locator("#stage-columns .fa-star").nth(1).waitFor();
      assert.equal(await page.locator("#setting-notice").isVisible(), false);
    }
  });
}

const timetableListLink = "header .timetable-header-actions a";

async function checkStartupFocus(page, listIsVisible = true) {
  for (const key of ["Tab", "Shift+Tab"]) {
    let reachedList = false;
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press(key);
      const target = await page.evaluate(() => {
        const element = document.activeElement;
        if (element === document.body) return "body";
        if (element.matches("#data-load-error a[href='./events.html']")) return "list";
        return element.id || element.tagName;
      });
      assert.ok(target === "body" || (listIsVisible && target === "list"), `${key}: ${target}`);
      reachedList ||= target === "list";
    }
    assert.equal(reachedList, listIsVisible, key);
  }
  for (const selector of [timetableListLink, "#tab-list", "#schedule-mode-my", "#time-slider"]) {
    const control = page.locator(selector);
    await control.focus();
    assert.equal(await control.evaluate(el => el === document.activeElement), false, selector);
  }
}

async function checkReadyFocus(page) {
  const panel = page.locator("#data-load-error");
  assert.equal(await panel.isVisible(), false);
  for (const selector of ["#day-day1-btn", timetableListLink]) {
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(selector).evaluate(el => el === document.activeElement), true, selector);
  }
  const tab = page.locator("#tab-list");
  await tab.focus();
  assert.equal(await tab.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  await page.locator("#artist-directory").waitFor();
}

test("T-010 カタログ障害時は狭幅で一覧へ戻って取込を選べ、配信復旧後は収録を開ける", async t => {
  const builtin = rangeEvent("builtin", null);
  const base = await startServer(t, rangeCatalog(builtin));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", hasTouch: true, viewport: { width: 320, height: 568 } });
  page.setDefaultTimeout(5000);
  const { original, originalRaw, seed, card, checkStorage } = importedRemovalFixture();
  await page.goto(base + "events.html");
  await seed(page);
  const catalogPath = "**/data/event-catalog.json";
  await page.route(catalogPath, route => route.fulfill({ status: 503 }));

  const url = base + "index.html?event=builtin";
  for (const method of ["Enter", "tap"]) {
    await page.goto(url);
    const panel = page.locator("#data-load-error[role=alert]");
    assert.match(await panel.innerText(), /ページを初期化できませんでした。\s*イベント一覧を読み込めません/);
    const list = panel.getByRole("link", { name: "イベント一覧" });
    await list.waitFor();
    await checkStartupFocus(page);
    if (method === "Enter") {
      for (let step = 0; step < 4 && !await list.evaluate(el => el === document.activeElement); step++) {
        await page.keyboard.press("Tab");
      }
      assert.equal(await list.evaluate(el => el === document.activeElement), true);
    }
    await Promise.all([
      page.waitForURL(base + "events.html"),
      method === "Enter" ? page.keyboard.press("Enter") : list.tap(),
    ]);
  }

  const openImport = card(page).getByRole("link", { name: "タイテを開く" });
  assert.match(await openImport.getAttribute("href"), /source=imported$/);
  await openImport.tap();
  await checkTimetable(page, original);
  await checkReadyFocus(page);
  assert.deepEqual(await page.evaluate(async () => {
    const { state } = await import("./js/timetable/model.js");
    return [state.activeEventIsImported, Object.values(state.scheduleAdjustments.acts)[0].startOffset,
      state.manualEntries[0].name, state.scheduleMemos[0].name];
  }), [true, 5, "手入力の予定", "保存したメモ"]);
  await page.locator("#tab-schedule").click();
  assert.equal(await page.locator("#stage-columns .fa-star").count(), 1);
  await checkStorage(page, originalRaw);

  await page.goto(url);
  await page.locator("#data-load-error[role=alert]").waitFor();
  await page.unroute(catalogPath);
  await page.reload();
  await checkTimetable(page, builtin);
  await checkReadyFocus(page);
});

for (const moduleMissing of [true, false]) {
  const waitMs = moduleMissing ? 8000 : 20000;
  test(`T-010 ${waitMs / 1000}秒の起動案内で一覧へ戻れ、初回読込中はタイテを操作できない`, async t => {
    const data = rangeEvent("startup", null);
    const { page, base } = await rangePage(t, rangeCatalog(data));
    const time = Date.UTC(2026, 0, 1);
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 1000);
    if (moduleMissing) {
      await page.route("**/js/timetable/app.js", route => route.abort());
    } else {
      await page.addInitScript(() => {
        const fetchData = window.fetch.bind(window);
        window.fetch = async (url, options) => {
          if (url === "./data/event-catalog.json") await new Promise(resolve => { window.resumeCatalog = resolve; });
          return fetchData(url, options);
        };
      });
    }
    await page.goto(base + "index.html");
    if (!moduleMissing) await page.waitForFunction(() => window.resumeCatalog);
    const panel = page.locator("#data-load-error");
    await page.clock.fastForward(waitMs - 1);
    assert.match(await panel.innerText(), /イベントデータを読み込んでいます/);
    await checkStartupFocus(page, false);
    await page.clock.fastForward(1);
    const reason = moduleMissing ? /JavaScriptを読み込めません.*再読み込み/s : /初期化に時間がかかっています.*再読み込み/s;
    assert.match(await panel.innerText(), reason);
    const list = panel.getByRole("link", { name: "イベント一覧" });
    await list.waitFor();
    await checkStartupFocus(page);
    if (moduleMissing) {
      await list.click();
      await page.waitForURL(base + "events.html");
    } else {
      await list.focus();
      await page.evaluate(() => window.resumeCatalog());
      await checkTimetable(page, data);
      await checkReadyFocus(page);
    }
  });
}

test("カタログ障害時は取込の明示と有効な本文キーの一致がなければ元のエラーを表示する", async t => {
  const { page, base } = await rangePage(t, new Map());
  const data = rangeEvent("my-test", null);
  await importEvent(page, data);
  await page.locator("#imported-events a").waitFor();
  await page.route("**/data/event-catalog.json", route => route.fulfill({ status: 503 }));
  const checkError = async query => {
    await page.goto(base + "index.html?" + query);
    assert.match(await page.locator("#data-load-error[role=alert]").textContent(), /イベント一覧を読み込めません/);
  };
  for (const query of ["", "event=my-test&source=builtin", "source=imported",
    "event=&source=imported", "event=unknown&source=imported"]) {
    await checkError(query);
  }
  for (const raw of ["{", JSON.stringify(rangeEvent("broken", true)), JSON.stringify(rangeEvent("other", null))]) {
    await page.evaluate(text => localStorage.setItem("morimori.custom-event.broken", text), raw);
    await checkError("event=broken&source=imported");
  }
  await checkError("event=my-test");
  await page.unroute("**/data/event-catalog.json");
  await page.reload();
  await checkTimetable(page, data);
});

test("カタログが正常なら取込カードでも同キーの収録を優先し、収録本文の失敗を隠さない", async t => {
  const builtin = rangeEvent("my-test", null);
  builtin.event.name = "後から収録";
  const overrides = rangeCatalog(rangeEvent("first", null));
  const { page, base } = await rangePage(t, overrides);
  await importEvent(page, rangeEvent("my-test", null));
  await page.locator("#imported-events a").waitFor();
  for (const [file, body] of rangeCatalog(builtin)) overrides.set(file, body);
  await page.reload();
  await page.locator("#imported-events a").click();
  await checkTimetable(page, builtin);
  for (const [body, reason] of [
    [null, /HTTP 404/], ["{", /JSON/], [JSON.stringify(rangeEvent("my-test", true)), /event.timeRange/],
    [JSON.stringify(rangeEvent("other", null)), /一致しません/],
  ]) {
    if (body === null) overrides.delete("data/my-test.json");
    else overrides.set("data/my-test.json", body);
    await page.reload();
    const panel = page.locator("#data-load-error[role=alert]");
    assert.match(await panel.textContent(), reason);
    const list = panel.getByRole("link", { name: "イベント一覧" });
    await list.waitFor();
    await checkStartupFocus(page);
  }
});

for (const offline of [false, true]) {
  test(`起動時の本文パス変更は旧本文の${offline ? "通信断" : "404"}から同じ収録を開く`, async t => {
    const { page, overrides } = await comparisonPage(t);
    await page.evaluate(id => localStorage.gg_fes_acts_first = JSON.stringify({ [id]: 1 }), selectionC);
    const context = page.context();
    const starting = await context.newPage();
    await starting.addInitScript(() => {
      const fetchData = window.fetch.bind(window);
      window.startupRequests = [];
      window.fetch = async (url, options) => {
        window.startupRequests.push(url);
        if (url === "./data/first.json") {
          await new Promise(resolve => { window.resumeOldBody = resolve; });
        }
        return fetchData(url, options);
      };
    });
    await starting.goto(page.url(), { waitUntil: "commit" });
    await starting.waitForFunction(() => window.resumeOldBody);

    const updated = rangeEvent("first");
    updated.event.name = "パス変更後の収録";
    updated.artists[0].name = "更新後の出演枠";
    const events = JSON.parse(overrides.get("data/event-catalog.json")).events;
    Object.assign(events[0], { name: updated.event.name, dataUrl: "./data/first-moved.json" });
    overrides.set("data/event-catalog.json", JSON.stringify({ events }));
    overrides.set("data/first-moved.json", JSON.stringify(updated));
    overrides.delete("data/first.json");
    const previous = await activeCache(page);
    assert.match(await checkUpdates(page), /再読み込み/);
    assert.equal(await page.evaluate(name => caches.has(name), previous), false);
    await context.setOffline(offline);
    await starting.evaluate(() => window.resumeOldBody());

    const checkNewTimetable = async () => {
      await checkTimetable(starting, updated);
      assert.equal(await starting.locator("#event-name-display").innerText(), updated.event.name);
      const act = starting.locator("#stage-columns .cursor-pointer");
      assert.equal(await act.count(), 1);
      assert.match(await act.innerText(), /更新後の出演枠/);
      assert.equal(await act.locator(".fa-star").count(), 1);
    };
    await checkNewTimetable();
    assert.deepEqual(await starting.evaluate(() => window.startupRequests), [
      "./data/event-catalog.json", "./data/first.json", "./data/event-catalog.json", "./data/first-moved.json",
    ]);
    await context.setOffline(false);
    assert.match(await checkUpdates(starting), /最新です/);
    assert.equal(await starting.locator("#reload-updated-event").isVisible(), false);
    await context.setOffline(true);
    await starting.reload();
    await checkNewTimetable();
  });
}

test("起動時の本文パス変更は一度だけ照合し、失敗時は収録の最初のエラーを表示する", async t => {
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("first"), rangeEvent("second")));
  const imported = rangeEvent("first");
  imported.event.name = "同キーの取込";
  await page.evaluate(raw => localStorage.setItem("morimori.custom-event.first", raw), JSON.stringify(imported));

  const catalogPath = "event-catalog.json";
  const oldPath = "first.json";
  const newPath = "first-moved.json";
  const other = { key: "second", name: "別キー", dataUrl: "./data/second.json" };
  const first = { key: "first", name: "旧収録", dataUrl: `./data/${oldPath}` };
  const moved = { ...first, name: "移動した収録", dataUrl: `./data/${newPath}` };
  const initialCatalog = JSON.stringify({ events: [first, other] });
  const refreshed = item => JSON.stringify({ events: item ? [other, item] : [other] });
  const valid = JSON.stringify(rangeEvent("first"));
  const invalid = JSON.stringify(rangeEvent("first", true));
  const wrongKey = JSON.stringify(rangeEvent("second"));
  const originalError = /旧収録のJSONを読み込めません \(HTTP 404\)/;
  for (const scenario of [
    { name: "同パス", catalog: refreshed(first) },
    { name: "同じパスの別表記", catalog: refreshed({ ...first, dataUrl: `data/${oldPath}` }) },
    { name: "再照合がHTTP失敗", catalog: 503 },
    { name: "再照合が不正カタログ", catalog: "{" },
    { name: "掲載終了", catalog: refreshed(null) },
    { name: "新パスがHTTP失敗", next: 503 },
    { name: "新パスが不正JSON", next: "{" },
    { name: "新パスが検証不合格", next: invalid },
    { name: "新パスがキー不一致", next: wrongKey },
    { name: "初回本文が不正JSON", body: "{", error: /JSON/ },
    { name: "初回本文が検証不合格", body: invalid, error: /event\.timeRange/ },
    { name: "初回本文がキー不一致", body: wrongKey, error: /event\.keyが一致しません/ },
  ]) {
    await t.test(scenario.name, async () => {
      const requests = [];
      const handle = async route => {
        const file = new URL(route.request().url()).pathname.split("/").at(-1);
        requests.push(file);
        const response = {
          [catalogPath]: requests.length === 1 ? initialCatalog : scenario.catalog ?? refreshed(moved),
          [oldPath]: scenario.body ?? 404,
          [newPath]: scenario.next ?? valid,
          "second.json": wrongKey,
        }[file];
        await route.fulfill(typeof response === "number" ? { status: response } : { body: response });
      };
      await page.route("**/data/*.json", handle);
      try {
        await page.goto(base + "?event=first&source=imported");
        const alert = page.locator("#data-load-error[role=alert]");
        await alert.waitFor();
        assert.match(await alert.innerText(), scenario.error ?? originalError);
        assert.equal(await page.locator("#stage-columns .cursor-pointer").count(), 0);
        assert.deepEqual(requests, [catalogPath, oldPath,
          ...(!scenario.error ? [catalogPath] : []),
          ...(scenario.next !== undefined ? [newPath] : []),
        ]);
      } finally {
        await page.unroute("**/data/*.json", handle);
      }
    });
  }
});

test("収録更新で後の timeRange が不正なら全件の旧版を維持し、修正後に一括で更新できる", async t => {
  const first = rangeEvent("test-first", null);
  const last = rangeEvent("test-last", undefined);
  const overrides = rangeCatalog(first, last);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
  const previous = await activeCache(page);
  const next = rangeEvent(first.event.key, customRange);
  next.event.name += " 更新後";
  overrides.set("data/test-first.json", JSON.stringify(next));
  await page.goto(base + "?event=test-first");
  for (const range of legacyRanges) {
    overrides.set("data/test-last.json", JSON.stringify(rangeEvent(last.event.key, range)));
    await page.context().setOffline(false);
    await page.locator("#check-event-updates").click();
    await page.locator("#event-update-result").filter({ hasText: "更新を確認できませんでした" }).waitFor();
    assert.equal(await activeCache(page), previous);
    await page.context().setOffline(true);
    await page.reload();
    await checkTimetable(page, first);
    await page.goto(base + "?event=test-last");
    await checkTimetable(page, last);
    await page.goto(base + "?event=test-first");
  }
  const fixed = rangeEvent(last.event.key, customRange);
  overrides.set("data/test-last.json", JSON.stringify(fixed));
  await page.context().setOffline(false);
  await page.locator("#check-event-updates").click();
  await page.locator("#reload-updated-event").waitFor();
  assert.notEqual(await activeCache(page), previous);
  await page.context().setOffline(true);
  await page.reload();
  await checkTimetable(page, next, 540, 1260);
  await page.goto(base + "?event=test-last");
  await checkTimetable(page, fixed, 540, 1260);
});

async function updateWorker(page) {
  const worker = await page.evaluateHandle(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
    return registration.installing;
  });
  await page.waitForFunction(worker => ["activated", "redundant"].includes(worker.state), worker);
  return worker.evaluate(worker => worker.state);
}

async function comparisonPage(t, { retry = false, imported = null } = {}) {
  const first = rangeEvent("first");
  const second = rangeEvent("second");
  const overrides = rangeCatalog(first, second);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
  if (imported) await imported.seed(page);
  if (retry) {
    assert.ok(await page.evaluate(async name => (await caches.open(name)).delete("./data/second.json"),
      await activeCache(page)));
  }
  const url = base + (imported ? "?event=test-remove&source=imported" : "?event=first");
  await page.goto(url);
  await checkTimetable(page, imported?.original ?? first);
  await page.locator(retry ? "#offline-prep-retry" : "#offline-prep-text").filter({
    hasText: retry ? "再試行" : "準備ができています",
  }).waitFor();
  const changeTime = () => {
    first.schedule.day1["main-stage"][0].start = "10:05";
    overrides.set("data/first.json", JSON.stringify(first));
  };
  return { page, overrides, second, changeTime };
}

async function checkUpdates(page) {
  await page.locator("#check-event-updates").click();
  await page.locator("#check-event-updates:enabled").waitFor();
  return page.locator("#event-update-result").innerText();
}

async function checkSavedChange(page, name = "first", time = "10:05") {
  const reload = page.locator("#reload-updated-event");
  assert.match(await page.locator("#event-update-result").innerText(), /再読み込み/);
  assert.ok(await reload.isVisible());
  const checkDisplay = async (expectedName, expectedTime) => {
    await checkTimetable(page, rangeEvent("first"));
    assert.equal(await page.locator("#event-name-display").innerText(), expectedName);
    assert.ok((await page.locator("#stage-columns").innerText()).includes(expectedTime));
  };
  await checkDisplay("first", "10:00");
  await page.context().setOffline(true);
  await Promise.all([page.waitForEvent("domcontentloaded"), reload.click()]);
  await checkDisplay(name, time);
}

for (const [label, path, requested] of [
  ["キーなし", "index.html", ""],
  ["未知キー", "", "&event=unknown"],
  ["明示キー", "index.html", "&event=first"],
]) {
  test(`T-005 更新の再読み込みは表示中の収録とURL指定を維持する（${label}）`, async t => {
    const first = rangeEvent("first");
    const second = rangeEvent("second");
    const added = rangeEvent("added");
    const catalogPath = "data/event-catalog.json";
    const overrides = rangeCatalog(first, second);
    const { page, base } = await rangePage(t, overrides, "allow");
    await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
    const originalUrl = `${base}${path}?from=home&tag=1&tag=2${requested}#timetable`;
    await page.goto(originalUrl);
    await checkTimetable(page, first);

    overrides.set(catalogPath, rangeCatalog(second, first).get(catalogPath));
    assert.match(await checkUpdates(page), /最新です/);
    const reload = page.locator("#reload-updated-event");
    assert.equal(await reload.isVisible(), false);

    first.event.name += " 更新後";
    const updated = rangeCatalog(added, second, first);
    for (const [file, body] of updated) overrides.set(file, body);
    assert.match(await checkUpdates(page), /再読み込み/);
    await page.context().setOffline(true);
    await Promise.all([page.waitForEvent("domcontentloaded", { timeout: 10000 }), reload.click()]);
    assert.ok(await page.locator("#event-name-display").count(), `${page.url()} ${await page.title()}`);
    await checkTimetable(page, first);
    const destination = new URL(page.url());
    assert.equal(destination.pathname, new URL(originalUrl).pathname);
    assert.equal(destination.hash, "#timetable");
    assert.equal(destination.searchParams.get("event"), "first");
    assert.equal(destination.searchParams.get("from"), "home");
    assert.deepEqual(destination.searchParams.getAll("tag"), ["1", "2"]);

    await page.goto(originalUrl);
    await checkTimetable(page, requested === "&event=first" ? first : added);
  });
}

test("T-005 別タブでの掲載終了を次の確認と既に出た再読み込みの押下で案内する", async t => {
  const imported = importedRemovalFixture();
  const first = rangeEvent(imported.original.event.key);
  first.event.name = "掲載中の収録";
  const otherEvent = rangeEvent("second");
  const catalogPath = "data/event-catalog.json";
  const overrides = rangeCatalog(first, otherEvent);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
  await imported.seed(page);
  const originalUrl = `${base}?event=${first.event.key}&source=imported#timetable`;
  const stale = await page.context().newPage();
  stale.setDefaultTimeout(10000);
  for (const tab of [page, stale]) {
    await tab.goto(originalUrl);
    await checkTimetable(tab, first);
  }

  const changed = structuredClone(first);
  changed.event.name += " 更新";
  for (const [file, body] of rangeCatalog(changed, otherEvent)) overrides.set(file, body);
  for (const tab of [page, stale]) assert.match(await checkUpdates(tab), /再読み込み/);

  const updater = await page.context().newPage();
  updater.setDefaultTimeout(10000);
  await updater.goto(base + "?event=second");
  await checkTimetable(updater, otherEvent);
  overrides.set(catalogPath, rangeCatalog(otherEvent).get(catalogPath));
  await checkUpdates(updater);
  await checkUpdates(page);
  const checkEndedNotice = async tab => {
    const result = tab.locator("#event-update-result");
    await result.filter({ hasText: /掲載が終了/ }).waitFor();
    assert.doesNotMatch(await result.innerText(), /保存しました|再読み込み/);
    assert.equal(await tab.locator("#reload-updated-event").isVisible(), false);
    assert.equal(tab.url(), originalUrl);
    await checkTimetable(tab, first);
    await imported.checkStorage(tab, imported.originalRaw);
    const list = result.getByRole("link", { name: "イベント一覧" });
    await list.waitFor();
    return list;
  };
  await checkEndedNotice(page);

  const reload = stale.locator("#reload-updated-event");
  assert.ok(await reload.isVisible());
  await stale.context().setOffline(true);
  // 比較を返さない旧Worker相当では掲載終了と断定せず、もう一度照合できる。
  await stale.evaluate(() => {
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function ({ type }, ports) {
      ServiceWorker.prototype.postMessage = post;
      return post.call(this, { type }, ports);
    };
  });
  await reload.click();
  await stale.locator("#event-update-result").filter({ hasText: "保存状態を確認できませんでした" }).waitFor();
  assert.equal(stale.url(), originalUrl);
  await reload.click();
  const list = await checkEndedNotice(stale);
  await list.click();
  assert.equal(stale.url(), base + "events.html");
  await stale.locator("#builtin-events").getByText(otherEvent.event.name, { exact: true }).waitFor();
  assert.equal(await stale.locator("#builtin-events article").count(), 1);
  await imported.card(stale).locator(`a[href*="source=imported"]`).click();
  await checkTimetable(stale, imported.original);
  await imported.checkStorage(stale, imported.originalRaw);
});

for (const [label, startId, otherTab] of [
  ["同じタブの更新確認", "check-event-updates", false],
  ["同じタブの準備再試行", "offline-prep-retry", false],
  ["別タブの更新確認", "check-event-updates", true],
]) {
  test(`T-005 ${label}で掲載終了を保存中に以前の反映操作で移動しない`, { timeout: 25000 }, async t => {
    const imported = importedRemovalFixture();
    const first = rangeEvent(imported.original.event.key);
    first.event.name = "掲載中の収録";
    const second = rangeEvent("second");
    const catalogPath = "data/event-catalog.json";
    const overrides = rangeCatalog(first, second);
    const { page, base } = await rangePage(t, overrides, "allow");
    await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
    await imported.seed(page);
    const originalUrl = `${base}?event=${first.event.key}&source=imported#timetable`;
    await page.goto(originalUrl);
    await checkTimetable(page, first);

    const changed = structuredClone(first);
    changed.event.name += " 更新";
    for (const [file, body] of rangeCatalog(changed, second)) overrides.set(file, body);
    assert.match(await checkUpdates(page), /再読み込み/);
    const reload = page.locator("#reload-updated-event");
    assert.ok(await reload.isVisible());

    const context = page.context();
    if (startId === "offline-prep-retry") {
      assert.ok(await page.evaluate(async name => (await caches.open(name)).delete("./data/second.json"),
        await activeCache(page)));
      await context.route("**/data/second.json", route => route.abort(), { times: 1 });
      assert.match(await checkUpdates(page), /更新を確認できませんでした/);
      await page.locator("#offline-prep-retry:enabled").waitFor();
      assert.ok(await reload.isEnabled());
    }

    const updater = otherTab ? await context.newPage() : page;
    if (otherTab) {
      updater.setDefaultTimeout(10000);
      await updater.goto(base + "?event=second");
      await checkTimetable(updater, second);
    }
    const [worker] = context.serviceWorkers();
    await worker.evaluate(() => {
      const put = Cache.prototype.put;
      let reached;
      self.t005WritePending = new Promise(resolve => { reached = resolve; });
      const resume = new Promise(resolve => { self.t005ResumeWrite = resolve; });
      Cache.prototype.put = async function (request, response) {
        if (String(request).endsWith("/active-data")) {
          Cache.prototype.put = put;
          reached();
          await resume;
        }
        return put.call(this, request, response);
      };
    });
    overrides.set(catalogPath, rangeCatalog(second).get(catalogPath));
    const result = page.locator("#event-update-result");
    try {
      await updater.locator(`#${startId}`).click();
      await worker.evaluate(() => self.t005WritePending);
      if (otherTab) {
        await reload.click();
        await result.filter({ hasText: "保存状態を確認できませんでした" }).waitFor();
        assert.ok(await reload.isEnabled());
      } else {
        assert.ok(await reload.isDisabled(), "保存中は以前の反映ボタンを無効にする");
        assert.ok(await page.locator("#check-event-updates").isDisabled());
        assert.ok(await page.locator("#offline-prep-retry").isDisabled());
        await reload.dispatchEvent("click");
      }
      assert.equal(page.url(), originalUrl);
      await checkTimetable(page, first);
    } finally {
      await worker.evaluate(() => self.t005ResumeWrite());
    }
    if (otherTab) {
      await updater.locator("#check-event-updates:enabled").waitFor();
      await context.setOffline(true);
      await reload.click();
    }
    await result.filter({ hasText: "掲載が終了しました" }).waitFor();
    assert.equal(await reload.isVisible(), false);
    await result.getByRole("link", { name: "イベント一覧" }).waitFor();
    assert.equal(page.url(), originalUrl);
    await checkTimetable(page, first);
    await imported.checkStorage(page, imported.originalRaw);
  });
}

async function prepareUpdateNavigation(t, withImport) {
  const imported = withImport ? importedRemovalFixture() : null;
  const first = rangeEvent(imported?.original.event.key ?? "first");
  const second = rangeEvent("second");
  const overrides = rangeCatalog(first, second);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
  if (imported) await imported.seed(page);
  const originalUrl = `${base}index.html${imported ? `?event=${first.event.key}&source=imported` : ""}`;
  await page.goto(originalUrl);
  await checkTimetable(page, first);

  const changed = structuredClone(first);
  changed.event.name += " 更新";
  for (const [file, body] of rangeCatalog(second, changed)) overrides.set(file, body);
  assert.match(await checkUpdates(page), /再読み込み/);
  return { page, base, originalUrl, first, changed, second, overrides, imported };
}

async function holdUpdateNavigation(page) {
  const [worker] = page.context().serviceWorkers();
  await worker.evaluate(() => {
    const match = Cache.prototype.match;
    let reached;
    self.t005NavigationPending = new Promise(resolve => { reached = resolve; });
    const resume = new Promise(resolve => { self.t005ResumeNavigation = resolve; });
    self.t005RefreshCount = 0;
    self.addEventListener("message", event => {
      if (event.data?.type === "REFRESH_OFFLINE_CACHE") self.t005RefreshCount++;
    });
    Cache.prototype.match = async function (request, options) {
      if (String(request).endsWith("/index.html")) {
        Cache.prototype.match = match;
        reached();
        await resume;
      }
      return match.call(this, request, options);
    };
  });
  await page.evaluate(() => document.getElementById("reload-updated-event").click());
  await worker.evaluate(async () => {
    let timer;
    try {
      await Promise.race([self.t005NavigationPending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("更新の画面遷移が始まりませんでした")), 5000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  });
  return worker;
}

for (const withImport of [false, true]) {
  test(`T-005 再読み込み開始後は旧画面で更新できない（同キー取込${withImport ? "あり" : "なし"}）`, { timeout: 25000 }, async t => {
    const { page, first, changed, second, overrides, imported } = await prepareUpdateNavigation(t, withImport);
    await page.evaluate(() => {
      // 遷移中はPlaywrightが次の文書を待つ。登録済みのリスナーで旧文書を操作する。
      const channel = new BroadcastChannel("t005-old-document");
      channel.onmessage = () => {
        const ids = ["check-event-updates", "offline-prep-retry", "reload-updated-event"];
        const buttons = ids.map(id => document.getElementById(id));
        const disabled = buttons.map(button => button.disabled);
        for (const button of buttons) button.dispatchEvent(new MouseEvent("click"));
        channel.postMessage(disabled);
        channel.close();
      };
    });
    const worker = await holdUpdateNavigation(page);
    try {
      overrides.set("data/event-catalog.json", rangeCatalog(second).get("data/event-catalog.json"));
      const disabled = await worker.evaluate(() => new Promise((resolve, reject) => {
        const channel = new BroadcastChannel("t005-old-document");
        const timer = setTimeout(() => {
          channel.close();
          reject(new Error("旧画面の操作状態を取得できませんでした"));
        }, 3000);
        channel.onmessage = ({ data }) => {
          clearTimeout(timer);
          channel.close();
          resolve(data);
        };
        channel.postMessage("probe");
      }));
      assert.deepEqual(disabled, [true, true, true]);
      assert.equal(await worker.evaluate(() => self.t005RefreshCount), 0);
    } finally {
      await Promise.all([page.waitForEvent("domcontentloaded"), worker.evaluate(() => self.t005ResumeNavigation())]);
    }
    await checkTimetable(page, changed);
    assert.equal(new URL(page.url()).searchParams.get("event"), first.event.key);

    assert.match(await checkUpdates(page), /掲載が終了しました/);
    await page.locator("#event-update-result").getByRole("link", { name: "イベント一覧" }).waitFor();
    await checkTimetable(page, changed);
    if (imported) await imported.checkStorage(page, imported.originalRaw);
  });
}

test("T-005 再読み込み開始後に別タブが掲載終了を保存しても代わりの予定を開かない", { timeout: 25000 }, async t => {
  const { page, base, originalUrl, second, overrides, imported } = await prepareUpdateNavigation(t, true);
  const updater = await page.context().newPage();
  await updater.goto(`${base}index.html?event=second`);
  await checkTimetable(updater, second);
  const worker = await holdUpdateNavigation(page);
  try {
    overrides.set("data/event-catalog.json", rangeCatalog(second).get("data/event-catalog.json"));
    assert.match(await checkUpdates(updater), /現在表示中のイベントに変更はありません/);
  } finally {
    await Promise.all([page.waitForEvent("domcontentloaded"), worker.evaluate(() => self.t005ResumeNavigation())]);
  }

  const ended = page.getByRole("alert").filter({ hasText: "掲載が終了しました" });
  const list = ended.getByRole("link", { name: "イベント一覧" });
  await list.waitFor({ timeout: 3000 });
  await checkStartupFocus(page);
  assert.equal(page.url(), originalUrl);
  assert.equal(await page.locator("#event-name-display").textContent(), "");
  await imported.checkStorage(page, imported.originalRaw);
  await page.context().setOffline(true);

  // 同じURLの通常起動では、これまでどおり同キーの取込を選べる。
  await updater.goto(originalUrl);
  await checkTimetable(updater, imported.original);
  await list.click();
  await page.locator(`a[href*="event=${imported.original.event.key}&source=imported"]`).click();
  await checkTimetable(page, imported.original);
  await imported.checkStorage(page, imported.originalRaw);
});

for (const [bodyStatus, withImport] of [[200, false], [200, true], [404, true]]) {
  test(`T-005 反映先の本文取得中に掲載終了を保存すると理由を案内する（HTTP ${bodyStatus}・取込${withImport ? "あり" : "なし"}）`, { timeout: 25000 }, async t => {
    const { page, base, originalUrl, first, changed, second, overrides, imported } =
      await prepareUpdateNavigation(t, withImport);
    const updater = await page.context().newPage();
    await updater.goto(`${base}index.html?event=second`);
    await checkTimetable(updater, second);
    const bodyPath = `data/${first.event.key}.json`;
    await page.addInitScript(bodyUrl => {
      const fetchData = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        if (url === bodyUrl) await new Promise(resolve => { window.resumeUpdateBody = resolve; });
        return fetchData(url, options);
      };
    }, `./${bodyPath}`);
    const bodyResponse = page.waitForResponse(`${base}${bodyPath}`);
    await page.locator("#reload-updated-event").click();
    await page.waitForFunction(() => window.resumeUpdateBody);
    try {
      overrides.set("data/event-catalog.json", rangeCatalog(second).get("data/event-catalog.json"));
      if (bodyStatus === 404) overrides.delete(bodyPath);
      assert.match(await checkUpdates(updater), /現在表示中のイベントに変更はありません/);
    } finally {
      await page.evaluate(() => window.resumeUpdateBody());
    }
    assert.equal((await bodyResponse).status(), bodyStatus);

    const ended = page.locator(bodyStatus === 200 ? "#event-update-result" : "#data-load-error[role=alert]")
      .filter({ hasText: "掲載が終了しました" });
    const list = ended.getByRole("link", { name: "イベント一覧" });
    await list.waitFor({ timeout: 3000 });
    assert.equal(await list.getAttribute("href"), "./events.html");
    const expectedUrl = new URL(originalUrl);
    expectedUrl.searchParams.set("event", first.event.key);
    assert.equal(page.url(), expectedUrl.href);
    assert.equal(await page.locator("#reload-updated-event").isVisible(), false);
    if (bodyStatus === 200) {
      await checkTimetable(page, changed);
      assert.equal(await page.locator("#event-name-display").innerText(), changed.event.name);
      const tab = page.locator("#tab-list");
      await tab.focus();
      assert.equal(await tab.evaluate(el => el === document.activeElement), true);
    } else {
      assert.equal(await page.locator("#event-name-display").textContent(), "");
      await checkStartupFocus(page);
    }
    if (imported) await imported.checkStorage(page, imported.originalRaw);
  });
}

test("T-005 再読み込みを中止した画面から再操作できる", { timeout: 25000 }, async t => {
  const { page, originalUrl, first, changed } = await prepareUpdateNavigation(t, false);
  const cdp = await page.context().newCDPSession(page);
  const worker = await holdUpdateNavigation(page);
  try {
    await cdp.send("Page.stopLoading");
    await page.getByText("再読み込みできませんでした。再度お試しください。").waitFor({ timeout: 3000 });
    assert.equal(page.url(), originalUrl);
    await checkTimetable(page, first);
    assert.ok(await page.locator("#check-event-updates").isEnabled());
    assert.ok(await page.locator("#offline-prep-retry").isEnabled());
  } finally {
    await worker.evaluate(() => self.t005ResumeNavigation());
  }
  await Promise.all([page.waitForEvent("domcontentloaded"), page.locator("#reload-updated-event").click()]);
  await checkTimetable(page, changed);
});

test("T-005 反映用の保存状態照会がタイムアウトしても再操作できる", async t => {
  const { page, originalUrl, first, changed } = await prepareUpdateNavigation(t, false);
  await page.evaluate(() => {
    const postMessage = ServiceWorker.prototype.postMessage;
    const setTimer = window.setTimeout;
    ServiceWorker.prototype.postMessage = function (message, transfer) {
      if (message.type === "GET_OFFLINE_STATUS" && message.displayedEvent) {
        ServiceWorker.prototype.postMessage = postMessage;
        return;
      }
      return postMessage.call(this, message, transfer);
    };
    window.setTimeout = function (callback, delay, ...args) {
      if (delay === 20000) {
        window.setTimeout = setTimer;
        delay = 100;
      }
      return setTimer.call(this, callback, delay, ...args);
    };
  });
  const reload = page.locator("#reload-updated-event");
  await reload.click();
  await page.getByText("保存状態を確認できませんでした。再度お試しください。", { exact: false }).waitFor();
  assert.equal(page.url(), originalUrl);
  await checkTimetable(page, first);
  assert.ok(await reload.isEnabled());
  await Promise.all([page.waitForEvent("domcontentloaded"), reload.click()]);
  await checkTimetable(page, changed);
});

test("T-005 Navigation APIがない環境でも遅い遷移を中止して再操作できる", { timeout: 25000 }, async t => {
  const { page, originalUrl, first, changed } = await prepareUpdateNavigation(t, false);
  await page.evaluate(() => {
    Object.defineProperty(window, "navigation", { value: undefined });
    const setTimer = window.setTimeout;
    window.setTimeout = function (callback, delay, ...args) {
      if (delay === 20000 && document.getElementById("event-update-message").textContent.includes("再読み込みしています")) {
        window.setTimeout = setTimer;
        delay = 1500;
      }
      return setTimer.call(this, callback, delay, ...args);
    };
  });
  const worker = await holdUpdateNavigation(page);
  try {
    await page.getByText("再読み込みできませんでした。再度お試しください。").waitFor();
    assert.equal(page.url(), originalUrl);
    await checkTimetable(page, first);
  } finally {
    await worker.evaluate(() => self.t005ResumeNavigation());
  }
  await Promise.all([page.waitForEvent("domcontentloaded"), page.locator("#reload-updated-event").click()]);
  await checkTimetable(page, changed);
});

for (const field of ["項目", "本文"]) {
  test(`表示中の収録は別タブが${field}だけを更新した後も再読み込みを案内する`, async t => {
    const { page, overrides, changeTime } = await comparisonPage(t);
    const other = await page.context().newPage();
    await other.goto(page.url());
    await checkTimetable(other, rangeEvent("first"));
    if (field === "項目") {
      const catalog = JSON.parse(overrides.get("data/event-catalog.json"));
      catalog.events[0].name = "変更後";
      overrides.set("data/event-catalog.json", JSON.stringify(catalog));
    } else changeTime();
    const before = await activeCache(page);
    assert.match(await checkUpdates(other), /再読み込み/);
    assert.notEqual(await activeCache(page), before);
    await checkUpdates(page);
    assert.equal(await activeCache(page), before);
    if (field === "項目") await checkSavedChange(page, "変更後", "10:00");
    else await checkSavedChange(page);
  });
}

test("表示中の収録は確認タイムアウト後の保存を次の確認で検出する", { timeout: 30000 }, async t => {
  const { page, changeTime } = await comparisonPage(t);
  changeTime();
  const before = await activeCache(page);
  await page.clock.install();
  let hold;
  const pending = new Promise(resolve => { hold = resolve; });
  await page.context().route("**/data/second.json", hold, { times: 1 });
  await page.locator("#check-event-updates").click();
  const route = await pending;
  await page.clock.fastForward(30001);
  await page.locator("#event-update-result").filter({ hasText: "更新を確認できませんでした" }).waitFor();
  assert.equal(await activeCache(page), before);
  assert.equal(await page.locator("#reload-updated-event").isVisible(), false);
  await route.continue();
  await page.waitForFunction(async name => !(await caches.has(name)), before);
  await checkUpdates(page);
  await checkSavedChange(page);
});

test("表示中の収録は準備の再試行で保存した変更をすぐ案内する", async t => {
  const { page, changeTime } = await comparisonPage(t, { retry: true });
  changeTime();
  await page.locator("#offline-prep-retry").click();
  await page.locator("#offline-prep-text").filter({ hasText: "準備ができています" }).waitFor();
  await checkSavedChange(page);
});

test("表示中の収録はWorker版更新で先に保存した変更を検出する", async t => {
  const { page, overrides, changeTime } = await comparisonPage(t);
  changeTime();
  overrides.set("sw.js", read("sw.js").toString().replace(/const VERSION = "(\d+)"/,
    (_, version) => `const VERSION = "${Number(version) + 1}"`));
  assert.equal(await updateWorker(page), "activated");
  await checkUpdates(page);
  await checkSavedChange(page);
});

test("表示中の収録は照合中に2度世代が切り替わると最新と断定しない", async t => {
  const { page, changeTime } = await comparisonPage(t);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await checkTimetable(other, rangeEvent("first"));
  const [worker] = page.context().serviceWorkers();
  // 更新前の差分確認は通し、保存後の比較用に取得した本文だけを保留する。
  await worker.evaluate(() => {
    const match = Cache.prototype.match;
    const target = new URL("data/first.json", self.registration.scope).href;
    let count = 0, entered;
    self.readStarted = new Promise(resolve => { entered = resolve; });
    const resumed = new Promise(resolve => { self.resumeRead = resolve; });
    Cache.prototype.match = async function (request, ...args) {
      const response = await match.call(this, request, ...args);
      if (request === target && ++count === 2) {
        Cache.prototype.match = match;
        entered(true);
        await resumed;
      }
      return response;
    };
  });
  await page.locator("#check-event-updates").click();
  assert.ok(await worker.evaluate(() => Promise.race([
    self.readStarted, new Promise(resolve => setTimeout(() => resolve(false), 5000)),
  ])));
  const before = await activeCache(page);
  changeTime();
  await checkUpdates(other);
  assert.notEqual(await activeCache(page), before);
  await checkUpdates(other);
  assert.equal(await activeCache(page), before);
  await worker.evaluate(() => self.resumeRead());
  await page.locator("#check-event-updates:enabled").waitFor();
  assert.doesNotMatch(await page.locator("#event-update-result").innerText(), /最新です|変更はありません/);
  await checkUpdates(page);
  await checkSavedChange(page);
});

test("表示中の収録は同一・他件変更・変更取消と掲載なし・比較情報なしを区別する", async t => {
  const { page, overrides, second, changeTime } = await comparisonPage(t);
  const reload = page.locator("#reload-updated-event");
  assert.match(await checkUpdates(page), /最新です/);
  second.event.name += " 更新";
  overrides.set("data/second.json", JSON.stringify(second));
  assert.match(await checkUpdates(page), /現在表示中のイベントに変更はありません/);
  assert.equal(await reload.isVisible(), false);
  changeTime();
  assert.match(await checkUpdates(page), /再読み込み/);
  overrides.set("data/first.json", JSON.stringify(rangeEvent("first")));
  await checkUpdates(page);
  assert.equal(await reload.isVisible(), false);
  // 以前のWorkerと同様に、比較情報を返さない応答を受け取る。
  await page.evaluate(() => {
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function ({ type }, ports) {
      ServiceWorker.prototype.postMessage = post;
      return post.call(this, { type }, ports);
    };
  });
  assert.doesNotMatch(await checkUpdates(page), /最新です|変更はありません|再読み込み/);
  changeTime();
  assert.match(await checkUpdates(page), /再読み込み/);
  overrides.set("data/event-catalog.json", rangeCatalog(second).get("data/event-catalog.json"));
  assert.doesNotMatch(await checkUpdates(page), /最新です|変更はありません|再読み込み/);
  assert.equal(await reload.isVisible(), false);
  assert.match(await page.locator("#offline-event-cache-text").innerText(), /保存されていません/);
});

test("表示中の取込は準備の再試行で収録と比較せず、原文と4設定を保つ", async t => {
  const imported = importedRemovalFixture();
  const { page, changeTime } = await comparisonPage(t, { retry: true, imported });
  changeTime();
  await page.locator("#offline-prep-retry").click();
  await page.locator("#offline-prep-text").filter({ hasText: "準備ができています" }).waitFor();
  assert.equal(await page.locator("#check-event-updates,#event-update-result,#reload-updated-event").filter({ visible: true }).count(), 0);
  await imported.checkStorage(page, imported.originalRaw);
  await page.context().setOffline(true);
  await page.reload();
  await checkTimetable(page, imported.original);
  await imported.checkStorage(page, imported.originalRaw);
});

async function startLegacyWorker(t) {
  const original = rangeEvent("test-install", null);
  const overrides = rangeCatalog(original);
  // 版25は版番号なしのURLを使い、偽値の timeRange は検証を省略していた。
  const current = read("sw.js").toString();
  const version = Number(current.match(/const VERSION = "(\d+)"/)[1]);
  overrides.set("sw.js", current
    .replace(`VERSION = "${version}"`, 'VERSION = "25"')
    .replace(/importScripts\("\.\/js\/shared\/validation\.js.*?\);/, 'importScripts("./js/shared/validation.js");'));
  const script = "js/shared/validation.js";
  overrides.set(script, read(script).toString() + `
    const strictValidate = EventValidation.validate;
    EventValidation.validate = data => strictValidate(data?.event && !data.event.timeRange
      ? { ...data, event: { ...data.event, timeRange: null } }
      : data);
  `);
  const { page, base } = await rangePage(t, overrides, "allow", { [script]: "public, max-age=600" });
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  const previous = await activeCache(page);
  assert.ok(previous.endsWith(":25:a"));
  assert.deepEqual(await page.evaluate(events => events.map(data => EventValidation.validate(data)),
    legacyRanges.map(range => rangeEvent(original.event.key, range))), [[], [], []]);

  overrides.delete("sw.js");
  overrides.delete(script);
  return { page, base, overrides, original, previous, version };
}

test("旧検証JSの有効期限内でも不正な timeRange でインストールが失敗し、旧版を開けて修正後に移行する", async t => {
  const { page, base, overrides, original, previous, version } = await startLegacyWorker(t);
  overrides.set("data/test-install.json", JSON.stringify(rangeEvent(original.event.key, false)));
  assert.equal(await updateWorker(page), "redundant");
  assert.equal(await activeCache(page), previous);
  await page.context().setOffline(true);
  await page.goto(base + "?event=test-install");
  await checkTimetable(page, original);

  const fixed = rangeEvent(original.event.key, customRange);
  fixed.event.name += " 更新後";
  overrides.set("data/test-install.json", JSON.stringify(fixed));
  await page.context().setOffline(false);
  assert.equal(await updateWorker(page), "activated");
  assert.ok((await activeCache(page)).endsWith(`:${version}:a`));
  await page.context().setOffline(true);
  await page.reload();
  await checkTimetable(page, fixed, 540, 1260);
});

test("旧検証JSの有効期限内に正常に移行した後も不正な timeRange の手動更新を拒否する", async t => {
  const { page, base, overrides, original, version } = await startLegacyWorker(t);
  assert.equal(await updateWorker(page), "activated");
  const active = await activeCache(page);
  assert.ok(active.endsWith(`:${version}:a`));
  await page.goto(base + "?event=test-install");
  await checkTimetable(page, original);

  overrides.set("data/test-install.json", JSON.stringify(rangeEvent(original.event.key, "")));
  await page.locator("#check-event-updates").click();
  const result = page.locator("#event-update-result");
  await result.filter({ hasText: /更新を確認できませんでした|保存しました/ }).waitFor();
  assert.match(await result.textContent(), /更新を確認できませんでした/);
  assert.equal(await activeCache(page), active);
  await page.context().setOffline(true);
  await page.reload();
  await checkTimetable(page, original);
});

async function adjustmentPage(t) {
  const data = rangeEvent("adjust-test");
  const slots = data.schedule.day1["main-stage"];
  slots.push({ ...slots[0], start: "11:00", end: "11:25" });
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const key = "morimori_adjustments_adjust-test";
  const open = async (raw, ...bounds) => {
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [key, raw]);
    await page.goto(base + "?event=adjust-test");
    await checkTimetable(page, data, ...bounds);
    await page.locator("#schedule-adjust-toggle").click();
  };
  return {
    page, key, open,
    cards: page.locator("#stage-columns .cursor-pointer"),
    stage: page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }),
    stored: () => page.evaluate(key => localStorage.getItem(key), key),
    reload: async (...bounds) => { await page.reload(); await checkTimetable(page, data, ...bounds); },
  };
}

test("調整辞書の片方が配列なら両方の変更を拒否し、原文と操作前の状態を保つ", async t => {
  const { page, open, cards, stage, stored, reload } = await adjustmentPage(t);
  const memory = () => page.evaluate(async () => {
    const { acts, stages } = (await import("./js/timetable/model.js")).state.scheduleAdjustments;
    // 配列をJSONにすると失われる文字列キーも比較する。
    return [acts, stages].map(value => [Array.isArray(value), Object.entries(value)]);
  });
  const existing = { "day1:main-stage:artist-a:10:0:10:25": { startOffset: 1 } };
  for (const saved of [
    { acts: [], stages: {} }, { acts: [{ old: 1 }], stages: {} },
    { acts: existing, stages: [] }, { acts: existing, stages: [{ old: 2 }] },
  ]) {
    const raw = JSON.stringify(saved, null, 2);
    await open(raw);
    const before = await cards.allTextContents();
    assert.equal(before.length, 2);
    assert.match(before[0], Array.isArray(saved.acts) ? /10:00-10:25/ : /10:01-10:25/);
    assert.match(before[1], /11:00-11:25/);
    const expected = [saved.acts, saved.stages].map(value => [Array.isArray(value), Object.entries(value)]);
    const unchanged = async () => {
      assert.equal(await stored(), raw);
      assert.deepEqual(await memory(), expected);
      assert.deepEqual(await cards.allTextContents(), before);
    };
    await unchanged();
    const reject = async selector => {
      await page.locator(selector).click();
      const alert = page.locator("#custom-alert.opacity-100");
      assert.match(await alert.innerText(), /調整内容を保存できませんでした/);
      await alert.locator('[data-action="dismissAlert"]').dispatchEvent("click");
      await unchanged();
    };
    await stage.click();
    await reject('[data-action="shiftStageSchedule"][data-value="5"]');
    await reject("#stage-adjustment-cancel");
    page.once("dialog", dialog => dialog.accept());
    await reject('[data-action="clearStageAdjustments"]');
    await page.locator('button[data-action="closeStageAdjustment"]').click();
    await cards.first().click();
    await page.locator("#act-adjustment-start").fill("10:03");
    await reject('#act-adjustment-modal [type="submit"]');
    await reject("#act-adjustment-cancel");
    await reject('[data-action="clearActAdjustment"]');
    await reload();
    await unchanged();
  }
  const raw = await stored();
  await page.locator("#schedule-adjust-toggle").click();
  await cards.first().click();
  await page.locator("#act-adjustment-cancel").click();
  await page.locator('button[data-action="closeActAdjustment"]').click();
  await page.locator("#schedule-adjust-toggle").click();
  await cards.first().click();
  await page.locator("#tab-memos").click();
  await page.getByRole("button", { name: "＋予定を追加" }).click();
  await page.locator("#manual-entry-name").fill("集合");
  await page.locator("#manual-entry-modal").getByRole("button", { name: "保存" }).click();
  await reload();
  assert.equal(await stored(), raw);
  assert.equal(await cards.first().locator(".fa-star").count(), 1);
  await page.locator("#tab-memos").click();
  await page.locator("#schedule-memo-list").getByText("集合").waitFor();
});

test("調整辞書の書込例外後に再試行でき、ステージ中止と取消でも他の項目を保つ", async t => {
  const { page, key, open, cards, stage, stored, reload } = await adjustmentPage(t);
  const saved = {
    acts: { "day1:main-stage:artist-a:10:0:10:24": { cancelled: true }, unknown: { old: true } },
    stages: { "day2:main-stage": { cancelled: true }, "day1:other": { cancelled: true } },
  };
  const raw = JSON.stringify(saved, null, 2);
  await open(raw);
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name !== key) return setItem.call(this, name, value);
      Storage.prototype.setItem = setItem;
      throw new DOMException("test", "QuotaExceededError");
    };
  }, key);
  await cards.first().click();
  await page.locator("#act-adjustment-start").fill("10:03");
  const save = page.locator('#act-adjustment-modal [type="submit"]');
  await save.click();
  assert.match(await page.locator("#custom-alert.opacity-100").innerText(), /保存できませんでした/);
  assert.equal(await stored(), raw);
  assert.match(await cards.first().textContent(), /10:00-10:25/);
  assert.deepEqual(await page.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments), saved);
  await save.click();
  saved.acts["day1:main-stage:artist-a:10:0:10:25"] = { startOffset: 3, endOffset: 0, cancelled: false };
  assert.deepEqual(JSON.parse(await stored()), saved);
  await reload();
  assert.match(await cards.first().textContent(), /10:03-10:25/);
  for (const cancelled of [true, false]) {
    await page.locator("#schedule-adjust-toggle").click();
    await stage.click();
    await page.locator("#stage-adjustment-cancel").click();
    saved.stages["day1:main-stage"] = { cancelled };
    await reload();
    assert.deepEqual(JSON.parse(await stored()), saved);
    assert.match(await cards.first().textContent(), /10:03-10:25/);
    assert.deepEqual(await cards.locator(".slot-status").allTextContents(), cancelled ? ["中止", "中止"] : ["変更"]);
  }
});

const firstAdjustment = "day1:main-stage:artist-a:10:0:10:25";
const secondAdjustment = "day1:main-stage:artist-a:11:0:11:25";

for (const empty of [false, true]) {
  test(`ステージ一括解除で同日同ステージの旧枠も解除する（${empty ? "現行枠なし" : "部分範囲選択"}）`, async t => {
    const original = rangeEvent("clear-stage-old-slots");
    const [first] = original.schedule.day1["main-stage"];
    first.end = "10:24";
    original.schedule.day1["main-stage"].push({ ...first, start: "11:00", end: "11:24" });
    original.stages.push({ key: "main-stage-extra", name: "別ステージ", category: "live" });
    original.schedule.day1["main-stage-extra"] = [first];
    original.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
    original.schedule.day2 = { "main-stage": [first] };
    const replacement = structuredClone(original);
    replacement.event.name += " 更新版";
    replacement.schedule.day1["main-stage"] = empty ? [] : original.schedule.day1["main-stage"].map(slot => ({
      ...slot, end: slot.start === "10:00" ? "10:25" : "11:25",
    }));
    const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("another")));
    const showVersion = async (data, replace = true) => {
      await page.goto(base + "events.html");
      if (replace) page.once("dialog", dialog => dialog.accept());
      await importEvent(page, data);
      await page.locator("#import-message").filter({ hasText: "追加しました" }).waitFor();
      await page.locator("#imported-events a").click();
      await checkTimetable(page, data);
    };

    const oldFirst = "day1:main-stage:artist-a:10:0:10:24";
    const oldSecond = "day1:main-stage:artist-a:11:0:11:24";
    const preserved = {
      acts: Object.fromEntries([
        "day2:main-stage:artist-a:10:0:10:24", "day1:main-stage-extra:artist-a:10:0:10:24",
        "day1:main-stage::10:0:10:24", "day1:main-stage:ARTIST:10:0:10:24",
        "day1:main-stage:artist-a:10:00:10:24", "day1:main-stage:artist-a:10:0:10:60",
        "day1:main-stage:artist-a:24:0:24:24", "day1:main-stage:artist-a:10:24:10:0",
        "day1:main-stage:artist-a:10:0:10:24:extra", "day1:main-stage:artist-a:10:0:10",
      ].map(key => [key, { cancelled: true }])),
      stages: { "day2:main-stage": { cancelled: true }, "day1:main-stage-extra": { cancelled: true } },
    };
    const initial = {
      acts: { ...preserved.acts, [oldFirst]: { cancelled: true }, [oldSecond]: { startOffset: 5 } },
      stages: { ...preserved.stages },
    };
    const key = `morimori_adjustments_${original.event.key}`;
    const other = {
      morimori_adjustments_another: JSON.stringify(initial, null, 2),
      [`gg_fes_acts_${original.event.key}`]: '{ "day1:main-stage:artist-a:10:00": 1 }',
    };
    const stored = () => page.evaluate(key => localStorage.getItem(key), key);
    await page.evaluate(values => Object.assign(localStorage, values), { ...other, [key]: JSON.stringify(initial) });
    await showVersion(original, false);
    const main = page.locator("#stage-columns > div").filter({ hasText: "メインステージ" });
    const cards = main.locator(".cursor-pointer");
    assert.deepEqual(await cards.locator(".slot-status").allTextContents(), ["中止", "変更"]);
    await showVersion(replacement);
    assert.equal(await cards.count(), empty ? 0 : 2);
    assert.equal(await cards.locator(".slot-status").count(), 0);
    await page.locator("#schedule-adjust-toggle").click();
    if (!empty) {
      await cards.nth(1).click();
      await page.locator("#act-adjustment-cancel").click();
      await page.locator("#act-adjustment-modal").waitFor({ state: "hidden" });
      initial.acts[secondAdjustment] = { startOffset: 0, endOffset: 0, cancelled: true };
      assert.deepEqual(JSON.parse(await stored()), initial);
    }
    await main.getByRole("button", { name: "調整", exact: true }).click();
    const summary = page.locator("#stage-adjustment-summary");
    for (const cancelled of [true, false, true]) {
      await page.locator("#stage-adjustment-cancel").click();
      await summary.filter({ hasText: cancelled ? "中止中" : "開催予定" }).waitFor();
      initial.stages["day1:main-stage"] = { cancelled };
      assert.deepEqual(JSON.parse(await stored()), initial);
    }
    if (!empty) {
      await page.locator("#shift-to").selectOption({ index: 0 });
      await shiftStageBy(page, 5);
      await summary.filter({ hasText: "時刻変更 1 / 2 枠（選択欄は当初の時刻）" }).waitFor();
      initial.acts[firstAdjustment] = { startOffset: 5, endOffset: 5 };
      assert.deepEqual(JSON.parse(await stored()), initial);
    }
    const clear = page.locator('[data-action="clearStageAdjustments"]');
    const before = await stored();
    const beforeCards = await cards.allTextContents();
    const beforeSummary = await summary.textContent();
    const assertUnchanged = async () => {
      await summary.filter({ hasText: beforeSummary }).waitFor();
      assert.equal(await stored(), before);
      assert.deepEqual(await cards.allTextContents(), beforeCards);
    };
    page.once("dialog", dialog => dialog.dismiss());
    await clear.click();
    await assertUnchanged();
    await page.evaluate(key => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name !== key) return setItem.call(this, name, value);
        Storage.prototype.setItem = setItem;
        throw new DOMException("test", "QuotaExceededError");
      };
    }, key);
    page.once("dialog", dialog => dialog.accept());
    await clear.click();
    const alert = page.locator("#custom-alert.opacity-100");
    await alert.filter({ hasText: "保存できませんでした" }).waitFor();
    await assertUnchanged();
    await alert.locator('[data-action="dismissAlert"]').click();
    page.once("dialog", dialog => dialog.accept());
    await clear.click();
    await summary.filter({ hasText: `開催予定 · 時刻変更 0 / ${empty ? 0 : 2} 枠` }).waitFor();
    assert.deepEqual(JSON.parse(await stored()), preserved);

    await showVersion(original);
    await page.reload();
    await checkTimetable(page, original);
    assert.equal(await cards.locator(".slot-status").count(), 0);
    assert.match(await cards.first().textContent(), /10:00-10:24/);
    assert.match(await cards.nth(1).textContent(), /11:00-11:24/);
    assert.equal(await cards.first().locator(".fa-star").count(), 1);
    assert.deepEqual(JSON.parse(await stored()), preserved);
    assert.deepEqual(await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])),
      Object.keys(other)), other);
  });
}

function shiftStageBy(page, minutes) {
  return page.locator(`[data-action="shiftStageSchedule"][data-value="${minutes}"]`).click();
}

test("出演者詳細は長い見出しでも時刻・★・閉じる操作が本体内に収まる", async t => {
  const { page, base } = await rangePage(t, new Map());
  const modal = page.locator("#artist-detail-modal");
  const body = modal.locator("[data-dialog-body]");
  const close = modal.getByRole("button", { name: "閉じる", exact: true }).first();
  const listTab = page.locator("#tab-list");
  const directory = page.locator("#artist-directory");
  const row = modal.locator("#modal-schedule-list > div");
  const star = row.getByRole("button");
  const open = async (name, start, end, width) => {
    await directory.getByText(name, { exact: true }).click();
    await body.and(modal.locator(".scale-100")).waitFor();
    await body.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    assert.equal(await close.evaluate(el => el === document.activeElement), true);
    assert.equal(await body.evaluate(el => el.scrollLeft), 0);
    const bounds = await body.boundingBox();
    assert.equal(bounds.width, width);
    assert.equal((await close.boundingBox()).width, 24);
    for (const control of [row.getByText(start, { exact: true }), row.getByText(`〜 ${end}`, { exact: true }), star, close]) {
      const rect = await control.boundingBox();
      assert.ok(rect && rect.width > 0 && rect.height > 0);
      assert.ok(rect.x >= bounds.x && rect.x + rect.width <= bounds.x + bounds.width);
      assert.ok(rect.y >= bounds.y && rect.y + rect.height <= bounds.y + bounds.height);
    }
  };
  const selectAndClose = async (eventKey, actId, artistName) => {
    const { x, y, width, height } = await star.boundingBox();
    await page.mouse.click(x + width / 2, y + height / 2);
    await star.locator(".fa-star").waitFor();
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(`gg_fes_acts_${key}`)), eventKey), {
      [actId]: 1,
    });
    await close.click();
    await modal.waitFor({ state: "hidden" });
    const opener = directory.getByRole("button", { name: `${artistName}の詳細を開く`, exact: true });
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
  };

  await page.setViewportSize({ width: 320, height: 667 });
  await page.goto(base + "?event=tif-2016");
  await listTab.click();
  await page.locator("#artist-search").fill("グローバルライブ");
  const collectedName = "TOKYO IDOL PROJECT × Tokyo Girls’ Update ～グローバルライブ～";
  await open(collectedName, "13:05", "14:05", 288);
  await selectAndClose("tif-2016", "day1:ship-stage:tif16-024:13:05", collectedName);

  const data = json(template);
  data.artists[0].note = "取込データの長い備考".repeat(40);
  data.artists.push({ key: "artist-b", name: "短い名前" });
  data.schedule.day1["main-stage"].push({ artistKey: "artist-b", start: "11:00", end: "11:25" });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(base + "events.html");
  await importEvent(page, data);
  await page.locator("#imported-events article").filter({ hasText: data.event.name }).getByText("タイテを開く").click();
  await listTab.click();
  await open(data.artists[0].name, "10:00", "10:25", 384);
  await close.click();
  await modal.waitFor({ state: "hidden" });
  await listTab.focus();
  await open(data.artists[1].name, "11:00", "11:25", 384);
  await selectAndClose(data.event.key, "day1:main-stage:artist-b:11:00", data.artists[1].name);
});

test("モーダルの操作中は日付・タブ・モード・調整に移れず、閉じると操作位置が戻る", async t => {
  const { page } = await personalPage(t, [[], []]);
  const adjust = page.locator("#schedule-adjust-toggle");
  const stage = page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true });
  const checkModal = async (id, initial, close, restored) => {
    const modal = page.locator("#" + id);
    assert.equal(await modal.locator(initial).evaluate(el => el === document.activeElement), true, id);
    await page.keyboard.press("Escape");
    assert.equal(await modal.locator(initial).evaluate(el => el === document.activeElement), true, id);
    // 実際にTab順を両方向にたどり、背面と非表示の通知に入らないことを確認する。
    const background = "header, nav, #schedule-mode-switcher, main, #custom-alert";
    for (const key of ["Shift+Tab", "Tab"]) {
      for (let i = 0; i < 24; i++) {
        await page.keyboard.press(key);
        assert.equal(await page.evaluate(selector => !!document.activeElement.closest(selector), background), false, id);
      }
    }
    for (const selector of ["#day-day2-btn", "#tab-memos", "#schedule-mode-all", "#schedule-mode-my", "#schedule-adjust-toggle"]) {
      await page.locator(selector).focus();
      assert.equal(await page.locator(selector).evaluate(el => el === document.activeElement), false, selector);
    }
    await checkHiddenToast(page);
    const closeButton = modal.locator(close);
    for (let i = 0; i < 20 && !await closeButton.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press("Tab");
    }
    assert.equal(await closeButton.evaluate(el => el === document.activeElement), true, id);
    await page.keyboard.press("Enter");
    await modal.waitFor({ state: "hidden" });
    assert.equal(await restored.evaluate(el => el === document.activeElement), true, id);
  };
  await adjust.click();
  await page.locator("[data-action=dismissAlert]").click();
  await stage.click();
  // 開く前に始まった長押しの処理が遅れて到着しても、背面にもう一つ開かない。
  await page.evaluate(async () => {
    const { state } = await import("./js/timetable/model.js");
    const act = state.currentSchedules[0];
    (await import("./js/timetable/adjustments.js")).openActAdjustment(act.id);
    (await import("./js/timetable/artists.js")).showArtistDetailModal(act.groupId);
  });
  assert.equal(await page.getByRole("dialog").count(), 1);
  await checkModal("stage-adjustment-modal", "#shift-from", "button[data-action=closeStageAdjustment]", stage);
  await page.locator("#stage-columns .cursor-pointer").click();
  await checkModal("act-adjustment-modal", "#act-adjustment-start", "button[data-action=closeActAdjustment]", adjust);
  await page.locator("#day-day2-btn").press("Enter");
  await stage.click();
  assert.match(await page.locator("#stage-adjustment-title").innerText(), /^2日/);
  await page.locator("button[data-action=closeStageAdjustment]").click();
  await page.locator("#tab-list").click();
  const artistOpener = page.locator("#artist-directory button[data-artist-id=artist-a]");
  await artistOpener.click();
  await checkModal("artist-detail-modal", "button[aria-label=閉じる]", "button:text-is('閉じる')", artistOpener);
  for (const { tab, add } of Object.values(personalViews)) {
    await page.locator(tab).click();
    const button = page.getByRole("button", { name: add, exact: true });
    await button.click();
    await checkModal("manual-entry-modal", "#manual-entry-name", "button:text-is('キャンセル')", button);
  }
});

async function checkHiddenToast(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send("DOM.getDocument");
    for (const selector of ["#alert-text", "#custom-alert button"]) {
      const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      const { nodes } = await session.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
      assert.equal(nodes[0]?.ignored, true, selector);
    }
  } finally {
    await session.detach();
  }
}

async function pauseToastTimers(page) {
  const time = Date.now();
  await page.clock.install({ time: new Date(time) });
  await page.clock.pauseAt(new Date(time + 1000));
}

test("通常画面の通知は表示中だけ操作でき、最新の通知が予定の時間まで残る", async t => {
  const { page } = await personalPage(t, [[], []]);
  await page.setViewportSize({ width: 320, height: 640 });
  const listTab = page.locator("#tab-list");
  const search = page.locator("#artist-search");
  const alert = page.locator("#custom-alert");
  const closeAlert = alert.locator("button");
  const clock = page.locator("#realtime-btn");
  const slider = page.locator("#time-slider");
  const checkSearchTabOrder = async () => {
    await listTab.click();
    await search.fill("出演");
    await search.focus();
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press(key);
        assert.equal(await closeAlert.evaluate(el => el === document.activeElement), false, key);
      }
    }
    await checkHiddenToast(page);
  };
  await checkSearchTabOrder();
  await page.locator("#tab-schedule").click();
  await pauseToastTimers(page);

  await clock.press("Enter");
  assert.match(await alert.innerText(), /現在時刻に自動同期しました/);
  await page.clock.fastForward(1500);
  await clock.press("Enter");
  await page.clock.fastForward(1100);
  assert.match(await alert.innerText(), /手動コントロールに戻りました/);
  assert.equal(await alert.evaluate(el => !el.inert && el.classList.contains("opacity-100")), true);
  const add = page.locator("#stage-columns").getByRole("button", { name: "+追加", exact: true });
  await add.focus();
  await page.keyboard.press("Tab");
  assert.equal(await closeAlert.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(await add.evaluate(el => el === document.activeElement), true);
  await checkHiddenToast(page);
  await checkSearchTabOrder();

  await page.locator("#tab-schedule").click();
  await clock.press("Enter");
  await slider.focus();
  await page.clock.fastForward(2500);
  assert.equal(await slider.evaluate(el => el === document.activeElement), true);
  await checkHiddenToast(page);
});

for (const [label, artistName] of [
  ["短い対照", "X".repeat(48)],
  ["長い英字", "Z".repeat(2048)],
  ["長い日本語", "歌".repeat(900)],
  ["改行入り", "歌\n".repeat(40) + "声"],
]) {
  test(`320px幅の長い★通知（${label}）は一覧と詳細で結果を読めて閉じられる`, async t => {
    const data = rangeEvent("long-artist-toast", null);
    data.artists[0].name = artistName;
    const base = await startServer(t, new Map());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
    });
    page.setDefaultTimeout(10000);
    await page.goto(base + "events.html");
    await importEvent(page, data);
    await page.locator('#imported-events a[href*="event=long-artist-toast&"]').tap();
    await checkTimetable(page, data);
    await page.locator("#tab-list").tap();
    await pauseToastTimers(page);

    const directory = page.locator("#artist-directory");
    const alert = page.locator("#custom-alert.opacity-100");
    const close = page.locator("#custom-alert button");
    const actId = "day1:main-stage:artist-a:10:00";
    const storageKey = `gg_fes_acts_${data.event.key}`;

    const checkGeometry = async result => {
      await alert.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      const point = await close.evaluate((button, result) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const box = button.parentElement;
        const text = box.querySelector("#alert-text");
        const textBounds = text.getBoundingClientRect();
        const clip = text.parentElement.getBoundingClientRect();
        const viewport = { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
        const contains = (bounds, rect) => bounds.top <= rect.top && rect.bottom <= bounds.bottom &&
          bounds.left <= rect.left && rect.right <= bounds.right;
        // innerTextで変換された改行はbrになる。末尾のテキストノードで時刻と結果を測る。
        const lastLine = text.lastChild;
        const range = document.createRange();
        range.setStart(lastLine, lastLine.length - result.length);
        range.setEnd(lastLine, lastLine.length);
        return {
          x: x + width / 2, y: y + height / 2,
          buttonFits: width > 0 && height > 0 && x >= 0 && x + width <= innerWidth &&
            y >= 0 && y + height <= innerHeight,
          toastFits: contains(viewport, box.getBoundingClientRect()) && box.scrollWidth <= box.clientWidth,
          resultRects: [...range.getClientRects()].map(rect => ({
            visible: rect.width > 0 && rect.height > 0 && contains(viewport, rect) &&
              contains(clip, rect) && contains(textBounds, rect),
            rect: rect.toJSON(),
          })),
          hitsButton: button.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        };
      }, result);
      assert.equal(point.buttonFits, true, "閉じるボタン全体が画面内にある");
      assert.equal(point.toastFits, true, "通知が表示領域に収まる");
      assert.equal(point.hitsButton, true, "座標上のタップが閉じるボタンに届く");
      assert.ok(point.resultRects.length && point.resultRects.every(({ visible }) => visible),
        `時刻と結果「${result}」が画面と通知本文の表示範囲に収まる: ${JSON.stringify(point.resultRects)}`);
      return point;
    };

    const checkDismissal = async (act, previous, level, method, rotate = false) => {
      await act.tap();
      await alert.waitFor();
      const result = `(10:00)」${["を外しました", "を追加しました", "を【最優先(★★)】に！"][level]}`;
      assert.equal(await alert.locator("#alert-text").innerText(), `「${artistName} ${result}`);
      const selected = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
      assert.deepEqual(selected, level ? { [actId]: level } : {});
      let point = await checkGeometry(result);
      if (rotate) {
        await page.setViewportSize({ width: 640, height: 320 });
        point = await checkGeometry(result);
      }
      await previous.focus();
      if (method === "keyboard") {
        await page.keyboard.press("Tab");
        assert.equal(await close.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press("Enter");
      } else {
        await page.touchscreen.tap(point.x, point.y);
      }
      await alert.waitFor({ state: "hidden" });
      assert.equal(await previous.evaluate(el => el === document.activeElement), true);
      await checkHiddenToast(page);
    };

    const badge = directory.locator(`[data-act-id="${actId}"]`);
    const search = page.locator("#artist-search");
    await checkDismissal(badge, badge, 1, "keyboard");
    await checkDismissal(badge, search, 2, "touch");
    await checkDismissal(badge, search, 0, "touch");

    await directory.getByText(artistName, { exact: true }).tap();
    await page.clock.runFor(20);
    const detail = page.locator("#artist-detail-modal");
    const row = detail.locator("#modal-schedule-list > div");
    const detailClose = detail.locator("button:text-is('閉じる')");
    await checkDismissal(row, detailClose, 1, "touch");
    await checkDismissal(row, detailClose, 2, "keyboard");
    await checkDismissal(row, detailClose, 0, "touch", true);
  });
}

test("ステージ調整中の通知はキーボードとポインターで閉じられ、閉じた操作位置に戻る", async t => {
  const { page } = await personalPage(t, [[], []]);
  await page.setViewportSize({ width: 320, height: 640 });
  const adjust = page.locator("#schedule-adjust-toggle");
  const stage = page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true });
  const modal = page.locator("#stage-adjustment-modal");
  const initial = modal.locator("#shift-from");
  const closeStage = modal.locator("button[data-action=closeStageAdjustment]");
  const closeAlert = page.locator("#custom-alert button");
  await adjust.click();
  await stage.click();
  await shiftStageBy(page, 5);
  assert.match(await page.locator("#alert-text").textContent(), /5分遅らせました/);
  await closeStage.focus();
  await page.keyboard.press("Tab");
  assert.equal(await closeAlert.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(await closeStage.evaluate(el => el === document.activeElement), true);
  await checkHiddenToast(page);

  await shiftStageBy(page, -5);
  const previous = modal.locator("#shift-to");
  await previous.focus();
  await closeAlert.focus();
  // 通知を開いている間に、再描画で直前の要素が置き換わった状態を作る。
  await previous.evaluate(el => el.replaceWith(el.cloneNode(true)));
  await closeAlert.click({ timeout: 1500 });
  assert.equal(await initial.evaluate(el => el === document.activeElement), true);
  await checkHiddenToast(page);
  await closeStage.press("Enter");
  assert.equal(await adjust.evaluate(el => el === document.activeElement), true);
});

test("予定メモの書込み失敗通知が自動で消えた後もフォーム内で入力を続けられる", async t => {
  const { page, keys, originals, stored } = await personalPage(t, [[], []]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator("#tab-memos").click();
  const add = page.getByRole("button", { name: personalViews.memos.add, exact: true });
  await add.click();
  await page.evaluate(key => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
      if (name !== key) return setItem.call(this, name, value);
      throw new DOMException("test", "QuotaExceededError");
    };
  }, keys[1]);
  await pauseToastTimers(page);
  const modal = page.locator("#manual-entry-modal");
  const name = modal.locator("#manual-entry-name");
  const note = modal.locator("#manual-entry-note");
  const save = modal.getByRole("button", { name: "保存", exact: true });
  const cancel = modal.getByRole("button", { name: "キャンセル" });
  const closeAlert = page.locator("#custom-alert button");
  await name.fill("未保存の予定");
  await note.fill("編集中のメモ");
  await save.press("Enter");
  assert.match(await page.locator("#alert-text").textContent(), /保存できませんでした/);
  await page.keyboard.press("Tab");
  assert.equal(await closeAlert.evaluate(el => el === document.activeElement), true);
  await page.clock.fastForward(2500);
  assert.equal(await save.evaluate(el => el === document.activeElement), true);
  await checkHiddenToast(page);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await cancel.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await note.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("End");
  await page.keyboard.insertText("の追記");
  assert.equal(await name.inputValue(), "未保存の予定");
  assert.equal(await note.inputValue(), "編集中のメモの追記");
  assert.deepEqual(await stored(), originals);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await modal.waitFor({ state: "hidden" });
  assert.equal(await add.evaluate(el => el === document.activeElement), true);
});

for (const restoration of ["履歴から復帰", "入力イベントなしで値を復元"]) {
  test(`出演者検索は${restoration}しても一覧とクリア表示が入力欄に一致する`, async t => {
    const { page, base } = await rangePage(t, new Map());
    const eventUrl = base + "?event=tif-2016";
    const search = page.locator("#artist-search");
    const clear = page.locator("#search-clear-btn");
    const listTab = page.locator("#tab-list");
    const directory = page.locator("#artist-directory");
    const rows = directory.locator(":scope > div > .divide-y > div");
    const query = "グローバルライブ";
    const assertAllArtists = async (value, count) => {
      assert.equal(await search.inputValue(), value);
      assert.equal(await rows.count(), count);
      assert.equal(await clear.isVisible(), false);
    };
    const assertMatchingArtist = async () => {
      assert.equal(await search.inputValue(), query);
      assert.equal(await rows.count(), 1);
      assert.equal(await rows.locator('[data-act-id="day1:ship-stage:tif16-024:13:05"]').count(), 1);
      assert.equal(await clear.isVisible(), true);
    };

    await page.addInitScript(() => {
      window.artistSearchInputEvents = 0;
      document.addEventListener("input", event => {
        if (event.target.id === "artist-search") window.artistSearchInputEvents++;
      });
      window.addEventListener("pageshow", event => {
        window.artistSearchHistoryCache = event.persisted;
      });
    });
    await page.goto(eventUrl);
    await page.locator("#day-day1-btn").waitFor();
    await listTab.click();
    await assertAllArtists("", 131);
    await search.fill("   ");
    await assertAllArtists("   ", 131);
    await search.fill(query);
    await assertMatchingArtist();
    await page.locator("#tab-schedule").click();
    await listTab.click();
    await assertMatchingArtist();

    let restored;
    if (restoration === "履歴から復帰") {
      await page.getByRole("link", { name: "イベント一覧" }).click();
      await page.waitForURL(base + "events.html");
      await page.goBack();
      await page.waitForURL(eventUrl);
      await page.waitForFunction(() => typeof window.artistSearchHistoryCache === "boolean");
      const history = await search.evaluate(input => ({
        value: input.value,
        navigation: performance.getEntriesByType("navigation")[0].type,
        persisted: window.artistSearchHistoryCache,
        inputEvents: window.artistSearchInputEvents,
      }));
      t.diagnostic(JSON.stringify(history));
      if (!history.persisted) assert.equal(history.inputEvents, 0);
      restored = history.value;
    } else {
      await page.reload();
      await search.evaluate((input, value) => { input.value = value; }, query);
      assert.equal(await page.evaluate(() => window.artistSearchInputEvents), 0);
      restored = query;
    }

    await page.locator("#day-day1-btn").waitFor();
    await listTab.click();
    // 履歴で入力を復元しないブラウザーでも、欄と一覧の一致を確認する。
    if (restored === "") {
      await assertAllArtists("", 131);
      await search.fill(query);
    } else {
      await assertMatchingArtist();
    }
    await page.locator("#day-day2-btn").click();
    assert.equal(await search.inputValue(), query);
    assert.equal(await rows.count(), 0);
    assert.equal(await directory.getByText("一致する出演者がいません", { exact: true }).isVisible(), true);
    assert.equal(await clear.isVisible(), true);
    await clear.click();
    await assertAllArtists("", 141);

    await page.locator("#day-day1-btn").click();
    await search.fill(query);
    await page.reload();
    await page.locator("#day-day1-btn").waitFor();
    await listTab.click();
    await assertAllArtists("", 131);
  });
}

test("両日の調整があるときもステージの移動・中止・取消・解除は開いた日だけに反映する", async t => {
  const data = rangeEvent("modal-test");
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = { "main-stage": [{ artistKey: "artist-a", start: "11:00", end: "11:25" }] };
  const { page, base } = await rangePage(t, rangeCatalog(data));
  await page.goto(base + "?event=modal-test");
  await checkTimetable(page, data);
  const act = page.locator("#stage-columns .cursor-pointer");
  const stage = page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true });
  const cancel = page.locator("#stage-adjustment-cancel");
  const close = page.locator("button[data-action=closeStageAdjustment]");
  const stored = () => page.evaluate(() => localStorage.getItem("morimori_adjustments_modal-test"));
  const expected = { acts: {}, stages: {} };
  await page.locator("#schedule-adjust-toggle").click();
  for (const [day, key] of [["day2", "day2:main-stage:artist-a:11:0:11:25"], ["day1", firstAdjustment]]) {
    await page.locator("#day-" + day + "-btn").click();
    await act.click();
    await page.locator("#act-adjustment-cancel").click();
    expected.acts[key] = { cancelled: true, startOffset: 0, endOffset: 0 };
    assert.deepEqual(JSON.parse(await stored()), expected);
    await stage.click();
    await shiftStageBy(page, 5);
    expected.acts[key] = { cancelled: true, startOffset: 5, endOffset: 5 };
    assert.deepEqual(JSON.parse(await stored()), expected);
    for (const cancelled of day === "day1" ? [true, false, true] : [true]) {
      await cancel.click();
      expected.stages[day + ":main-stage"] = { cancelled };
      assert.deepEqual(JSON.parse(await stored()), expected);
    }
    if (day === "day2") await close.click();
  }
  const clear = page.locator("button[data-action=clearStageAdjustments]");
  const before = await stored();
  page.once("dialog", dialog => dialog.dismiss());
  await clear.click();
  assert.equal(await stored(), before);
  page.once("dialog", dialog => dialog.accept());
  await clear.click();
  await page.locator("#stage-adjustment-summary").filter({ hasText: "開催予定 · 時刻変更 0" }).waitFor();
  delete expected.acts[firstAdjustment];
  delete expected.stages["day1:main-stage"];
  assert.deepEqual(JSON.parse(await stored()), expected);
  await close.click();
  assert.equal(await page.locator("#schedule-adjust-toggle").evaluate(el => el === document.activeElement), true);
  await page.reload();
  await checkTimetable(page, data);
  assert.match(await act.textContent(), /10:00-10:25/);
  assert.equal(await act.locator(".slot-status").count(), 0);
  await page.locator("#day-day2-btn").click();
  assert.match(await act.textContent(), /11:05-11:30/);
  assert.equal(await act.locator(".slot-status").innerText(), "中止");
});

// 画面の操作制限と独立に、保存処理が対象日を検査していることを確かめる。
function setModelDay(page, day) {
  return page.evaluate(async day => {
    (await import("./js/timetable/model.js")).state.currentDay = day;
  }, day);
}

test("モーダルを開いた日と現在日が違えば両日の保存値・モデルと入力を保つ", async t => {
  const entries = ["day1", "day2"].map(day => personalEntry(day, day, "10:00", "10:25", day));
  const { page } = await personalPage(t, [entries, entries]);
  const snapshot = () => page.evaluate(async () => {
    const { scheduleAdjustments, manualEntries, scheduleMemos } = (await import("./js/timetable/model.js")).state;
    return { storage: { ...localStorage }, scheduleAdjustments, manualEntries, scheduleMemos };
  });
  await page.locator("#schedule-adjust-toggle").click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  const initial = await snapshot();
  await setModelDay(page, "day2");
  const clear = page.locator("button[data-action=clearStageAdjustments]");
  let confirmations = 0;
  page.on("dialog", dialog => { confirmations++; return dialog.accept(); });
  for (const button of [page.locator('[data-action=shiftStageSchedule][data-value="5"]'), page.locator("#stage-adjustment-cancel"), clear]) {
    await button.click();
    assert.deepEqual(await snapshot(), initial);
    assert.equal(confirmations, 0);
    assert.match(await page.locator("#stage-adjustment-title").innerText(), /^1日/);
    assert.match(await page.locator("#shift-from").inputValue(), /day1/);
  }
  await page.locator("button[data-action=closeStageAdjustment]").click();
  for (const kind of Object.keys(personalViews)) {
    for (const existing of [undefined, "day1"]) {
      await setModelDay(page, "day1");
      await fillPersonalDraft(page, kind, "下書き", existing);
      await setModelDay(page, "day2");
      await submitPersonal(page);
      assert.deepEqual(await snapshot(), initial);
      await checkPersonalDraft(page, "下書き");
      assert.match(await page.locator("#manual-entry-day").innerText(), /^1日/);
      await page.getByRole("button", { name: "キャンセル" }).click();
    }
  }
});

test("保存済みの当日外調整は全画面で当初時刻を表示し、個別の再指定・解除まで保存値を保つ", async t => {
  const data = rangeEvent("outside-adjustments");
  const [first] = data.schedule.day1["main-stage"];
  data.schedule.day1["main-stage"].push(
    { ...first, start: "11:00", end: "11:25" },
    { ...first, start: "21:30", end: "21:55" },
  );
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = { "main-stage": [first] };
  const lateAdjustment = "day1:main-stage:artist-a:21:30:21:55";
  const oldAdjustment = "day1:main-stage:artist-a:10:0:10:24";
  const saved = {
    acts: {
      [firstAdjustment]: { startOffset: -605, endOffset: 5, cancelled: true },
      [secondAdjustment]: { startOffset: -75, endOffset: -75 },
      [lateAdjustment]: { startOffset: -5, endOffset: 125 },
      [oldAdjustment]: { startOffset: -700, cancelled: true },
    },
    stages: {},
  };
  const raw = JSON.stringify(saved, null, 2);
  const storageKey = `morimori_adjustments_${data.event.key}`;
  const starKey = `gg_fes_acts_${data.event.key}`;
  const ids = ["10:00", "11:00", "21:30"].map(start => `day1:main-stage:artist-a:${start}`);
  const stars = JSON.stringify({ [ids[0]]: 2, [ids[1]]: 1, [ids[2]]: 1 });
  const { page, base } = await rangePage(t, rangeCatalog(data));
  await page.evaluate(entries => {
    for (const [key, value] of entries) localStorage.setItem(key, value);
  }, [[storageKey, raw], [starKey, stars]]);
  const stored = () => page.evaluate(key => localStorage.getItem(key), storageKey);
  const notice = page.locator("#out-of-day-adjustment-notice");
  const summary = page.locator("#stage-adjustment-summary");
  const cards = page.locator("#stage-columns .cursor-pointer");
  const slider = page.locator("#time-slider");
  const checkAxis = async (firstTick, lastTick, id = "time-axis") => {
    const ticks = await page.locator(`#${id} > div:not(:first-child)`).allTextContents();
    assert.deepEqual([ticks[0], ticks.at(-1)], [firstTick, lastTick]);
  };
  const checkSlider = async (low, high) => {
    for (const [key, time] of [["Home", low], ["End", high]]) {
      await slider.press(key);
      assert.equal(await page.locator("#simulation-time-display").innerText(), time);
    }
  };
  const checkCards = async (container, expected) => {
    const entries = (await container.allTextContents()).map(text => [
      text.match(/\d{2}:\d{2}-\d{2}:\d{2}/)?.[0], text.match(/中止|変更/)?.[0] ?? "",
    ]);
    assert.deepEqual(entries, expected);
  };
  const expected = [["09:45-10:10", "変更", 1], ["10:00-10:25", "中止", 2], ["21:30-21:55", "", 1]];
  await page.goto(base + `?event=${data.event.key}`);
  await checkTimetable(page, data, 540, 1320);
  await checkCards(cards, expected.map(([time, status]) => [time, status]));
  await notice.filter({ hasText: /当日の範囲.*2枠/ }).waitFor();
  await checkAxis("09:00", "22:00");
  await checkSlider("09:00", "22:00");
  await page.locator("#day-day2-btn").click();
  await checkCards(cards, [["10:00-10:25", ""]]);
  await checkAxis("09:00", "22:00");
  await checkSlider("09:00", "22:00");
  await page.locator("#day-day1-btn").click();

  const checkRows = async (rows, separator) => {
    assert.equal(await rows.count(), expected.length);
    for (const [time, status, stars] of expected) {
      const row = rows.filter({ hasText: new RegExp(time.replace("-", separator)) });
      const text = await row.innerText();
      assert.equal(text.match(/中止|変更/)?.[0] ?? "", status);
      assert.equal(await row.locator(".fa-star").count(), stars);
    }
  };
  await page.locator("#schedule-mode-my").click();
  await checkRows(page.locator("#my-schedule-list > div"), "\\s*〜\\s*");
  await page.locator("#my-style-grid-btn").click();
  const myCards = page.locator("#my-stage-columns .cursor-pointer");
  await checkRows(myCards, "-");
  await checkAxis("09:00", "22:00", "my-time-axis");
  await page.locator("#tab-list").click();
  const directory = page.locator("#artist-directory");
  await checkRows(directory.locator("[data-act-id]"), "〜");
  await directory.getByText(data.artists[0].name, { exact: true }).click();
  const detail = page.locator("#artist-detail-modal");
  const rows = detail.locator("#modal-schedule-list > div");
  assert.equal(await rows.count(), 4);
  await checkRows(rows.filter({ hasText: "[1日]" }), "\\s*〜\\s*");
  await detail.locator("button[aria-label=閉じる]").click();
  await detail.waitFor({ state: "hidden" });
  assert.equal(await stored(), raw);
  await page.reload();
  await checkTimetable(page, data, 540, 1320);
  await checkCards(cards, expected.map(([time, status]) => [time, status]));
  await notice.filter({ hasText: "2枠" }).waitFor();
  assert.equal(await stored(), raw);

  const openStage = () => page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  const closeStage = () => page.locator('button[data-action="closeStageAdjustment"]').click();
  await page.locator("#schedule-adjust-toggle").click();
  await openStage();
  assert.match(await summary.innerText(), /時刻変更 1 \/ 3 枠/);
  await page.locator("#shift-from").selectOption({ index: 1 });
  await page.locator("#shift-to").selectOption({ index: 1 });
  await shiftStageBy(page, 5);
  saved.acts[secondAdjustment] = { startOffset: -70, endOffset: -70 };
  assert.deepEqual(JSON.parse(await stored()), saved);
  for (const cancelled of [true, false]) {
    await page.locator("#stage-adjustment-cancel").click();
    saved.stages["day1:main-stage"] = { cancelled };
    assert.deepEqual(JSON.parse(await stored()), saved);
    assert.deepEqual(await cards.locator(".slot-status").allTextContents(),
      cancelled ? ["中止", "中止", "中止"] : ["変更", "中止"]);
    assert.match(await summary.innerText(), /時刻変更 1 \/ 3 枠/);
    assert.match(await notice.textContent(), /2枠/);
  }
  await closeStage();

  const actModal = page.locator("#act-adjustment-modal");
  const openAct = async (card, start, end) => {
    await card.click();
    await actModal.waitFor();
    assert.equal(await actModal.locator("#act-adjustment-start").inputValue(), start);
    assert.equal(await actModal.locator("#act-adjustment-end").inputValue(), end);
    assert.match(await actModal.locator("#act-adjustment-time-notice").innerText(), /当日の範囲/);
  };
  await openAct(cards.filter({ hasText: "10:00-10:25" }), "10:00", "10:25");
  assert.equal(await actModal.locator("#act-adjustment-cancel").innerText(), "中止を取り消す");
  await actModal.locator("#act-adjustment-start").fill("10:05");
  await actModal.getByRole("button", { name: "時刻を保存" }).click();
  await actModal.waitFor({ state: "hidden" });
  saved.acts[firstAdjustment] = { startOffset: 5, endOffset: 0, cancelled: true };
  assert.deepEqual(JSON.parse(await stored()), saved);
  await notice.filter({ hasText: "1枠" }).waitFor();

  await openStage();
  await page.locator("#shift-to").selectOption({ index: 0 });
  await shiftStageBy(page, 5);
  saved.acts[firstAdjustment] = { startOffset: 10, endOffset: 5, cancelled: true };
  assert.deepEqual(JSON.parse(await stored()), saved);
  await closeStage();

  await openAct(cards.last(), "21:30", "21:55");
  await actModal.getByRole("button", { name: "変更を解除" }).click();
  await actModal.waitFor({ state: "hidden" });
  delete saved.acts[lateAdjustment];
  await notice.waitFor({ state: "hidden" });
  await openStage();
  await shiftStageBy(page, -5);
  saved.acts[firstAdjustment] = { startOffset: 5, endOffset: 0, cancelled: true };
  saved.acts[secondAdjustment] = { startOffset: -75, endOffset: -75 };
  saved.acts[lateAdjustment] = { startOffset: -5, endOffset: -5 };
  const updatedRaw = await stored();
  assert.deepEqual(JSON.parse(updatedRaw), saved);
  await page.reload();
  await checkTimetable(page, data, 540, 1320);
  await checkCards(cards, [["09:45-10:10", "変更"], ["10:05-10:25", "中止"], ["21:25-21:50", "変更"]]);
  assert.equal(await notice.isVisible(), false);
  await checkAxis("09:00", "22:00");
  assert.equal(await stored(), updatedRaw);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), starKey), stars);
});

for (const [label, index, adjustment, change, minutes] of [
  ["当日開始前の枠だけ", 0, firstAdjustment, { startOffset: -605, cancelled: true }, 5],
  ["正常枠と当日終了後の枠", 1, secondAdjustment, { endOffset: 759, cancelled: true }, -5],
]) {
  test(`ステージ一括移動は当日外調整を含む範囲全体を保存しない（${label}）`, async t => {
    const { page, key, open, cards, stage, stored, reload } = await adjustmentPage(t);
    const raw = JSON.stringify({ acts: { [adjustment]: change }, stages: {} }, null, 2);
    const starKey = "gg_fes_acts_adjust-test";
    const stars = JSON.stringify({ [`day1:main-stage:artist-a:${index === 0 ? "10:00" : "11:00"}`]: 2 });
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [starKey, stars]);
    await page.addInitScript(key => {
      window.adjustmentWrites = 0;
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) window.adjustmentWrites++;
        return setItem.call(this, name, value);
      };
    }, key);
    await open(raw);
    const checkCards = async () => {
      assert.match(await cards.first().textContent(), /10:00-10:25/);
      assert.match(await cards.last().textContent(), /11:00-11:25/);
      assert.equal(await cards.nth(index).locator(".slot-status").textContent(), "中止");
      assert.equal(await cards.nth(index).locator(".fa-star").count(), 2);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), starKey), stars);
    };
    const checkRejected = async () => {
      await stage.click();
      await page.locator("#shift-to").selectOption({ index });
      await shiftStageBy(page, minutes);
      assert.equal(await stored(), raw);
      assert.equal(await page.evaluate(() => window.adjustmentWrites), 0);
      const alert = page.locator("#custom-alert.opacity-100");
      assert.match(await alert.innerText(), /当日の範囲.*一括調整できません.*個別.*時刻を再指定.*変更を解除/);
      assert.equal(await page.locator("#stage-adjustment-cancel").isEnabled(), true);
      await checkCards();
    };
    await checkCards();
    await checkRejected();

    await reload();
    await checkCards();
    assert.equal(await stored(), raw);
    await page.locator("#schedule-adjust-toggle").click();
    await checkRejected();
    page.once("dialog", dialog => dialog.accept());
    await page.locator('[data-action="clearStageAdjustments"]').click();
    await page.locator("#alert-text").filter({ hasText: "ステージの調整を解除しました" }).waitFor();
    assert.deepEqual(JSON.parse(await stored()), { acts: {}, stages: {} });
    assert.equal(await page.evaluate(() => window.adjustmentWrites), 1);
    assert.equal(await cards.nth(index).locator(".slot-status").count(), 0);
    assert.equal(await cards.nth(index).locator(".fa-star").count(), 2);
  });
}

test("ステージ調整は当初の同時刻・同名の範囲候補を識別し、選んだ枠だけを移動する", async t => {
  const data = rangeEvent("duplicate-stage-labels");
  const [first] = data.schedule.day1["main-stage"];
  const slot = (artistKey, end) => ({ ...first, artistKey, end });
  const later = { ...first, start: "11:00", end: "11:25" };
  const last = { ...first, start: "12:00", end: "12:25" };
  data.artists.push(
    { key: "artist-b", name: "出演者名" },
    { key: "artist-c", name: "出演者名 " },
    { key: "artist-d", name: "別の出演者" },
  );
  data.stages.push({ key: "sub-stage", name: "サブステージ", category: "live" });
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day1["main-stage"] = [
    first, last, slot("artist-b", "10:43"), slot("artist-c", "10:25"), slot("artist-d", "10:25"), later,
  ];
  data.schedule.day1["sub-stage"] = [later];
  data.schedule.day2 = { "main-stage": [last], "sub-stage": [] };
  assert.deepEqual(EventValidation.validate(data), []);
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const storageKey = `morimori_adjustments_${data.event.key}`;
  const initial = { acts: { [firstAdjustment]: { startOffset: 15, endOffset: 10 } }, stages: {} };
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, JSON.stringify(initial)]);
  await page.goto(base + "?event=" + data.event.key);
  await checkTimetable(page, data);

  const mainStage = page.locator("#stage-columns > div").filter({ hasText: "メインステージ" });
  const options = [
    ["day1:main-stage:artist-a:10:00", "10:00〜10:25（artist-a） 出演者名"],
    ["day1:main-stage:artist-b:10:00", "10:00〜10:43 出演者名"],
    ["day1:main-stage:artist-c:10:00", "10:00〜10:25（artist-c） 出演者名"],
    ["day1:main-stage:artist-d:10:00", "10:00 別の出演者"],
    ["day1:main-stage:artist-a:11:00", "11:00 出演者名"],
    ["day1:main-stage:artist-a:12:00", "12:00 出演者名"],
  ];
  const checkOptions = async () => {
    await page.locator("#schedule-adjust-toggle").click();
    await mainStage.getByRole("button", { name: "調整", exact: true }).click();
    for (const [id, initialIndex] of [["shift-from", 0], ["shift-to", options.length - 1]]) {
      const select = page.locator(`#${id}`);
      assert.deepEqual(await select.locator("option").evaluateAll(items => items.map(item => [item.value, item.text])), options);
      assert.equal(await select.inputValue(), options[initialIndex][0]);
    }
  };
  assert.match(await mainStage.textContent(), /10:15-10:35/);
  await checkOptions();
  for (const id of ["shift-from", "shift-to"]) {
    await page.locator(`#${id}`).selectOption({ label: options[1][1] });
  }
  await shiftStageBy(page, 10);
  await page.locator("#alert-text").filter({ hasText: "1枠を10分遅らせました" }).waitFor();
  const expected = {
    ...initial,
    acts: { ...initial.acts, "day1:main-stage:artist-b:10:0:10:43": { startOffset: 10, endOffset: 10 } },
  };
  const checkSaved = async () => {
    assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), storageKey)), expected);
    await mainStage.getByText("10:10-10:53", { exact: true }).waitFor();
    assert.match(await mainStage.textContent(), /10:15-10:35/);
  };
  await checkSaved();
  await page.reload();
  await checkTimetable(page, data);
  await checkSaved();
  await checkOptions();
});

test("ステージ調整は当初の同時刻の出演者キーと別名を区別して枠を選択できる", async t => {
  const data = rangeEvent("stage-label-key-collision");
  const [first] = data.schedule.day1["main-stage"];
  const candidates = [
    ["east", "Band", "10:25", "10:00〜10:25（east） Band"],
    ["west", "Band", "10:25", "10:00〜10:25（west） Band"],
    ["guest", "Band（east）", "10:25", "10:00〜10:25 Band（east）"],
    ["other", "Band（east）", "10:43", "10:00〜10:43 Band（east）"],
  ];
  data.artists = candidates.map(([key, name]) => ({ key, name }));
  data.schedule.day1["main-stage"] = candidates.map(([artistKey, , end]) => ({ ...first, artistKey, end }));
  assert.deepEqual(EventValidation.validate(data), []);
  const { page, base } = await rangePage(t, rangeCatalog(data));
  await page.goto(base + "?event=" + data.event.key);
  await checkTimetable(page, data);

  await page.locator("#schedule-adjust-toggle").click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  const options = candidates.map(([key, , , label]) => [`day1:main-stage:${key}:10:00`, label]);
  for (const id of ["shift-from", "shift-to"]) {
    const select = page.locator(`#${id}`);
    assert.deepEqual(await select.locator("option").evaluateAll(items => items.map(item => [item.value, item.text])), options);
    await select.selectOption({ label: options[2][1] });
    assert.equal(await select.inputValue(), options[2][0]);
  }
  await shiftStageBy(page, 10);
  await page.locator("#alert-text").filter({ hasText: "1枠を10分遅らせました" }).waitFor();
  const storageKey = `morimori_adjustments_${data.event.key}`;
  const expected = { acts: { "day1:main-stage:guest:10:0:10:25": { startOffset: 10, endOffset: 10 } }, stages: {} };
  const checkSaved = async () => {
    assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), storageKey)), expected);
    await page.locator("#stage-columns").getByText("10:10-10:35", { exact: true }).waitFor();
  };
  await checkSaved();
  await page.reload();
  await checkTimetable(page, data);
  await checkSaved();
});

test("保存済みの当日外調整を除外しても00:00と23:59の調整を復元する", async t => {
  const { page, open, cards, stored, reload } = await adjustmentPage(t);
  const raw = JSON.stringify({
    acts: {
      [firstAdjustment]: { startOffset: -600, endOffset: -600 },
      [secondAdjustment]: { startOffset: 754, endOffset: 754 },
    },
    stages: {},
  }, null, 2);
  await open(raw, 0, 1439);
  await reload(0, 1439);
  assert.match(await cards.first().textContent(), /00:00-00:25/);
  assert.match(await cards.last().textContent(), /23:34-23:59/);
  assert.equal(await page.locator("#out-of-day-adjustment-notice").isVisible(), false);
  const ticks = page.locator("#time-axis > div:not(:first-child)");
  assert.deepEqual([await ticks.first().textContent(), await ticks.last().textContent()], ["00:00", "23:30"]);
  await page.locator("#time-slider").press("Home");
  assert.equal(await page.locator("#simulation-time-display").innerText(), "00:00");
  await page.locator("#time-slider").press("End");
  assert.equal(await page.locator("#simulation-time-display").innerText(), "23:59");
  assert.equal(await stored(), raw);
});

test("ステージ一括移動で文字列の分差を数値加算し、書込例外後も再試行できる", async t => {
  const { page, key, open, cards, stage, stored, reload } = await adjustmentPage(t);
  const untouched = {
    "day1:main-stage:artist-a:10:0:10:24": { startOffset: "8", cancelled: true },
    "day1:other:artist-a:10:0:10:25": { endOffset: "7" },
    "day2:main-stage:artist-a:10:0:10:25": { endOffset: "6" },
  };
  const stages = { "day2:main-stage": { cancelled: true } };
  const metadata = { note: { old: true }, enabled: false };
  const saved = {
    acts: { ...untouched, [firstAdjustment]: { ...metadata, startOffset: "5", endOffset: "5" } },
    stages,
  };
  const raw = JSON.stringify(saved, null, 2);
  await open(raw);
  const checkTimes = async (first, second) => {
    const times = (await cards.allTextContents()).map(content => content.match(/\d{2}:\d{2}-\d{2}:\d{2}/)?.[0]);
    assert.deepEqual(times, [first, second]);
  };
  await checkTimes("10:05-10:30", "11:00-11:25");
  await stage.click();
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name !== key) return setItem.call(this, name, value);
      Storage.prototype.setItem = setItem;
      throw new DOMException("test", "QuotaExceededError");
    };
  }, key);
  await shiftStageBy(page, 5);
  assert.match(await page.locator("#custom-alert.opacity-100").innerText(), /保存できませんでした/);
  assert.equal(await stored(), raw);
  await checkTimes("10:05-10:30", "11:00-11:25");

  await shiftStageBy(page, 5);
  await checkTimes("10:10-10:35", "11:05-11:30");
  saved.acts[firstAdjustment] = { ...metadata, startOffset: 10, endOffset: 10 };
  saved.acts[secondAdjustment] = { startOffset: 5, endOffset: 5 };
  assert.deepEqual(JSON.parse(await stored()), saved);
  await reload();
  await checkTimes("10:10-10:35", "11:05-11:30");

  await page.locator("#schedule-adjust-toggle").click();
  await stage.click();
  await page.locator("#shift-to").selectOption({ index: 0 });
  await shiftStageBy(page, -15);
  await checkTimes("09:55-10:20", "11:05-11:30");
  await shiftStageBy(page, 5);
  await checkTimes("10:00-10:25", "11:05-11:30");
  saved.acts[firstAdjustment] = { ...metadata, startOffset: 0, endOffset: 0 };
  assert.deepEqual(JSON.parse(await stored()), saved);
  for (const cancelled of [true, false]) {
    await page.locator("#stage-adjustment-cancel").click();
    saved.stages["day1:main-stage"] = { cancelled };
    assert.deepEqual(JSON.parse(await stored()), saved);
    assert.deepEqual(await cards.locator(".slot-status").allTextContents(), cancelled ? ["中止", "中止"] : ["変更"]);
  }
  await page.locator("#shift-to").selectOption({ index: 1 });
  await page.locator("#shift-from").selectOption({ index: 1 });
  await shiftStageBy(page, -5);
  delete saved.acts[secondAdjustment];
  assert.deepEqual(JSON.parse(await stored()), saved);
  page.once("dialog", dialog => dialog.accept());
  await page.locator('[data-action="clearStageAdjustments"]').click();
  await page.locator("#custom-alert.opacity-100").filter({ hasText: "ステージの調整を解除しました" }).waitFor();
  await reload();
  await checkTimes("10:00-10:25", "11:00-11:25");
  assert.equal(JSON.parse(await stored()).acts[firstAdjustment], undefined);
  assert.equal(JSON.parse(await stored()).stages["day1:main-stage"], undefined);
});

test("ステージ一括移動は00:00と23:59まで保存し、境界超過で全枠を維持する", async t => {
  const { page, open, cards, stage, stored, reload } = await adjustmentPage(t);
  const saved = {
    acts: {
      [firstAdjustment]: { startOffset: -595, endOffset: -595 },
      [secondAdjustment]: { startOffset: 749, endOffset: 749 },
    },
    stages: {},
  };
  await open(JSON.stringify(saved), 0, 1439);
  await stage.click();
  const checkBoundary = async (minutes, index, time, adjustment, offset) => {
    await shiftStageBy(page, minutes);
    assert.ok((await cards.nth(index).textContent()).includes(time));
    assert.deepEqual(JSON.parse(await stored()).acts[adjustment], { startOffset: offset, endOffset: offset });
    const raw = await stored();
    const before = await cards.allTextContents();
    await shiftStageBy(page, minutes);
    assert.match(await page.locator("#custom-alert.opacity-100").innerText(), /当日の範囲を超える/);
    assert.equal(await stored(), raw);
    assert.deepEqual(await cards.allTextContents(), before);
  };
  await checkBoundary(5, 1, "23:34-23:59", secondAdjustment, 754);
  await shiftStageBy(page, -5);
  await checkBoundary(-5, 0, "00:00-00:25", firstAdjustment, -600);
  await reload(0, 1439);
  assert.match(await cards.first().textContent(), /00:00-00:25/);
});

test("ステージ一括移動は不明・非整数・逆転した分差で正常な枠も変更しない", async t => {
  const { page, open, cards, stage, stored } = await adjustmentPage(t);
  for (const change of [
    { startOffset: "不明", endOffset: 0 },
    { startOffset: 0, endOffset: 0.5 },
    { startOffset: 25, endOffset: 0 },
    { startOffset: 30, endOffset: 0 },
  ]) {
    const saved = { acts: { [secondAdjustment]: change }, stages: {} };
    const raw = JSON.stringify(saved, null, 2);
    await open(raw);
    const before = await cards.allTextContents();
    await stage.click();
    await shiftStageBy(page, 5);
    assert.match(await page.locator("#custom-alert.opacity-100").innerText(), /一括調整できません/);
    assert.equal(await stored(), raw);
    assert.deepEqual(await cards.allTextContents(), before);
    assert.deepEqual(await page.evaluate(async () =>
      (await import("./js/timetable/model.js")).state.scheduleAdjustments), saved);
  }
});

for (const failed of ["stars", "adjustments", "manual", "memos"]) {
  test(`起動時に取得できなかった設定だけ保存を止め、再読み込み後に復元して変更できる（${failed}）`, async t => {
    const data = rangeEvent("read-test");
    const slots = data.schedule.day1["main-stage"];
    slots.push({ ...slots[0], start: "11:00", end: "11:25" });
    const { page, base } = await rangePage(t, rangeCatalog(data));
    const original = {
      stars: { "d1_0_artist-a_100": 1 },
      adjustments: { acts: { [firstAdjustment]: { startOffset: 5 } }, stages: {} },
      manual: [personalEntry("old", "旧予定", "10:00", "10:25")],
      memos: [personalEntry("old", "旧メモ", "10:00", "10:25")],
    };
    const key = failed === "stars" ? "gg_fes_acts_read-test" : `morimori_${failed}_read-test`;
    const raw = JSON.stringify(original[failed], null, 2);
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [key, raw]);
    await page.addInitScript(key => {
      if (sessionStorage.failedRead) return;
      const { getItem, setItem } = Storage.prototype;
      window.writes = 0;
      Storage.prototype.getItem = function (name) {
        if (name === key && !sessionStorage.failedRead) {
          sessionStorage.failedRead = "1";
          throw new DOMException("test", "SecurityError");
        }
        return getItem.call(this, name);
      };
      Storage.prototype.setItem = function (name, value) {
        if (name === key) window.writes++;
        return setItem.call(this, name, value);
      };
    }, key);
    await page.goto(base + "?event=read-test");
    await checkTimetable(page, data);
    assert.equal(await page.evaluate(() => sessionStorage.failedRead), "1");
    const settings = () => page.evaluate(async () => {
      const { state } = await import("./js/timetable/model.js");
      return {
        stars: Object.fromEntries(state.selectedActMap),
        adjustments: state.scheduleAdjustments,
        manual: state.manualEntries.map(entry => entry.name),
        memos: state.scheduleMemos.map(entry => entry.name),
      };
    });
    const change = async kind => {
      await page.locator(personalViews[kind]?.tab ?? "#tab-schedule").click();
      if (personalViews[kind]) {
        await page.getByRole("button", { name: personalViews[kind].add, exact: true }).click();
        await page.locator("#manual-entry-name").fill(kind);
        await page.locator("#manual-entry-note").fill("編集中");
        await page.locator('#manual-entry-modal [type="submit"]').click();
      } else {
        if (kind === "adjustments") await page.locator("#schedule-adjust-toggle").click();
        await page.locator("#stage-columns .cursor-pointer").nth(1).click();
        if (kind === "adjustments") {
          await page.locator("#act-adjustment-start").fill("11:05");
          await page.locator('#act-adjustment-modal [type="submit"]').click();
        }
      }
    };
    const before = await settings();
    await change(failed);
    assert.equal(await page.evaluate(() => window.writes), 0);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), raw);
    assert.match(await page.locator("#custom-alert.opacity-100").innerText(), /保存できません.*再読み込み/);
    assert.deepEqual(await settings(), before);
    if (personalViews[failed]) {
      assert.equal(await page.locator("#manual-entry-modal").isVisible(), true);
      assert.equal(await page.locator("#manual-entry-name").inputValue(), failed);
      assert.equal(await page.locator("#manual-entry-note").inputValue(), "編集中");
      await page.locator("#manual-entry-modal").getByText("キャンセル").click();
    } else if (failed === "adjustments") {
      assert.equal(await page.locator("#act-adjustment-start").inputValue(), "11:05");
      await page.locator('button[data-action="closeActAdjustment"]').click();
    } else {
      assert.equal(await page.locator("#stage-columns .fa-star").count(), 0);
    }

    for (const kind of Object.keys(original)) if (kind !== failed) await change(kind);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), raw);
    await page.reload();
    await checkTimetable(page, data);
    const restored = {
      stars: { "day1:main-stage:artist-a:10:00": 1 },
      adjustments: original.adjustments,
      manual: ["旧予定"],
      memos: ["旧メモ"],
    };
    const added = {
      stars: { "day1:main-stage:artist-a:11:00": 1 },
      adjustments: { acts: { [secondAdjustment]: { startOffset: 5, endOffset: 0, cancelled: false } }, stages: {} },
      manual: ["manual"],
      memos: ["memos"],
    };
    assert.deepEqual(await settings(), { ...added, [failed]: restored[failed] });
    await change(failed);
    await page.reload();
    await checkTimetable(page, data);
    if (failed === "stars") Object.assign(added.stars, restored.stars);
    else if (failed === "adjustments") Object.assign(added.adjustments.acts, restored.adjustments.acts);
    else added[failed].unshift(...restored[failed]);
    assert.deepEqual(await settings(), added);
  });
}

async function settingTabs(t, key, initial = null) {
  const data = rangeEvent("tabs");
  const slots = data.schedule.day1["main-stage"];
  slots.push({ ...slots[0], start: "11:00", end: "11:25" });
  const other = rangeEvent("other");
  const base = await startServer(t, rangeCatalog(data, other));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(10000);
  const a = await context.newPage();
  const b = await context.newPage();
  if (initial !== null) {
    await a.goto(base + "events.html");
    await a.evaluate(([key, raw]) => localStorage.setItem(key, raw), [key, initial]);
  }
  await b.addInitScript(key => {
    const { setItem } = Storage.prototype;
    window.writes = 0;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) window.writes++;
      return setItem.call(this, name, value);
    };
  }, key);
  for (const page of [a, b]) {
    await page.goto(base + "?event=tabs");
    await checkTimetable(page, data);
  }
  const stored = () => a.evaluate(key => localStorage.getItem(key), key);
  const checkConflict = async raw => {
    const alert = b.locator("#custom-alert.opacity-100");
    await alert.waitFor();
    assert.equal(await b.evaluate(() => window.writes), 0);
    assert.equal(await stored(), raw);
    assert.match(await alert.innerText(), /別のタブ.*保存.*再読み込み.*お試し/);
    assert.ok(await alert.evaluate(el => +getComputedStyle(el).zIndex >
      +getComputedStyle(document.getElementById("manual-entry-modal")).zIndex));
  };
  const reload = async () => {
    await b.reload();
    await checkTimetable(b, data);
  };
  return { a, b, base, other, stored, checkConflict, reload };
}

test("別タブの★を別枠・同枠の操作から守り、別種類・別イベントと再読込後の保存を許可する", async t => {
  const { a, b, base, other, stored, checkConflict, reload } = await settingTabs(t, "gg_fes_acts_tabs");
  const acts = page => page.locator("#stage-columns .cursor-pointer");
  await acts(a).first().click();
  const raw = await stored();
  const first = { "day1:main-stage:artist-a:10:00": 1 };
  assert.deepEqual(JSON.parse(raw), first);
  for (const index of [1, 0]) {
    await acts(b).nth(index).click();
    await checkConflict(raw);
    assert.equal(await b.locator("#stage-columns .fa-star").count(), 0);
  }
  await b.getByRole("button", { name: "+追加", exact: true }).click();
  await b.locator("#manual-entry-name").fill("別種類");
  await b.locator('#manual-entry-modal [type="submit"]').click();
  assert.equal(await b.evaluate(() => JSON.parse(localStorage.morimori_manual_tabs)[0].name), "別種類");
  await reload();
  assert.equal(await acts(b).first().locator(".fa-star").count(), 1);
  await acts(b).nth(1).click();
  await acts(b).nth(1).click();
  const both = await stored();
  assert.deepEqual(JSON.parse(both), { ...first, "day1:main-stage:artist-a:11:00": 2 });
  await b.goto(base + "?event=other");
  await checkTimetable(b, other);
  await acts(b).first().click();
  assert.deepEqual(await b.evaluate(() => JSON.parse(localStorage.gg_fes_acts_other)), first);
  assert.equal(await stored(), both);
});

test("別タブの調整を保ち、保存できなかった変更はフォームだけに残す", async t => {
  const { a, b, stored, checkConflict, reload } = await settingTabs(t, "morimori_adjustments_tabs");
  const acts = page => page.locator("#stage-columns .cursor-pointer");
  for (const [page, index, start] of [[b, 1, "11:05"], [a, 0, "10:05"]]) {
    await page.locator("#schedule-adjust-toggle").click();
    await acts(page).nth(index).click();
    await page.locator("#act-adjustment-start").fill(start);
  }
  await a.locator('#act-adjustment-modal [type="submit"]').click();
  const raw = await stored();
  assert.equal(JSON.parse(raw).acts[firstAdjustment].startOffset, 5);
  await b.locator('#act-adjustment-modal [type="submit"]').click();
  await checkConflict(raw);
  assert.equal(await b.locator("#act-adjustment-modal").isVisible(), true);
  assert.equal(await b.locator("#act-adjustment-start").inputValue(), "11:05");
  assert.deepEqual(await b.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments), { acts: {}, stages: {} });
  assert.match(await acts(b).nth(1).textContent(), /11:00-11:25/);
  await reload();
  assert.match(await acts(b).first().textContent(), /10:05-10:25/);
});

async function fillPersonalDraft(page, kind, name, existing) {
  const { tab, cards, add } = personalViews[kind];
  await page.locator(tab).click();
  if (existing) await page.locator(cards).getByText(existing, { exact: true }).click();
  else await page.getByRole("button", { name: add, exact: true }).click();
  await page.locator("#manual-entry-name").fill(name);
  await page.locator("#manual-entry-start").fill("12:05");
  await page.locator("#manual-entry-end").fill("12:30");
  await page.locator("#manual-entry-note").fill("入力中の本文");
}

async function checkPersonalDraft(page, name) {
  assert.equal(await page.locator("#manual-entry-modal").isVisible(), true);
  assert.equal(await page.locator("#manual-entry-name").inputValue(), name);
  assert.equal(await page.locator("#manual-entry-start").inputValue(), "12:05");
  assert.equal(await page.locator("#manual-entry-end").inputValue(), "12:30");
  assert.equal(await page.locator("#manual-entry-note").inputValue(), "入力中の本文");
}

const submitPersonal = page => page.locator('#manual-entry-modal [type="submit"]').click();
for (const kind of ["manual", "memos"]) {
  test(`別タブの予定を守り、追加中・編集中の入力を残し、再読込後に更新できる（${kind}）`, async t => {
    const { a, b, stored, checkConflict, reload } = await settingTabs(t, `morimori_${kind}_tabs`);
    for (const [existing, name] of [[null, "先に追加"], ["先に追加", "先に更新"]]) {
      await fillPersonalDraft(b, kind, "下書き", existing);
      await fillPersonalDraft(a, kind, name, existing);
      await submitPersonal(a);
      const raw = await stored();
      assert.equal(JSON.parse(raw)[0].name, name);
      await submitPersonal(b);
      await checkConflict(raw);
      await checkPersonalDraft(b, "下書き");
      assert.equal(await b.locator(personalViews[kind].cards).getByText("下書き").count(), 0);
      await reload();
    }
    await fillPersonalDraft(b, kind, "再編集", "先に更新");
    await submitPersonal(b);
    assert.equal(JSON.parse(await stored())[0].name, "再編集");
  });
}

test("別タブで削除した予定メモやキーを古い編集で復活させない", async t => {
  const key = "morimori_memos_tabs";
  const initial = JSON.stringify([personalEntry("id", "旧予定", "10:00", "10:25")]);
  const { a, b, stored, checkConflict, reload } = await settingTabs(t, key, initial);
  await fillPersonalDraft(b, "memos", "未保存", "旧予定");
  await fillPersonalDraft(a, "memos", "削除対象", "旧予定");
  a.once("dialog", dialog => dialog.accept());
  await a.locator("#manual-entry-delete").click();
  await a.locator("#manual-entry-modal").waitFor({ state: "hidden" });
  assert.equal(await stored(), "[]");
  await submitPersonal(b);
  await checkConflict("[]");
  await checkPersonalDraft(b, "未保存");
  await a.evaluate(key => localStorage.removeItem(key), key);
  await submitPersonal(b);
  await checkConflict(null);
  await checkPersonalDraft(b, "未保存");
  await reload();
  await b.locator("#tab-memos").click();
  assert.equal(await b.locator("#schedule-memo-list button").count(), 0);
});

async function acceptAfterChange(page, selector, change) {
  const pending = page.waitForEvent("dialog");
  const click = page.locator(selector).click();
  const dialog = await pending;
  try {
    return await change();
  } finally {
    await dialog.accept();
    await click;
  }
}

for (const kind of ["manual", "memos"]) {
  test(`削除確認中に別タブが同じIDの予定を更新したら承認後も保存しない（${kind}）`, async t => {
    const hidden = personalEntry("retained", "非表示", "09:00", "09:25");
    const initial = JSON.stringify([personalEntry("id", "旧予定", "10:00", "10:25"), hidden]);
    const { a, b, stored, checkConflict } = await settingTabs(t, `morimori_${kind}_tabs`, initial);
    await fillPersonalDraft(b, kind, "未保存", "旧予定");
    await fillPersonalDraft(a, kind, "最新", "旧予定");
    const raw = await acceptAfterChange(b, "#manual-entry-delete", async () => {
      await submitPersonal(a);
      return stored();
    });
    assert.equal(JSON.parse(raw)[0].name, "最新");
    assert.deepEqual(JSON.parse(raw)[1], hidden);
    await checkConflict(raw);
    await checkPersonalDraft(b, "未保存");
  });
}

test("ステージ一括解除の確認中に別タブが保存した調整を承認後も保つ", async t => {
  const initial = {
    acts: { [firstAdjustment]: { startOffset: 5 }, "day1:main-stage:artist-a:10:0:10:24": { cancelled: true } },
    stages: {},
  };
  const { a, b, stored, checkConflict } = await settingTabs(t, "morimori_adjustments_tabs", JSON.stringify(initial));
  for (const page of [a, b]) await page.locator("#schedule-adjust-toggle").click();
  await b.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await a.locator("#stage-columns .cursor-pointer").nth(1).click();
  await a.locator("#act-adjustment-start").fill("11:05");
  const raw = await acceptAfterChange(b, '[data-action="clearStageAdjustments"]', async () => {
    await a.locator('#act-adjustment-modal [type="submit"]').click();
    return stored();
  });
  assert.equal(JSON.parse(raw).acts[secondAdjustment].startOffset, 5);
  await checkConflict(raw);
  assert.deepEqual(await b.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments), initial);
});

test("別タブとの原文比較は空白の差も検出し、直前取得・書込例外後も旧★を失わず再試行できる", async t => {
  const key = "gg_fes_acts_tabs";
  const raw = '{ "d1_0_artist-a_100": 1, "day1:main-stage:artist-a:01:12": 2 }';
  const { a, b, stored, checkConflict } = await settingTabs(t, key, raw);
  const select = () => b.locator("#stage-columns .cursor-pointer").nth(1).click();
  const changed = JSON.stringify(JSON.parse(raw));
  await a.evaluate(([key, value]) => localStorage.setItem(key, value), [key, changed]);
  await select();
  await checkConflict(changed);
  await a.evaluate(([key, value]) => localStorage.setItem(key, value), [key, raw]);
  for (const method of ["getItem", "setItem"]) {
    await b.evaluate(([key, method]) => {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (name, ...args) {
        if (name === key) {
          Storage.prototype[method] = original;
          throw new DOMException("test", method === "getItem" ? "SecurityError" : "QuotaExceededError");
        }
        return original.call(this, name, ...args);
      };
    }, [key, method]);
    await select();
    assert.equal(await stored(), raw);
    assert.equal(await b.evaluate(() => window.writes), 0);
    assert.match(await b.locator("#custom-alert.opacity-100").innerText(), method === "getItem" ? /確認できなかった/ : /空き容量/);
    assert.equal(await b.locator("#stage-columns .fa-star").count(), 1);
  }
  await select();
  assert.deepEqual(JSON.parse(await stored()), { [selectionA]: 2, [selectionC]: 1, "day1:main-stage:artist-a:11:00": 1 });
});

test("版27からの更新失敗時は旧一覧を維持し、再試行後は取込と4種類の設定をオフラインで復元する", async t => {
  const builtin = rangeEvent("builtin", null);
  const imported = rangeEvent("upgrade", null);
  const overrides = rangeCatalog(builtin);
  const worker = read("sw.js").toString();
  const version = worker.match(/const VERSION = "(\d+)"/)[1];
  const library = "js/shared/event-library.js";
  // 版27の格納キーを照合しない読込だけを再現し、新旧シェルを一覧の表示で区別する。
  overrides.set("sw.js", worker.replace(`VERSION = "${version}"`, 'VERSION = "27"'));
  overrides.set(library, read(library).toString().replace(" || displayData.event.key !== key", ""));
  const { page, base } = await rangePage(t, overrides, "allow", { [library]: "public, max-age=600" });
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  const previous = await activeCache(page);
  assert.ok(previous.endsWith(":27:a"));
  const saved = {
    "morimori.custom-event.upgrade": JSON.stringify(imported),
    "morimori.custom-event.other": JSON.stringify(rangeEvent("mismatch", null)),
    gg_fes_acts_upgrade: '{ "day1:main-stage:artist-a:10:00": 1 }',
    morimori_adjustments_upgrade: JSON.stringify({ acts: { [firstAdjustment]: { startOffset: 5 } }, stages: {} }),
    morimori_manual_upgrade: JSON.stringify([personalEntry("a", "旧予定", "12:00", "12:30")]),
    morimori_memos_upgrade: JSON.stringify([personalEntry("b", "旧メモ", "13:00", "13:30")]),
  };
  await page.evaluate(values => { Object.assign(localStorage, values); }, saved);
  overrides.delete("sw.js");
  overrides.delete(library);
  const originalCatalog = overrides.get("data/event-catalog.json");
  overrides.set("data/event-catalog.json", '{"events":[]}');
  assert.ok(Number(version) > 27);
  assert.equal(await updateWorker(page), "redundant");
  assert.equal(await activeCache(page), previous);
  await page.context().setOffline(true);
  await page.reload();
  const names = page.locator("#imported-events h3");
  assert.deepEqual((await names.allTextContents()).sort(), ["mismatch", "upgrade"]);
  await page.locator("#builtin-events a").click();
  await checkTimetable(page, builtin);

  overrides.set("data/event-catalog.json", originalCatalog);
  await page.context().setOffline(false);
  assert.equal(await updateWorker(page), "activated");
  assert.ok((await activeCache(page)).endsWith(`:${version}:a`));
  await page.context().setOffline(true);
  await page.goto(base + "events.html");
  assert.deepEqual(await names.allTextContents(), ["upgrade"]);
  await page.locator("#imported-events a").click();
  await checkTimetable(page, imported);
  await page.reload();
  await checkTimetable(page, imported);
  const act = page.locator("#stage-columns .cursor-pointer").first();
  assert.equal(await act.locator(".fa-star").count(), 1);
  assert.match(await act.textContent(), /10:05-10:25/);
  await page.locator("#stage-columns").getByText("旧予定", { exact: true }).waitFor();
  await page.locator("#tab-memos").click();
  await page.locator("#schedule-memo-list").getByText("旧メモ", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), saved);
});

const collisionNotice = /収録.*優先.*個人設定.*イベント一覧.*書き出/;
const collisionAction = /重複.*個人設定/;

test("同キー保護は両カードと実際に選んだ収録に表示し、旧取込の書き出しとJSON単独削除を保つ", async t => {
  const builtin = rangeEvent("first", null);
  const original = rangeEvent("first", false);
  original.event.name = "旧取込";
  const { page, base } = await rangePage(t, rangeCatalog(builtin, rangeEvent("other", null)));
  const stored = { "morimori.custom-event.first": JSON.stringify(original), gg_fes_acts_first: '{ "day1:main-stage:artist-a:10:00": 2 }' };
  await page.evaluate(values => { Object.assign(localStorage, values); }, stored);
  await page.reload();
  const first = page.locator("#builtin-events article").first();
  const imported = page.locator("#imported-events article");
  await first.waitFor();
  for (const card of [first, imported]) assert.match(await card.textContent(), collisionNotice);
  assert.doesNotMatch(await page.locator("#builtin-events article").last().textContent(), collisionNotice);
  const download = page.waitForEvent("download");
  await imported.getByText("JSONを書き出す").click();
  assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path())), original);
  assert.match(await page.locator("#import-message").textContent(), /event.timeRange.*null/);

  for (const query of ["?event=first", "?event=first&source=imported", "", "?event=unknown"]) {
    await page.goto(base + query);
    await checkTimetable(page, builtin);
    assert.match(await page.locator("#setting-notice").innerText(), collisionNotice);
    const act = page.locator("#stage-columns .cursor-pointer").first();
    await act.click();
    assert.equal(await act.locator(".fa-star").count(), 2);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), stored);
  }
  await page.goto(base + "?event=other");
  await page.locator("#stage-columns .cursor-pointer").first().click();
  stored.gg_fes_acts_other = '{"day1:main-stage:artist-a:10:00":1}';
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), stored);
  await page.goto(base + "events.html");
  await first.waitFor();
  page.once("dialog", dialog => dialog.accept());
  await imported.getByText("取込JSONを削除").click();
  await page.locator("#import-message").filter({ hasText: "削除しました" }).waitFor();
  assert.doesNotMatch(await first.textContent(), collisionNotice);
  delete stored["morimori.custom-event.first"];
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), stored);
});

test("同キー保護は収録表示後の取込・取得不能を通信なしで再確認し、解消後は保存できる", async t => {
  const data = rangeEvent("tabs");
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const other = await page.context().newPage();
  await other.goto(base + "events.html");
  await page.goto(base);
  await checkTimetable(page, data);
  let requests = 0;
  page.on("request", request => { if (request.url().endsWith("event-catalog.json")) requests++; });
  const act = page.locator("#stage-columns .cursor-pointer").first();
  const key = "morimori.custom-event.tabs";
  const write = raw => other.evaluate(([k, value]) => {
    if (value === null) localStorage.removeItem(k);
    else localStorage.setItem(k, value);
  }, [key, raw]);
  for (const raw of [JSON.stringify(data), "{", JSON.stringify(rangeEvent("other")), JSON.stringify(rangeEvent("tabs", true)), null]) {
    await write(raw);
    if (raw === null) {
      await page.evaluate(key => {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name !== key) return get.call(this, name);
          Storage.prototype.getItem = get;
          throw new DOMException("test", "SecurityError");
        };
      }, key);
    }
    await act.click();
    assert.equal(await page.evaluate(() => localStorage.getItem("gg_fes_acts_tabs")), null);
    assert.match(await page.locator("#alert-text").innerText(), raw === JSON.stringify(data) ? collisionAction : /確認でき.*個人設定/);
    assert.equal(await other.evaluate(k => localStorage.getItem(k), key), raw);
  }
  await act.click();
  assert.equal(await act.locator(".fa-star").count(), 1);
  assert.equal(await page.locator("#setting-notice").isVisible(), false);
  assert.equal(requests, 0);
});

test("同キー保護は取込表示後に収録された場合も4設定を守り、入力と調整を維持する", async t => {
  const { original, originalRaw, seed, checkStorage } = importedRemovalFixture();
  const overrides = rangeCatalog(rangeEvent("first"));
  const { page, base } = await rangePage(t, overrides);
  await seed(page);
  await page.goto(base + "?event=" + original.event.key);
  await checkTimetable(page, original);
  for (const [path, body] of rangeCatalog(original)) overrides.set(path, body);
  const denied = async action => {
    await page.locator("#alert-text").evaluate(el => { el.textContent = ""; });
    await action();
    await page.locator("#alert-text").filter({ hasText: collisionAction }).waitFor();
    await checkStorage(page, originalRaw);
  };
  const act = page.locator("#stage-columns .cursor-pointer").first();
  await denied(() => act.click());
  assert.match(await page.locator("#setting-notice").innerText(), collisionNotice);
  assert.equal(await act.locator(".fa-star").count(), 1);
  await page.locator("#schedule-adjust-toggle").click();
  await act.click();
  await page.locator("#act-adjustment-start").fill("10:10");
  for (const button of ['#act-adjustment-modal [type="submit"]', "#act-adjustment-cancel", '[data-action="clearActAdjustment"]']) {
    await denied(() => page.locator(button).click());
    assert.equal(await page.locator("#act-adjustment-start").inputValue(), "10:10");
  }
  await page.locator('button[data-action="closeActAdjustment"]').click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await denied(() => shiftStageBy(page, 5));
  await denied(() => page.locator("#stage-adjustment-cancel").click());
  page.on("dialog", dialog => dialog.accept());
  await denied(() => page.locator('[data-action="clearStageAdjustments"]').click());
  assert.deepEqual(await page.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments),
    { acts: { [firstAdjustment]: { startOffset: 5 } }, stages: {} });
  await page.locator('button[data-action="closeStageAdjustment"]').click();
  for (const [kind, name] of [["manual", "手入力の予定"], ["memos", "保存したメモ"]]) {
    for (const existing of [null, name]) {
      await fillPersonalDraft(page, kind, "変更中", existing);
      await denied(() => submitPersonal(page));
      if (existing) await denied(() => page.locator("#manual-entry-delete").click());
      await checkPersonalDraft(page, "変更中");
      await page.getByRole("button", { name: "キャンセル" }).click();
    }
  }
  await page.reload();
  await checkTimetable(page, original);
  assert.match(await act.textContent(), /10:05-10:25/);
  await checkStorage(page, originalRaw);
});

async function delayedSettingPage(t, withLegacySelection = false) {
  const data = rangeEvent("pending");
  const slots = data.schedule.day1["main-stage"];
  slots.push({ ...slots[0], start: "11:00", end: "11:25" });
  if (withLegacySelection) {
    data.event.timeRange = { start: "01:00", end: "22:00" };
    slots.unshift({ ...slots[0], start: "01:10", end: "01:30" });
  }
  data.event.days.push({ key: "day2", date: { day: 2, weekday: "日" } });
  data.schedule.day2 = data.schedule.day1;
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  const other = await page.context().newPage();
  const raw = JSON.stringify(data, null, 2);
  const setImport = value => other.evaluate(value => {
    if (value === null) localStorage.removeItem("morimori.custom-event.pending");
    else localStorage.setItem("morimori.custom-event.pending", value);
  }, value);
  await other.goto(base + "events.html");
  if (withLegacySelection) {
    await other.evaluate(() => localStorage.gg_fes_acts_pending = JSON.stringify({ "d1_0_artist-a_110": 2 }));
  }
  await setImport(raw);
  for (const tab of [page, other]) {
    await tab.goto(base + "?event=pending");
    await checkTimetable(tab, data, withLegacySelection ? 60 : 600);
  }
  const release = await delaySettingChecks(page);
  const stored = () => other.evaluate(() => ({ ...localStorage }));
  const acts = page.locator("#stage-columns .cursor-pointer");
  return { page, other, acts, raw, setImport, stored, release };
}

async function delaySettingChecks(page) {
  // JSON応答を操作ごとに保留し、解放順と別タブの先行保存を制御する。
  await page.evaluate(() => {
    window.pending = [];
    const fetch = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("event-catalog.json")) return fetch(url, options);
      return Promise.resolve({ ok: true, json: () => new Promise(resolve => pending.push(resolve)) });
    };
  });
  return async (index = 0, conflict = false) => {
    await page.waitForFunction(i => pending.length > i, index);
    await page.evaluate(([i, catalog]) => pending.splice(i, 1)[0](catalog), [
      index, JSON.parse(rangeCatalog(rangeEvent(conflict ? "pending" : "builtin")).get("data/event-catalog.json")),
    ]);
  };
}

test("ステージ連続移動は収録・取込で選択した全枠を押すたびに順番に保存する", async t => {
  function stageEvent(key) {
    const data = rangeEvent(key);
    const slots = data.schedule.day1["main-stage"];
    slots.push({ ...slots[0], start: "11:00", end: "11:25" }, { ...slots[0], start: "12:00", end: "12:25" });
    return data;
  }
  const { page, base } = await rangePage(t, rangeCatalog(stageEvent("builtin")));
  const expected = delta => ({
    acts: {
      [firstAdjustment]: { startOffset: delta ? 5 + delta : "5", endOffset: delta ? 2 + delta : "2", cancelled: true },
      ...(delta ? { [secondAdjustment]: { startOffset: delta, endOffset: delta } } : {}),
      "day1:main-stage:artist-a:12:0:12:25": { startOffset: "4" },
      "day1:main-stage:artist-a:10:0:10:24": { cancelled: true },
    },
    stages: { "day2:main-stage": { cancelled: true } },
  });
  for (const key of ["builtin", "pending"]) {
    const data = stageEvent(key);
    const storageKey = "morimori_adjustments_" + key;
    await page.evaluate(([key, data, initial]) => {
      if (data.event.key === "pending") localStorage.setItem("morimori.custom-event.pending", JSON.stringify(data));
      localStorage.setItem(key, JSON.stringify(initial));
    }, [storageKey, data, expected(0)]);
    await page.goto(base + "?event=" + key);
    await checkTimetable(page, data);
    const release = key === "pending" && await delaySettingChecks(page);
    await page.evaluate(key => {
      window.writes = [];
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        setItem.call(this, name, value);
        if (name === key) writes.push(JSON.parse(value));
      };
    }, storageKey);
    await page.locator("#schedule-adjust-toggle").click();
    await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
    await page.locator("#shift-to").selectOption({ index: 1 });
    for (const delta of [5, 10, 10, -5]) await shiftStageBy(page, delta);
    const totals = [5, 15, 25, 20];
    if (release) {
      for (const total of totals) {
        await release();
        assert.deepEqual(await page.evaluate(() => writes.at(-1)), expected(total));
      }
    }
    assert.deepEqual(await page.evaluate(() => writes), totals.map(expected));
    await page.reload();
    await checkTimetable(page, data);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey), expected(20));
    const cards = page.locator("#stage-columns .cursor-pointer");
    assert.match(await cards.first().textContent(), /10:25-10:47/);
    assert.match(await cards.first().textContent(), /中止/);
    assert.match(await cards.nth(1).textContent(), /11:20-11:45/);
    assert.match(await cards.last().textContent(), /12:04-12:25/);
  }
});

async function openPendingStage(page) {
  await page.locator("#schedule-adjust-toggle").click();
  const stage = page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true });
  await stage.click();
  return {
    stage,
    summary: page.locator("#stage-adjustment-summary"),
    cancel: page.locator("#stage-adjustment-cancel"),
    clear: page.locator("button[data-action=clearStageAdjustments]"),
    close: page.locator("button[data-action=closeStageAdjustment]"),
    shift: page.locator('[data-action=shiftStageSchedule][data-value="5"]'),
  };
}

test("ステージ連続移動の2回目が日付境界を越えると1回目の全枠を維持する", async t => {
  const data = rangeEvent("pending");
  data.schedule.day1["main-stage"].push({ artistKey: "artist-a", start: "23:29", end: "23:54" });
  const { page, base } = await rangePage(t, rangeCatalog(rangeEvent("builtin")));
  await page.evaluate(data => localStorage.setItem("morimori.custom-event.pending", JSON.stringify(data)), data);
  await page.goto(base + "?event=pending");
  await checkTimetable(page, data, 600, 1439);
  const release = await delaySettingChecks(page);
  const { summary, cancel } = await openPendingStage(page);
  await shiftStageBy(page, 5);
  await shiftStageBy(page, 5);
  await release();
  assert.match(await page.locator("#alert-text").textContent(), /当日の範囲を超える/);
  assert.match(await summary.textContent(), /未保存の移動 1回/);
  assert.equal(await cancel.isEnabled(), true);
  assert.equal(await page.evaluate(() => pending.length), 0);
  await page.reload();
  await checkTimetable(page, data, 600, 1439);
  const cards = page.locator("#stage-columns .cursor-pointer");
  assert.match(await cards.first().textContent(), /10:05-10:30/);
  assert.match(await cards.last().textContent(), /23:34-23:59/);
});

test("ステージ連続移動は照会・書込の失敗時に残りを中断し、確定値から手動再試行できる", async t => {
  const { page, release, stored } = await delayedSettingPage(t);
  const { summary, cancel, clear, shift } = await openPendingStage(page);
  const checkSaved = async delta => {
    const offsets = { startOffset: delta, endOffset: delta };
    const expected = { acts: { [firstAdjustment]: offsets, [secondAdjustment]: offsets }, stages: {} };
    assert.deepEqual(JSON.parse((await stored()).morimori_adjustments_pending), expected);
    assert.deepEqual(await page.evaluate(async () =>
      (await import("./js/timetable/model.js")).state.scheduleAdjustments), expected);
  };
  for (const [failure, total] of [["照会", 5], ["書込", 20]]) {
    for (const delta of [5, 10, -5]) await shiftStageBy(page, delta);
    await release();
    await checkSaved(total);
    assert.match(await summary.textContent(), /処理中 残り2回/);
    assert.equal(await cancel.isDisabled(), true);
    assert.equal(await clear.isDisabled(), true);
    if (failure === "照会") {
      await page.evaluate(() => pending.shift()(null));
      assert.match(await page.locator("#alert-text").textContent(), /重複を確認できない/);
    } else {
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name !== "morimori_adjustments_pending") return setItem.call(this, name, value);
          Storage.prototype.setItem = setItem;
          throw new DOMException("test", "QuotaExceededError");
        };
      });
      await release();
      assert.match(await page.locator("#alert-text").textContent(), /保存できませんでした/);
    }
    await checkSaved(total);
    assert.equal(await page.evaluate(() => pending.length), 0);
    assert.match(await summary.textContent(), /未保存の移動 2回/);
    for (const control of [shift, cancel, clear]) assert.equal(await control.isEnabled(), true);
    await shiftStageBy(page, 10);
    await release();
    await checkSaved(total + 10);
    assert.doesNotMatch(await summary.textContent(), /処理中|未保存/);
  }
  await cancel.click();
  for (const control of [shift, cancel, clear]) assert.equal(await control.isDisabled(), true);
  await release();
  assert.match(await summary.textContent(), /中止中/);
  page.once("dialog", dialog => dialog.accept());
  await clear.click();
  await page.waitForFunction(() => pending.length === 1);
  for (const control of [shift, cancel, clear]) assert.equal(await control.isDisabled(), true);
  await release();
  for (const control of [shift, cancel, clear]) assert.equal(await control.isEnabled(), true);
  assert.deepEqual(JSON.parse((await stored()).morimori_adjustments_pending), { acts: {}, stages: {} });
});

test("ステージ連続移動は開き直し・範囲・日付・モード変更で待機分を捨て、取込原文と先行保存を保護する", async t => {
  const { page, other, raw, setImport, release, stored } = await delayedSettingPage(t);
  const { close, stage, cancel, summary } = await openPendingStage(page);
  const start = async () => {
    await shiftStageBy(page, 5);
    await shiftStageBy(page, 10);
    assert.equal(await page.evaluate(() => pending.length), 1);
    assert.equal(await cancel.isDisabled(), true);
  };
  const initial = await stored();
  for (const change of [
    async () => { await close.click(); await stage.click(); },
    async () => {
      await page.locator("#shift-to").selectOption({ index: 0 });
      await page.locator("#shift-to").selectOption({ index: 1 });
    },
    // 通常は背面が inert になるため、日・モードの切替ハンドラーを直接発火する。
    () => page.evaluate(() => {
      document.getElementById("day-day2-btn").click();
      document.getElementById("day-day1-btn").click();
    }),
    () => page.evaluate(() => {
      document.getElementById("schedule-adjust-toggle").click();
      document.getElementById("schedule-adjust-toggle").click();
    }),
  ]) {
    await start();
    await change();
    assert.equal(await cancel.isEnabled(), true);
    await shiftStageBy(page, -5);
    await release();
    assert.equal(await cancel.isDisabled(), true);
    assert.deepEqual(await stored(), initial);
    await close.click();
    await release();
    assert.deepEqual(await stored(), initial);
    await stage.click();
  }
  const setEventKey = key => page.evaluate(async key => {
    (await import("./js/timetable/model.js")).state.activeEventKey = key;
  }, key);
  await start();
  await setEventKey("builtin");
  await release();
  assert.equal(await page.evaluate(() => pending.length), 0);
  assert.deepEqual(await stored(), initial);
  await setEventKey("pending");
  await start();
  await setImport(raw + " ");
  await release();
  assert.match(await page.locator("#alert-text").textContent(), /取込データ.*変更/);
  assert.equal(await page.evaluate(() => pending.length), 0);
  await setImport(raw);
  assert.deepEqual(await stored(), initial);
  await start();
  await openPendingStage(other);
  await shiftStageBy(other, 15);
  await other.locator("#alert-text").filter({ hasText: "15分遅らせました" }).waitFor();
  const latest = await stored();
  await release();
  assert.match(await page.locator("#alert-text").textContent(), /別のタブ/);
  assert.match(await summary.textContent(), /未保存の移動 2回/);
  assert.equal(await page.evaluate(() => pending.length), 0);
  assert.deepEqual(await stored(), latest);
  await page.reload();
  await page.locator("#stage-columns .cursor-pointer").first().filter({ hasText: "10:15-10:40" }).waitFor();
});

test("旧★の専用操作の確認中に表示変更・取込置換・別タブ保存があれば保留し、再読込後の値で移す", async t => {
  const { page, other, raw, setImport, stored, release } = await delayedSettingPage(t, true);
  const notice = await openLegacyActions(page);
  const move = notice.getByRole("button", { name: "01:10に移す" });
  const initial = await stored();
  const alert = page.locator("#alert-text");
  page.on("dialog", dialog => dialog.accept());
  await move.click();
  await page.waitForFunction(() => pending.length === 1);
  await page.locator("#tab-list").click();
  await page.locator("#tab-schedule").click();
  await release();
  assert.deepEqual(await stored(), initial);
  assert.ok(await move.isVisible());
  assert.doesNotMatch(await alert.textContent(), /移しました/);
  await notice.getByRole("button", { name: "旧★を解除" }).click();
  await setImport(raw + " ");
  await release();
  assert.match(await alert.textContent(), /取込データ.*変更/);
  assert.ok(await move.isVisible());
  assert.equal((await stored()).gg_fes_acts_pending, initial.gg_fes_acts_pending);
  await setImport(raw);
  await move.click();
  await other.locator("#stage-columns .cursor-pointer").nth(1).click();
  await other.locator("#stage-columns .fa-star").waitFor();
  const latest = await stored();
  await release();
  assert.match(await alert.textContent(), /別のタブ.*再読み込み/);
  assert.ok(await move.isVisible());
  assert.equal(await page.locator("#check-counter").textContent(), "選択中: 0枠");
  assert.deepEqual(await stored(), latest);
  await page.reload();
  await openLegacyActions(page);
  await move.click();
  await notice.waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse((await stored()).gg_fes_acts_pending), {
    [selectionC]: 1, "day1:main-stage:artist-a:01:10": 2,
  });
});

test("同キー保護の待機中は取込原文の置換・消失と別タブの先行保存を見逃さない", async t => {
  const { page, other, acts, raw, setImport, stored, release } = await delayedSettingPage(t);
  for (const value of [raw + " ", null]) {
    await acts.first().click();
    await setImport(value);
    await release();
    assert.match(await page.locator("#alert-text").innerText(), /取込データ.*変更.*削除.*再読み込み/);
    assert.deepEqual(await stored(), value ? { "morimori.custom-event.pending": value } : {});
    await setImport(raw);
  }
  await acts.first().click();
  await other.locator("#stage-columns .cursor-pointer").last().click();
  await other.locator("#stage-columns .fa-star").waitFor();
  const saved = await stored();
  await release();
  assert.match(await page.locator("#alert-text").innerText(), /別のタブ.*再読み込み/);
  assert.deepEqual(await stored(), saved);
  assert.equal(await acts.locator(".fa-star").count(), 0);
  await page.reload();
  await acts.last().locator(".fa-star").waitFor();
});

test("モーダルの保存確認中に日付が変わった場合も調整と個人予定を確定しない", async t => {
  const { page, stored, release } = await delayedSettingPage(t);
  const initial = await stored();
  await page.locator("#schedule-adjust-toggle").click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await shiftStageBy(page, 5);
  await setModelDay(page, "day2");
  await release();
  assert.deepEqual(await stored(), initial);
  assert.deepEqual(await page.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments), { acts: {}, stages: {} });
  await page.locator("button[data-action=closeStageAdjustment]").click();
  await setModelDay(page, "day1");
  await fillPersonalDraft(page, "memos", "下書き");
  await submitPersonal(page);
  await setModelDay(page, "day2");
  await release();
  assert.deepEqual(await stored(), initial);
  await checkPersonalDraft(page, "下書き");
  assert.deepEqual(await page.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleMemos), []);
});

test("同キー保護の確認中に日付・モード・対象・入力を戻しても古い操作を適用しない", async t => {
  const { page, acts, stored, release } = await delayedSettingPage(t);
  const initial = await stored();
  const discard = async change => {
    await change();
    await release();
    assert.deepEqual(await stored(), initial);
  };
  await acts.first().click();
  await discard(async () => {
    await page.locator("#day-day2-btn").click();
    await page.locator("#day-day1-btn").click();
  });
  const adjust = page.locator("#schedule-adjust-toggle");
  await acts.first().click();
  await discard(async () => { await adjust.click(); await adjust.click(); });
  await adjust.click();
  await acts.first().click();
  await page.locator("#act-adjustment-cancel").click();
  await discard(async () => {
    await page.locator('button[data-action="closeActAdjustment"]').click();
    await acts.last().click();
  });
  assert.equal(await page.locator("#act-adjustment-start").inputValue(), "11:00");
  await page.locator('button[data-action="closeActAdjustment"]').click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await shiftStageBy(page, 5);
  await discard(async () => {
    await page.locator("#shift-to").selectOption({ index: 0 });
    await page.locator("#shift-to").selectOption({ index: 1 });
  });
  assert.deepEqual(await page.evaluate(async () =>
    (await import("./js/timetable/model.js")).state.scheduleAdjustments), { acts: {}, stages: {} });
  await page.locator('button[data-action="closeStageAdjustment"]').click();
  await fillPersonalDraft(page, "memos", "初稿");
  await submitPersonal(page);
  await discard(() => page.locator("#manual-entry-name").fill("改稿"));
  await checkPersonalDraft(page, "改稿");
  await submitPersonal(page);
  await discard(async () => {
    await page.getByRole("button", { name: "キャンセル" }).click();
    await fillPersonalDraft(page, "memos", "改稿");
  });
  await checkPersonalDraft(page, "改稿");
  await submitPersonal(page);
  await submitPersonal(page);
  await release(1);
  await page.locator("#schedule-memo-list").getByText("改稿").waitFor();
  const saved = await stored();
  await release(0, true);
  assert.equal(JSON.parse(saved.morimori_memos_pending).length, 1);
  assert.equal(await page.locator("#setting-notice").isVisible(), false);
  assert.deepEqual(await stored(), saved);
});

test("同キー保護は応答逆転で旧操作を破棄し、出演者詳細の★を保存成功時だけ更新する", async t => {
  const { page, acts, stored, release } = await delayedSettingPage(t);
  await acts.first().click();
  await acts.last().click();
  await release(1);
  await acts.last().locator(".fa-star").waitFor();
  const saved = await stored();
  await release();
  assert.deepEqual(await stored(), saved);
  assert.equal(await acts.first().locator(".fa-star").count(), 0);
  await page.locator("#tab-list").click();
  await page.locator("#artist-directory").getByText("出演者名", { exact: true }).first().click();
  const item = page.locator("#modal-schedule-list > div").first();
  await item.click();
  await release();
  await item.locator(".fa-star").waitFor();
  const both = await stored();
  assert.equal(Object.keys(JSON.parse(both.gg_fes_acts_pending)).length, 2);
  await item.click();
  await release(0, true);
  assert.match(await page.locator("#alert-text").innerText(), collisionAction);
  assert.equal(await item.locator(".fa-star").count(), 1);
  assert.deepEqual(await stored(), both);
});

test("出演者のキーボード操作は★の保存待ちに移動したフォーカスを奪わない", async t => {
  const { page, stored, release } = await delayedSettingPage(t);
  const directory = page.locator("#artist-directory");
  const modal = page.locator("#artist-detail-modal");
  const schedule = modal.locator("#modal-schedule-list");
  const close = modal.locator("button[aria-label=閉じる]");
  const opener = directory.getByRole("button", { name: /^出演者名.*の詳細を開く$/ });
  const star = (scope, start) => scope.locator(`button[data-act-id="day1:main-stage:artist-a:${start}"]`);
  const checkFocus = async control => assert.equal(await control.evaluate(el => el === document.activeElement), true);
  const press = key => page.keyboard.press(key);
  await page.locator("#tab-list").click();
  await opener.focus();
  await press("Tab");
  await checkFocus(star(directory, "10:00"));
  await press("Enter");
  await press("Tab");
  await checkFocus(star(directory, "11:00"));
  await release();
  await star(directory, "10:00").locator(".fa-star").waitFor();
  await checkFocus(star(directory, "11:00"));
  assert.deepEqual(JSON.parse((await stored()).gg_fes_acts_pending), { "day1:main-stage:artist-a:10:00": 1 });

  await opener.press("Space");
  await press("Tab");
  await checkFocus(star(schedule, "10:00"));
  await press("Space");
  await press("Tab");
  await checkFocus(star(schedule, "11:00"));
  await release();
  await star(schedule, "10:00").locator(".fa-star").nth(1).waitFor();
  await checkFocus(star(schedule, "11:00"));

  await press("Enter");
  await release(0, true);
  assert.match(await page.locator("#alert-text").innerText(), collisionAction);
  await checkFocus(star(schedule, "11:00"));
  assert.equal(await star(schedule, "11:00").locator(".fa-star").count(), 0);
  const beforeClose = await stored();
  assert.deepEqual(JSON.parse(beforeClose.gg_fes_acts_pending), { "day1:main-stage:artist-a:10:00": 2 });

  await press("Space");
  await close.press("Enter");
  await modal.waitFor({ state: "hidden" });
  await checkFocus(opener);
  await press("Enter");
  await checkFocus(close);
  await release();
  await checkFocus(close);
  assert.equal(await star(schedule, "11:00").locator(".fa-star").count(), 0);
  assert.deepEqual(await stored(), beforeClose);
});

test("同キー保護はオフラインの有効カタログと別タブの収録更新を反映し、重複解消後に再試行できる", async t => {
  const first = rangeEvent("first");
  const data = rangeEvent("custom");
  const overrides = rangeCatalog(first);
  const { page, base } = await rangePage(t, overrides, "allow");
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  await importEvent(page, data);
  await page.locator("#imported-events a").click();
  await checkTimetable(page, data);
  const other = await page.context().newPage();
  await other.goto(base + "?event=first");
  await checkTimetable(other, first);
  const update = async events => {
    for (const [path, body] of rangeCatalog(...events)) overrides.set(path, body);
    await page.context().setOffline(false);
    await other.locator("#check-event-updates").click();
    await other.locator("#event-update-result").filter({ hasText: /最新です|保存しました/ }).waitFor();
    await page.context().setOffline(true);
  };
  await page.context().setOffline(true);
  const act = page.locator("#stage-columns .cursor-pointer").first();
  await act.click();
  await act.locator(".fa-star").waitFor();
  const saved = await page.evaluate(() => ({ ...localStorage }));
  await update([first, data]);
  await act.click();
  await page.locator("#alert-text").filter({ hasText: collisionAction }).waitFor();
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), saved);
  await update([first]);
  await act.click();
  await act.locator(".fa-star").nth(1).waitFor();
  assert.equal(await page.locator("#setting-notice").isVisible(), false);
  await page.reload();
  await checkTimetable(page, data);
  assert.equal(await act.locator(".fa-star").count(), 2);
});

async function catalogSwitchPage(t, cacheControl = "public, max-age=600") {
  const imported = importedRemovalFixture();
  const first = rangeEvent("first");
  const second = rangeEvent("second");
  const added = rangeEvent(imported.original.event.key);
  added.event.name = "後から収録されたイベント";
  const overrides = rangeCatalog(first, second);
  const { page, base } = await rangePage(t, overrides, "allow", {
    "data/event-catalog.json": cacheControl,
  });
  await page.locator("#offline-storage-summary").filter({ hasText: "2/2 件のデータをオフライン保存済み" }).waitFor();
  await imported.seed(page);
  await imported.removeAll(page).waitFor();
  const other = await page.context().newPage();
  await other.goto(base + "?event=first");
  await checkTimetable(other, first);
  const serve = extra => {
    const data = extra ? rangeCatalog(first, second, extra) : rangeCatalog(first, second);
    for (const [path, body] of data) overrides.set(path, body);
  };
  const update = async (extra, oldRemains = false) => {
    serve(extra);
    const oldName = await activeCache(other);
    await other.locator("#check-event-updates").click();
    await other.locator("#event-update-result").filter({ hasText: /最新です|保存しました/ }).waitFor();
    assert.notEqual(await activeCache(other), oldName);
    assert.equal(await other.evaluate(name => caches.has(name), oldName), oldRemains);
  };
  return { page, base, first, added, imported, other, serve, update };
}

// Workerが有効名を読んだ後の1要求だけを、実際の照合の直前または直後で保留する。
async function pauseDataMatch(page, path, afterMatch = false) {
  const [worker] = page.context().serviceWorkers();
  const name = await activeCache(page);
  const pause = await worker.evaluateHandle(({ path, afterMatch }) => {
    const match = caches.match.bind(caches);
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    caches.match = async (target, options) => {
      if (target !== new URL(path, self.registration.scope).href) return match(target, options);
      delete caches.match;
      const cached = afterMatch && await match(target, options);
      entered(options.cacheName);
      await resume;
      return afterMatch ? cached : match(target, options);
    };
    return { started, release };
  }, { path, afterMatch });
  return async switchData => {
    const pendingName = await pause.evaluate(({ started }) => Promise.race([
      started, new Promise(resolve => setTimeout(() => resolve(null), 5000)),
    ]));
    assert.equal(pendingName, name);
    await switchData();
    await pause.evaluate(({ release }) => release());
  };
}

for (const scenario of ["旧名の再利用", "旧世代の削除失敗", "同名への再切替", "再照合中の切替"]) {
  for (const action of ["★変更", "明示削除"]) {
    test(`世代切替中の${scenario}でも${action}を止め取込と設定を保持する`, { timeout: 30000 }, async t => {
      const { page, added, imported, other, serve, update } = await catalogSwitchPage(t);
      const editing = action === "★変更";
      const act = page.locator("#stage-columns .cursor-pointer").first();
      if (editing) {
        await imported.card(page).getByRole("link").click();
        await checkTimetable(page, imported.original);
      }
      const path = "data/event-catalog.json";
      const oldName = await activeCache(page);
      const again = scenario === "再照合中の切替";
      const twice = scenario === "同名への再切替";
      const duringMatch = await pauseDataMatch(page, path, twice);
      if (editing) await act.click();
      else await imported.confirm(page, true, true);
      let held, duringRetry;
      await duringMatch(async () => {
        if (scenario === "旧世代の削除失敗") {
          await page.context().serviceWorkers()[0].evaluate(oldName => {
            const remove = caches.delete.bind(caches);
            caches.delete = async name => {
              if (name !== oldName) return remove(name);
              delete caches.delete;
              throw new Error("旧世代の削除に失敗");
            };
          }, oldName);
          await update(added, true);
        } else if (twice) {
          await update();
          await update(added);
          assert.equal(await activeCache(page), oldName);
        } else if (again) {
          await update();
          duringRetry = await pauseDataMatch(page, path);
        } else {
          await update(added);
          serve();
          let hold;
          const pending = new Promise(resolve => { hold = resolve; });
          await page.context().route("**/data/second.json", hold, { times: 1 });
          await other.locator("#check-event-updates").click();
          held = await pending;
          const keys = name => page.evaluate(async name => {
            const catalog = await caches.match("./data/event-catalog.json", { cacheName: name });
            return (await catalog.json()).events.map(item => item.key);
          }, name);
          assert.deepEqual(await keys(oldName), ["first", "second"]);
          assert.deepEqual(await keys(await activeCache(page)), ["first", "second", added.event.key]);
        }
      });
      if (again) await duringRetry(async () => {
        await update(added);
        serve(); // 競合後にネットへ逃げると、収録との重複を見落とす。
      });
      const expected = again ? /重複を確認できない/ : /重複して/;
      if (editing) await page.locator("#alert-text").filter({ hasText: expected }).waitFor();
      else await page.locator("#import-message").filter({ hasText: "削除" }).waitFor();
      if (held) {
        await held.fulfill({ status: 503 });
        await other.locator("#event-update-result").filter({ hasText: "更新を確認できませんでした" }).waitFor();
        assert.notEqual(await activeCache(page), oldName);
        assert.equal(await page.evaluate(name => caches.has(name), oldName), false);
      }
      await imported.checkStorage(page, imported.originalRaw);
      const message = page.locator(editing ? "#alert-text" : "#import-message");
      assert.match(await message.textContent(), expected);
      if (editing) assert.equal(await act.locator(".fa-star").count(), 1);
    });
  }
}

for (const action of ["★変更", "明示削除"]) {
  test(`世代切替中の${action}は旧HTTP一覧に戻らず同キーの収録を検出する`, async t => {
    const { page, added, imported, update } = await catalogSwitchPage(t);
    const editing = action === "★変更";
    const act = page.locator("#stage-columns .cursor-pointer").first();
    if (editing) {
      await imported.card(page).getByRole("link").click();
      await checkTimetable(page, imported.original);
      assert.equal(await act.locator(".fa-star").count(), 1);
    }
    const duringMatch = await pauseDataMatch(page, "data/event-catalog.json");
    if (editing) await act.click();
    else await imported.confirm(page, true, true);
    await duringMatch(() => update(added));
    if (editing) {
      await page.locator("#alert-text").filter({ hasText: "重複して" }).waitFor();
      assert.match(await page.locator("#alert-text").textContent(), /重複して/);
      await imported.checkStorage(page, imported.originalRaw);
      await update();
      await act.click();
      await act.locator(".fa-star").nth(1).waitFor();
      await page.reload();
      await checkTimetable(page, imported.original);
      assert.equal(await act.locator(".fa-star").count(), 2);
    } else {
      const message = page.locator("#import-message");
      await message.filter({ hasText: /削除/ }).waitFor();
      assert.match(await message.textContent(), /削除を中止.*重複して/);
      await imported.checkStorage(page, imported.originalRaw);
      await imported.card(page).getByRole("link").click();
      await checkTimetable(page, added);
      assert.match(await page.locator("#setting-notice").innerText(), collisionNotice);
    }
  });
}

for (const path of ["data/event-catalog.json", "data/first.json"]) {
  test(`世代切替中の${path}照合は通信断後も収録を起動し★を復元する`, async t => {
    const { page, base, first, update } = await catalogSwitchPage(t, "no-store");
    await page.evaluate(id => localStorage.gg_fes_acts_first = JSON.stringify({ [id]: 1 }), selectionC);
    const duringMatch = await pauseDataMatch(page, path);
    await page.goto(base + "?event=first", { waitUntil: "commit" });
    await duringMatch(async () => {
      await update();
      await page.context().setOffline(true);
    });
    await checkTimetable(page, first);
    assert.equal(await page.locator("#stage-columns .cursor-pointer").first().locator(".fa-star").count(), 1);
  });
}

test("有効カタログ欠落時の通信中に世代が替われば保存済みの同キーを検出する", { timeout: 30000 }, async t => {
  const { page, added, imported, update } = await catalogSwitchPage(t);
  assert.ok(await page.evaluate(async name => (await caches.open(name)).delete("./data/event-catalog.json"),
    await activeCache(page)));
  let hold;
  const pending = new Promise(resolve => { hold = resolve; });
  await page.context().route("**/data/event-catalog.json", hold, { times: 1 });
  await imported.confirm(page, true, true);
  const route = await pending;
  const response = await route.fetch();
  await update(added);
  await route.fulfill({ response });
  const message = page.locator("#import-message");
  await message.filter({ hasText: "削除" }).waitFor();
  assert.match(await message.textContent(), /削除を中止.*重複して/);
  await imported.checkStorage(page, imported.originalRaw);
});

for (const offline of [false, true]) {
  test(`有効カタログ欠落時は旧HTTP一覧を使わず${offline ? "判定不能で保護する" : "配信中の同キーを検出する"}`, async t => {
    const { page, base, added, imported, update } = await catalogSwitchPage(t);
    const editor = await page.context().newPage();
    const url = new URL(await imported.card(page).getByRole("link").getAttribute("href"), base);
    await editor.goto(url.href);
    await checkTimetable(editor, imported.original);
    await update(added);
    assert.ok(await page.evaluate(async name => (await caches.open(name)).delete("./data/event-catalog.json"),
      await activeCache(page)));
    await page.context().setOffline(offline);
    const reason = offline ? /重複を確認できない/ : /重複して/;
    const act = editor.locator("#stage-columns .cursor-pointer").first();
    await act.click();
    await editor.locator("#alert-text").waitFor();
    assert.match(await editor.locator("#alert-text").textContent(), reason);
    await imported.checkStorage(page, imported.originalRaw);
    await imported.confirm(page, true, true);
    const message = page.locator("#import-message");
    await message.filter({ hasText: "削除" }).waitFor();
    assert.match(await message.textContent(), reason);
    await editor.reload();
    await checkTimetable(editor, offline ? imported.original : added);
    assert.equal(await act.locator(".fa-star").count(), 1);
    await imported.checkStorage(page, imported.originalRaw);
  });
}

test("同キー保護中は未作成の4設定を追加せず、ステージの解除を取り消しても変更しない", async t => {
  const data = rangeEvent("conflict");
  const { page, base } = await rangePage(t, rangeCatalog(data));
  const initial = { "morimori.custom-event.conflict": JSON.stringify(data) };
  await page.evaluate(values => { Object.assign(localStorage, values); }, initial);
  await page.goto(base);
  await checkTimetable(page, data);
  await page.locator("#stage-columns .cursor-pointer").first().click();
  await page.locator("#schedule-adjust-toggle").click();
  await page.locator("#stage-columns").getByRole("button", { name: "調整", exact: true }).click();
  await page.locator("#stage-adjustment-cancel").click();
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator('[data-action="clearStageAdjustments"]').click();
  assert.match(await page.locator("#stage-adjustment-summary").textContent(), /開催予定.*時刻変更 0/);
  await page.locator('button[data-action="closeStageAdjustment"]').click();
  for (const kind of ["manual", "memos"]) {
    await fillPersonalDraft(page, kind, "追加予定");
    await submitPersonal(page);
    await checkPersonalDraft(page, "追加予定");
    await page.getByRole("button", { name: "キャンセル" }).click();
  }
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), initial);
});

test("版28の一覧は更新失敗時に残り、再試行後はオフラインの通常削除で4設定を保つ", async t => {
  const overrides = rangeCatalog(rangeEvent("builtin", null));
  const worker = read("sw.js").toString();
  const version = worker.match(/const VERSION = "(\d+)"/)[1];
  // 版28の削除ボタンの表記だけを再現して、新旧の一覧を区別する。
  const script = "js/events.js";
  overrides.set("sw.js", worker.replace(`VERSION = "${version}"`, 'VERSION = "28"'));
  overrides.set(script, read(script).toString().replace('"取込JSONを削除"', '"削除"'));
  const { page } = await rangePage(t, overrides, "allow", { [script]: "public, max-age=600" });
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  const previous = await activeCache(page);
  assert.ok(previous.endsWith(":28:a"));
  const { seed, card, checkStorage, originalRaw, confirm, removeAll } = importedRemovalFixture();
  await seed(page);
  const oldButton = card(page).getByRole("button", { name: "削除", exact: true });
  await oldButton.waitFor();

  overrides.delete("sw.js");
  overrides.delete(script);
  const catalogPath = "data/event-catalog.json";
  const originalCatalog = overrides.get(catalogPath);
  overrides.set(catalogPath, '{"events":[]}');
  assert.ok(Number(version) > 28);
  assert.equal(await updateWorker(page), "redundant");
  assert.equal(await activeCache(page), previous);
  await page.context().setOffline(true);
  await page.reload();
  await oldButton.waitFor();
  await checkStorage(page, originalRaw);

  overrides.set(catalogPath, originalCatalog);
  await page.context().setOffline(false);
  assert.equal(await updateWorker(page), "activated");
  assert.ok((await activeCache(page)).endsWith(`:${version}:a`));
  await page.context().setOffline(true);
  await page.reload();
  await removeAll(page).waitFor();
  await card(page).getByRole("button", { name: "取込JSONを削除", exact: true }).waitFor();
  await checkStorage(page, originalRaw);
  await confirm(page, true);
  await page.locator("#import-message").filter({ hasText: "取込JSONを削除しました" }).waitFor();
  await checkStorage(page, null);
});

test("版29のタイテは更新失敗時に残り、再試行後はオフラインでも閉じたエリアを操作できない", async t => {
  const data = rangeEvent("nav-update", null);
  const overrides = rangeCatalog(data);
  const worker = read("sw.js").toString();
  const version = worker.match(/const VERSION = "(\d+)"/)[1];
  overrides.set("sw.js", worker.replace(`VERSION = "${version}"`, 'VERSION = "29"'));
  // 版29で閉じたパネルが操作可能だった初期HTMLと開閉処理だけを再現する。
  const app = "js/timetable/app.js";
  overrides.set("index.html", read("index.html").toString().replace(/id="filter-content"\s+inert/, 'id="filter-content"'));
  overrides.set(app, read(app).toString().replace("panel.inert = !isFilterOpen;", ""));
  const { page, base } = await rangePage(t, overrides, "allow", { [app]: "public, max-age=600" });
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  const previous = await activeCache(page);
  assert.ok(previous.endsWith(":29:a"));
  await page.goto(base + "?event=nav-update");
  const checkPanel = async blocked => {
    await checkTimetable(page, data);
    const toggle = page.locator('[data-action="toggleFilterAccordion"]');
    const canFocus = () => page.locator('#filter-content [data-category="live"]').first().evaluate(button => {
      button.focus();
      return button === document.activeElement;
    });
    assert.equal(await canFocus(), !blocked);
    await toggle.click();
    assert.equal(await canFocus(), true);
    await toggle.click();
    assert.equal(await canFocus(), !blocked);
  };
  await checkPanel(false);

  for (const file of ["sw.js", "index.html", app]) overrides.delete(file);
  const catalogPath = "data/event-catalog.json";
  const originalCatalog = overrides.get(catalogPath);
  overrides.set(catalogPath, '{"events":[]}');
  assert.ok(Number(version) > 29);
  assert.equal(await updateWorker(page), "redundant");
  assert.equal(await activeCache(page), previous);
  await page.context().setOffline(true);
  await page.reload();
  await checkPanel(false);

  overrides.set(catalogPath, originalCatalog);
  await page.context().setOffline(false);
  assert.equal(await updateWorker(page), "activated");
  assert.ok((await activeCache(page)).endsWith(`:${version}:a`));
  await page.context().setOffline(true);
  await page.reload();
  await checkPanel(true);
});

async function checkShellUpgrade(t, oldVersion, files) {
  const data = rangeEvent("shell-update", null);
  const overrides = rangeCatalog(data);
  const worker = read("sw.js").toString();
  const version = worker.match(/const VERSION = "(\d+)"/)[1];
  assert.ok(Number(version) > oldVersion);
  overrides.set("sw.js", worker.replace(`VERSION = "${version}"`, `VERSION = "${oldVersion}"`));
  const current = files.map(file => read(file).toString());
  // Git履歴を使わず、旧版で保存した各ファイルを識別する。
  const previous = current.map((text, i) => files[i].endsWith(".html")
    ? `<!-- v${oldVersion} -->\n` + text
    : `/* v${oldVersion} */\n` + text);
  files.forEach((file, i) => overrides.set(file, previous[i]));
  const { page, base } = await rangePage(t, overrides, "allow",
    Object.fromEntries(files.map(file => [file, "public, max-age=600"])));
  await page.locator("#offline-storage-summary").filter({ hasText: "1/1 件のデータをオフライン保存済み" }).waitFor();
  const oldData = await activeCache(page);
  assert.ok(oldData.endsWith(`:${oldVersion}:a`));
  await page.goto(base + "?event=" + data.event.key);
  await checkTimetable(page, data);
  const checkOffline = async (expectedData, expectedFiles) => {
    await page.context().setOffline(true);
    await page.reload();
    await checkTimetable(page, data);
    assert.equal(await activeCache(page), expectedData);
    for (const [i, file] of files.entries()) {
      const actual = await page.evaluate(async path => (await fetch(path, { cache: "no-store" })).text(), file);
      assert.equal(actual, expectedFiles[i], file);
    }
  };

  for (const file of ["sw.js", ...files]) overrides.delete(file);
  const catalogPath = "data/event-catalog.json";
  const originalCatalog = overrides.get(catalogPath);
  overrides.set(catalogPath, '{"events":[]}');
  assert.equal(await updateWorker(page), "redundant");
  await checkOffline(oldData, previous);

  overrides.set(catalogPath, originalCatalog);
  await page.context().setOffline(false);
  assert.equal(await updateWorker(page), "activated");
  await checkOffline(oldData.replace(/:\d+:a$/, `:${version}:a`), current);
}

test("版30からの更新失敗時は旧版の全体表を維持し、再試行後はオフラインで新版の描画JSとCSSを使う", async t => {
  await checkShellUpgrade(t, 30, ["js/timetable/timeline.js", "js/timetable/personal.js", "assets/css/timetable.css"]);
});

test("版31からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の時刻同期JSを使う", async t => {
  await checkShellUpgrade(t, 31, ["js/timetable/clock.js", "js/timetable/app.js"]);
});

test("版32からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の★選択画面とJSを使う", async t => {
  await checkShellUpgrade(t, 32, ["index.html", "js/timetable/app.js", "js/timetable/model.js", "js/timetable/selection.js"]);
});

test("版33からの更新失敗時は旧版を維持し、再試行後はオフラインで新版のマイタイテ描画JSを使う", async t => {
  await checkShellUpgrade(t, 33, ["js/timetable/timeline.js"]);
});

test("版34からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の出演者画面とJSを使う", async t => {
  await checkShellUpgrade(t, 34, ["index.html", "js/timetable/app.js", "js/timetable/artists.js"]);
});

test("版35からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の出演枠・ステージ調整画面とJSを使う", async t => {
  await checkShellUpgrade(t, 35, [
    "index.html", "js/timetable/adjustments.js", "js/timetable/app.js",
    "js/timetable/model.js", "js/timetable/timeline.js",
  ]);
});

test("版36からの更新失敗時は旧版を維持し、再試行後はオフラインで新版のステージ調整JSを使う", async t => {
  await checkShellUpgrade(t, 36, ["js/timetable/adjustments.js"]);
});

test("版37からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の個人予定JSとCSSを使う", async t => {
  await checkShellUpgrade(t, 37, ["js/timetable/model.js", "js/timetable/personal.js", "assets/css/timetable.css"]);
});

test("版38からの更新失敗時は旧版を維持し、再試行後はオフラインで新版の収録読込と更新確認のJSを使う", async t => {
  await checkShellUpgrade(t, 38, ["js/shared/offline.js", "js/timetable/model.js", "js/timetable/offline-ui.js"]);
});

test("版39からの更新失敗時は旧版を維持し、再試行後はオフラインで新版のタイテとイベント一覧のHTML・JS・CSSを使う", async t => {
  await checkShellUpgrade(t, 39, [
    "index.html", "events.html", "js/events.js", "js/timetable/app.js",
    "js/timetable/artists.js", "js/timetable/ui.js", "assets/css/timetable.css",
  ]);
});

test("版40からの更新失敗時は旧版を維持し、再試行後はオフラインで個人予定・収録更新・出演者・起動復旧の新版を使う", async t => {
  await checkShellUpgrade(t, 40, [
    "index.html", "js/timetable/app.js", "js/timetable/artists.js", "js/timetable/model.js",
    "js/timetable/offline-ui.js", "js/timetable/ui.js", "assets/css/timetable.css",
  ]);
});
