import { $, formatTime, timeToMinutes, minutesToTime, showToast, showModal, hideModal, isModalOpen } from "./ui.js";
import { state, stageAdjustmentKey, getStageAdjustment, saveScheduleAdjustments, rebuildSchedule, runSettingChange, cancelPendingSettingChange, checkEditingDay } from "./model.js";

let editingAdjustmentAct = null;
let actOpeningTouchGuard;
let editingStage = null;

function refreshAdjustedSchedule() {
  rebuildSchedule();
  document.dispatchEvent(new Event("timechange"));
}

export function openActAdjustment(actId, press) {
  if (isModalOpen()) return;
  const act = state.actsById.get(actId);
  if (!act) return;
  cancelPendingSettingChange();
  editingAdjustmentAct = act;
  const day = state.eventDays.find((item) => item.key === act.dayKey);
  const stage = state.stages[act.stageId];
  const artist = state.artists.get(act.groupId);
  $("act-adjustment-title").textContent = `${day?.date.day || ""}日 · ${stage?.name || ""} · ${artist?.name || ""}`;
  $("act-adjustment-start").value = formatTime(act.sh, act.sm);
  $("act-adjustment-end").value = formatTime(act.eh, act.em);
  $("original-slot").textContent = `当初の予定 ${minutesToTime(act.originalStartMinute)}〜${minutesToTime(act.originalEndMinute)}${act.cancelledByStage ? "（ステージ中止中）" : ""}`;
  $("act-adjustment-time-notice").hidden = !act.isTimeAdjustmentOutOfDay;
  const adjustment = state.scheduleAdjustments.acts[act.adjustmentKey] || {};
  const cancelButton = $("act-adjustment-cancel");
  cancelButton.textContent = adjustment.cancelled ? "中止を取り消す" : "この出演枠を中止";
  cancelButton.disabled = act.cancelledByStage;
  cancelButton.title = act.cancelledByStage ? "ステージ全体が中止されています" : "";
  const modal = $("act-adjustment-modal");
  if (press?.pointerType === "touch") {
    const guard = new AbortController();
    actOpeningTouchGuard = guard;
    const options = { capture: true, signal: guard.signal };
    const sameTouch = (event) => event.pointerType === "touch" && event.pointerId === press.pointerId;
    // 表示後に届く、枠を開いたタッチ由来のクリックだけを止める。
    modal.addEventListener("click", (event) => {
      if (!sameTouch(event)) return;
      event.preventDefault();
      event.stopPropagation();
      guard.abort();
    }, options);
    modal.addEventListener("pointerdown", (event) => {
      // 次のタッチでポインターIDが再利用されても通常どおり操作できる。
      if (sameTouch(event)) guard.abort();
    }, options);
  }
  showModal(modal, $("act-adjustment-start"));
}

export function closeActAdjustment() {
  actOpeningTouchGuard?.abort();
  actOpeningTouchGuard = undefined;
  cancelPendingSettingChange();
  hideModal($("act-adjustment-modal"), $("schedule-adjust-toggle"));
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

  return changeActAdjustment(act, {
    startOffset: start - act.originalStartMinute,
    endOffset: end - act.originalEndMinute,
    cancelled: Boolean(state.scheduleAdjustments.acts[act.adjustmentKey]?.cancelled),
  }, "出演時刻を更新しました");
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
  return changeActAdjustment(act, adjustment, adjustment.cancelled ? "出演枠を中止にしました" : "出演枠の中止を取り消しました");
}

export function clearActAdjustment() {
  if (!editingAdjustmentAct) return;
  return changeActAdjustment(editingAdjustmentAct, {}, "出演枠の個別調整を解除しました");
}

function changeActAdjustment(act, adjustment, message) {
  return runSettingChange(() => {
    if (editingAdjustmentAct !== act || state.actsById.get(act.id) !== act) return;
    if (!adjustment.startOffset && !adjustment.endOffset && !adjustment.cancelled) {
      delete state.scheduleAdjustments.acts[act.adjustmentKey];
    } else {
      state.scheduleAdjustments.acts[act.adjustmentKey] = adjustment;
    }
    if (!saveScheduleAdjustments()) return;
    closeActAdjustment();
    refreshAdjustedSchedule();
    showToast(message);
  });
}

