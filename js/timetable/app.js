import { $, showToast, dismissAlert } from "./ui.js";
import { state, initData, cancelPendingSettingChange } from "./model.js";
import { renderLegacySelectionNotice } from "./selection.js";
import {
  closeActAdjustment,
  saveActAdjustment,
  toggleActCancellation,
  clearActAdjustment,
  closeStageAdjustment,
  cancelPendingStageChange,
  shiftStageSchedule,
  toggleStageCancellation,
  clearStageAdjustments,
} from "./adjustments.js";
import {
  openScheduleMemoForm,
  closeManualEntryForm,
  saveManualEntry,
  deleteManualEntry,
  renderScheduleMemos,
} from "./personal.js";
import {
  closeArtistDetailModal,
  renderArtistDirectory,
  clearArtistSearch,
} from "./artists.js";
import {
  updateSimulationTime,
  onSliderInput,
  toggleRealtimeMode,
  cancelRealtimeScroll,
  scheduleRealtimeScroll,
  syncWithRealTime,
} from "./clock.js";
import { cancelCardPress, createTimeAxis, renderGrid, renderMySchedule } from "./timeline.js";
import {
  initializeOfflineSupport,
  retryOfflinePreparation,
  setOfflinePreparationState,
  checkEventUpdates,
  reloadUpdatedEventData,
  consumeUpdateNavigation,
  ENDED_EVENT_MESSAGE,
} from "./offline-ui.js";

const DAY_BUTTON_BASE =
  "px-2 py-0.5 rounded text-[10px] font-bold transition-all";
const TAB_BUTTON_BASE =
  "flex-1 py-2 text-center font-black text-xs border-b-2 transition-all flex items-center justify-center gap-1";
const DAY_BUTTON_STATE = {
  active: "bg-white text-purple-600 shadow-sm",
  inactive: "text-white hover:bg-white/10",
};

let isFilterOpen = false;

function cancelPendingEdit() {
  cancelPendingSettingChange();
  cancelPendingStageChange();
}

function bindControls() {
  const actions = {
    retryOfflinePreparation,
    checkEventUpdates,
    reloadUpdatedEventData,
    switchTab,
    switchScheduleMode,
    toggleScheduleAdjustMode,
    toggleFilterAccordion,
    toggleRealtimeMode,
    clearArtistSearch,
    openScheduleMemoForm: () => openScheduleMemoForm(),
    changeMyStyleView,
    closeArtistDetailModal,
    closeActAdjustment,
    toggleActCancellation,
    clearActAdjustment,
    closeStageAdjustment,
    shiftStageSchedule: value => shiftStageSchedule(Number(value)),
    toggleStageCancellation,
    clearStageAdjustments,
    closeManualEntryForm,
    deleteManualEntry,
    dismissAlert,
  };
  for (const element of document.querySelectorAll("[data-action]")) {
    const { action, value } = element.dataset;
    element.addEventListener("click", () => actions[action](value));
  }
  for (const body of document.querySelectorAll("[data-dialog-body]")) {
    body.addEventListener("click", event => event.stopPropagation());
    body.addEventListener("input", cancelPendingEdit);
  }
  $("time-slider").addEventListener("input", event => onSliderInput(event.target.value));
  $("artist-search").addEventListener("input", renderArtistDirectory);
  $("manual-entry-form").addEventListener("submit", saveManualEntry);
  $("act-adjustment-modal").querySelector("form").addEventListener("submit", saveActAdjustment);
  document.addEventListener("schedulechange", renderCurrentView);
  document.addEventListener("timechange", () => {
    renderLegacySelectionNotice();
    renderOutOfDayAdjustmentNotice();
    updateTimeAxis();
    renderCurrentView();
  });
}

function renderOutOfDayAdjustmentNotice() {
  const notice = $("out-of-day-adjustment-notice");
  const count = state.outOfDayAdjustmentCount;
  notice.textContent = count
    ? `当日の範囲を超える時刻変更が${count}枠あり、当初の時刻を表示しています。調整モードで枠を開くと、時刻の再指定や変更の解除ができます。`
    : "";
  notice.hidden = !count;
}

function updateTimeAxis() {
  createTimeAxis("time-axis", true);
  const slider = $("time-slider");
  slider.min = state.startHour * 60;
  slider.max = Math.min(1439, state.endHour * 60);
  if (state.isRealtimeMode) {
    syncWithRealTime();
    return;
  }
  slider.value = state.simulationMinutes;
  updateSimulationTime(slider.value);
}

function renderCurrentView() {
  updateCounter();
  if (state.activeTab === "list") renderArtistDirectory();
  else if (state.activeTab === "memos") renderScheduleMemos();
  else if (state.scheduleMode === "my") {
    renderMySchedule();
    // リストや★のない日を経て同じ表に戻っても、離脱前の予約は使わない。
    if ($("my-schedule-grid-container").classList.contains("hidden")) cancelRealtimeScroll();
  } else renderGrid();
}

