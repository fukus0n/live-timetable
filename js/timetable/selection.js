import { $, formatTime, minutesToTime, showToast, requestRender } from "./ui.js";
import { state, saveSetting, runSettingChange } from "./model.js";

export function renderLegacySelectionNotice() {
  const notice = $("legacy-selection-notice");
  const pending = state.pendingLegacySelections;
  notice.hidden = pending.size === 0;
  if (notice.hidden) return;
  notice.querySelector("summary").textContent =
    `旧版の★を${pending.size}件保留中です。候補を確認して選び直してください。`;
  const list = notice.querySelector("ul");
  list.replaceChildren();
  for (const [legacyId, ids] of pending) {
    const acts = ids.map(id => state.actsById.get(id));
    const { dayKey, stageId, groupId } = acts[0];
    const { date } = state.eventDays.find(day => day.key === dayKey);
    const stars = "★".repeat(state.unmatchedSelections.get(legacyId));
    const times = acts.map(act => minutesToTime(act.originalStartMinute));
    const item = document.createElement("li");
    item.className = "py-1";
    item.textContent = `${stars} ${date.day}日(${date.weekday}) ${state.stages[stageId].name} ${state.artists.get(groupId).name}（当初の開始時刻 ${times.join("、")}）`;
    list.append(item);
  }
}

export function toggleActSelect(actId, onSaved) {
  const act = state.actsById.get(actId);
  if (!act) return;
  const level = state.selectedActMap.get(actId) || 0;
  if (act.isCancelled && !level) {
    showToast("中止された出演枠はマイタイテに追加できません。");
    return;
  }

  return runSettingChange(() => {
    if (state.actsById.get(actId) !== act) return;
    saveSelection(act, level, onSaved);
  });
}

function saveSelection(act, level, onSaved) {
  const actId = act.id;
  const next = act.isCancelled ? 0 : (level + 1) % 3;
  const selections = new Map(state.selectedActMap);
  if (next) selections.set(actId, next);
  else selections.delete(actId);
  try {
    const saved = Object.fromEntries([...state.unmatchedSelections, ...selections]);
    if (!saveSetting(state.selectionStorageKey, JSON.stringify(saved))) return;
  } catch {
    showToast("★を保存できませんでした。端末の空き容量を確認してください。");
    return;
  }
  state.selectedActMap = selections;
  const message = ["を外しました", "を追加しました", "を【最優先(★★)】に！"][next];
  showToast(`「${state.artists.get(act.groupId).name} (${formatTime(act.sh, act.sm)})」${message}`);
  requestRender();
  onSaved?.();
}