export function openStageAdjustment(stageId) {
  if (isModalOpen()) return;
  cancelPendingSettingChange();
  const dayKey = state.currentDay;
  editingStage = { dayKey, stageId };
  const stage = state.stages[stageId];
  $("stage-adjustment-title").textContent = `${state.eventDays.find((day) => day.key === dayKey)?.date.day || ""}日 · ${stage?.name || ""}`;
  const acts = stageSlots();
  const endsByLabel = new Map();
  const options = acts.map(act => {
    const start = minutesToTime(act.originalStartMinute);
    const end = minutesToTime(act.originalEndMinute);
    const name = state.artists.get(act.groupId).name;
    // 選択欄の表示と同じ空白の扱いで重複を判定する。
    const visibleName = name.replace(/[ \t\r\n\f]+/g, " ").replace(/^ | $/g, "");
    const baseLabel = `${start} ${visibleName}`;
    const ends = endsByLabel.get(baseLabel) || new Map();
    ends.set(end, (ends.get(end) || 0) + 1);
    endsByLabel.set(baseLabel, ends);
    return { act, start, end, name, visibleName, ends };
  }).map(({ act, start, end, name, visibleName, ends }) => {
    const sameEndCount = ends.get(end);
    if (ends.size === 1 && sameEndCount === 1) return [`${start} ${name}`, act.id];
    const key = sameEndCount > 1 ? `（${act.groupId}）` : "";
    return [`${start}〜${end}${key} ${visibleName}`, act.id];
  });
  for (const select of [$("shift-from"), $("shift-to")]) {
    select.replaceChildren();
    for (const [label, id] of options) select.add(new Option(label, id));
  }
  $("shift-to").selectedIndex = acts.length - 1;
  updateStageAdjustmentSummary();
  showModal($("stage-adjustment-modal"), $("shift-from"));
}

export function closeStageAdjustment() {
  cancelPendingSettingChange();
  hideModal($("stage-adjustment-modal"), $("schedule-adjust-toggle"));
  editingStage = null;
}

function stageSlots() {
  const { dayKey, stageId } = editingStage;
  return state.schedulesByDay[dayKey].filter(a => a.stageId === stageId)
    .sort((a, b) => a.originalStartMinute - b.originalStartMinute);
}

export function cancelPendingStageChange() {
  if (!editingStage?.pending) return;
  editingStage.pending = null;
  updateStageAdjustmentSummary();
}

function updateStageAdjustmentSummary(unsaved = 0) {
  if (!editingStage) return;
  const { pending } = editingStage;
  const adjustment = getStageAdjustment(editingStage.dayKey, editingStage.stageId);
  const slots = stageSlots();
  const changed = slots.filter(a => a.isTimeAdjusted).length;
  let note = "選択欄は当初の時刻";
  if (pending) note = pending.shifts ? `処理中 残り${pending.shifts.length}回` : "処理中";
  if (unsaved) note = `未保存の移動 ${unsaved}回`;
  $("stage-adjustment-summary").textContent =
    `${adjustment.cancelled ? "中止中" : "開催予定"} · 時刻変更 ${changed} / ${slots.length} 枠（${note}）`;
  const cancelButton = $("stage-adjustment-cancel");
  cancelButton.textContent = adjustment.cancelled ? "ステージ中止を取り消す" : "このステージを中止";
  cancelButton.disabled = Boolean(pending);
  const modal = $("stage-adjustment-modal");
  modal.querySelector('[data-action="clearStageAdjustments"]').disabled = Boolean(pending);
  for (const button of modal.querySelectorAll('[data-action="shiftStageSchedule"]')) {
    button.disabled = Boolean(pending && !pending.shifts);
  }
}

export function shiftStageSchedule(delta) {
  if (!editingStage) return;
  if (editingStage.pending) {
    editingStage.pending.shifts?.push(delta);
    updateStageAdjustmentSummary();
    return;
  }
  return changeStageAdjustment({ shifts: [delta] });
}

