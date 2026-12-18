import { formatTime, showToast, requestRender } from "./ui.js";
import { state, saveSetting, runSettingChange } from "./model.js";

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
