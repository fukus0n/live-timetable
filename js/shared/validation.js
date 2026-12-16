// ページと従来形式のService Workerの両方から使用する。
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const WEEKDAYS = new Set(["月", "火", "水", "木", "金", "土", "日"]);

function validate(data) {
  const errors = [];
  const event = data?.event;
  if (!event || typeof event !== "object")
    return ["eventオブジェクトがありません。"];
  if (typeof event.key !== "string" || !KEY_PATTERN.test(event.key))
    errors.push("event.keyは半角英小文字・数字・ハイフンで指定してください。");
  if (typeof event.name !== "string" || !event.name.trim())
    errors.push("event.name（イベント名）が必要です。");
  else if (event.name.includes("<"))
    errors.push("event.nameにHTMLタグは指定できません。");
  if (event.shortName !== undefined && typeof event.shortName !== "string")
    errors.push("event.shortNameは文字列で指定してください。");
  if (!Array.isArray(event.days) || event.days.length === 0)
    errors.push("event.daysに1日以上の日付を指定してください。");
  if (!Array.isArray(data.stages) || data.stages.length === 0)
    errors.push("stagesに1つ以上のステージを指定してください。");
  if (!Array.isArray(data.artists))
    errors.push("artistsは配列で指定してください。");
  if (!data.schedule || typeof data.schedule !== "object" || Array.isArray(data.schedule))
    errors.push("scheduleオブジェクトが必要です。");
  if (errors.length) return errors;

  const uniqueKeys = (items, label, pattern = KEY_PATTERN) => {
    const seen = new Set();
    items.forEach((item, index) => {
      if (!item || typeof item.key !== "string" || !pattern.test(item.key))
        errors.push(`${label}[${index}].keyが正しくありません。`);
      else if (seen.has(item.key)) errors.push(`${label}内でkeyが重複しています: ${item.key}`);
      else seen.add(item.key);
    });
    return seen;
  };

  const dayKeys = uniqueKeys(event.days, "event.days");
  const stageKeys = uniqueKeys(data.stages, "stages", /^[a-z0-9][a-z0-9_-]*$/);
  const artistKeys = uniqueKeys(data.artists, "artists");

  event.days.forEach((day, index) => {
    if (!Number.isInteger(day?.date?.day) || day.date.day < 1 || day.date.day > 31)
      errors.push(`event.days[${index}].date.dayは1〜31で指定してください。`);
    if (!WEEKDAYS.has(day?.date?.weekday))
      errors.push(`event.days[${index}].date.weekdayは月〜日で指定してください。`);
  });

  data.stages.forEach((stage, index) => {
    if (typeof stage?.name !== "string" || !stage.name.trim())
      errors.push(`stages[${index}].name（ステージ名）が必要です。`);
    else if (stage.name.includes("<"))
      errors.push(`stages[${index}].nameにHTMLタグは指定できません。`);
    if (!["live", "tokuten", "ennichi"].includes(stage?.category))
      errors.push(`stages[${index}].categoryはlive、tokuten、ennichiのいずれかです。`);
  });

  data.artists.forEach((artist, index) => {
    if (typeof artist?.name !== "string" || !artist.name.trim())
      errors.push(`artists[${index}].name（出演者名）が必要です。`);
    else if (artist.name.includes("<"))
      errors.push(`artists[${index}].nameにHTMLタグは指定できません。`);
    if (artist?.yomi !== undefined && typeof artist.yomi !== "string")
      errors.push(`artists[${index}].yomiは文字列で指定してください。`);
    else if (artist?.yomi?.includes("<"))
      errors.push(`artists[${index}].yomiにHTMLタグは指定できません。`);
    if (artist?.note !== undefined && typeof artist.note !== "string")
      errors.push(`artists[${index}].noteは文字列で指定してください。`);
    else if (artist?.note?.includes("<"))
      errors.push(`artists[${index}].noteにHTMLタグは指定できません。`);
  });

  const validTime = (time) =>
    typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
  const range = event.timeRange;
  if (range != null) {
    if (typeof range !== "object" || Array.isArray(range)) {
      errors.push("event.timeRangeはstartとendを含むオブジェクトで指定してください。");
    } else {
      for (const timeName of ["start", "end"]) {
        if (!validTime(range[timeName]))
          errors.push(`event.timeRange.${timeName}はHH:mm形式で指定してください。`);
      }
      if (validTime(range.start) && validTime(range.end) && range.start >= range.end)
        errors.push("event.timeRange.endはstartより後の時刻にしてください。");
    }
  }

  for (const dayKey of dayKeys) {
    const daySchedule = data.schedule[dayKey];
    if (!daySchedule || typeof daySchedule !== "object" || Array.isArray(daySchedule)) {
      errors.push(`schedule.${dayKey}がありません。`);
      continue;
    }
    for (const [stageKey, acts] of Object.entries(daySchedule)) {
      if (!stageKeys.has(stageKey)) {
        errors.push(`schedule.${dayKey}に未登録のstage keyがあります: ${stageKey}`);
        continue;
      }
      if (!Array.isArray(acts)) {
        errors.push(`schedule.${dayKey}.${stageKey}は配列で指定してください。`);
        continue;
      }
      const starts = new Set();
      acts.forEach((act, index) => {
        const hasArtist = artistKeys.has(act?.artistKey);
        const hasValidStart = validTime(act?.start);
        if (hasArtist && hasValidStart) {
          const key = `${act.artistKey}:${act.start}`;
          if (starts.has(key))
            errors.push(`schedule.${dayKey}.${stageKey}[${index}]は同じ出演者の開始時刻が重複しています。`);
          starts.add(key);
        }
        if (!hasArtist)
          errors.push(`schedule.${dayKey}.${stageKey}[${index}]のartistKeyがartistsにありません。`);
        if (!hasValidStart || !validTime(act?.end))
          errors.push(`schedule.${dayKey}.${stageKey}[${index}]の時刻はHH:mm形式で指定してください。`);
        else if (act.end <= act.start)
          errors.push(`schedule.${dayKey}.${stageKey}[${index}]はendをstartより後にしてください。`);
        if (act?.detail !== undefined && typeof act.detail !== "string")
          errors.push(`schedule.${dayKey}.${stageKey}[${index}].detailは文字列で指定してください。`);
      });
    }
  }
  Object.keys(data.schedule).forEach((dayKey) => {
    if (!dayKeys.has(dayKey)) errors.push(`event.daysにない日付keyです: ${dayKey}`);
  });
  return errors;
}

function validateCatalog(catalog) {
  const keys = new Set();
  const paths = new Set();
  if (!Array.isArray(catalog?.events) || !catalog.events.length)
    throw new Error("イベント一覧が空か、形式が正しくありません。");
  for (const item of catalog.events) {
    const path = typeof item?.dataUrl === "string" ? item.dataUrl.replace(/^\.\//, "") : "";
    if (typeof item?.key !== "string" || !KEY_PATTERN.test(item.key) ||
        typeof item.name !== "string" || !item.name.trim() ||
        !/^data\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_.-]+\.json$/u.test(path) ||
        path === "data/event-catalog.json" ||
        keys.has(item.key) || paths.has(path)) {
      throw new Error("イベント一覧のkey・名前・データの配置を確認してください。");
    }
    keys.add(item.key);
    paths.add(path);
  }
  return catalog.events;
}

globalThis.EventValidation = { validate, validateCatalog };
