import { pxPerMinute, headerHeight, $, escapeHtml, formatTime, timeToMinutes, getStageIcon } from "./ui.js";
import { state, getStageAdjustment } from "./model.js";
import { toggleActSelect } from "./selection.js";
import { openActAdjustment, openStageAdjustment } from "./adjustments.js";
import { renderManualEntryCard, openManualEntryForm } from "./personal.js";
import { showArtistDetailModal } from "./artists.js";

function getActCardTitle(act, name) {
  const artistNote = state.artists.get(act.groupId)?.note;
  const detail = String(act.detail || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .trim();
  const title = artistNote ? `${name}（${artistNote}）` : name;
  return detail ? `${title}\n${detail}` : title;
}

export function createTimeAxis(containerId, hasHeader) {
  const axis = $(containerId);
  axis.innerHTML = "";
  const spacer = document.createElement("div");
  spacer.className = "border-b border-slate-200 select-none sticky top-0";
  spacer.style.height = hasHeader ? `${headerHeight}px` : "0px";
  axis.appendChild(spacer);

  const axisMinutes = Math.min(state.endHour * 60, 1439) - state.startHour * 60;
  for (let m = 0; m <= axisMinutes; m += 30) {
    const tick = document.createElement("div");
    tick.className =
      "absolute right-1 text-slate-400 font-outfit text-[9.5px] font-black select-none pointer-events-none";
    tick.style.top = `${m * pxPerMinute + (hasHeader ? headerHeight : 0)}px`;
    tick.innerText = `${String(state.startHour + Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    axis.appendChild(tick);
  }
}

let cardPress = null;

export function cancelCardPress() {
  if (!cardPress) return;
  clearTimeout(cardPress.timer);
  cardPress.controller.abort();
  cardPress = null;
}

function setupCardEvents(card, actId, groupId, isMyGrid) {
  card.onpointerdown = (start) => {
    if (!start.isPrimary || start.button !== 0) return;
    cancelCardPress();
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let x = start.clientX;
    let y = start.clientY;
    function finish(longPress) {
      cancelCardPress();
      // タッチでは枠外で離しても暗黙のキャプチャで元のカードに届く。
      if (!card.contains(document.elementFromPoint(x, y))) return;
      if (state.isScheduleAdjustMode && !isMyGrid) openActAdjustment(actId, start);
      else if (longPress) showArtistDetailModal(groupId);
      else toggleActSelect(actId);
    }
    function track(event) {
      if (event.pointerId !== start.pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (event.type === "pointercancel" || Math.hypot(x - start.clientX, y - start.clientY) > 10) {
        cancelCardPress();
      } else if (event.type === "pointerup") {
        finish(false);
      }
    }
    // 枠外の移動・解放も押下中だけ追跡する。
    cardPress = { controller, timer: setTimeout(() => finish(true), 500) };
    window.addEventListener("pointermove", track, options);
    window.addEventListener("pointerup", track, options);
    window.addEventListener("pointercancel", track, options);
    window.addEventListener("scroll", cancelCardPress, options);
    window.addEventListener("blur", cancelCardPress, { signal: controller.signal });
  };
}

function appendTimelineGridLines(container, totalMinutes, topOffset) {
  for (let minute = 30; minute < totalMinutes; minute += 30) {
    const line = document.createElement("div");
    line.className =
      "absolute left-0 right-0 border-t border-slate-100 pointer-events-none";
    line.style.top = `${minute * pxPerMinute + topOffset}px`;
    container.appendChild(line);
  }
}

const actCardInset = 2;
// 短い枠でも名前2行と時刻・状態を上下の余白・枠線込みで収める。
const minGridActHeight = 36;
const minStageWidth = 125;
// 時刻、変更・中止、★★と枠の左右の余白を含めた1レーンの最低幅。
const minActLaneWidth = 112;

function scheduleCardHeight(act) {
  return (act.endMin - act.startMin) * pxPerMinute - 2 * actCardInset;
}

function createScheduleCardShell(act, stage, level, isMyGrid, height = scheduleCardHeight(act)) {
  const card = document.createElement("div");
  const baseClass =
    "absolute left-1 right-1 p-1 rounded border flex flex-col justify-between transition-all duration-200 cursor-pointer select-none overflow-hidden hover:brightness-95 z-10";
  const stateClass = isMyGrid
    ? `${stage.bg} ${stage.border} ${level === 2 ? "ring-2 ring-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.6)]" : "ring-1 ring-amber-400 shadow-[0_0_3px_rgba(245,158,11,0.3)]"}`
    : level === 2
      ? "bg-amber-100 border-amber-500 ring-2 ring-amber-500/80 shadow-md"
      : level === 1
        ? "bg-amber-50 border-amber-400 ring-1 ring-amber-400/50 shadow-sm"
        : `bg-white ${stage.border} hover:shadow-xs`;

  card.className = `${baseClass} ${stateClass}`;
  card.style.top = `${act.startMin * pxPerMinute + (isMyGrid ? 0 : headerHeight) + actCardInset}px`;
  card.style.height = `${height}px`;
  const artist = state.artists.get(act.groupId);
  card.title = getActCardTitle(act, artist.name);
  if (act.isCancelled) {
    card.classList.add("opacity-60", "grayscale");
    card.title += "\n中止";
  } else if (act.isTimeAdjusted) {
    card.title += `\n変更後: ${formatTime(act.sh, act.sm)}-${formatTime(act.eh, act.em)}`;
  }
  setupCardEvents(card, act.id, act.groupId, isMyGrid);

  return card;
}

function packActsAlgorithm(cards) {
  const pack = (list) => {
    const columns = [];
    list.forEach((card) => {
      const column = columns.find(col => !col.some(placed =>
        card.act.startMin < placed.occupiedEnd && placed.act.startMin < card.occupiedEnd,
      ));
      if (column) column.push(card);
      else columns.push([card]);
    });
    return columns;
  };
  const sorted = [...cards].sort((a, b) => a.act.startMin - b.act.startMin);
  const colsA = pack(sorted);

  const highPriority = sorted.filter(
    ({ act }) => state.selectedActMap.get(act.id) === 2,
  );
  const lowPriority = sorted.filter(
    ({ act }) => state.selectedActMap.get(act.id) === 1,
  );
  const colsB = pack([...highPriority, ...lowPriority]);

  return colsB.length <= colsA.length ? colsB : colsA;
}

// 重なる予定だけを横に並べる。次の予定が離れていれば再び列幅いっぱいに表示する。
function positionSlots(items, startOf, endOf) {
  const lanes = [];
  let cluster;
  let clusterEnd = -Infinity;
  return items.sort((a, b) => startOf(a) - startOf(b)).map(item => {
    const start = startOf(item);
    const end = endOf(item);
    if (start >= clusterEnd) {
      lanes.length = 0;
      cluster = { count: 0 };
    }
    const free = lanes.findIndex(until => until <= start);
    const lane = free < 0 ? lanes.length : free;
    lanes[lane] = end;
    clusterEnd = Math.max(clusterEnd, end);
    cluster.count = lanes.length;
    return { item, lane, cluster };
  });
}

export function renderGrid() {
  cancelCardPress();
  const container = $("stage-columns");
  container.innerHTML = "";
  const activeStages = state.stages.filter((s) => state.visibleStageIds.has(s.id));
  const totalMinutes = (state.endHour - state.startHour) * 60;
  let gridHeight = totalMinutes * pxPerMinute + headerHeight;

  activeStages.forEach((stage) => {
    const col = document.createElement("div");
    col.className = `flex-1 relative border-r border-slate-200/80 min-w-[125px] ${stage.bg}/10`;

    const icon = getStageIcon(stage.category);
    const header = document.createElement("div");
    const isManualStage = stage.category === "manual";
    const stageAdjustment = isManualStage
      ? null
      : getStageAdjustment(state.currentDay, stage.id);
    const stageIsCancelled = Boolean(stageAdjustment?.cancelled);
    header.className = `h-[22px] sticky top-0 stage-header-sticky ${stageIsCancelled ? "bg-slate-500" : stage.accent} text-white flex items-center ${isManualStage || state.isScheduleAdjustMode ? "justify-between" : "justify-center"} font-black px-1 shadow-sm select-none border-b border-black/10`;
    if (isManualStage) {
      header.innerHTML = `<div class="text-[9px] font-black tracking-tight leading-none">✍ 手入力</div>`;
      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.className = "rounded bg-white/20 px-1 py-0.5 text-[8px] leading-none hover:bg-white/30";
      addButton.textContent = "+追加";
      addButton.onclick = (event) => {
        event.stopPropagation();
        openManualEntryForm();
      };
      header.appendChild(addButton);
    } else {
      header.innerHTML = `<div class="min-w-0 truncate text-[9px] font-black tracking-tight leading-none">${stageIsCancelled ? "中止 " : icon} ${escapeHtml(stage.name.replace(" STAGE", ""))}</div>`;
      if (state.isScheduleAdjustMode) {
        header.onclick = () => openStageAdjustment(stage.id);
        const adjustButton = document.createElement("button");
        adjustButton.type = "button";
        adjustButton.className = "ml-1 shrink-0 rounded bg-white/20 px-1 py-0.5 text-[8px] leading-none hover:bg-white/30";
        adjustButton.textContent = "調整";
        adjustButton.onclick = (event) => {
          event.stopPropagation();
          openStageAdjustment(stage.id);
        };
        header.appendChild(adjustButton);
      }
    }
    col.appendChild(header);

    appendTimelineGridLines(col, totalMinutes, headerHeight);

    if (isManualStage) {
      const inset = 2;
      // 時刻の範囲と予定名を横並びで読める幅を各レーンに確保する。
      const minLaneWidth = 104;
      const axisStart = state.startHour * 60;
      const positions = positionSlots(
        state.manualEntries.filter(entry => entry.dayKey === state.currentDay).map(entry => {
          const startMin = timeToMinutes(entry.start) - axisStart;
          const endMin = timeToMinutes(entry.end) - axisStart;
          const height = Math.max((endMin - startMin) * pxPerMinute - 2 * inset, 18);
          return { entry, startMin, endMin, height };
        }),
        ({ startMin }) => startMin,
        ({ startMin, endMin, height }) => Math.max(endMin, startMin + height / pxPerMinute),
      );
      let maxLaneCount = 1;
      positions.forEach(({ item: { entry, startMin, height }, lane, cluster }) => {
        const top = startMin * pxPerMinute + headerHeight + inset;
        renderManualEntryCard(col, entry, { top, height, lane, laneCount: cluster.count });
        gridHeight = Math.max(gridHeight, top + height + inset);
        maxLaneCount = Math.max(maxLaneCount, cluster.count);
      });
      if (maxLaneCount > 1) col.style.minWidth = `${maxLaneCount * minLaneWidth + 1}px`;
      container.appendChild(col);
      return;
    }

    const positions = positionSlots(
      state.currentSchedules.filter(act => act.stageId === stage.id).map(act => ({
        act,
        height: Math.max(scheduleCardHeight(act), minGridActHeight),
      })),
      ({ act }) => act.startMin,
      // 実時間の重なりに加えて、最小高で隣にかかる場合も別レーンに並べる。
      ({ act, height }) => Math.max(act.endMin, act.startMin + height / pxPerMinute),
    );
    let maxLaneCount = 1;
    positions.forEach(({ item: { act, height }, lane, cluster }) => {
      const duration = act.endMin - act.startMin;
      const level = state.selectedActMap.get(act.id) || 0;
      const name = escapeHtml(state.artists.get(act.groupId).name);

      const card = createScheduleCardShell(act, stage, level, false, height);
      gridHeight = Math.max(gridHeight, act.startMin * pxPerMinute + headerHeight + height + 2 * actCardInset);
      if (cluster.count > 1) {
        maxLaneCount = Math.max(maxLaneCount, cluster.count);
        card.style.left = `calc(${100 * lane / cluster.count}% + 1px)`;
        card.style.right = `calc(${100 * (cluster.count - lane - 1) / cluster.count}% + 1px)`;
      }

      const textColor =
        level > 0 ? "text-amber-950 font-bold" : "text-slate-800";
      const timeColor = level > 0 ? "text-amber-700" : "text-slate-400";
      const starsHtml =
        level === 2
          ? `<i class="fa-solid fa-star text-amber-500 text-[9px] mt-0.5"></i><i class="fa-solid fa-star text-amber-500 text-[9px] mt-0.5 ml-px"></i>`
          : level === 1
            ? `<i class="fa-solid fa-star text-amber-500 text-[9px] mt-0.5"></i>`
            : "";
      const starsSmall =
        level === 2
          ? `<i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0"></i><i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0 ml-px"></i>`
          : level === 1
            ? `<i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0"></i>`
            : "";

      const statusStyle = duration < 20 ? "font-sans" : "px-1";
      const statusBadge = act.isCancelled
        ? `<span class="slot-status rounded bg-slate-500 ${statusStyle} text-white">中止</span>`
        : act.isTimeAdjusted
          ? `<span class="slot-status rounded bg-amber-100 ${statusStyle} text-amber-700">変更</span>`
          : "";
      if (duration >= 20) {
        // 20〜22分枠でも時刻行と名前2行を収めるため、上下の余白を詰める。
        if (duration <= 22) card.style.paddingBlock = "1px";
        card.innerHTML = `<div class="flex items-start justify-between"><span class="text-[8px] font-outfit font-bold ${timeColor}">${formatTime(act.sh, act.sm)}-${formatTime(act.eh, act.em)}</span><div class="flex shrink-0">${statusBadge}${starsHtml}</div></div><div class="text-[10px] tracking-tight leading-tight line-clamp-2 break-all mt-0.5 ${act.isCancelled ? "line-through text-slate-500" : textColor}">${name}</div>`;
      } else {
        card.classList.replace("p-1", "short-act-card");
        card.innerHTML = `
          <div class="short-act-name text-[9px] tracking-tight ${act.isCancelled ? "line-through text-slate-500" : textColor} flex items-start gap-0.5 min-w-0">
            ${!act.isCancelled && starsSmall ? `<div class="flex shrink-0">${starsSmall}</div>` : ""}
            <span class="line-clamp-2 break-all">${name}</span>
          </div>
          <div class="flex items-center justify-between text-[7.5px] leading-none font-outfit font-bold shrink-0 ${timeColor}">
            <span>${formatTime(act.sh, act.sm)}</span><span>${formatTime(act.eh, act.em)}</span>${statusBadge}
          </div>`;
      }
      col.appendChild(card);
    });
    if (maxLaneCount > 1) {
      // 列の右枠線の内側に各レーンの幅を確保する。
      col.style.minWidth = `${maxLaneCount * minActLaneWidth + 1}px`;
    }
    container.appendChild(col);
  });

  $("timeline-grid").style.height = `${gridHeight}px`;
  sizeTimelineGrid("timeline-grid", "stage-columns", "current-time-line", "timeline-scroll-container");
}

