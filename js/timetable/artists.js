import { $, escapeHtml, formatTime, minutesToTime, getStageIcon, showModal, hideModal, isModalOpen } from "./ui.js";
import { state, cancelPendingSettingChange } from "./model.js";
import { toggleActSelect } from "./selection.js";

let closeTimer;

export function showArtistDetailModal(groupId) {
  if (isModalOpen()) return;
  cancelPendingSettingChange();
  const artist = state.artists.get(groupId);
  const name = artist.name;
  $("modal-artist-name").innerText = artist.note
    ? `${name}（${artist.note}）`
    : name;
  renderModalScheduleList(groupId);
  const modal = $("artist-detail-modal");
  showModal(modal, modal.querySelector("button"));
  setTimeout(() => {
    modal.firstElementChild.classList.remove("scale-95");
    modal.firstElementChild.classList.add("scale-100");
  }, 10);
}

export function closeArtistDetailModal() {
  cancelPendingSettingChange();
  const modal = $("artist-detail-modal");
  modal.firstElementChild.classList.remove("scale-100");
  modal.firstElementChild.classList.add("scale-95");
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    hideModal(modal, $(`tab-${state.activeTab}`));
  }, 150);
}

function duplicateLabels(keys) {
  const seen = new Set();
  const duplicates = new Set();
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return duplicates;
}

function getScheduleLabels(acts, isDetail) {
  const visibleName = name => name.replace(/[ \t\r\n\f]+/g, " ").replace(/^ | $/g, "");
  const labels = acts.map(act => {
    const stage = state.stages[act.stageId];
    const { date } = state.eventDays.find(day => day.key === act.dayKey);
    const start = formatTime(act.sh, act.sm);
    const end = formatTime(act.eh, act.em);
    const shortName = stage.name.replace(" STAGE", "");
    // 詳細の短縮名は CSS で大文字になる。★や変更・中止の状態は枠の識別に使わない。
    const shortKey = JSON.stringify([isDetail ? date.day : null, stage.category,
      visibleName(isDetail ? shortName.toUpperCase() : shortName), start, end]);
    return { act, stage, date, start, end, shortName, shortKey };
  });
  const duplicateShortNames = duplicateLabels(labels.map(label => label.shortKey));
  const expandedKeys = new Map();
  for (const { act, stage, date, start, end, shortKey } of labels) {
    if (duplicateShortNames.has(shortKey)) {
      expandedKeys.set(act.id, JSON.stringify([date.day, date.weekday, stage.category, visibleName(stage.name), start, end]));
    }
  }
  const duplicateFullNames = duplicateLabels(expandedKeys.values());
  return labels.map(({ act, stage, date, start, end, shortName }) => {
    const expanded = expandedKeys.has(act.id);
    const identifier = duplicateFullNames.has(expandedKeys.get(act.id))
      ? `${act.dayKey}:${stage.key} · 当初 ${minutesToTime(act.originalStartMinute)}`
      : "";
    const dayLabel = expanded ? `${date.day}日(${date.weekday})` : `${date.day}日`;
    return { act, stage, start, end, expanded, identifier, dayLabel, stageName: expanded ? stage.name : shortName };
  });
}

function renderModalScheduleList(groupId) {
  const listContainer = $("modal-schedule-list");
  listContainer.innerHTML = "";

  const allActs = Object.values(state.schedulesByDay).flat()
    .filter((a) => a.groupId === groupId)
    .sort((a, b) => {
      const dayOrderA = state.eventDays.findIndex(
        (day) => day.key === a.dayKey,
      );
      const dayOrderB = state.eventDays.findIndex(
        (day) => day.key === b.dayKey,
      );
      return dayOrderA - dayOrderB || a.startMin - b.startMin;
    });

  getScheduleLabels(allActs, true).forEach(({ act, stage, start, end, expanded, identifier, dayLabel, stageName }) => {
    const level = state.selectedActMap.get(act.id) || 0;
    const isOtherDay = act.dayKey !== state.currentDay;
    const item = document.createElement("div");
    item.className = `p-3 rounded-xl border flex items-center justify-between gap-3 transition-all cursor-pointer ${level > 0 ? "bg-amber-50 border-amber-300" : "bg-slate-50 border-slate-100 hover:bg-slate-100/80"} ${isOtherDay ? "opacity-60 grayscale" : ""}`;
    item.onclick = () => toggleActSelect(act.id, () => renderModalScheduleList(groupId));

    const icon = getStageIcon(stage.category);
    const stars =
      level === 2
        ? `<i class="fa-solid fa-star text-xs"></i><i class="fa-solid fa-star text-xs ml-px"></i>`
        : level === 1
          ? `<i class="fa-solid fa-star text-xs"></i>`
          : `<span class="w-2 h-2 rounded-full border border-current bg-transparent shrink-0"></span>`;
    const btnClass =
      level === 2
        ? "bg-amber-400 text-white border-amber-500 shadow-sm px-2.5"
        : level === 1
          ? "bg-amber-200 text-amber-600 border-amber-300 w-8"
          : "bg-white text-slate-300 border-slate-200 w-8";
    const dayStr = `[${dayLabel}] ${act.isCancelled ? "中止" : act.isTimeAdjusted ? "変更" : ""}`;
    const sourceLabel = identifier
      ? `<div class="mt-0.5 text-[8px] font-bold text-slate-500" style="overflow-wrap: anywhere">${escapeHtml(identifier)}</div>`
      : "";

    item.innerHTML = `
    <div class="flex items-center gap-3 min-w-0 flex-1 pointer-events-none">
      <div class="text-center shrink-0">
        <div class="font-outfit font-black text-xs text-slate-800">${start}</div>
        <div class="text-[9px] text-slate-400">〜 ${end}</div>
      </div>
      <div class="h-6 w-px bg-slate-200"></div>
      <div class="min-w-0 flex-1">
        <div class="text-[8px] font-bold text-slate-400">${dayStr}</div>
        <span class="text-[8px] font-black px-1.5 py-0.5 rounded ${stage.accent} text-white${expanded ? "" : " uppercase"}" style="overflow-wrap: anywhere">${icon} ${escapeHtml(stageName)}</span>
        ${sourceLabel}
      </div>
    </div>
    <div class="h-8 min-w-[32px] rounded-full border flex items-center justify-center transition-all shrink-0 pointer-events-none ${btnClass}">
      <div class="flex items-center justify-center">${stars}</div>
    </div>
  `;
    listContainer.appendChild(item);
  });
}

