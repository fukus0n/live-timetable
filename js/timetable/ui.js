export const pxPerMinute = 2.4;
export const headerHeight = 22;

export const $ = (id) => document.getElementById(id);

let modalOpener;
let modalInitialFocus;

// 背面を無効にする前に始まった長押しで、別のモーダルを重ねない。
export function isModalOpen() {
  return Boolean(modalOpener);
}

function setBackgroundInert(inert) {
  for (const element of $("timetable-content").querySelectorAll(":scope > header, :scope > nav, #schedule-mode-switcher, :scope > main")) {
    element.inert = inert;
  }
}

export function showModal(modal, initialFocus) {
  modalOpener = document.activeElement || document.body;
  modalInitialFocus = initialFocus;
  setBackgroundInert(true);
  modal.classList.remove("hidden");
  initialFocus.focus();
}

export function hideModal(modal, fallback) {
  modal.classList.add("hidden");
  setBackgroundInert(false);
  const opener = modalOpener;
  modalOpener = null;
  modalInitialFocus = null;
  // 保存成功で起点のカードやボタンが作り直される場合は、再描画後に固定の操作へ戻す。
  queueMicrotask(() => {
    if (modalOpener) return;
    if (opener && opener !== document.body) opener.focus();
    if (opener === document.body || document.activeElement !== opener) fallback.focus();
  });
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

export function formatTime(h, m) {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
export function timeToMinutes(time) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}
export function minutesToTime(minutes) {
  return formatTime(Math.floor(minutes / 60), minutes % 60);
}

let alertTimeout;
let alertReturnFocus;

function rememberAlertFocus(element) {
  if (element && element !== document.body && !$("custom-alert").contains(element)) {
    alertReturnFocus = element;
  }
}

function trackAlertFocus(event) {
  rememberAlertFocus(event.target);
}

export function showToast(text) {
  const box = $("custom-alert");
  rememberAlertFocus(document.activeElement);
  document.addEventListener("focusin", trackAlertFocus);
  $("alert-text").innerText = text;
  box.inert = false;
  box.classList.remove("translate-y-24", "opacity-0");
  box.classList.add("translate-y-0", "opacity-100");
  clearTimeout(alertTimeout);
  alertTimeout = setTimeout(dismissAlert, 2500);
}
export function dismissAlert() {
  const box = $("custom-alert");
  const restoreFocus = box.contains(document.activeElement);
  const previous = alertReturnFocus;
  clearTimeout(alertTimeout);
  document.removeEventListener("focusin", trackAlertFocus);
  alertReturnFocus = null;
  box.inert = true;
  box.classList.remove("translate-y-0", "opacity-100");
  box.classList.add("translate-y-24", "opacity-0");
  if (!restoreFocus) return;

  const modal = modalInitialFocus?.closest('[role="dialog"]');
  if (previous && (!modal || modal.contains(previous))) {
    previous.focus();
    if (document.activeElement === previous) return;
  }
  (modalInitialFocus ?? $("tab-schedule")).focus();
}

export function getStageIcon(category) {
  if (category === "live") return "🎤";
  if (category === "tokuten") return "🤝";
  if (category === "manual") return "✍";
  return "🏮";
}

export function requestRender() {
  document.dispatchEvent(new Event("schedulechange"));
}