function sizeTimelineGrid(gridId, columnsId, nowLineId, scrollId) {
  const grid = $(gridId);
  const columns = $(columnsId);
  const nowLine = $(nowLineId);
  const scroll = $(scrollId);
  const minWidth = Array.from(columns.children).reduce(
    (sum, col) => sum + (Number.parseFloat(col.style.minWidth) || minStageWidth),
    0,
  );
  const stageWidth = Math.max(scroll.clientWidth - 40, minWidth);
  const totalWidth = stageWidth + 40;

  grid.style.width = `${totalWidth}px`;
  grid.style.minWidth = `${totalWidth}px`;
  grid.style.flex = "none";
  columns.style.width = `${stageWidth}px`;
  columns.style.minWidth = `${stageWidth}px`;
  columns.style.flex = "none";
  nowLine.style.left = "0";
  nowLine.style.right = "auto";
  nowLine.style.width = `${totalWidth}px`;
}

window.addEventListener("resize", () => {
  sizeTimelineGrid("timeline-grid", "stage-columns", "current-time-line", "timeline-scroll-container");
  sizeTimelineGrid("my-timeline-grid", "my-stage-columns", "my-current-time-line", "my-grid-scroll-container");
});

function renderMyGrid(myActs) {
  const container = $("my-stage-columns");
  container.innerHTML = "";
  createTimeAxis("my-time-axis", false);
  const packedData = packActsAlgorithm(myActs.map(act => {
    const height = Math.max(scheduleCardHeight(act), minGridActHeight);
    // 全カードの上端に共通の余白が入るため、同じ起点から実時間と表示高を比較する。
    const occupiedEnd = Math.max(act.endMin, act.startMin + height / pxPerMinute);
    return { act, height, occupiedEnd };
  }));
  const totalMinutes = (state.endHour - state.startHour) * 60;
  let gridHeight = totalMinutes * pxPerMinute;

  packedData.forEach((columnActs) => {
    const col = document.createElement("div");
    col.className =
      "flex-1 relative border-r border-slate-200/80 min-w-[125px] bg-slate-50/10";
    col.style.width = `${100 / packedData.length}%`;

    appendTimelineGridLines(col, totalMinutes, 0);

    columnActs.forEach(({ act, height }) => {
      const duration = act.endMin - act.startMin;
      const stage = state.stages[act.stageId];
      const level = state.selectedActMap.get(act.id);
      const status = act.isCancelled ? "【中止】" : act.isTimeAdjusted ? "【変更】" : "";
      const name = escapeHtml(state.artists.get(act.groupId).name);
      const stageName = escapeHtml(stage.name.replace(" STAGE", ""));

      const card = createScheduleCardShell(act, stage, level, true, height);
      gridHeight = Math.max(gridHeight, act.startMin * pxPerMinute + height + 2 * actCardInset);

      const icon = getStageIcon(stage.category);
      const starsHtml =
        level === 2
          ? `<i class="fa-solid fa-star text-amber-500 text-[9px]"></i><i class="fa-solid fa-star text-amber-500 text-[9px] ml-px"></i>`
          : `<i class="fa-solid fa-star text-amber-500 text-[9px]"></i>`;
      const starsSmall =
        level === 2
          ? `<i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0"></i><i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0 ml-px"></i>`
          : `<i class="fa-solid fa-star text-amber-500 text-[8px] shrink-0"></i>`;

      if (duration >= 20) {
        // 20〜22分枠でも時刻行と名前2行が収まるように上下の余白を詰める。
        if (duration <= 22) card.style.paddingBlock = "1px";
        card.innerHTML = `
          <div class="flex items-start justify-between gap-0.5 shrink-0">
            <span class="shrink-0 truncate text-[7.5px] font-outfit font-black ${stage.text} opacity-80">${formatTime(act.sh, act.sm)}-${formatTime(act.eh, act.em)}</span>
            <span class="min-w-0 truncate text-[7px] font-black px-1 rounded bg-white/70 border border-slate-200/20 ${stage.text} uppercase scale-85 origin-right">${icon}${stageName}</span>
          </div>
          <div class="text-[9.5px] tracking-tight leading-tight line-clamp-2 mt-0.5 ${stage.text} font-black"><span class="inline-flex mr-0.5">${starsHtml}</span>${status}${name}</div>`;
      } else {
        card.classList.replace("p-1", "short-act-card");
        card.innerHTML = `
          <div class="flex items-center gap-0.5 shrink-0 ${stage.text}">
            <span class="flex shrink-0 text-[7.5px] leading-tight font-outfit font-bold opacity-80"><span>${formatTime(act.sh, act.sm)}</span>-<span>${formatTime(act.eh, act.em)}</span></span>
            <span class="min-w-0 flex-1 truncate text-[7px] leading-none font-bold px-1 rounded bg-white/70 border border-slate-200/20 uppercase">${icon}${stageName}</span>
            <span class="flex shrink-0">${starsSmall}</span>
          </div>
          <div class="short-act-name flex items-start text-[8px] tracking-tight font-black ${stage.text}">
            ${status ? `<span class="shrink-0">${status}</span>` : ""}
            <span class="line-clamp-2 break-all">${name}</span>
          </div>`;
      }
      col.appendChild(card);
    });
    container.appendChild(col);
  });
  $("my-timeline-grid").style.height = `${gridHeight}px`;

  const nowLine = $("my-current-time-line");
  if (nowLine) {
    nowLine.style.top = `${(state.simulationMinutes - state.startHour * 60) * pxPerMinute}px`;
    nowLine.firstElementChild.style.left = "0px";
    sizeTimelineGrid(
      "my-timeline-grid",
      "my-stage-columns",
      "my-current-time-line",
      "my-grid-scroll-container",
    );
  }
}

