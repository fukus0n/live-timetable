import { $, escapeHtml, timeToMinutes, minutesToTime, showToast, requestRender, showModal, hideModal, isModalOpen } from "./ui.js";
import { state, canSaveSetting, saveSetting, runSettingChange, cancelPendingSettingChange, checkEditingDay } from "./model.js";

let editingManualEntryId = null;
let editingDayKey = null;
let currentPersonalEntryMode = "column";

export function renderManualEntryCard(container, entry, { top, height, lane, laneCount }) {
  // 短いカードでは時刻と名前を同じ行に収める。メモは説明と編集フォームで読める。
  const compact = height < 44;
  const layout = compact ? "items-center gap-1 px-1" : "flex-col p-1";
  const card = document.createElement("button");
  card.type = "button";
  card.className = `absolute z-10 flex ${layout} overflow-hidden rounded border border-purple-300 bg-purple-50 text-left text-purple-900 shadow-sm hover:bg-purple-100`;
  card.style.top = `${top}px`;
  card.style.height = `${height}px`;
  card.style.left = `calc(${(100 * lane) / laneCount}% + 2px)`;
  card.style.right = `calc(${(100 * (laneCount - lane - 1)) / laneCount}% + 2px)`;
  card.title = `${entry.name} (${entry.start}-${entry.end})${entry.note ? `\n${entry.note}` : ""}\nタップして編集・削除`;
  const nameLayout = compact ? "min-w-0 truncate" : "shrink-0 line-clamp-2 break-words";
  card.innerHTML = `
    <span class="shrink-0 text-[7.5px] font-outfit font-bold leading-tight text-purple-700">${entry.start}–${entry.end}</span>
    <span class="${nameLayout} text-[9px] font-black leading-tight">${escapeHtml(entry.name)}</span>
    ${!compact && entry.note ? `<span class="line-clamp-2 text-[8px] leading-tight text-purple-700">${escapeHtml(entry.note)}</span>` : ""}`;
  card.onclick = () => openManualEntryForm(entry.id);
  container.appendChild(card);
}

export function openManualEntryForm(entryId = null) {
  openPersonalEntryForm("column", entryId);
}

export function openScheduleMemoForm(entryId = null) {
  openPersonalEntryForm("memo", entryId);
}

function findEditablePersonalEntry(mode, entryId) {
  const message = "予定を特定できないため、編集・削除できません。";
  const sourceEntries = mode === "memo" ? state.scheduleMemos : state.manualEntries;
  const matchesId = (entry) => entry?.id === entryId;
  const matches = typeof entryId === "string" && entryId.trim() ? sourceEntries.filter(matchesId) : [];
  if (matches.length === 1) {
    const storageKey = mode === "memo" ? state.memoStorageKey : state.manualStorageKey;
    try {
      // 表示範囲や日付の条件で復元時に除外された行も、保存先では同じIDを持ち得る。
      const savedEntries = JSON.parse(localStorage.getItem(storageKey));
      if (Array.isArray(savedEntries) && savedEntries.filter(matchesId).length === 1) return matches[0];
    } catch {
      // 保存先で対象を確認できない場合も操作を止める。
    }
    if (!canSaveSetting(storageKey, message)) return null;
  }
  showToast(message);
  return null;
}

function openPersonalEntryForm(mode, entryId) {
  if (isModalOpen()) return;
  const isEditing = entryId !== null;
  const entry = isEditing ? findEditablePersonalEntry(mode, entryId) : null;
  if (isEditing && !entry) return;

  cancelPendingSettingChange();
  currentPersonalEntryMode = mode;
  editingManualEntryId = entry?.id ?? null;
  editingDayKey = entry?.dayKey ?? state.currentDay;
  const label = mode === "memo" ? "予定メモ" : "手入力の予定";
  $("manual-entry-title").textContent = entry ? `${label}を編集` : `${label}を追加`;
  const day = state.eventDays.find((item) => item.key === editingDayKey);
  $("manual-entry-day").textContent = day
    ? `${day.date.day}日(${day.date.weekday})`
    : "";
  $("manual-entry-name").value = entry?.name || "";
  $("manual-entry-note").value = entry?.note || "";
  const startInput = $("manual-entry-start");
  const endInput = $("manual-entry-end");
  startInput.min = minutesToTime(state.eventStartMinute);
  startInput.max = minutesToTime(state.eventEndMinute);
  endInput.min = minutesToTime(state.eventStartMinute);
  endInput.max = minutesToTime(state.eventEndMinute);

  if (entry) {
    startInput.value = entry.start;
    endInput.value = entry.end;
  } else {
    const latestStart = Math.max(state.eventStartMinute, state.eventEndMinute - 15);
    const proposedStart = Math.min(Math.max(state.simulationMinutes, state.eventStartMinute), latestStart);
    const start = Math.max(state.eventStartMinute, Math.floor(proposedStart / 5) * 5);
    const end = Math.min(Math.ceil((start + 25) / 5) * 5, state.eventEndMinute);
    startInput.value = minutesToTime(start);
    endInput.value = minutesToTime(end);
  }
  $("manual-entry-delete").classList.toggle("hidden", !entry);
  showModal($("manual-entry-modal"), $("manual-entry-name"));
}

