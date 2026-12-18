import { pxPerMinute, headerHeight, $, showToast } from "./ui.js";
import { state } from "./model.js";

let realtimeTimer = null;
let scrollTimer = null;

export function updateSimulationTime(mins) {
  state.simulationMinutes = Number(mins);
  const h = Math.floor(state.simulationMinutes / 60),
    m = state.simulationMinutes % 60;
  $("simulation-time-display").innerText =
    `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const offset = (state.simulationMinutes - state.startHour * 60) * pxPerMinute;
  $("current-time-line").style.top =
    `${offset + headerHeight}px`;
  const myLine = $("my-current-time-line");
  if (myLine) myLine.style.top = `${offset}px`;
}

export function onSliderInput(value) {
  if (state.isRealtimeMode) {
    disableRealtimeMode();
    showToast("手動コントロールに戻りました");
  }
  updateSimulationTime(value);
}

export function toggleRealtimeMode() {
  state.isRealtimeMode = !state.isRealtimeMode;
  const btn = $("realtime-btn"),
    slider = $("time-slider");
  if (state.isRealtimeMode) {
    btn.className =
      "px-1.5 py-0.5 rounded font-bold flex items-center gap-1 transition-all shrink-0 active:scale-95 text-[10px] bg-rose-500 text-white border border-rose-500 animate-pulse";
    $("realtime-btn-text").innerText = "同期中";
    $("realtime-icon").className =
      "fa-solid fa-circle-play text-white text-[9px]";
    slider.classList.add("opacity-40");
    syncWithRealTime();
    realtimeTimer = setInterval(syncWithRealTime, 1000);
    showToast("現在時刻に自動同期しました");
    scheduleRealtimeScroll(200);
  } else {
    disableRealtimeMode();
    showToast("手動コントロールに戻りました");
  }
}

function disableRealtimeMode() {
  state.isRealtimeMode = false;
  cancelRealtimeScroll();
  if (realtimeTimer) {
    clearInterval(realtimeTimer);
    realtimeTimer = null;
  }
  $("realtime-btn").className =
    "px-1.5 py-0.5 rounded font-bold flex items-center gap-1 transition-all shrink-0 active:scale-95 text-[10px] bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100";
  $("realtime-btn-text").innerText = "現在時刻";
  $("realtime-icon").className =
    "fa-regular fa-clock text-slate-400 text-[10px]";
  $("time-slider").classList.remove("opacity-40");
  $("simulation-time-display").className =
    "font-outfit font-black bg-purple-50 text-purple-600 px-1.5 py-0.5 rounded shrink-0 min-w-[34px] text-center text-[10px]";
}

export function syncWithRealTime() {
  const now = new Date();
  const slider = $("time-slider");
  const minute = now.getHours() * 60 + now.getMinutes();
  slider.value = minute;
  const isOut = Number(slider.value) !== minute;
  updateSimulationTime(slider.value);
  const display = $("simulation-time-display");
  display.className = `font-outfit font-black px-1.5 py-0.5 rounded shrink-0 min-w-[34px] text-center text-[10px] ${isOut ? "bg-slate-100 text-slate-400" : "bg-purple-50 text-purple-600"}`;
}

function scrollToTimeLine(container, line) {
  if (!container || !line) return;

  const height = container.clientHeight;
  const maxScrollTop = container.scrollHeight - height;
  // CSS遷移の途中でも、線に設定した確定位置を使う。
  const target = Number.parseFloat(line.style.top) - height / 2;
  container.scrollTo({
    top: Math.max(0, Math.min(maxScrollTop, target)),
    behavior: "smooth",
  });
}

function realtimeScrollTarget() {
  if (!state.isRealtimeMode || state.activeTab !== "schedule") return null;
  const container = state.scheduleMode === "all"
    ? $("timeline-scroll-container")
    : $("my-grid-scroll-container");
  return container?.clientHeight > 0 ? container : null;
}

export function cancelRealtimeScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = null;
}

export function scheduleRealtimeScroll(delay) {
  cancelRealtimeScroll();
  const target = realtimeScrollTarget();
  if (!target) return;

  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    if (target !== realtimeScrollTarget()) return;
    const line = state.scheduleMode === "all" ? $("current-time-line") : $("my-current-time-line");
    scrollToTimeLine(target, line);
  }, delay);
}
