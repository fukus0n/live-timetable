import { $, timeToMinutes, showToast } from "./ui.js";
import * as EventLibrary from "../shared/event-library.js";

export const state = {
  startHour: 10,
  endHour: 22,
  currentDay: null,
  get currentSchedules() {
    return this.schedulesByDay[this.currentDay] ?? [];
  },
  schedulesByDay: {},
  actsById: new Map(),
  artists: new Map(),
  stages: [],
  eventDays: [],
  selectedActMap: new Map(),
  unmatchedSelections: new Map(),
  pendingLegacySelections: new Map(),
  visibleStageIds: new Set(),
  activeTab: "schedule",
  scheduleMode: "all",
  myScheduleStyle: "list",
  isScheduleAdjustMode: false,
  outOfDayAdjustmentCount: 0,
  simulationMinutes: 600,
  isRealtimeMode: false,
};

let originalSlots = [];
let baseStartHour, baseEndHour;
let savedAdjustmentState;
let displayedImportRaw;
let settingOperation = 0;
// 欠損時の null も記録し、起動時に取得できなかったキー（未登録）と区別する。
const savedSettingValues = new Map();

function readSetting(storageKey) {
  const raw = localStorage.getItem(storageKey);
  savedSettingValues.set(storageKey, raw);
  return raw;
}

export function canSaveSetting(storageKey, conflictDetail = "") {
  if (!savedSettingValues.has(storageKey)) {
    showToast("保存済みのデータを読み込めなかったため、変更を保存できません。再読み込みしてからお試しください。");
    return false;
  }
  try {
    if (localStorage.getItem(storageKey) === savedSettingValues.get(storageKey)) return true;
  } catch {
    showToast("保存済みのデータを確認できなかったため、保存を中止しました。もう一度お試しください。");
    return false;
  }
  showToast(conflictDetail + "別のタブで変更されたため保存を中止しました。再読み込みしてからお試しください。");
  return false;
}

export function saveSetting(storageKey, serialized) {
  if (!canSaveSetting(storageKey)) return false;
  localStorage.setItem(storageKey, serialized);
  savedSettingValues.set(storageKey, serialized);
  return true;
}

async function confirmSettingChange(message) {
  if (!window.confirm(message)) return false;
  // 確認中に別タブが保存した値をブラウザーが反映できるよう、次のタスクで照合する。
  await new Promise(resolve => setTimeout(resolve, 0));
  return true;
}

function showSettingStatus(status) {
  const notice = $("setting-notice");
  notice.textContent = EventLibrary.settingNotices[status];
  notice.hidden = status === "clear";
}

// 同じ日付・入力・対象に戻っても、開き直す前の操作は適用しない。
export function cancelPendingSettingChange() {
  settingOperation++;
}

export function checkEditingDay(dayKey) {
  if (dayKey === state.currentDay) return true;
  showToast("日付が変わったため保存を中止しました。目的の日付で開き直してください。");
  return false;
}

export async function runSettingChange(apply, confirmation) {
  const operation = ++settingOperation;
  const key = state.activeEventKey;
  const imported = state.activeEventIsImported;
  const current = () => operation === settingOperation &&
    key === state.activeEventKey && imported === state.activeEventIsImported;
  if (confirmation && (!await confirmSettingChange(confirmation) || !current())) return;

  let status;
  if (imported) {
    status = await EventLibrary.checkImportedSettingStatus(key);
    if (!current()) return;
    try {
      if (EventLibrary.getImportedEventRaw(key) !== displayedImportRaw) status = "changed";
    } catch {
      status = "unknown";
    }
  } else {
    status = EventLibrary.builtinSettingStatus(key);
  }
  showSettingStatus(status);
  if (status !== "clear") {
    showToast(EventLibrary.settingNotices[status]);
    return;
  }
  // ここからメモリ更新と saveSetting の設定原文照合・書込まで同期で実行する。
  apply();
}

