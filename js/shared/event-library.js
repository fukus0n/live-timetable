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
      try {
        const data = JSON.parse(localStorage.getItem(storageKey));
        if (validate(data).length === 0) events.push(data);
      } catch {}
    }
  } catch {}
  return events;
}

export function getImportedEvent(key) {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_PREFIX + key));
    return validate(data).length === 0 ? data : null;
  } catch {
    return null;
  }
}

export function saveImportedEvent(data) {
  localStorage.setItem(STORAGE_PREFIX + data.event.key, JSON.stringify(data));
}

export function removeImportedEvent(key) {
  localStorage.removeItem(STORAGE_PREFIX + key);
  localStorage.removeItem(`gg_fes_acts_${key}`);
}
