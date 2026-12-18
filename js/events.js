import * as EventLibrary from "./shared/event-library.js";
import { offlineStatus, checkedTime } from "./shared/offline.js";

const builtinList = document.getElementById("builtin-events");
const importedList = document.getElementById("imported-events");
const importMessage = document.getElementById("import-message");
let displayedCatalog;

async function confirmImportedChange(message) {
  if (!window.confirm(message)) return false;
  // 確認中の別タブの更新が反映されるよう、次のタスクで照合する。
  await new Promise(resolve => setTimeout(resolve, 0));
  return true;
}

function checkImportedEventUnchanged(key, expectedRaw) {
  try {
    if (EventLibrary.getImportedEventRaw(key) === expectedRaw) return true;
  } catch {
    renderImportedEvents();
    showMessage("取込データを確認できなかったため、操作を中止しました。再読み込みしてからお試しください。", true);
    return false;
  }
  renderImportedEvents();
  showMessage("取込データが変更または削除されたため、操作を中止しました。再読み込みしてからお試しください。", true);
  return false;
}

function reportRemovalFailure(targets, status, complete) {
  const removed = [], remaining = [], unknown = [];
  for (const { label, storageKey, removed: done } of targets) {
    try {
      if (localStorage.getItem(storageKey) !== null) remaining.push(label);
      else if (done) removed.push(label);
    } catch {
      unknown.push(label);
    }
  }
  const reason = {
    changed: "データが変更または削除されたため、操作を中止しました。",
    unknown: "保存データを確認できなかったため、操作を中止しました。",
    failed: "削除中にエラーが発生したため、操作を中止しました。",
    clear: "取込一覧を確認できませんでした。",
  };
  const details = [reason[status]];
  if (removed.length) details.push(`削除済み（${removed.join("・")}）。`);
  if (remaining.length) details.push(`残っているデータ（${remaining.join("・")}）。`);
  if (!complete) unknown.push("取込一覧");
  if (unknown.length) details.push(`確認できない項目（${unknown.join("・")}）。`);
  details.push("再読み込みして残ったデータを確認し、必要な場合は再試行してください。");
  showMessage(details.join(" "), true);
}

async function confirmRemoval(event, raw, button, includeSettings) {
  if (!checkImportedEventUnchanged(event.key, raw)) return;
  let targets;
  try {
    targets = EventLibrary.removalTargets(event.key, raw, includeSettings);
  } catch {
    renderImportedEvents();
    showMessage("個人設定を確認できなかったため、操作を中止しました。再読み込みしてからお試しください。", true);
    return;
  }
  const prompt = includeSettings
    ? `「${event.name}」の取込JSONと個人設定（★・調整・手入力・予定メモ）をこのブラウザーから削除しますか？\nこの操作は取り消せません。`
    : `「${event.name}」の取込JSONをこのブラウザーから削除しますか？\n★・調整・手入力・予定メモは残ります。`;
  if (!await confirmImportedChange(prompt) || !button.isConnected) return;

  if (includeSettings) {
    const status = EventLibrary.checkRemovalTargets(targets);
    if (status !== "clear") {
      reportRemovalFailure(targets, status, renderImportedEvents());
      return;
    }
    const catalog = await EventLibrary.loadCatalog().catch(() => null);
    if (!button.isConnected) return;
    displayedCatalog = catalog;
    const settingStatus = EventLibrary.importedSettingStatus(event.key, catalog);
    if (settingStatus !== "clear") {
      renderImportedEvents();
      showMessage(`削除を中止しました。${EventLibrary.settingNotices[settingStatus]} 再読み込みしてからお試しください。`, true);
      return;
    }
  }
  const status = EventLibrary.removeImportedEvent(targets);
  const complete = renderImportedEvents();
  if (status !== "clear" || !complete) {
    reportRemovalFailure(targets, status, complete);
    return;
  }
  showMessage(includeSettings ? "取込JSONと個人設定を削除しました。" : "取込JSONを削除しました。", false);
}

