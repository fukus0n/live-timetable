import "./validation.js";
const { validate, validateCatalog } = globalThis.EventValidation;
export { validate };

const STORAGE_PREFIX = "morimori.custom-event.";

export async function loadCatalog() {
  const response = await fetch("./data/event-catalog.json");
  if (!response.ok) throw new Error("イベント一覧を読み込めません。");
  return validateCatalog(await response.json());
}

export function getImportedEvents() {
  const events = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index);
      if (!storageKey?.startsWith(STORAGE_PREFIX)) continue;
      const record = readImportedEvent(storageKey.slice(STORAGE_PREFIX.length));
      if (record) events.push(record);
    }
  } catch {}
  return events;
}

export function hasLegacyTimeRange(data) {
  const range = data?.event?.timeRange;
  return range === false || range === 0 || range === "";
}

// 欠損の null、破損した原文、取得例外を区別して置換・削除の対象を照合する。
export function getImportedEventRaw(key) {
  return localStorage.getItem(STORAGE_PREFIX + key);
}

function readImportedEvent(key, { forDisplay = false } = {}) {
  try {
    const raw = getImportedEventRaw(key);
    const data = JSON.parse(raw);
    // 旧版で取り込めた3値は表示時だけ既定範囲を使い、書き出しには元の値を残す。
    const displayData = hasLegacyTimeRange(data)
      ? { ...data, event: { ...data.event, timeRange: null } }
      : data;
    if (validate(displayData).length || displayData.event.key !== key) return null;
    return { raw, data: forDisplay ? displayData : data };
  } catch {
    return null;
  }
}

export function getImportedEvent(key, options) {
  return readImportedEvent(key, options)?.data ?? null;
}

export function saveImportedEvent(data) {
  localStorage.setItem(STORAGE_PREFIX + data.event.key, JSON.stringify(data));
}

export function removeImportedEvent(key) {
  localStorage.removeItem(STORAGE_PREFIX + key);
  localStorage.removeItem(`gg_fes_acts_${key}`);
}
