import { formatTime, showToast, requestRender } from "./ui.js";
import { state, canSaveSetting } from "./model.js";

export function toggleActSelect(actId) {
  const act = state.actsById.get(actId);
  if (!act) return;
  const level = state.selectedActMap.get(actId) || 0;
  if (act.isCancelled && !level) {
    showToast("中止された出演枠はマイタイテに追加できません。");
    return;
  }

  if (!canSaveSetting(state.selectionStorageKey)) return;
  const next = act.isCancelled ? 0 : (level + 1) % 3;
  const selections = new Map(state.selectedActMap);
  if (next) selections.set(actId, next);
  else selections.delete(actId);
  try {
    localStorage.setItem(state.selectionStorageKey, JSON.stringify(Object.fromEntries(selections)));
  } catch {
    showToast("★を保存できませんでした。端末の空き容量を確認してください。");
    return;
  }
  state.selectedActMap = selections;
  const message = ["を外しました", "を追加しました", "を【最優先(★★)】に！"][next];
  showToast(`「${state.artists.get(act.groupId).name} (${formatTime(act.sh, act.sm)})」${message}`);
  requestRender();
}