function makeEventCard(event, { importedRaw = null } = {}) {
  const imported = importedRaw !== null;
  const card = document.createElement("article");
  card.className = "flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm";

  const title = document.createElement("h3");
  title.className = "text-sm font-black";
  title.style.overflowWrap = "anywhere";
  title.textContent = event.name;
  card.appendChild(title);

  if (event.shortName) {
    const shortName = document.createElement("p");
    shortName.className = "mt-0.5 text-[11px] text-slate-500";
    shortName.style.overflowWrap = "anywhere";
    shortName.textContent = event.shortName;
    card.appendChild(shortName);
  }

  const summary = document.createElement("p");
  summary.className = "mt-3 text-[11px] text-slate-500";
  summary.textContent = imported
    ? `${event.days.length}日間・${event.stages.length}ステージ・${event.artists.length}組`
    : "この端末に保存するとオフラインでも利用できます";
  card.appendChild(summary);

  const storageStatus = document.createElement("p");
  storageStatus.className = "mt-1 text-[10px] font-bold text-emerald-700";
  if (imported) {
    storageStatus.textContent = "このブラウザーに保存済み";
  } else {
    storageStatus.dataset.eventKey = event.key;
    storageStatus.textContent = "オフライン保存状況を確認中…";
  }
  card.appendChild(storageStatus);

  const notice = document.createElement("p");
  notice.className = "mt-1 text-[11px] font-bold text-amber-700";
  notice.dataset.settingKey = event.key;
  notice.hidden = true;
  card.appendChild(notice);

  const actions = document.createElement("div");
  actions.className = "mt-4 flex flex-wrap items-center gap-2";
  const openLink = document.createElement("a");
  openLink.href = `./index.html?event=${encodeURIComponent(event.key)}${imported ? "&source=imported" : ""}`;
  openLink.className = "rounded-lg bg-purple-600 px-3 py-2 text-[11px] font-bold text-white hover:bg-purple-700";
  openLink.textContent = "タイテを開く";
  actions.appendChild(openLink);

  if (imported) {
    const exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.className = "rounded-lg border border-purple-200 px-3 py-2 text-[11px] font-bold text-purple-700 hover:bg-purple-50";
    exportButton.textContent = "JSONを書き出す";
    exportButton.addEventListener("click", () => {
      const data = EventLibrary.getImportedEvent(event.key);
      if (!data) {
        showMessage("保存データを読み込めませんでした。", true);
        return;
      }

      const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], {
        type: "application/json;charset=utf-8",
      });
      const downloadUrl = URL.createObjectURL(blob);
      const downloadLink = document.createElement("a");
      downloadLink.href = downloadUrl;
      downloadLink.download = `${data.event.key}.json`;
      downloadLink.hidden = true;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      const guidance = EventLibrary.hasLegacyTimeRange(data)
        ? " 再度取り込む前に、書き出したJSONのevent.timeRangeの値をnullに変更してください。表示範囲は10:00〜22:00になります。"
        : "";
      showMessage(`「${data.event.name}」のJSONを書き出しました。${guidance}`, false);
    });
    actions.appendChild(exportButton);

    for (const includeSettings of [false, true]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-slate-600 hover:bg-slate-50";
      button.textContent = includeSettings ? "取込JSONと個人設定を削除する" : "取込JSONを削除";
      if (includeSettings) {
        button.dataset.removeSettings = "";
        button.hidden = true;
      }
      button.addEventListener("click", async () => {
        if (button.hidden || button.disabled) return;
        button.disabled = true;
        try {
          await confirmRemoval(event, importedRaw, button, includeSettings);
        } finally {
          button.disabled = false;
        }
      });
      actions.appendChild(button);
    }
  }
  card.appendChild(actions);
  return card;
}

function renderImportedEvents() {
  importedList.replaceChildren();
  const { events, complete } = EventLibrary.getImportedEvents();
  document.getElementById("no-imported-events").classList.toggle("hidden", !complete || events.length > 0);
  if (!complete) {
    const warning = document.createElement("p");
    warning.className = "text-xs text-rose-700";
    warning.setAttribute("role", "alert");
    warning.textContent = "取込一覧をすべて確認できませんでした。再読み込みしてください。";
    importedList.appendChild(warning);
  }
  events.forEach(({ data, raw }) => importedList.appendChild(makeEventCard({
    ...data.event,
    stages: data.stages,
    artists: data.artists,
  }, { importedRaw: raw })));
  renderSettingNotices();
  return complete;
}

