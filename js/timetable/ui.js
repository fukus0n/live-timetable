export const pxPerMinute = 2.4;
export const headerHeight = 22;

export const $ = (id) => document.getElementById(id);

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

export function showToast(text) {
  const box = $("custom-alert");
  $("alert-text").innerText = text;
  box.classList.remove("translate-y-24", "opacity-0");
  box.classList.add("translate-y-0", "opacity-100");
  clearTimeout(alertTimeout);
  alertTimeout = setTimeout(() => dismissAlert(), 2500);
}
export function dismissAlert() {
  $("custom-alert").classList.remove("translate-y-0", "opacity-100");
  $("custom-alert").classList.add("translate-y-24", "opacity-0");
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
