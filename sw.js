const VERSION = "41";
importScripts("./js/shared/validation.js?v=" + VERSION);

const SCOPE = self.registration.scope;
const PREFIX = "morimori-json:" + SCOPE + ":";
const SHELL = PREFIX + VERSION;
const url = path => new URL(path, SCOPE).href;
const CATALOG = url("./data/event-catalog.json");
const ACTIVE_DATA = url("./active-data");
const SHELL_FILES = [
  "./index.html",
  "./events.html",
  "./js/events.js",
  "./js/shared/event-library.js",
  "./js/shared/offline.js",
  "./js/shared/validation.js",
  "./js/timetable/adjustments.js",
  "./js/timetable/app.js",
  "./js/timetable/artists.js",
  "./js/timetable/clock.js",
  "./js/timetable/model.js",
  "./js/timetable/offline-ui.js",
  "./js/timetable/personal.js",
  "./js/timetable/selection.js",
  "./js/timetable/timeline.js",
  "./js/timetable/ui.js",
  "./assets/css/timetable.css",
  "./assets/css/tailwind.css",
  "./assets/vendor/fontawesome/css/all.min.css",
  "./assets/vendor/fontawesome/webfonts/fa-brands-400.woff2",
  "./assets/vendor/fontawesome/webfonts/fa-regular-400.woff2",
  "./assets/vendor/fontawesome/webfonts/fa-solid-900.woff2",
  "./assets/vendor/fontawesome/webfonts/fa-v4compatibility.woff2",
  "./templates/event-template.json",
  "./manifest.webmanifest",
  "./assets/icons/icon.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
].map(url);

async function activeDataName(shell) {
  const pointer = await shell.match(ACTIVE_DATA);
  return pointer ? pointer.text() : null;
}

async function download(path) {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
  return response;
}

// 照合中に2回切り替わり、同じキャッシュ名に戻る場合も区別する。
let dataRevision = 0;

// 一覧と全イベントの検証・保存が完了するまで、利用中のキャッシュは切り替えない。
async function updateData(shell) {
  const previousName = await activeDataName(shell);
  const previous = previousName && await caches.open(previousName);
  const nextName = SHELL + (previousName === SHELL + ":a" ? ":b" : ":a");
  await caches.delete(nextName);
  const next = await caches.open(nextName);
  const changed = new Set();
  try {
    const response = await download(CATALOG);
    const events = EventValidation.validateCatalog(await response.clone().json());
    await next.put(CATALOG, response);
    const oldCatalog = await previous?.match(CATALOG);
    const oldEvents = oldCatalog ? (await oldCatalog.json()).events : [];
    const oldByKey = new Map(oldEvents.map(item => [item.key, item]));
    for (const item of events) {
      const path = url(item.dataUrl);
      const response = await download(path);
      const json = await response.clone().text();
      const data = JSON.parse(json);
      const errors = EventValidation.validate(data);
      if (errors.length || data.event.key !== item.key) {
        throw new Error(errors[0] || "イベントのkeyが一致しません。");
      }
      const old = await previous?.match(path);
      if (!old || JSON.stringify(oldByKey.get(item.key)) !== JSON.stringify(item) ||
          await old.text() !== json) changed.add(item.key);
      oldByKey.delete(item.key);
      await next.put(path, response);
    }
    for (const key of oldByKey.keys()) changed.add(key);
    await shell.put(ACTIVE_DATA, new Response(nextName));
    dataRevision++;
  } catch (error) {
    await caches.delete(nextName);
    throw error;
  }
  if (previousName) await caches.delete(previousName).catch(console.warn);
  return [...changed];
}

async function compareEvent(data, events, displayed) {
  if (typeof displayed.item !== "string" || typeof displayed.body !== "string") return;
  const item = events.find(item => item.key === displayed.key);
  if (!item) return "missing";
  const response = await data.match(url(item.dataUrl));
  if (!response) return;
  const body = await response.text();
  return JSON.stringify(item) === displayed.item && body === displayed.body ? "same" : "changed";
}