window.__morimoriStartupStarted = true;
async function startTimetable() {
  try {
    const applyingUpdate = consumeUpdateNavigation();
    if (!await initData(applyingUpdate)) {
      const panel = $("data-load-error");
      panel.setAttribute("role", "alert");
      panel.classList.add("flex-col", "gap-3");
      const list = document.createElement("a");
      list.href = "./events.html";
      list.className = "rounded bg-purple-600 px-3 py-2 text-white hover:bg-purple-700";
      list.textContent = "イベント一覧";
      panel.replaceChildren(ENDED_EVENT_MESSAGE, list);
      return;
    }
    renderLegacySelectionNotice();
    renderOutOfDayAdjustmentNotice();
    bindControls();
    state.currentDay = state.eventDays[0].key;
    initDaySwitcher();
    state.visibleStageIds = new Set(
      state.stages
        .filter((s) => s.category === "live" || s.category === "manual")
        .map((s) => s.id),
    );
    initFilterHTML();
    renderStageFilters();
    state.simulationMinutes = 720;
    updateTimeAxis();
    renderCurrentView();
    $("data-load-error").style.display = "none";
    initializeOfflineSupport({ applyingUpdate });
  } catch (error) {
    console.error("アプリの初期化に失敗しました:", error);
    setOfflinePreparationState(
      "failed",
      "イベントデータを読み込めません。通信を確認して再読み込みしてください",
      false,
    );
    const panel = $("data-load-error");
    panel.style.display = "flex";
    panel.setAttribute("role", "alert");
    panel.style.color = "#991b1b";
    panel.textContent = "ページを初期化できませんでした。" + error.message;
  }
}

startTimetable();

function initDaySwitcher() {
  const container = $("day-switcher");
  const reveal = button => {
    const visible = container.getBoundingClientRect();
    const target = button.getBoundingClientRect();
    if (target.left < visible.left) container.scrollLeft += Math.floor(target.left - visible.left);
    else if (target.right > visible.right) container.scrollLeft += Math.ceil(target.right - visible.right);
  };
  container.innerHTML = "";
  state.eventDays.forEach((day) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = `day-${day.key}-btn`;
    button.textContent = `${day.date.day}日(${day.date.weekday})`;
    button.addEventListener("focus", () => reveal(button));
    button.onclick = () => switchDay(day.key);
    container.appendChild(button);
  });
  updateDayButtons();
  new ResizeObserver(() => {
    reveal(container.querySelector("button:focus") ?? $(`day-${state.currentDay}-btn`));
  }).observe(container);
}

function updateDayButtons() {
  state.eventDays.forEach((day) => {
    const button = $(`day-${day.key}-btn`);
    const active = day.key === state.currentDay;
    button.className = `${DAY_BUTTON_BASE} ${active ? DAY_BUTTON_STATE.active : DAY_BUTTON_STATE.inactive}`;
    button.setAttribute("aria-pressed", String(active));
  });
}

function switchDay(dayKey) {
  if (!state.schedulesByDay[dayKey]) return;
  cancelPendingEdit();
  state.currentDay = dayKey;
  updateDayButtons();
  renderCurrentView();
}

function switchTab(tab) {
  cancelCardPress();
  setAdjustMode(false);
  state.activeTab = tab;
  updateNavigation();
  renderCurrentView();
  scheduleRealtimeScroll(100);
}

function switchScheduleMode(mode) {
  state.scheduleMode = mode;
  switchTab("schedule");
}

function toggleScheduleAdjustMode() {
  setAdjustMode(!state.isScheduleAdjustMode);
  if (state.isScheduleAdjustMode) {
    if (state.scheduleMode === "my") cancelRealtimeScroll();
    state.scheduleMode = "all";
    updateNavigation();
    showToast("ステージ名でまとめて調整、出演枠で個別に調整できます");
  }
  renderGrid();
}

function setAdjustMode(enabled) {
  cancelPendingEdit();
  state.isScheduleAdjustMode = enabled;
  const button = $("schedule-adjust-toggle");
  button.textContent = state.isScheduleAdjustMode ? "調整終了" : "調整";
  button.setAttribute("aria-pressed", String(state.isScheduleAdjustMode));
}

