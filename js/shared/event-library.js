import "./validation.js";
const { validate, validateCatalog } = globalThis.EventValidation;
export { validate };

const STORAGE_PREFIX = "morimori.custom-event.";

export function settingStorageKeys(key) {
  return {
    selectionStorageKey: `gg_fes_acts_${key}`,
    scheduleAdjustmentStorageKey: `morimori_adjustments_${key}`,
    manualStorageKey: `morimori_manual_${key}`,
    memoStorageKey: `morimori_memos_${key}`,
  };
}

export async function loadCatalog() {
  const response = await fetch("./data/event-catalog.json");
  if (!response.ok) throw new Error("イベント一覧を読み込めません。");
  return validateCatalog(await response.json());
}

export function getImportedEvents() {
  const events = [];
  let complete = true;
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const storageKey = localStorage.key(index);
      if (!storageKey?.startsWith(STORAGE_PREFIX)) continue;
      const record = readImportedEvent(storageKey.slice(STORAGE_PREFIX.length));
      if (record?.data) events.push(record);
      else complete = false;
    }
  } catch {
    complete = false;
  }
  return { events, complete };
}

export function hasLegacyTimeRange(data) {
  const range = data?.event?.timeRange;
  return range === false || range === 0 || range === "";
}

// 欠損の null、破損した原文、取得例外を区別して置換・削除の対象を照合する。
export function getImportedEventRaw(key) {
  return localStorage.getItem(STORAGE_PREFIX + key);
}

// 欠損は正常な読取結果。取得や検証に失敗した場合だけ null を返す。
export function readImportedEvent(key, { forDisplay = false } = {}) {
  try {
    const raw = getImportedEventRaw(key);
    if (raw === null) return { raw, data: null };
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

export function builtinSettingStatus(key) {
  const record = readImportedEvent(key);
  if (!record) return "unknown";
  return record.data ? "conflict" : "clear";
}

export function importedSettingStatus(key, catalog) {
  if (!catalog) return "unknown";
  return catalog.some(item => item.key === key) ? "conflict" : "clear";
}

export async function checkImportedSettingStatus(key) {
  try {
    return importedSettingStatus(key, await loadCatalog());
  } catch {
    return "unknown";
  }
}

export const settingNotices = {
  clear: "",
  conflict: "収録と取込のキーが重複しています。開くときは収録を優先し、個人設定の変更・削除を止めています。取込JSONはイベント一覧から書き出せます。",
  unknown: "収録と取込の重複を確認できないため、個人設定の変更・削除を止めています。復旧後に再読み込みしてください。",
  changed: "取込データが変更または削除されたため、個人設定を変更できません。再読み込みしてください。",
};

export function saveImportedEvent(data) {
  localStorage.setItem(STORAGE_PREFIX + data.event.key, JSON.stringify(data));
}

export function removalTargets(key, importedRaw, includeSettings) {
  const targets = [];
  if (includeSettings) {
    const keys = settingStorageKeys(key);
    for (const [label, storageKey] of [
      ["★", keys.selectionStorageKey], ["調整", keys.scheduleAdjustmentStorageKey],
      ["手入力", keys.manualStorageKey], ["予定メモ", keys.memoStorageKey],
    ]) {
      targets.push({ label, storageKey, raw: localStorage.getItem(storageKey) });
    }
  }
  // 途中で止まっても一覧から再試行できるよう、本文を最後にする。
  targets.push({ label: "取込JSON", storageKey: STORAGE_PREFIX + key, raw: importedRaw });
  return targets;
}

export function checkRemovalTargets(targets) {
  try {
    for (const { storageKey, raw, removed } of targets) {
      if (localStorage.getItem(storageKey) !== (removed ? null : raw)) return "changed";
    }
    return "clear";
  } catch {
    return "unknown";
  }
}

export function removeImportedEvent(targets) {
  for (const target of targets) {
    if (target.raw === null) continue;
    // 先に消した設定の再作成や、欠損していた設定の新規保存も検知する。
    const status = checkRemovalTargets(targets);
    if (status !== "clear") return status;
    try {
      localStorage.removeItem(target.storageKey);
      target.removed = true;
    } catch {
      return "failed";
    }
  }
  return checkRemovalTargets(targets);
}
