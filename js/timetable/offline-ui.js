import { $ } from "./ui.js";
import { state } from "./model.js";

import { offlineStatus, checkedTime } from "../shared/offline.js";

export async function initializeOfflineSupport(refresh = false) {
  $("check-event-updates").hidden = state.activeEventIsImported || !("serviceWorker" in navigator);
  if (!("serviceWorker" in navigator)) {
    updateOfflineEventCacheStatus(null);
    setOfflinePreparationState("unsupported", "HTTPSまたはローカルサーバーで開くとオフライン保存を利用できます");
    return;
  }
  setOfflinePreparationState("checking", "オフライン保存状態を確認しています");
  const status = await offlineStatus(refresh, refresh ? state.displayedEvent : undefined);
  displayStatus(status);
  if (refresh && !state.activeEventIsImported) displayUpdateResult(status);
}

export function retryOfflinePreparation() {
  return initializeOfflineSupport(true);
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
  retry.disabled = false;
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

function displayUpdateResult(status) {
  const result = $("event-update-result");
  const reloadButton = $("reload-updated-event");
  result.classList.remove("hidden");
  if (!status?.networkCheckSucceeded) {
    result.textContent = "更新を確認できませんでした。保存済みのタイムテーブルは引き続き利用できます。通信できる場所で再度お試しください。";
    return;
  }
  const updatedKeys = status.updatedEventKeys || [];
  reloadButton.classList.toggle("hidden", status.eventComparison !== "changed");
  if (status.eventComparison === "changed") {
    result.textContent = updatedKeys.includes(state.activeEventKey)
      ? "新しいイベントデータを保存しました。再読み込みすると表示に反映されます。"
      : "再読み込みすると保存済みの変更が反映されます。";
  } else if (status.eventComparison === "same") {
    result.textContent = updatedKeys.length
      ? `新しいイベントデータを${updatedKeys.length}件保存しました。現在表示中のイベントに変更はありません。`
      : "イベントデータは最新です。";
  } else {
    result.textContent = "表示中のイベントと保存済みのデータを比較できませんでした。";
  }
}

export async function checkEventUpdates() {
  const button = $("check-event-updates");
  const result = $("event-update-result");
  button.disabled = true;
  button.textContent = "確認中…";
  result.classList.remove("hidden");
  result.textContent = "通信してイベントデータを確認しています…";

  try {
    const status = await offlineStatus(true, state.displayedEvent);
    if (status) displayStatus(status);
    displayUpdateResult(status);
  } catch (error) {
    console.warn("イベントデータの更新確認に失敗しました:", error);
    displayUpdateResult(null);
  } finally {
    button.disabled = false;
    button.textContent = "最新版を確認";
  }
}

export function reloadUpdatedEventData() {
  window.location.reload();
}
