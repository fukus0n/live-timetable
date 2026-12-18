import { $, formatTime, minutesToTime, showToast, requestRender } from "./ui.js";
import { state, saveSetting, runSettingChange } from "./model.js";

// 他の保留を解決した後も同じ表示になるよう、イベント全体で重複を判定する。
function selectionLabels(items, format) {
  const labels = new Map();
  const seen = new Set();
  const duplicates = new Set();
  for (const item of items) {
    const label = format(item).trim().replace(/\s+/g, " ");
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
    labels.set(item.key, label);
  }
  return key => {
    const label = labels.get(key);
    return duplicates.has(label) ? `${label}［${key}］` : label;
  };
}

export function renderLegacySelectionNotice() {
  const notice = $("legacy-selection-notice");
  const pending = state.pendingLegacySelections;
  const list = notice.querySelector("ul");
  list.replaceChildren();
  notice.hidden = pending.size === 0;
  if (notice.hidden) return;
  notice.querySelector("summary").textContent =
    `旧版の★を${pending.size}件保留中です。候補を確認して選び直してください。`;
  const dayLabel = selectionLabels(state.eventDays, ({ date }) => `${date.day}日(${date.weekday})`);
  const stageLabel = selectionLabels(state.stages.filter(stage => stage.category !== "manual"), stage => stage.name);
  const artistLabel = selectionLabels(state.artists.values(), ({ name, note }) => note ? `${name}（${note}）` : name);
  for (const [legacyId, ids] of pending) {
    const acts = ids.map(id => state.actsById.get(id));
    const { dayKey, stageId, groupId } = acts[0];
    const stars = "★".repeat(state.unmatchedSelections.get(legacyId));
    // キーを添えた表示が別の名称と一致しても、案内と確認で旧IDを照合できるようにする。
    const label = [
      `${stars} ${dayLabel(dayKey)}`,
      `ステージ ${stageLabel(state.stages[stageId].key)}`,
      `出演者 ${artistLabel(groupId)}`,
      `旧ID ${legacyId}`,
    ].join("\n");
    const item = document.createElement("li");
    item.className = "py-1";
    item.style.whiteSpace = "pre-line";
    item.textContent = `${label}\n当初の開始時刻`;
    const actions = document.createElement("div");
    actions.className = "flex flex-wrap gap-1 mt-1";
    for (const act of acts) {
      const time = minutesToTime(act.originalStartMinute);
      const move = document.createElement("button");
      move.className = "px-2 py-2 rounded bg-white font-bold border";
      move.disabled = act.isCancelled;
      move.textContent = act.isCancelled ? `${time}（中止）` : `${time}に移す`;
      move.onclick = () => resolveLegacySelection(legacyId, label, act);
      actions.append(move);
    }
    const clear = document.createElement("button");
    clear.className = "px-2 py-2 rounded bg-white font-bold border text-rose-600";
    clear.textContent = "旧★を解除";
    // 同じ出演者・日・ステージでも、別の時刻の組が保留されることがある。
    const times = acts.map(act => minutesToTime(act.originalStartMinute)).join("、");
    clear.onclick = () => resolveLegacySelection(legacyId, `${label}\n当初の開始時刻 ${times}`);
    actions.append(clear);
    item.append(actions);
    list.append(item);
  }
}

function resolveLegacySelection(legacyId, label, act) {
  const candidates = state.pendingLegacySelections.get(legacyId);
  const level = state.unmatchedSelections.get(legacyId);
  if (!candidates || !level || (act && !candidates.includes(act.id))) return;
  const next = act && Math.max(level, state.selectedActMap.get(act.id) || 0);
  const question = act
    ? `当初の開始時刻が${minutesToTime(act.originalStartMinute)}の枠に移しますか？ 移動後は${"★".repeat(next)}です。`
    : "保留中の旧★だけを解除しますか？ 現在の選択は変わりません。";
  return runSettingChange(() => {
    if (state.pendingLegacySelections.get(legacyId) !== candidates ||
        state.unmatchedSelections.get(legacyId) !== level) return;
    if (act && (state.actsById.get(act.id) !== act || act.isCancelled)) return;

    const selections = new Map(state.selectedActMap);
    if (act) selections.set(act.id, next);
    const unmatched = new Map(state.unmatchedSelections);
    unmatched.delete(legacyId);
    if (!saveSelections(selections, unmatched)) return;
    state.pendingLegacySelections.delete(legacyId);
    renderLegacySelectionNotice();
    requestRender();
    showToast(act ? "旧★を移しました。" : "旧★を解除しました。");
  }, `${label}\n${question}`);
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
  if (!saveSelections(selections, state.unmatchedSelections)) return;
  const message = ["を外しました", "を追加しました", "を【最優先(★★)】に！"][next];
  showToast(`「${state.artists.get(act.groupId).name} (${formatTime(act.sh, act.sm)})」${message}`);
  requestRender();
  onSaved?.();
}

function saveSelections(selections, unmatched) {
  try {
    const saved = Object.fromEntries([...unmatched, ...selections]);
    if (!saveSetting(state.selectionStorageKey, JSON.stringify(saved))) return false;
  } catch {
    showToast("★を保存できませんでした。端末の空き容量を確認してください。");
    return false;
  }
  state.selectedActMap = selections;
  state.unmatchedSelections = unmatched;
  return true;
}
