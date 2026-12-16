import { $, formatTime, timeToMinutes, minutesToTime, showToast } from "./ui.js";
import { state, stageAdjustmentKey, getStageAdjustment, saveScheduleAdjustments, rebuildSchedule, confirmSettingChange } from "./model.js";

let editingAdjustmentAct = null;
let editingAdjustmentStageId = null;

function refreshAdjustedSchedule() {
  rebuildSchedule();
  document.dispatchEvent(new Event("timechange"));
}

export function openActAdjustment(actId) {
  const act = state.actsById.get(actId);
  if (!act) return;
  editingAdjustmentAct = act;
  const day = state.eventDays.find((item) => item.key === act.dayKey);
  const stage = state.stages[act.stageId];
  const artist = state.artists.get(act.groupId);
  $("act-adjustment-title").textContent = `${day?.date.day || ""}日 · ${stage?.name || ""} · ${artist?.name || ""}`;
  $("act-adjustment-start").value = formatTime(act.sh, act.sm);
  $("act-adjustment-end").value = formatTime(act.eh, act.em);
  $("original-slot").textContent = `当初の予定 ${minutesToTime(act.originalStartMinute)}〜${minutesToTime(act.originalEndMinute)}${act.cancelledByStage ? "（ステージ中止中）" : ""}`;
  const adjustment = state.scheduleAdjustments.acts[act.adjustmentKey] || {};
  const cancelButton = $("act-adjustment-cancel");
  cancelButton.textContent = adjustment.cancelled ? "中止を取り消す" : "この出演枠を中止";
  cancelButton.disabled = act.cancelledByStage;
  cancelButton.title = act.cancelledByStage ? "ステージ全体が中止されています" : "";
  $("act-adjustment-modal").classList.remove("hidden");
}

export function closeActAdjustment() {
  $("act-adjustment-modal").classList.add("hidden");
  editingAdjustmentAct = null;
}

export function saveActAdjustment(event) {
  event.preventDefault();
  const act = editingAdjustmentAct;
  if (!act) return;
  const start = timeToMinutes($("act-adjustment-start").value);
  const end = timeToMinutes($("act-adjustment-end").value);
  if (start < 0 || end > 1439 || start >= end) {
    showToast("開始・終了時刻を確認してください。");
    return;
  }

  const existing = state.scheduleAdjustments.acts[act.adjustmentKey] || {};
  const adjustment = {
    startOffset: start - act.originalStartMinute,
    endOffset: end - act.originalEndMinute,
    cancelled: Boolean(existing.cancelled),
  };
  if (!adjustment.startOffset && !adjustment.endOffset && !adjustment.cancelled) {
    delete state.scheduleAdjustments.acts[act.adjustmentKey];
  } else {
    state.scheduleAdjustments.acts[act.adjustmentKey] = adjustment;
  }
  if (!saveScheduleAdjustments()) return;
  closeActAdjustment();
  refreshAdjustedSchedule();
  showToast("出演時刻を更新しました");
}

export function toggleActCancellation() {
  const act = editingAdjustmentAct;
  if (!act || act.cancelledByStage) return;
  const existing = state.scheduleAdjustments.acts[act.adjustmentKey] || {};
  const adjustment = {
    startOffset: Number(existing.startOffset) || 0,
    endOffset: Number(existing.endOffset) || 0,
    cancelled: !existing.cancelled,
  };
  if (!adjustment.startOffset && !adjustment.endOffset && !adjustment.cancelled) {
    delete state.scheduleAdjustments.acts[act.adjustmentKey];
  } else {
    state.scheduleAdjustments.acts[act.adjustmentKey] = adjustment;
  }
  if (!saveScheduleAdjustments()) return;
  closeActAdjustment();
  refreshAdjustedSchedule();
  showToast(adjustment.cancelled ? "出演枠を中止にしました" : "出演枠の中止を取り消しました");
}

export function clearActAdjustment() {
  if (!editingAdjustmentAct) return;
  delete state.scheduleAdjustments.acts[editingAdjustmentAct.adjustmentKey];
  if (!saveScheduleAdjustments()) return;
  closeActAdjustment();
  refreshAdjustedSchedule();
  showToast("出演枠の個別調整を解除しました");
}

export function openStageAdjustment(stageId) {
  editingAdjustmentStageId = stageId;
  const stage = state.stages[stageId];
  $("stage-adjustment-title").textContent = `${state.eventDays.find((day) => day.key === state.currentDay)?.date.day || ""}日 · ${stage?.name || ""}`;
  const acts = stageSlots();
  for (const select of [$("shift-from"), $("shift-to")]) {
    select.replaceChildren();
    for (const act of acts) {
      const name = state.artists.get(act.groupId).name;
      select.add(new Option(`${minutesToTime(act.originalStartMinute)} ${name}`, act.id));
    }
  }
  $("shift-to").selectedIndex = acts.length - 1;
  updateStageAdjustmentSummary();
  $("stage-adjustment-modal").classList.remove("hidden");
}