function updateNavigation() {
  const onSchedule = state.activeTab === "schedule";
  const onList = state.activeTab === "list";
  $("tab-schedule").className =
    `${TAB_BUTTON_BASE} ${onSchedule ? "border-purple-600 text-purple-600" : "border-transparent text-slate-500"}`;
  $("tab-list").className =
    `${TAB_BUTTON_BASE} ${onList ? "border-purple-600 text-purple-600" : "border-transparent text-slate-500"}`;
  $("tab-memos").className =
    `${TAB_BUTTON_BASE} ${state.activeTab === "memos" ? "border-purple-600 text-purple-600" : "border-transparent text-slate-500"}`;
  $("schedule-mode-switcher").classList.toggle("hidden", !onSchedule);
  $("view-all").style.display = onSchedule && state.scheduleMode === "all" ? "flex" : "none";
  $("view-my").style.display = onSchedule && state.scheduleMode === "my" ? "flex" : "none";
  $("view-list").style.display = onList ? "flex" : "none";
  $("view-memos").style.display = state.activeTab === "memos" ? "flex" : "none";
  $("schedule-mode-all").className =
    `px-3 py-1 rounded-md text-[10px] font-bold transition-all ${state.scheduleMode === "all" ? "bg-white text-purple-600 shadow-sm" : "text-slate-500 hover:text-purple-600"}`;
  $("schedule-mode-my").className =
    `px-3 py-1 rounded-md text-[10px] font-bold transition-all ${state.scheduleMode === "my" ? "bg-white text-purple-600 shadow-sm" : "text-slate-500 hover:text-purple-600"}`;
}

function changeMyStyleView(style) {
  cancelPendingEdit();
  state.myScheduleStyle = style;
  const isList = style === "list";
  $("my-style-list-btn").className =
    `px-2.5 py-1 rounded-md transition-all ${isList ? "bg-white text-purple-600 shadow-xs" : "text-slate-500 hover:text-purple-600"}`;
  $("my-style-grid-btn").className =
    `px-2.5 py-1 rounded-md transition-all ${!isList ? "bg-white text-purple-600 shadow-xs" : "text-slate-500 hover:text-purple-600"}`;
  renderCurrentView();
}

function updateCounter() {
  $("check-counter").innerText = `選択中: ${state.selectedActMap.size}枠`;
}

function toggleFilterAccordion() {
  isFilterOpen = !isFilterOpen;
  const panel = $("filter-content");
  panel.inert = !isFilterOpen;
  panel.style.maxHeight = isFilterOpen ? "300px" : "0px";
  $("filter-toggle").setAttribute("aria-expanded", String(isFilterOpen));
  $("filter-chevron").classList.toggle("rotate-180", isFilterOpen);
}

function initFilterHTML() {
  const categories = [
    { id: "live", label: "🎤 ライブステージ" },
    { id: "tokuten", label: "🤝 特典会エリア" },
    { id: "ennichi", label: "🏮 縁日エリア" },
    { id: "manual", label: "✍ 手入力" },
  ];
  let html = "";
  categories.forEach((cat) => {
    html += `<div><div class="flex items-center justify-between text-[10px] text-slate-500 font-black mb-1 select-none"><span>${cat.label}</span><div class="flex gap-2"><button data-category="${cat.id}" data-enable="true" class="text-purple-600 font-bold hover:underline">ON</button><button data-category="${cat.id}" data-enable="false" class="text-purple-600 font-bold hover:underline">OFF</button></div></div><div class="flex flex-wrap gap-1 ${cat.id !== "live" ? "p-1 bg-slate-100/50 rounded-lg" : ""}" id="${cat.id}-stage-filters"></div></div><div class="h-px bg-slate-200 last:hidden"></div>`;
  });
  const container = $("filter-categories-container");
  container.innerHTML = html;
  container.onclick = (event) => {
    const button = event.target.closest("[data-category]");
    if (button) toggleCategoryStages(button.dataset.category, button.dataset.enable === "true");
  };
}

function renderStageFilters() {
  const containers = {
    live: $("live-stage-filters"),
    tokuten: $("tokuten-stage-filters"),
    ennichi: $("ennichi-stage-filters"),
    manual: $("manual-stage-filters"),
  };
  Object.values(containers).forEach((c) => (c.innerHTML = ""));
  state.stages.forEach((s) => {
    const isVisible = state.visibleStageIds.has(s.id);
    const btn = document.createElement("button");
    btn.onclick = () => {
      if (isVisible && state.visibleStageIds.size > 1)
        state.visibleStageIds.delete(s.id);
      else state.visibleStageIds.add(s.id);
      renderStageFilters();
      renderGrid();
    };
    btn.className = `px-2 py-0.5 rounded-full text-[9px] font-black transition-all flex items-center gap-1 shrink-0 ${isVisible ? s.accent + " text-white shadow-sm" : "bg-white text-slate-500 hover:bg-slate-100 border border-slate-200"}`;
    btn.innerHTML = `<span class="w-1 h-1 rounded-full ${isVisible ? "bg-white" : s.accent}"></span>`;
    btn.append(s.name.replace(" STAGE", "").replace("特典会 ", "").replace("縁日 ", ""));
    if (containers[s.category]) containers[s.category].appendChild(btn);
  });
  $("filter-summary-count").innerText =
    `(${state.visibleStageIds.size}/${state.stages.length} エリア選択中)`;
}

function toggleCategoryStages(cat, force) {
  state.stages
    .filter((s) => s.category === cat)
    .forEach((s) => {
      if (force) state.visibleStageIds.add(s.id);
      else if (state.visibleStageIds.size > 1) state.visibleStageIds.delete(s.id);
    });
  renderStageFilters();
  renderGrid();
}
