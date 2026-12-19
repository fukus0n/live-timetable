import { $ } from "./ui.js";
import { state } from "./model.js";

import { offlineStatus, checkedTime } from "../shared/offline.js";

export const ENDED_EVENT_MESSAGE = "この収録イベントの掲載が終了しました。";
const UPDATE_NAVIGATION_SUFFIX = /[?&]apply-event-update$/;

let offlineActionPending = false;

function setOfflineActionPending(pending) {
  offlineActionPending = pending;
  for (const id of ["check-event-updates", "offline-prep-retry", "reload-updated-event"]) {
    $(id).disabled = pending;
  }
}

export async function initializeOfflineSupport({ refresh = false, applyingUpdate = false } = {}) {
  $("check-event-updates").hidden = state.activeEventIsImported || !("serviceWorker" in navigator);
  if (!("serviceWorker" in navigator)) {
    updateOfflineEventCacheStatus(null);
    setOfflinePreparationState("unsupported", "HTTPSまたはローカルサーバーで開くとオフライン保存を利用できます");
    return;
  }
  setOfflinePreparationState("checking", "オフライン保存状態を確認しています");
  if (applyingUpdate) setOfflineActionPending(true);
  try {
    const displayedEvent = refresh || applyingUpdate ? state.displayedEvent : undefined;
    const status = await offlineStatus(refresh, displayedEvent);
    displayStatus(status);
    if (refresh && !state.activeEventIsImported) displayUpdateResult(status);
    else if (applyingUpdate && status?.eventComparison === "missing") showEndedEvent();
  } finally {
    if (applyingUpdate) setOfflineActionPending(false);
  }
}

export async function retryOfflinePreparation() {
  if (offlineActionPending) return;
  setOfflineActionPending(true);
  try {
    await initializeOfflineSupport({ refresh: true });
  } finally {
    setOfflineActionPending(false);
  }
}

function displayStatus(status) {
  updateOfflineEventCacheStatus(status);
  if (status?.allFilesReady) {
    setOfflinePreparationState("ready", "オフライン利用の準備ができています");
  } else {
    setOfflinePreparationState("failed", "オフライン保存を確認できません。通信のよい場所で再試行してください");
  }
}

export function setOfflinePreparationState(state, message, retryable = state === "failed") {
  const status = $("offline-prep-status");
  const icon = $("offline-prep-icon");
  const text = $("offline-prep-text");
  const retry = $("offline-prep-retry");
  const styles = {
    checking: ["…", "text-white/90"],
    ready: ["✓", "text-emerald-100"],
    failed: ["×", "text-rose-100"],
    unsupported: ["i", "text-white/75"],
  };
  const [symbol, colorClass] = styles[state] || styles.checking;
  icon.textContent = symbol;
  icon.className = colorClass;
  text.textContent = message;
  status.title = message;
  retry.classList.toggle("hidden", !retryable);
}

function updateOfflineEventCacheStatus(status) {
  const time = checkedTime(status);
  let message = "このイベントの保存状態を確認できませんでした";
  if (state.activeEventIsImported) message = "このイベントのJSONはブラウザー内に保存済みです";
  else if (status?.cachedEventKeys) {
    message = status.cachedEventKeys.includes(state.activeEventKey)
      ? "このイベントのJSONはオフライン保存済みです"
      : "このイベントのJSONはオフライン保存されていません";
  }
  $("offline-event-cache-text").textContent = message + (time ? `（最終確認: ${time}）` : "");
}

function showUpdateResult(message, showList = false) {
  $("event-update-message").textContent = message;
  $("event-update-list-link").classList.toggle("hidden", !showList);
  $("event-update-result").classList.remove("hidden");
}

function showEndedEvent() {
  $("reload-updated-event").classList.add("hidden");
  showUpdateResult(ENDED_EVENT_MESSAGE, true);
}