export function renderMySchedule() {
  cancelCardPress();
  const container = $("my-schedule-list"),
    emptyState = $("my-empty-state");
  container.innerHTML = "";

  const myActs = state.currentSchedules
    .filter(a => state.selectedActMap.has(a.id))
    .sort((a, b) => a.startMin - b.startMin);
  const grid = state.myScheduleStyle === "grid";
  emptyState.classList.toggle("hidden", myActs.length > 0);
  $("my-schedule-grid-container").classList.toggle("hidden", !grid || !myActs.length);
  container.classList.toggle("hidden", grid);
  if (!myActs.length) return;
  if (grid) return renderMyGrid(myActs);

  myActs.forEach((act, i) => {
    const stage = state.stages[act.stageId];
    const level = state.selectedActMap.get(act.id);
    const artist = state.artists.get(act.groupId);
    const name = escapeHtml(artist.name);
    const noteHTML = artist.note
      ? `<div class="mt-0.5 line-clamp-2 text-[9px] leading-tight text-slate-500">${escapeHtml(artist.note)}</div>`
      : "";
    const isConflict = !act.isCancelled && myActs.some((other, index) =>
      index < i && !other.isCancelled && other.endMin > act.startMin);
    const icon = getStageIcon(stage.category);
    const starsHtml =
      level === 2
        ? `<div class="flex gap-0.5"><i class="fa-solid fa-star"></i><i class="fa-solid fa-star"></i></div>`
        : `<i class="fa-solid fa-star"></i>`;
    const btnClass =
      level === 2
        ? "bg-amber-100 text-amber-500 border border-amber-300"
        : "bg-slate-50 text-amber-400 border border-slate-200 hover:bg-slate-100";

    const div = document.createElement("div");
    div.className =
      "bg-white rounded-xl p-3 border border-slate-100 shadow-xs flex items-center justify-between gap-3 transition-all hover:shadow-sm";
    div.innerHTML = `
    <div class="flex items-center gap-3 flex-1 min-w-0">
      <div class="text-center shrink-0">
        <div class="font-outfit font-black text-xs text-slate-900">${formatTime(act.sh, act.sm)}</div>
        <div class="text-[9px] text-slate-400">〜 ${formatTime(act.eh, act.em)}</div>
      </div>
      <div class="h-6 w-1 rounded-full ${stage.accent}"></div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-[8px] font-black px-1.5 py-0.5 rounded ${stage.accent} text-white uppercase">${icon} ${escapeHtml(stage.name.replace(" STAGE", ""))}</span>
          ${act.isCancelled ? '<span class="text-[8px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.5 rounded">中止</span>' : act.isTimeAdjusted ? '<span class="text-[8px] bg-amber-50 text-amber-700 font-bold px-1.5 py-0.5 rounded">変更</span>' : ""}
          ${isConflict ? '<span class="text-[8px] bg-rose-50 text-rose-600 font-bold px-1.5 py-0.5 rounded border border-rose-100"><i class="fa-solid fa-triangle-exclamation mr-0.5"></i>重複</span>' : ""}
        </div>
        <h4 class="font-bold text-xs text-slate-900 mt-0.5 truncate ${act.isCancelled ? "line-through opacity-60" : ""}">${name}</h4>
        ${noteHTML}
      </div>
    </div>
    <button data-act-id="${act.id}" class="h-8 min-w-[32px] px-2.5 rounded-full flex items-center justify-center transition-colors text-[10px] ${btnClass}">${starsHtml}</button>
  `;
    div.querySelector("[data-act-id]").onclick = () => toggleActSelect(act.id);
    container.appendChild(div);
  });
}