export function closeManualEntryForm() {
  cancelPendingSettingChange();
  hideModal($("manual-entry-modal"), $(`tab-${state.activeTab}`));
  editingManualEntryId = null;
  editingDayKey = null;
  currentPersonalEntryMode = "column";
}

export function saveManualEntry(event) {
  event.preventDefault();
  const dayKey = editingDayKey;
  if (dayKey === null || !checkEditingDay(dayKey)) return;
  const name = $("manual-entry-name").value.trim();
  const start = $("manual-entry-start").value;
  const end = $("manual-entry-end").value;
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (
    !name ||
    !/^\d{2}:\d{2}$/.test(start) ||
    !/^\d{2}:\d{2}$/.test(end) ||
    startMinutes < state.eventStartMinute ||
    endMinutes > state.eventEndMinute ||
    startMinutes >= endMinutes
  ) {
    showToast("名前と時刻を確認してください。終了は開始より後にしてください。");
    return;
  }

  const note = $("manual-entry-note").value.trim();
  return runSettingChange(() => savePersonalEntry(dayKey, { name, start, end, note }));
}

function savePersonalEntry(dayKey, values) {
  if (editingDayKey !== dayKey || !checkEditingDay(dayKey)) return;
  const mode = currentPersonalEntryMode;
  const storageKey = mode === "memo" ? state.memoStorageKey : state.manualStorageKey;
  const wasEditing = editingManualEntryId !== null;
  const editedEntry = wasEditing ? findEditablePersonalEntry(mode, editingManualEntryId) : null;
  if (wasEditing && !editedEntry) return;
  const sourceEntries = mode === "memo" ? state.scheduleMemos : state.manualEntries;
  const entry = {
    id: editingManualEntryId ?? (window.crypto?.randomUUID?.() ?? `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`),
    dayKey,
    ...values,
  };
  const nextEntries = editedEntry
    ? sourceEntries.map((item) => item === editedEntry ? entry : item)
    : [...sourceEntries, entry];
  try {
    if (!saveSetting(storageKey, JSON.stringify(nextEntries))) return;
    if (mode === "memo") state.scheduleMemos = nextEntries;
    else state.manualEntries = nextEntries;
  } catch {
    showToast("保存できませんでした。端末の空き容量を確認してください。");
    return;
  }

  closeManualEntryForm();
  requestRender();
  const label = mode === "memo" ? "予定メモ" : "手入力の予定";
  showToast(wasEditing ? `${label}を更新しました` : `${label}を追加しました`);
}

export function deleteManualEntry() {
  if (editingManualEntryId === null) return;
  const mode = currentPersonalEntryMode;
  const entryId = editingManualEntryId;
  const storageKey = mode === "memo" ? state.memoStorageKey : state.manualStorageKey;
  if (!findEditablePersonalEntry(mode, entryId) || !canSaveSetting(storageKey)) return;
  return runSettingChange(() => removePersonalEntry(mode, entryId, storageKey), "この予定を削除しますか？");
}

function removePersonalEntry(mode, entryId, storageKey) {
  if (currentPersonalEntryMode !== mode || editingManualEntryId !== entryId) return;
  const entry = findEditablePersonalEntry(mode, entryId);
  if (!entry) return;
  const sourceEntries = mode === "memo" ? state.scheduleMemos : state.manualEntries;
  const nextEntries = sourceEntries.filter((item) => item !== entry);
  try {
    if (!saveSetting(storageKey, JSON.stringify(nextEntries))) return;
    if (mode === "memo") state.scheduleMemos = nextEntries;
    else state.manualEntries = nextEntries;
  } catch {
    showToast("削除できませんでした。もう一度お試しください。");
    return;
  }
  closeManualEntryForm();
  requestRender();
  showToast(mode === "memo" ? "予定メモを削除しました" : "手入力の予定を削除しました");
}

export function renderScheduleMemos() {
  const container = $("schedule-memo-list");
  container.replaceChildren();
  const day = state.eventDays.find((item) => item.key === state.currentDay);
  $("schedule-memo-day").textContent = day
    ? `${day.date.day}日(${day.date.weekday})の予定 · このブラウザー内に保存`
    : "このブラウザー内に保存";
  const entries = state.scheduleMemos
    .filter((entry) => entry.dayKey === state.currentDay)
    .sort((a, b) => timeToMinutes(a.start) - timeToMinutes(b.start));

  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500";
    empty.textContent = "この日付の予定メモはありません。右上の「予定を追加」から登録できます。";
    container.appendChild(empty);
    return;
  }

  entries.forEach((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "w-full rounded-xl border border-slate-200 bg-white p-3 text-left shadow-sm transition-colors hover:border-purple-200 hover:bg-purple-50/40";
    button.onclick = () => openScheduleMemoForm(entry.id);
    const time = document.createElement("div");
    time.className = "text-[10px] font-bold text-purple-700";
    time.textContent = `${entry.start}–${entry.end}`;
    const name = document.createElement("div");
    name.className = "mt-1 text-xs font-black text-slate-800";
    name.textContent = entry.name;
    button.append(time, name);
    if (entry.note) {
      const note = document.createElement("p");
      note.className = "mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600";
      note.textContent = entry.note;
      button.appendChild(note);
    }
    container.appendChild(button);
  });
}