function displayUpdateResult(status) {
  if (status?.eventComparison === "missing") {
    showEndedEvent();
    return;
  }
  if (!status?.networkCheckSucceeded) {
    showUpdateResult("更新を確認できませんでした。保存済みのタイムテーブルは引き続き利用できます。通信できる場所で再度お試しください。");
    return;
  }
  const updatedKeys = status.updatedEventKeys || [];
  $("reload-updated-event").classList.toggle("hidden", status.eventComparison !== "changed");
  if (status.eventComparison === "changed") {
    showUpdateResult(updatedKeys.includes(state.activeEventKey)
      ? "新しいイベントデータを保存しました。再読み込みすると表示に反映されます。"
      : "再読み込みすると保存済みの変更が反映されます。");
  } else if (status.eventComparison === "same") {
    showUpdateResult(updatedKeys.length
      ? `新しいイベントデータを${updatedKeys.length}件保存しました。現在表示中のイベントに変更はありません。`
      : "イベントデータは最新です。");
  } else {
    showUpdateResult("表示中のイベントと保存済みのデータを比較できませんでした。");
  }
}

export async function checkEventUpdates() {
  if (offlineActionPending) return;
  setOfflineActionPending(true);
  const button = $("check-event-updates");
  button.textContent = "確認中…";
  showUpdateResult("通信してイベントデータを確認しています…");

  try {
    const status = await offlineStatus(true, state.displayedEvent);
    if (status) displayStatus(status);
    displayUpdateResult(status);
  } catch (error) {
    console.warn("イベントデータの更新確認に失敗しました:", error);
    displayUpdateResult(null);
  } finally {
    button.textContent = "最新版を確認";
    setOfflineActionPending(false);
  }
}

export async function reloadUpdatedEventData() {
  const displayedEvent = state.displayedEvent;
  if (!displayedEvent || offlineActionPending) return;
  setOfflineActionPending(true);
  let navigating = false;
  try {
    // ボタンを表示した後に別タブが保存済みの一覧を更新していることがある。
    const status = await offlineStatus(false, displayedEvent);
    const comparison = status?.eventComparison;
    if (comparison === "missing") {
      updateOfflineEventCacheStatus(status);
      showEndedEvent();
    } else if (comparison === "same" || comparison === "changed") {
      const url = new URL(window.location.href);
      if (url.searchParams.get("event") !== displayedEvent.key) {
        url.searchParams.set("event", displayedEvent.key);
      }
      url.search += `${url.search ? "&" : "?"}apply-event-update`;
      navigating = true;
      navigateToUpdate(url);
    } else {
      showUpdateResult("表示中のイベントの保存状態を確認できませんでした。再度お試しください。");
    }
  } finally {
    if (!navigating) setOfflineActionPending(false);
  }
}

export function consumeUpdateNavigation() {
  const url = new URL(window.location.href);
  if (!UPDATE_NAVIGATION_SUFFIX.test(url.search)) return false;
  url.search = url.search.replace(UPDATE_NAVIGATION_SUFFIX, "");
  history.replaceState(history.state, "", url);
  return true;
}

function navigateToUpdate(url) {
  showUpdateResult("イベントデータを再読み込みしています…");
  const listeners = new AbortController();
  const { signal } = listeners;
  const timer = setTimeout(() => {
    // 遷移の中止を通知しないブラウザーでも、旧画面の操作を再開する前に遷移を止める。
    window.stop();
    restoreActions();
  }, 20000);

  function restoreActions() {
    if (signal.aborted) return;
    listeners.abort();
    clearTimeout(timer);
    showUpdateResult("再読み込みできませんでした。再度お試しください。");
    setOfflineActionPending(false);
  }

  window.addEventListener("pagehide", () => clearTimeout(timer), { once: true, signal });
  window.addEventListener("pageshow", event => {
    if (event.persisted) restoreActions();
  }, { signal });

  try {
    if (window.navigation?.navigate) {
      window.navigation.navigate(url.href, { history: "replace" }).committed.catch(restoreActions);
    } else {
      window.location.replace(url);
    }
  } catch {
    restoreActions();
  }
}