export function stageAdjustmentKey(dayKey, stageId) {
  return `${dayKey}:${state.stages[stageId].key}`;
}
export function getStageAdjustment(dayKey, stageId) {
  return state.scheduleAdjustments.stages[stageAdjustmentKey(dayKey, stageId)] || {
    cancelled: false,
  };
}
export function saveScheduleAdjustments() {
  // 配列の文字列キーはJSONに残らない。調整は両方の辞書をまとめて保存する。
  const { acts, stages } = state.scheduleAdjustments;
  if (Array.isArray(acts) || Array.isArray(stages)) {
    state.scheduleAdjustments = JSON.parse(savedAdjustmentState);
    showToast("保存済みの調整データの形式が不正なため、調整内容を保存できませんでした。");
    return false;
  }
  try {
    const serialized = JSON.stringify(state.scheduleAdjustments);
    if (!saveSetting(state.scheduleAdjustmentStorageKey, serialized)) {
      state.scheduleAdjustments = JSON.parse(savedAdjustmentState);
      return false;
    }
    savedAdjustmentState = serialized;
    return true;
  } catch {
    state.scheduleAdjustments = JSON.parse(savedAdjustmentState);
    showToast("調整内容を保存できませんでした。端末の空き容量を確認してください。");
    return false;
  }
}

// 元の時刻とIDは固定し、調整時だけ全日程の表示データを作り直す。
export function rebuildSchedule() {
  let first = baseStartHour * 60;
  let last = baseEndHour * 60;
  let outOfDayAdjustmentCount = 0;
  const byDay = Object.fromEntries(state.eventDays.map(day => [day.key, []]));
  state.actsById.clear();
  for (const slot of originalSlots) {
    const change = state.scheduleAdjustments.acts[slot.adjustmentKey] || {};
    const stage = getStageAdjustment(slot.dayKey, slot.stageId);
    const adjustedStart = slot.originalStartMinute + (Number(change.startOffset) || 0);
    const adjustedEnd = slot.originalEndMinute + (Number(change.endOffset) || 0);
    const isTimeAdjustmentOutOfDay = adjustedStart < 0 || adjustedStart > 1439 ||
      adjustedEnd < 0 || adjustedEnd > 1439;
    const start = isTimeAdjustmentOutOfDay ? slot.originalStartMinute : adjustedStart;
    const end = isTimeAdjustmentOutOfDay ? slot.originalEndMinute : adjustedEnd;
    if (isTimeAdjustmentOutOfDay) outOfDayAdjustmentCount++;
    first = Math.min(first, start);
    last = Math.max(last, end);
    const act = {
      ...slot,
      sh: Math.floor(start / 60), sm: start % 60,
      eh: Math.floor(end / 60), em: end % 60,
      isTimeAdjusted: !isTimeAdjustmentOutOfDay && Boolean(change.startOffset || change.endOffset),
      isTimeAdjustmentOutOfDay,
      isCancelled: Boolean(stage.cancelled || change.cancelled),
      cancelledByStage: Boolean(stage.cancelled),
    };
    byDay[slot.dayKey].push(act);
    state.actsById.set(slot.id, act);
  }
  state.startHour = Math.floor(first / 60);
  state.endHour = Math.ceil(last / 60);
  for (const act of state.actsById.values()) {
    act.startMin = (act.sh - state.startHour) * 60 + act.sm;
    act.endMin = (act.eh - state.startHour) * 60 + act.em;
  }
  state.schedulesByDay = byDay;
  state.outOfDayAdjustmentCount = outOfDayAdjustmentCount;
}

function makeSlots(schedule, stageIds) {
  return state.eventDays.flatMap(({ key: dayKey }, dayIndex) =>
    Object.entries(schedule[dayKey]).flatMap(([stageKey, slots]) =>
      slots.map(({ artistKey, start, end, detail }) => {
        const stageId = stageIds.get(stageKey);
        const [sh, sm] = start.split(":").map(Number);
        const [eh, em] = end.split(":").map(Number);
        return {
          dayKey, stageId, groupId: artistKey, detail,
          originalStartMinute: timeToMinutes(start),
          originalEndMinute: timeToMinutes(end),
          id: `${dayKey}:${stageKey}:${artistKey}:${start}`,
          legacyId: `d${dayIndex + 1}_${stageId}_${artistKey}_${sh}${sm}`,
          adjustmentKey: `${dayKey}:${stageKey}:${artistKey}:${sh}:${sm}:${eh}:${em}`,
        };
      }),
    ),
  );
}