async function inspectCache(shell, displayedEvent) {
  const files = new Set((await shell.keys()).map(request => request.url));
  const revision = dataRevision;
  const dataName = await activeDataName(shell);
  const data = dataName && await caches.open(dataName);
  const catalog = await data?.match(CATALOG);
  const events = catalog ? (await catalog.json()).events : [];
  const urls = new Set(data ? (await data.keys()).map(request => request.url) : []);
  const cachedEventKeys = events.filter(item => urls.has(url(item.dataUrl))).map(item => item.key);
  const shellReady = Boolean(catalog) && SHELL_FILES.every(path => files.has(path));
  let eventComparison;
  if (catalog && displayedEvent) {
    eventComparison = await compareEvent(data, events, displayedEvent);
    if (await activeDataName(shell) !== dataName || revision !== dataRevision) eventComparison = undefined;
  }
  return {
    shellReady,
    allFilesReady: shellReady && events.length === cachedEventKeys.length,
    cachedEventKeys,
    eventComparison,
    lastCheckedAt: new Date().toISOString(),
  };
}

function cacheApp(shell) {
  return shell.addAll(SHELL_FILES.map(path => new Request(path, { cache: "reload" })));
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await cacheApp(shell);
    await updateData(shell);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const active = await activeDataName(await caches.open(SHELL));
    for (const name of await caches.keys()) {
      if (name === SHELL || name === active) continue;
      const legacy = /^morimori-json-(shell|runtime)-v\d+$/.test(name);
      if (name.startsWith(PREFIX) || (legacy && await caches.match(url("./index.html"), { cacheName: name }))) {
        await caches.delete(name);
      }
    }
    await self.clients.claim();
  })());
});

let updating;
async function refresh(shell) {
  try {
    if (!(await inspectCache(shell)).shellReady) await cacheApp(shell);
    const updatedEventKeys = await updateData(shell);
    return { networkCheckSucceeded: true, updatedEventKeys };
  } catch (error) {
    console.warn("更新に失敗しました", error);
    return { networkCheckSucceeded: false, updatedEventKeys: [] };
  }
}

self.addEventListener("message", event => {
  const type = event.data?.type;
  const port = event.ports[0];
  if (!port || !["GET_OFFLINE_STATUS", "REFRESH_OFFLINE_CACHE"].includes(type)) return;
  event.waitUntil((async () => {
    const refreshing = type === "REFRESH_OFFLINE_CACHE";
    let result = {};
    if (refreshing) {
      updating ??= caches.open(SHELL).then(refresh).finally(() => { updating = null; });
      result = await updating;
    }
    const shell = await caches.open(SHELL);
    // 反映操作では、次の有効世代が未確定の間に旧世代との一致を返さない。
    const displayedEvent = !refreshing && updating ? undefined : event.data.displayedEvent;
    const status = await inspectCache(shell, displayedEvent);
    if (!refreshing && updating) status.eventComparison = undefined;
    port.postMessage({ ...status, ...result });
  })().catch(error => {
    console.warn(error);
    port.postMessage(null);
  }));
});

// イベント選択のクエリはページ側で処理する。
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(SCOPE)) return;
  const path = new URL(request.url);
  path.search = "";
  path.hash = "";
  const target = path.href === SCOPE ? url("./index.html") : path.href;
  const isData = target.startsWith(url("./data/"));
  if (!isData && !SHELL_FILES.includes(target)) return;
  event.respondWith((async () => {
    const shell = await caches.open(SHELL);
    if (!isData) return await shell.match(target) || fetch(request);
    // 旧名には削除に失敗した応答や作成途中の一覧もある。切替を検出したら一度だけ読み直す。
    for (let attempt = 0; attempt < 2; attempt++) {
      const revision = dataRevision;
      const name = await activeDataName(shell);
      const cached = name && await caches.match(target, { cacheName: name });
      if (await activeDataName(shell) !== name || revision !== dataRevision) continue;
      if (cached) return cached;
      if (target !== CATALOG) return fetch(request);
      // 有効な一覧が欠落した場合だけ、古いHTTPキャッシュを避けて取得する。
      const response = await fetch(request, { cache: "no-store" });
      if (await activeDataName(shell) === name && revision === dataRevision) return response;
    }
    // 競合が続く場合は取込との重複を判定できない。
    return Response.error();
  })());
});