function prepareStageShift(delta) {
  const acts = stageSlots().slice($("shift-from").selectedIndex, $("shift-to").selectedIndex + 1);
  if (!acts.length) {
    showToast("対象の出演枠を当初の出演順で選んでください。");
    return;
  }
  if (acts.some(act => act.isTimeAdjustmentOutOfDay)) {
    showToast("当日の範囲外の調整があるため、一括調整できません。該当する枠の個別調整で、当日内の時刻を再指定するか「変更を解除」を選んでください。");
    return;
  }
  const updates = [];
  for (const act of acts) {
    const key = act.adjustmentKey;
    const { startOffset: previousStart = 0, endOffset: previousEnd = 0, ...otherFields } =
      state.scheduleAdjustments.acts[key] || {};
    // 保存済みの分差を数値に変換し、解釈できない分差は書き換えない。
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
  return {
    apply() {
      for (const [key, adjustment] of updates) {
        if (adjustment) state.scheduleAdjustments.acts[key] = adjustment;
        else delete state.scheduleAdjustments.acts[key];
      }
    },
    message: `${acts.length}枠を${Math.abs(delta)}分${delta > 0 ? "遅らせました" : "早めました"}`,
  };
}

export function toggleStageCancellation() {
  if (!editingStage) return;
  const { dayKey, stageId } = editingStage;
  const key = stageAdjustmentKey(dayKey, stageId);
  const adjustment = getStageAdjustment(dayKey, stageId);
  return changeStageAdjustment({
    apply() {
      state.scheduleAdjustments.stages[key] = { ...adjustment, cancelled: !adjustment.cancelled };
    },
    message: adjustment.cancelled ? "ステージ中止を取り消しました" : "ステージを中止にしました",
  });
}

export function clearStageAdjustments() {
  if (!editingStage) return;
  return changeStageAdjustment({
    apply() {
      const key = stageAdjustmentKey(editingStage.dayKey, editingStage.stageId);
      const { acts, stages } = state.scheduleAdjustments;
      const prefix = `${key}:`;
      // makeSlots と同じ出演者キーとゼロ埋めなしの時分で、旧枠も識別する。
      const slotKey = /^[a-z0-9][a-z0-9-]*:([0-9]|1[0-9]|2[0-3]):([0-9]|[1-5][0-9]):([0-9]|1[0-9]|2[0-3]):([0-9]|[1-5][0-9])$/;
      for (const actKey of Object.keys(acts)) {
        if (!actKey.startsWith(prefix)) continue;
        const times = actKey.slice(prefix.length).match(slotKey);
        if (!times) continue;
        const [sh, sm, eh, em] = times.slice(1).map(Number);
        if (sh * 60 + sm < eh * 60 + em) delete acts[actKey];
      }
      delete stages[key];
    },
    message: "ステージの調整を解除しました",
    confirmation: "この日のこのステージの時刻変更と中止をすべて解除しますか？",
  });
}

async function changeStageAdjustment(change) {
  const target = editingStage;
  if (target.pending || !checkEditingDay(target.dayKey)) return;
  target.pending = change;
  const current = () => target === editingStage && target.pending === change;
  const { shifts } = change;
  try {
    do {
      // 分数だけを待機させ、直前の保存が成功してから次の範囲全体を再計算する。
      const step = shifts ? prepareStageShift(shifts[0]) : change;
      if (!step) break;
      let saved = false;
      updateStageAdjustmentSummary();
      await runSettingChange(() => {
        if (!current() || !checkEditingDay(target.dayKey)) return;
        step.apply();
        if (!saveScheduleAdjustments()) return;
        saved = true;
        refreshAdjustedSchedule();
        showToast(step.message);
      }, step.confirmation);
      if (!saved) break;
      shifts?.shift();
    } while (current() && shifts?.length);
  } finally {
    if (current()) {
      target.pending = null;
      updateStageAdjustmentSummary(shifts?.length);
    }
  }
}