function restoreSelections() {
  state.selectedActMap.clear();
  state.unmatchedSelections.clear();
  state.pendingLegacySelections.clear();
  try {
    const saved = JSON.parse(readSetting(state.selectionStorageKey) || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    for (const [id, level] of Object.entries(saved)) {
      if (level === 1 || level === 2) state.unmatchedSelections.set(id, level);
    }
    // 旧IDは時と分を区切らないため、01:12 と 11:02 などが同じ値になる。
    // 現行★や中止の有無にかかわらず、全日程の元枠から候補を集める。
    for (const { id, legacyId } of originalSlots) {
      if (!state.unmatchedSelections.has(legacyId)) continue;
      if (!state.pendingLegacySelections.has(legacyId)) state.pendingLegacySelections.set(legacyId, []);
      state.pendingLegacySelections.get(legacyId).push(id);
    }
    for (const { id, legacyId } of originalSlots) {
      const unique = state.pendingLegacySelections.get(legacyId)?.length === 1;
      const level = saved[id] ?? (unique ? saved[legacyId] : undefined);
      if (level === 1 || level === 2) state.selectedActMap.set(id, level);
      state.unmatchedSelections.delete(id);
      // 一意なら現行値が優先された旧IDも照合済み。複数候補は保存用に残す。
      if (unique) {
        state.unmatchedSelections.delete(legacyId);
        state.pendingLegacySelections.delete(legacyId);
      }
    }
  } catch {
    showToast("保存済みの★を読み込めませんでした。");
  }
}

async function fetchEventBody(item) {
  const response = await fetch(item.dataUrl);
  if (!response.ok)
    throw new Error(`${item.name}のJSONを読み込めません (HTTP ${response.status})。`);
  return response.text();
}

async function loadSelectedEvent(requireBuiltin) {
  const params = new URLSearchParams(location.search);
  const requested = params.get("event");
  let catalog;
  let catalogError;
  try {
    catalog = await EventLibrary.loadCatalog();
  } catch (error) {
    // 収録との重複を確認できないときは、取込カードで明示したイベントだけを開く。
    if (requireBuiltin || !requested || params.get("source") !== "imported") throw error;
    catalogError = error;
  }
  const builtin = catalog?.find(item => item.key === requested);
  // 更新確認から画面遷移までに掲載が終われば、別の予定を選ばず案内へ戻す。
  if (requireBuiltin && !builtin) return null;
  const record = requested && !builtin
    ? EventLibrary.readImportedEvent(requested, { forDisplay: true })
    : null;
  const imported = record?.data;
  if (!catalog && !imported) throw catalogError;
  let selectedEvent = builtin ?? imported?.event ?? catalog[0];
  let body;
  let bodyError;
  if (!imported) {
    try {
      body = await fetchEventBody(selectedEvent);
    } catch (error) {
      bodyError = error;
    }
  }

  let festivalData;
  try {
    if (bodyError) {
      // 一覧と本文の取得の間に切り替わった場合、同じ収録の新しいパスを一度だけ試す。
      const refreshed = (await EventLibrary.loadCatalog()).find(item => item.key === selectedEvent.key);
      if (requireBuiltin && !refreshed) return null;
      if (!refreshed || new URL(refreshed.dataUrl, document.baseURI).href ===
          new URL(selectedEvent.dataUrl, document.baseURI).href) throw bodyError;
      body = await fetchEventBody(refreshed);
      selectedEvent = refreshed;
    }
    festivalData = imported ?? JSON.parse(body);
    const errors = EventLibrary.validate(festivalData);
    if (errors.length) throw new Error(errors[0]);
    if (festivalData.event.key !== selectedEvent.key)
      throw new Error("イベント一覧のkeyとJSON内のevent.keyが一致しません。");
  } catch (error) {
    throw bodyError ?? error;
  }

  state.activeEventKey = selectedEvent.key;
  state.activeEventIsImported = Boolean(imported);
  const eventName = $("event-name-display");
  eventName.textContent = selectedEvent.shortName || selectedEvent.name;
  eventName.title = selectedEvent.name;

  // 表示用の変換や時刻調整を反映する前の、検証を通った収録だけを比較する。
  state.displayedEvent = imported ? null : {
    key: selectedEvent.key, item: JSON.stringify(selectedEvent), body,
  };
  displayedImportRaw = record?.raw;
  showSettingStatus(imported
    ? EventLibrary.importedSettingStatus(selectedEvent.key, catalog)
    : EventLibrary.builtinSettingStatus(selectedEvent.key));
  return festivalData;
}

function restoreAdjustments() {
  try {
    const savedAdjustments = JSON.parse(readSetting(state.scheduleAdjustmentStorageKey) || "{}");
    state.scheduleAdjustments = {
      acts: savedAdjustments?.acts && typeof savedAdjustments.acts === "object" ? savedAdjustments.acts : {},
      stages: savedAdjustments?.stages && typeof savedAdjustments.stages === "object" ? savedAdjustments.stages : {},
    };
  } catch {
    state.scheduleAdjustments = { acts: {}, stages: {} };
  }
  savedAdjustmentState = JSON.stringify(state.scheduleAdjustments);
}

// 保存用には全日・全範囲の行を残し、表示用には同じ行の参照だけを取り出す。
function setPersonalEntries(storageKey, entries) {
  const validDayKeys = new Set(state.eventDays.map((day) => day.key));
  const visible = entries.filter((entry) =>
    typeof entry?.id === "string" &&
    typeof entry.name === "string" &&
    (typeof entry.note === "string" || entry.note === undefined) &&
    validDayKeys.has(entry.dayKey) &&
    typeof entry.start === "string" && /^\d{2}:\d{2}$/.test(entry.start) &&
    typeof entry.end === "string" && /^\d{2}:\d{2}$/.test(entry.end) &&
    timeToMinutes(entry.start) >= state.eventStartMinute &&
    timeToMinutes(entry.end) <= state.eventEndMinute &&
    timeToMinutes(entry.start) < timeToMinutes(entry.end),
  );
  if (storageKey === state.memoStorageKey) {
    state.savedScheduleMemos = entries;
    state.scheduleMemos = visible;
  } else {
    state.savedManualEntries = entries;
    state.manualEntries = visible;
  }
}

function restorePersonalEntries() {
  for (const storageKey of [state.manualStorageKey, state.memoStorageKey]) {
    try {
      const savedEntries = JSON.parse(readSetting(storageKey) || "[]");
      setPersonalEntries(storageKey, Array.isArray(savedEntries) ? savedEntries : []);
    } catch {
      setPersonalEntries(storageKey, []);
    }
  }
}

export function savePersonalEntries(storageKey, entries) {
  if (!saveSetting(storageKey, JSON.stringify(entries))) return false;
  setPersonalEntries(storageKey, entries);
  return true;
}

function createStages(stages) {
  const liveColors = [
    "orange",
    "emerald",
    "lime",
    "sky",
    "blue",
    "purple",
    "rose",
    "amber",
  ];
  const result = stages.map(({ key, name, category }, id) => {
    const color =
      category === "live"
        ? liveColors[id % liveColors.length]
        : category === "tokuten"
          ? "rose"
          : "amber";
    return {
      id,
      key,
      name,
      category,
      color,
      bg: "bg-" + color + "-50" + (category === "ennichi" ? "/50" : ""),
      border: "border-" + color + "-200",
      text: "text-" + color + "-600",
      accent: "bg-" + color + "-500",
    };
  });
  result.push({
    id: result.length,
    key: "manual",
    name: "手入力",
    category: "manual",
    color: "purple",
    bg: "bg-purple-50",
    border: "border-purple-200",
    text: "text-purple-700",
    accent: "bg-purple-600",
  });
  return result;
}

export async function initData(requireBuiltin = false) {
  const data = await loadSelectedEvent(requireBuiltin);
  if (!data) return false;
  const { event, artists, stages, schedule } = data;
  document.title = `${event.name} マイタイテ`;
  const range = event.timeRange ?? { start: "10:00", end: "22:00" };
  state.eventStartMinute = timeToMinutes(range.start);
  state.eventEndMinute = timeToMinutes(range.end);
  baseStartHour = Math.floor(state.eventStartMinute / 60);
  baseEndHour = Math.ceil(state.eventEndMinute / 60);
  state.eventDays = event.days;
  Object.assign(state, EventLibrary.settingStorageKeys(event.key));
  state.artists = new Map(artists.map(artist => [
    artist.key, { yomi: "", note: "", ...artist },
  ]));
  state.stages = createStages(stages);
  const stageIds = new Map(stages.map(({ key }, index) => [key, index]));
  originalSlots = makeSlots(schedule, stageIds);

  restoreAdjustments();
  restorePersonalEntries();
  restoreSelections();
  rebuildSchedule();
  return true;
}