export function closeStageAdjustment() {
  $("stage-adjustment-modal").classList.add("hidden");
  editingAdjustmentStageId = null;
}

function stageSlots() {
  return state.currentSchedules.filter(a => a.stageId === editingAdjustmentStageId)
    .sort((a, b) => a.originalStartMinute - b.originalStartMinute);
}

function updateStageAdjustmentSummary() {
  if (editingAdjustmentStageId === null) return;
  const adjustment = getStageAdjustment(state.currentDay, editingAdjustmentStageId);
  const slots = stageSlots();
  const changed = slots.filter(a => a.isTimeAdjusted).length;
  $("stage-adjustment-summary").textContent =
    `${adjustment.cancelled ? "中止中" : "開催予定"} · 時刻変更 ${changed} / ${slots.length} 枠（選択欄は当初の時刻）`;
  const cancelButton = $("stage-adjustment-cancel");
  cancelButton.textContent = adjustment.cancelled ? "ステージ中止を取り消す" : "このステージを中止";
}

export function shiftStageSchedule(delta) {
  if (editingAdjustmentStageId === null) return;
  const acts = stageSlots().slice($("shift-from").selectedIndex, $("shift-to").selectedIndex + 1);
  if (!acts.length) {
    showToast("対象の出演枠を当初の出演順で選んでください。");
    return;
  }
  const updates = [];
  for (const act of acts) {
    const key = act.adjustmentKey;
    const { startOffset: previousStart = 0, endOffset: previousEnd = 0, ...otherFields } =
      state.scheduleAdjustments.acts[key] || {};
    // 表示と同じく数値に変換し、解釈できない分差は書き換えない。
    const startOffset = Number(previousStart) + delta;
    const endOffset = Number(previousEnd) + delta;
    const start = act.originalStartMinute + startOffset;
    const end = act.originalEndMinute + endOffset;
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || start >= end) {
      showToast("対象の出演枠の開始・終了時刻を確認してください。一括調整できません。");
      return;
    }
    if (start < 0 || end > 1439) {
      showToast("時刻が当日の範囲を超えるため、一括調整できません。");
      return;
    }
    const hasOtherFields = Object.entries(otherFields).some(([field, value]) => field !== "cancelled" || value !== false);
    const adjustment = startOffset || endOffset || hasOtherFields ? { ...otherFields, startOffset, endOffset } : null;
    updates.push([key, adjustment]);
  }
  for (const [key, adjustment] of updates) {
    if (adjustment) state.scheduleAdjustments.acts[key] = adjustment;
    else delete state.scheduleAdjustments.acts[key];
  }
  if (!saveScheduleAdjustments()) return;
  refreshAdjustedSchedule();
  updateStageAdjustmentSummary();
  showToast(`${acts.length}枠を${Math.abs(delta)}分${delta > 0 ? "遅らせました" : "早めました"}`);
}

export function toggleStageCancellation() {
  if (editingAdjustmentStageId === null) return;
  const key = stageAdjustmentKey(state.currentDay, editingAdjustmentStageId);
  const adjustment = getStageAdjustment(state.currentDay, editingAdjustmentStageId);
  state.scheduleAdjustments.stages[key] = {
    ...adjustment,
    cancelled: !adjustment.cancelled,
  };
  if (!saveScheduleAdjustments()) return;
  refreshAdjustedSchedule();
  updateStageAdjustmentSummary();
  showToast(adjustment.cancelled ? "ステージ中止を取り消しました" : "ステージを中止にしました");
}

export async function clearStageAdjustments() {
  const stageId = editingAdjustmentStageId;
  const day = state.currentDay;
  if (stageId === null || !await confirmSettingChange("この日のこのステージの時刻変更と中止をすべて解除しますか？")) return;
  if (day !== state.currentDay || stageId !== editingAdjustmentStageId) return;
  const key = stageAdjustmentKey(state.currentDay, editingAdjustmentStageId);
  delete state.scheduleAdjustments.stages[key];
  state.currentSchedules
    .filter((act) => act.stageId === editingAdjustmentStageId)
    .forEach((act) => delete state.scheduleAdjustments.acts[act.adjustmentKey]);
  if (!saveScheduleAdjustments()) return;
  refreshAdjustedSchedule();
  updateStageAdjustmentSummary();
  showToast("ステージの調整を解除しました");
}