function renderSettingNotices() {
  if (displayedCatalog === undefined) return;
  for (const notice of document.querySelectorAll("[data-setting-key]")) {
    const key = notice.dataset.settingKey;
    const status = importedList.contains(notice)
      ? EventLibrary.importedSettingStatus(key, displayedCatalog)
      : EventLibrary.builtinSettingStatus(key);
    notice.textContent = EventLibrary.settingNotices[status];
    notice.hidden = status === "clear";
    const removeSettings = notice.closest("article").querySelector("[data-remove-settings]");
    if (removeSettings) removeSettings.hidden = status !== "clear";
  }
}

function showMessage(message, isError) {
  importMessage.textContent = message;
  importMessage.className = `mt-3 rounded-lg p-3 text-xs leading-relaxed ${isError ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`;
}

async function initializeEventList() {
  renderImportedEvents();
  try {
    const catalog = await EventLibrary.loadCatalog();
    displayedCatalog = catalog;
    builtinList.replaceChildren();
    catalog.forEach((event) => builtinList.appendChild(makeEventCard(event)));
    updateOfflineStorageStatus(catalog);
  } catch (error) {
    displayedCatalog = null;
    document.getElementById("offline-storage-summary").textContent = "収録イベントの保存状態を確認できませんでした。";
    builtinList.textContent = error.message || "イベント一覧を読み込めませんでした。";
  }
  renderSettingNotices();
}

async function updateOfflineStorageStatus(catalog) {
  const summary = document.getElementById("offline-storage-summary");
  const checkedAt = document.getElementById("offline-storage-checked-at");
  const status = await offlineStatus();
  const savedKeys = new Set(status?.cachedEventKeys || []);
  const savedCount = catalog.filter((event) => savedKeys.has(event.key)).length;

  document.querySelectorAll("[data-event-key]").forEach((label) => {
    if (status?.shellReady && savedKeys.has(label.dataset.eventKey)) {
      label.textContent = "オフライン利用可能";
      label.className = "mt-1 text-[10px] font-bold text-emerald-700";
    } else {
      label.textContent = "オフライン未確認";
      label.className = "mt-1 text-[10px] font-bold text-amber-700";
    }
  });

  if (!status) {
    summary.textContent = "Service Workerの状態を取得できませんでした。HTTPSで開いているか確認してください。";
    return;
  }

  summary.textContent = status.allFilesReady
    ? `収録イベント ${savedCount}/${catalog.length} 件のデータをオフライン保存済みです。`
    : `収録イベント ${savedCount}/${catalog.length} 件のデータを確認しました。未保存のデータがあります。`;
  const time = checkedTime(status);
  if (time) checkedAt.textContent = `最終確認: ${time}`;
}

async function checkImportKey(key) {
  let catalog;
  try {
    catalog = await EventLibrary.loadCatalog();
  } catch {
    showMessage("収録済みイベントとの重複を確認できなかったため、取込を中止しました。時間をおいて、もう一度ファイルを選択してください。", true);
    return false;
  }
  if (!catalog.some(item => item.key === key)) return true;
  showMessage("このkeyは収録済みイベントと重複しています。event.keyを別の値に変更してください。", true);
  return false;
}

document.getElementById("import-json-button").addEventListener("click", () => {
  document.getElementById("json-file-input").click();
});

document.getElementById("json-file-input").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  try {
    const data = JSON.parse(await file.text());
    const errors = EventLibrary.validate(data);
    if (errors.length) {
      const details = errors.slice(0, 12).join("\n・");
      const more = errors.length > 12 ? `\nほか${errors.length - 12}件の問題があります。` : "";
      showMessage(`JSONを取り込めません。\n・${details}${more}`, true);
      return;
    }

    const { key } = data.event;
    if (!await checkImportKey(key)) return;

    let raw;
    try {
      raw = EventLibrary.getImportedEventRaw(key);
    } catch {
      showMessage("既存の取込データの有無を確認できませんでした。保存を中止しました。", true);
      return;
    }
    if (raw !== null) {
      if (!await confirmImportedChange(`「${key}」はすでにあります。新しいデータで置き換えますか？`)) return;
      if (!await checkImportKey(key)) return;
      if (!checkImportedEventUnchanged(key, raw)) return;
    }

    EventLibrary.saveImportedEvent(data);
    renderImportedEvents();
    showMessage(`「${data.event.name}」を追加しました。タイテを開くから表示できます。`, false);
  } catch (error) {
    showMessage(error instanceof SyntaxError ? "JSONとして読み取れません。ファイルの書式を確認してください。" : "保存できませんでした。端末の空き容量を確認してください。", true);
  }
});

initializeEventList();
