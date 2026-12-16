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
      const data = getImportedEvent(storageKey.slice(STORAGE_PREFIX.length));
      if (data) events.push(data);
    }
  } catch {}
  return events;
}

export function hasLegacyTimeRange(data) {
  const range = data?.event?.timeRange;
  return range === false || range === 0 || range === "";
}

export function getImportedEvent(key, { forDisplay = false } = {}) {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_PREFIX + key));
    // 旧版で取り込めた3値は表示時だけ既定範囲を使い、書き出しには元の値を残す。
    const displayData = hasLegacyTimeRange(data)
      ? { ...data, event: { ...data.event, timeRange: null } }
      : data;
    if (validate(displayData).length || displayData.event.key !== key) return null;
    return forDisplay ? displayData : data;
  } catch {
    return null;
  }
}

export function hasStoredImportedEvent(key) {
  return localStorage.getItem(STORAGE_PREFIX + key) !== null;
}

export function saveImportedEvent(data) {
  localStorage.setItem(STORAGE_PREFIX + data.event.key, JSON.stringify(data));
}

export function removeImportedEvent(key) {
  localStorage.removeItem(STORAGE_PREFIX + key);
  localStorage.removeItem(`gg_fes_acts_${key}`);
}