function getArtistDirectoryGroup(artist) {
  const initial = Array.from(
    (artist.yomi || artist.name).normalize("NFKC").trim(),
  ).find((char) => /[ぁ-ゖァ-ヺA-Za-z0-9]/.test(char));
  if (!initial) return "その他";

  const code = initial.codePointAt(0);
  const kana = code >= 0x30a1 && code <= 0x30f6
    ? String.fromCodePoint(code - 0x60)
    : initial;
  const kanaRows = {
    あ行: "あいうえおぁぃぅぇぉゔ",
    か行: "かきくけこがぎぐげご",
    さ行: "さしすせそざじずぜぞ",
    た行: "たちつてとだぢづでどっ",
    な行: "なにぬねの",
    は行: "はひふへほばびぶべぼぱぴぷぺぽ",
    ま行: "まみむめも",
    や行: "やゆよゃゅょ",
    ら行: "らりるれろ",
    わ行: "わゐゑをん",
  };

  for (const [row, chars] of Object.entries(kanaRows)) {
    if (chars.includes(kana)) return row;
  }
  return /^[a-z]$/i.test(kana) ? kana.toUpperCase() : "その他";
}

export function renderArtistDirectory() {
  const container = $("artist-directory");
  container.innerHTML = "";
  const query = $("artist-search").value.trim().toLowerCase();
  $("search-clear-btn").classList.toggle("hidden", !query);

  const actsByArtist = new Map();
  for (const act of state.currentSchedules) {
    if (!actsByArtist.has(act.groupId)) actsByArtist.set(act.groupId, []);
    actsByArtist.get(act.groupId).push(act);
  }
  const filteredMasters = [...state.artists.values()].filter(m => actsByArtist.has(m.key)).filter(
    (m) =>
      !query ||
      m.name.toLowerCase().includes(query) ||
      m.yomi.toLowerCase().includes(query) ||
      m.note.toLowerCase().includes(query),
  );
  if (!filteredMasters.length) {
    container.innerHTML = `<div class="py-16 text-center text-slate-400"><i class="fa-solid fa-magnifying-glass text-4xl mb-2 text-slate-200"></i><p class="text-xs font-bold">一致する出演者がいません</p></div>`;
    return;
  }

  const groups = {
    あ行: [],
    か行: [],
    さ行: [],
    た行: [],
    な行: [],
    は行: [],
    ま行: [],
    や行: [],
    ら行: [],
    わ行: [],
  };
  for (let i = 65; i <= 90; i++) groups[String.fromCharCode(i)] = [];
  groups["その他"] = [];

  filteredMasters.forEach((m) => {
    const key = getArtistDirectoryGroup(m);
    if (groups[key]) groups[key].push(m);
    else groups["その他"].push(m);
  });

  Object.keys(groups).forEach((key) => {
    if (!groups[key].length) return;
    groups[key].sort((a, b) =>
      (a.yomi || a.name).localeCompare(b.yomi || b.name, "ja"),
    );

    const section = document.createElement("div");
    section.className = "space-y-1.5";
    section.innerHTML = `<div class="sticky top-0 z-10 bg-white py-1 text-[11px] font-black text-purple-600 border-b border-purple-100 flex items-center justify-between select-none"><span>${key}</span><span class="text-[9px] text-slate-400 font-normal">計 ${groups[key].length} 組</span></div>`;
    const wrapper = document.createElement("div");
    wrapper.className = "divide-y divide-slate-100";

    groups[key].forEach((m) => {
      const groupId = m.key,
        name = m.name,
        yomi = m.yomi;
      const acts = actsByArtist.get(groupId)
        .sort((a, b) => a.startMin - b.startMin);
      if (!acts.length) return;

      const levels = acts.map((a) => state.selectedActMap.get(a.id) || 0);
      const isAnyLevel2 = levels.some((x) => x === 2);
      const isAnySelected = levels.some((x) => x > 0);

      const summaryHTML = getScheduleLabels(acts, false)
        .map(({ act, stage, start, end, expanded, identifier, dayLabel, stageName }) => {
          const level = state.selectedActMap.get(act.id) || 0;
          const borderClass =
            level === 2
              ? "border-amber-500 shadow-[0_0_4px_rgba(245,158,11,0.6)] ring-1 ring-amber-500/60 font-extrabold"
              : level === 1
                ? "border-amber-400 shadow-[0_0_2px_rgba(245,158,11,0.3)] ring-1 ring-amber-400/30 font-bold"
                : "border-slate-200/50 font-bold";
          const indicator =
            level === 2
              ? `<div class="flex shrink-0"><i class="fa-solid fa-star text-amber-500 text-[8px] animate-pulse"></i><i class="fa-solid fa-star text-amber-500 text-[8px] animate-pulse ml-px"></i></div>`
              : level === 1
                ? `<i class="fa-solid fa-star text-amber-500 text-[8.5px] shrink-0"></i>`
                : `<span class="w-1.5 h-1.5 rounded-full border border-current bg-transparent shrink-0"></span>`;
          const icon = getStageIcon(stage.category);
          const scheduleStatus = act.isCancelled
            ? `<span class="rounded bg-slate-500 px-1 text-white shrink-0">中止</span>`
            : act.isTimeAdjusted
              ? `<span class="rounded bg-amber-100 px-1 text-amber-700 shrink-0">変更</span>`
              : "";
          const sourceLabel = identifier ? `<span class="block">${escapeHtml(identifier)}</span>` : "";
          const stageLabel = expanded
            ? `<span class="min-w-0 leading-tight" style="overflow-wrap: anywhere"><span class="block">[${dayLabel}] ${icon} ${escapeHtml(stageName)}</span>${sourceLabel}</span>`
            : `<span class="min-w-0 leading-tight" style="overflow-wrap: anywhere">${icon}${escapeHtml(stageName)}</span>`;

          // バッジタップでその出番だけトグル
          return `<span data-act-id="${act.id}" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[8.5px] leading-none ${stage.bg} ${stage.text} border ${borderClass} ${act.isCancelled ? "opacity-60" : ""} mr-1 mt-1 shrink-0 max-w-full cursor-pointer hover:brightness-95 transition-all">${indicator}${stageLabel}<span class="font-outfit shrink-0">${start}〜${end}</span>${scheduleStatus}</span>`;
        })
        .join("");

      const stars = isAnyLevel2
        ? `<i class="fa-solid fa-star text-amber-500 shrink-0 text-[10px]"></i><i class="fa-solid fa-star text-amber-500 shrink-0 text-[10px] ml-px"></i>`
        : isAnySelected
          ? `<i class="fa-solid fa-star text-amber-500 shrink-0 text-[10px]"></i>`
          : "";

      const row = document.createElement("div");
      row.className =
        "py-2 px-1 hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer transition-colors active:bg-slate-100";
      row.onclick = (event) => {
        const badge = event.target.closest("[data-act-id]");
        if (badge) toggleActSelect(badge.dataset.actId);
        else showArtistDetailModal(groupId);
      };
      const noteHTML = m.note
        ? `<div class="mt-0.5 text-[9px] leading-tight text-slate-500" style="overflow-wrap: anywhere">備考: ${escapeHtml(m.note)}</div>`
        : "";
      row.innerHTML = `<div class="min-w-0 flex-1"><div class="text-[8px] text-slate-400 font-bold leading-none" style="overflow-wrap: anywhere">${escapeHtml(yomi)}</div><div class="text-xs font-black text-slate-800 mt-0.5 truncate flex items-center gap-1.5">${stars !== "" ? `<div class="flex shrink-0">${stars}</div>` : ""}<span class="truncate">${escapeHtml(name)}</span></div>${noteHTML}<div class="flex flex-wrap items-center mt-0.5 max-w-full">${summaryHTML}</div></div><div class="flex items-center gap-1.5 text-right shrink-0"><span class="text-[9px] font-bold px-1.5 py-0.5 bg-slate-100 text-slate-500 rounded-full">出番 ${acts.length} 回</span><i class="fa-solid fa-chevron-right text-[9px] text-slate-300"></i></div>`;
      wrapper.appendChild(row);
    });
    if (wrapper.hasChildNodes()) {
      section.appendChild(wrapper);
      container.appendChild(section);
    }
  });
}

export function clearArtistSearch() {
  $("artist-search").value = "";
  renderArtistDirectory();
}
