const { invoke } = window.__TAURI__.core;

const $ = (id) => document.getElementById(id);

// Fields that map 1:1 onto ConfigView scalars: [element id, ConfigView key, kind].
const FIELDS = [
  ["f-salary", "salary", "num"],
  ["f-currency", "currency_code", "str"],
  ["f-only-salary", "only_with_salary", "bool"],
  ["f-excluded", "excluded_text", "str"],
  ["f-accept-temporary", "accept_temporary", "bool"],
  ["f-order-by", "order_by", "str"],
  ["f-period", "search_period", "num"],
  ["f-no-area", "no_default_area", "bool"],
  ["f-snippets", "enable_snippets", "bool"],
  ["f-count", "count", "num"],
  ["f-dashboard-period", "dashboard_period", "str"],
];

// Фильтры площадки, которые принимают НЕСКОЛЬКО значений сразу.
//
// Таблицей, а не пятнадцатью кусками разметки: блоки отличаются только
// подписями, а расходиться со списком значений hh.ru им нельзя. Значения (левая
// колонка) сняты с самой площадки — ветка `searchClusters` на странице выдачи,
// замер 22.09.2026; подписи наши.
//
// «Не важно» отдельным значением не передаётся: у hh.ru такого нет ни в одном
// фильтре. Пустая группа — это и есть «не указано»: параметр не уходит вовсе, и
// выдача приходит со всеми градациями сразу.
const FILTER_GROUPS = [
  { key: "experience", label: "Опыт", options: [
    ["noExperience", "без опыта"], ["between1And3", "1–3 года"],
    ["between3And6", "3–6 лет"], ["moreThan6", "более 6"]] },
  { key: "work_format", label: "Формат работы", options: [
    ["REMOTE", "удалённо"], ["HYBRID", "гибрид"], ["ON_SITE", "в офисе"],
    ["FIELD_WORK", "разъездная"]] },
  { key: "employment_form", label: "Занятость", options: [
    ["FULL", "полная"], ["PART", "частичная"], ["PROJECT", "подработка"],
    ["FLY_IN_FLY_OUT", "вахта"]] },
  { key: "work_schedule_by_days", label: "График", options: [
    ["FIVE_ON_TWO_OFF", "5/2"], ["TWO_ON_TWO_OFF", "2/2"], ["FOUR_ON_THREE_OFF", "4/3"],
    ["SIX_ON_ONE_OFF", "6/1"], ["FLEXIBLE", "свободный"], ["WEEKEND", "по выходным"],
    ["OTHER", "другое"]] },
  { key: "working_hours", label: "Часов в день", options: [
    ["HOURS_2", "2"], ["HOURS_3", "3"], ["HOURS_4", "4"], ["HOURS_5", "5"], ["HOURS_6", "6"],
    ["HOURS_7", "7"], ["HOURS_8", "8"], ["HOURS_9", "9"], ["HOURS_10", "10"], ["HOURS_11", "11"],
    ["HOURS_12", "12"], ["FLEXIBLE", "по договорённости"]] },
  { key: "salary_frequency", label: "Периодичность выплат", options: [
    ["MONTHLY", "раз в месяц"], ["TWICE_PER_MONTH", "два раза в месяц"],
    ["WEEKLY", "раз в неделю"], ["DAILY", "ежедневно"], ["PER_PROJECT", "за проект"]] },
  { key: "salary_mode", label: "Оплата за", options: [
    ["MONTH", "месяц"], ["SHIFT", "смену"], ["HOUR", "час"], ["FLY_IN_FLY_OUT", "вахту"],
    ["SERVICE", "услугу"]] },
  { key: "area", label: "Регион", options: [
    ["113", "Россия"], ["1", "Москва"], ["2", "Санкт-Петербург"], ["40", "Казахстан"],
    ["16", "Беларусь"], ["1002", "Минск"]] },
  { key: "professional_role", label: "Профобласть", options: [
    ["96", "программист"], ["104", "рук. группы разработки"], ["113", "сисадмин"],
    ["124", "тестировщик"]] },
  { key: "industry", label: "Отрасль", options: [
    ["7", "ИТ и интернет"], ["43", "финансы"], ["9", "телеком"], ["41", "розница"],
    ["44", "услуги для бизнеса"], ["11", "СМИ и реклама"]] },
  { key: "education", label: "Образование", options: [
    ["not_required_or_not_specified", "не требуется"], ["higher", "высшее"],
    ["special_secondary", "среднее спец."]] },
  { key: "label", label: "Метки", options: [
    ["with_salary", "с зарплатой"], ["accredited_it", "аккредитованные ИТ"],
    ["not_from_agency", "без агентств"], ["with_address", "с адресом"],
    ["accept_labor_contract", "трудовой договор"], ["internship", "стажировка"],
    ["night_shifts", "ночные смены"]] },
  { key: "search_field", label: "Искать слова в", options: [
    ["name", "названии"], ["company_name", "компании"], ["description", "описании"]] },
  { key: "driver_license_types", label: "Права", options: [
    ["A", "A"], ["B", "B"], ["C", "C"], ["D", "D"], ["E", "E"], ["BE", "BE"], ["CE", "CE"],
    ["DE", "DE"], ["TM", "TM"], ["TB", "TB"]] },
  { key: "inclusiveness_types", label: "Инклюзивность", options: [
    ["MOBILITY", "мобильность"], ["VISION", "зрение"], ["HEARING", "слух"],
    ["MENTAL", "ментальные"], ["CHRONIC_DISEASES", "хронические"],
    ["UNSPECIFIED", "не указана"]] },
];

// Everything auto-saves; these debounces decide how soon. The schedule waits
// longer because saving it reloads the launchd agent.
const CONFIG_SAVE_MS = 600;
const SCHEDULE_SAVE_MS = 1000;

let configSaveTimer = null;
let scheduleSaveTimer = null;
let lastMtime = 0; // config.yaml mtime as currently rendered in the form
let lastSetupMessage = null; // so an import result is announced once, not every poll
let wasRunning = false; // to catch the moment a run ends, whatever started it
let statusFilter = "all"; // vacancy list: all | applied | skipped — UI state, not config
let invitesOpen = false; // раскрыт ли список приглашений
let invitesSig = ""; // слепок данных приглашений — чтобы не перестраивать узлы зря
// Шёл ли вход на прошлом опросе: переход «шёл → закончился» — единственный
// момент, когда нужно перепроверить сессию и показать итог.
let loginWasRunning = false;
let vacanciesOpen = false; // список свёрнут по умолчанию — он самый высокий блок панели
let agentToggleBusy = false; // пока launchctl отвечает, опрос не трогает тумблер
// Режим написания письма из панели убран, но конфиг без него невалиден: Rust
// проверяет `letter.mode` при каждой записи. Держим последнее прочитанное
// значение и возвращаем его как есть — панель больше не управляет им, но и не
// затирает то, что пользователь поставил в файле.
let letterMode = "ai";
// Параллельность из панели убрана — она ничего не решала при лимите в
// несколько десятков вакансий. Конфиг без ключа невалиден, поэтому храним
// прочитанное значение и возвращаем его нетронутым.
let workers = 1;
let lastPeriod = null; // period the list was last built for
let lastRegistryMtime = -1; // so the list is re-fetched only when the registry moves
let hasRunSnapshot = false; // был ли прогон, чей снимок задаёт окно «последний прогон»

// ---------- status line (footer) ----------
let statusTimer = null;
function say(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => (el.textContent = ""), isError ? 8000 : 2000);
}

const fail = (e) => say(String(e).replace(/^Error:\s*/, ""), true);

/// True while the user is typing in a form control — re-rendering then would
/// move the caret out from under them, so polling must hold off.
function isEditing() {
  const el = document.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "SELECT");
}

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab-panel").forEach((p) =>
      p.classList.toggle("hidden", p.dataset.tab !== btn.dataset.tab),
    );
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") invoke("hide_window").catch(() => {});
});

// ---------- config: render, collect, auto-save ----------
function queryRow(value) {
  const row = document.createElement("div");
  row.className = "query-row";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "query-input";
  input.value = value;
  input.placeholder = "например, Laravel";
  input.addEventListener("input", saveConfigSoon);

  const del = document.createElement("button");
  del.className = "row-x";
  del.textContent = "✕";
  del.title = "Убрать запрос";
  del.addEventListener("click", () => {
    row.remove();
    saveConfigSoon();
  });

  row.append(input, del);
  return row;
}

function renderConfig(cfg) {
  letterMode = cfg.letter_mode ?? letterMode;
  workers = cfg.workers ?? workers;
  const list = $("query-list");
  list.innerHTML = "";
  cfg.text.forEach((q) => list.appendChild(queryRow(q)));

  for (const [id, key, kind] of FIELDS) {
    const el = $(id);
    if (kind === "bool") el.checked = cfg[key];
    else el.value = cfg[key];
  }
  renderFilterGroups(cfg);
}

function collectConfig() {
  const view = {
    text: [...document.querySelectorAll(".query-input")].map((i) => i.value),
    letter_mode: letterMode,
    workers,
  };
  for (const [id, key, kind] of FIELDS) {
    const el = $(id);
    if (kind === "bool") view[key] = el.checked;
    else if (kind === "num") {
      const n = Number(el.value) || 0;
      const max = Number(el.max);
      view[key] = max ? Math.min(n, max) : n;
    }
    else view[key] = el.value;
  }
  // Пустой список — законное «не указано»: фильтр просто не уйдёт в запрос.
  for (const g of FILTER_GROUPS) {
    view[g.key] = [...document.querySelectorAll(`[data-group="${g.key}"] .chip-opt.active:not(.any)`)]
      .map((chip) => chip.dataset.value);
  }
  return view;
}

/// Строки групп рисуются один раз при старте; дальше меняется только подсветка.
function buildFilterGroups() {
  const host = $("filter-rows");
  for (const g of FILTER_GROUPS) {
    const row = document.createElement("div");
    row.className = "card-row filter-row";

    const label = document.createElement("span");
    label.className = "card-label";
    label.textContent = g.label;

    const chips = document.createElement("span");
    chips.className = "chip-group";
    chips.dataset.group = g.key;
    chips.append(chip("не важно", null));
    for (const [value, text] of g.options) chips.append(chip(text, value));

    // Обработчик один на группу: сорок кнопок — сорок слушателей ни к чему.
    chips.addEventListener("click", (e) => {
      const hit = e.target.closest(".chip-opt");
      if (!hit) return;
      if (hit.classList.contains("any")) {
        for (const c of chips.children) c.classList.remove("active");
      } else {
        hit.classList.toggle("active");
      }
      markAny(chips);
      saveConfigSoon();
    });

    row.append(label, chips);
    host.append(row);
  }
}

function chip(text, value) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = value === null ? "chip-opt any" : "chip-opt";
  b.textContent = text;
  if (value !== null) b.dataset.value = value;
  return b;
}

/// «Не важно» подсвечено ровно тогда, когда не выбрано ничего другого: это не
/// значение фильтра, а его отсутствие, и показывать оно должно именно это.
function markAny(chips) {
  const chosen = chips.querySelectorAll(".chip-opt.active:not(.any)").length;
  chips.querySelector(".chip-opt.any").classList.toggle("active", chosen === 0);
}

function renderFilterGroups(cfg) {
  for (const g of FILTER_GROUPS) {
    const chips = document.querySelector(`[data-group="${g.key}"]`);
    if (!chips) continue;
    const chosen = new Set((cfg[g.key] ?? []).map(String));
    for (const c of chips.children) {
      if (!c.classList.contains("any")) c.classList.toggle("active", chosen.has(c.dataset.value));
    }
    markAny(chips);
  }
}

function saveConfigSoon() {
  clearTimeout(configSaveTimer);
  configSaveTimer = setTimeout(async () => {
    configSaveTimer = null;
    try {
      await invoke("save_config", { view: collectConfig() });
      say("Сохранено");
    } catch (e) {
      fail(e); // e.g. an empty query list — the file is left untouched
    }
  }, CONFIG_SAVE_MS);
}

$("add-query").addEventListener("click", () => {
  const row = queryRow("");
  $("query-list").appendChild(row);
  row.querySelector("input").focus();
});

FIELDS.forEach(([id]) => {
  $(id).addEventListener("input", saveConfigSoon);
  $(id).addEventListener("change", saveConfigSoon);
});

$("set-resume").addEventListener("click", async () => {
  try {
    await invoke("set_resume");
  } catch (e) {
    fail(e);
  }
});

$("open-config").addEventListener("click", () => invoke("open_config").catch(fail));
$("quit").addEventListener("click", () => invoke("quit_app").catch(fail));

// ---------- schedule: render + auto-save ----------
/// Чип часа запуска. Периодичность сюда не входит: launchd держит один
/// `StartInterval` на агента, а то, чего может быть ровно одно, — это
/// настройка (выпадающий список рядом), а не пункт списка.
function schedChip(hour, minute) {
  const chip = document.createElement("span");
  chip.className = "chip-branch sched-chip";

  const input = document.createElement("input");
  input.type = "time";
  input.value = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  input.addEventListener("input", saveScheduleSoon);

  const del = document.createElement("span");
  del.className = "chip-x";
  del.textContent = "✕";
  del.title = "Убрать время";
  del.addEventListener("click", () => {
    chip.remove();
    saveScheduleSoon();
  });

  chip.append(input, del);
  return chip;
}

// В подпись входит и вид пункта: без него «каждые 30 мин» и «каждые 60 мин»
// давали одинаковую строку, и чипсы не перерисовывались на смену интервала.
const schedSignature = (entries) =>
  entries
    .map((e) => (e.kind === "every" ? `every:${e.minutes}` : `${e.hour}:${e.minute}`))
    .join(",");

function renderSchedule(entries) {
  // Rebuilding the chips on every poll would yank them out from under the
  // cursor mid-click, so only redraw when the plist actually differs.
  if (schedSignature(entries) === schedSignature(collectSchedule())) return;
  const list = $("schedule-list");
  list.innerHTML = "";
  for (const e of entries) {
    if (e.kind === "time") list.appendChild(schedChip(e.hour, e.minute));
  }

  const every = entries.find((e) => e.kind === "every");
  const select = $("f-every");
  // Значение из plist может не совпасть ни с одним пунктом: интервал мог быть
  // выставлен руками. Дорисовываем его, иначе список молча покажет «не
  // повторять» и первое же сохранение затрёт настройку.
  if (every && ![...select.options].some((o) => o.value === String(every.minutes))) {
    const extra = document.createElement("option");
    extra.value = String(every.minutes);
    extra.textContent = `${every.minutes} мин`;
    select.append(extra);
  }
  select.value = every ? String(every.minutes) : "";
}

function collectSchedule() {
  const entries = [...document.querySelectorAll(".sched-chip input")]
    .map((i) => i.value)
    .filter(Boolean)
    .map((v) => {
      const [hour, minute] = v.split(":").map(Number);
      return { kind: "time", hour, minute };
    });

  const every = Number($("f-every")?.value || 0);
  if (every) entries.push({ kind: "every", minutes: every });
  return entries;
}

function saveScheduleSoon() {
  clearTimeout(scheduleSaveTimer);
  scheduleSaveTimer = setTimeout(async () => {
    scheduleSaveTimer = null;
    try {
      await invoke("save_schedule", { entries: collectSchedule() });
      say("Расписание сохранено, агент перезагружен");
    } catch (e) {
      fail(e); // e.g. the last time removed — the plist is left untouched
    }
  }, SCHEDULE_SAVE_MS);
}

$("agent-enabled").addEventListener("change", async (e) => {
  const enabled = e.target.checked;
  agentToggleBusy = true;
  try {
    await invoke("set_schedule_enabled", { enabled });
    say(enabled ? "Расписание включено" : "Расписание выключено");
  } catch (err) {
    e.target.checked = !enabled; // команда не прошла — вернуть тумблер как было
    fail(err);
  } finally {
    agentToggleBusy = false;
    refresh();
  }
});

$("add-time").addEventListener("click", () => {
  $("schedule-list").appendChild(schedChip(9, 0));
  saveScheduleSoon();
});

$("f-every").addEventListener("change", saveScheduleSoon);

// ---------- run controls ----------
$("run-now").addEventListener("click", async () => {
  const dry = $("dry-run").checked;
  try {
    await invoke("run_now", { dry });
    say(dry ? "Холостой прогон запущен" : "Прогон запущен");
    refresh();
  } catch (e) {
    fail(e);
  }
});

$("stop-run").addEventListener("click", async () => {
  try {
    await invoke("stop_run");
    say("Прогон остановлен");
    wasRunning = false; // stopping is not a finish — no "run finished" line
    refresh();
  } catch (e) {
    fail(e);
  }
});


// ---------- vacancy list ----------

const MAX_SKILLS = 5;
const STATUS_LABEL = {
  applied: "отклик",
  matched: "подошла",
  skipped: "отсеяна",
  failed: "ошибка",
  pending: "в очереди",
};

/// One vacancy card. Built node by node rather than from an HTML string: the
/// text comes from hh.ru through an agent-written registry, and it must never
/// be able to turn into markup here.
function vacancyRow(v) {
  const row = document.createElement("article");
  row.className = "vac";

  if (v.url) {
    row.tabIndex = 0;
    row.title = v.url;
    const open = () => invoke("open_url", { url: v.url }).catch(fail);
    row.addEventListener("click", open);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  }

  const head = document.createElement("div");
  head.className = "vac-head";
  const title = document.createElement("span");
  title.className = "vac-title";
  title.textContent = v.title || "без названия";
  const status = document.createElement("span");
  status.className = `vac-status ${v.status}`;
  status.textContent = STATUS_LABEL[v.status] || v.status;
  head.append(title, status);

  const meta = document.createElement("div");
  meta.className = "vac-meta";
  meta.textContent = [v.company, v.work_format, v.area, v.experience]
    .filter(Boolean)
    .join(" · ");

  row.append(head, meta);

  if (v.salary) {
    const salary = document.createElement("div");
    salary.className = "vac-salary";
    salary.textContent = v.salary;
    row.appendChild(salary);
  }

  if (v.skills?.length) {
    const skills = document.createElement("div");
    skills.className = "vac-skills";
    for (const name of v.skills.slice(0, MAX_SKILLS)) {
      const chip = document.createElement("span");
      chip.textContent = name;
      skills.appendChild(chip);
    }
    if (v.skills.length > MAX_SKILLS) {
      const more = document.createElement("span");
      more.className = "more";
      more.textContent = `+${v.skills.length - MAX_SKILLS}`;
      skills.appendChild(more);
    }
    row.appendChild(skills);
  }

  return row;
}

/// Why the list is empty — the answer differs by window, and "за сегодня"
/// showing nothing is expected on a registry collected before dates existed.
function emptyMessage() {
  if ($("f-dashboard-period").value === "run") {
    return hasRunSnapshot
      ? "Прогон ещё ничего не собрал."
      : "Прогонов ещё не было.";
  }
  return statusFilter === "all"
    ? "За выбранный период вакансий нет."
    : "За выбранный период таких вакансий нет.";
}

let lastVacancySignature = null;
function renderVacancies(items) {
  const signature = statusFilter + "|" + items.map((v) => `${v.id}:${v.status}`).join(",");
  if (signature === lastVacancySignature) return;
  lastVacancySignature = signature;

  const box = $("vacancy-list");
  box.innerHTML = "";
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "vac-empty";
    empty.textContent = emptyMessage();
    box.appendChild(empty);
    return;
  }
  items.forEach((v) => box.appendChild(vacancyRow(v)));
  box.scrollTop = 0;
}

async function loadVacancies() {
  if (!vacanciesOpen) return;
  try {
    const items = await invoke("get_vacancies", {
      period: $("f-dashboard-period").value || "run",
      status: statusFilter,
    });
    renderVacancies(items);
  } catch {
    // backend momentarily unavailable — the next poll retries
  }
}

/// Сворачивание списка. Пока он закрыт, данные не запрашиваются вовсе:
/// это самый дорогой запрос панели, а закрытый список их не показывает.
$("vacancies-toggle").addEventListener("click", () => {
  vacanciesOpen = !vacanciesOpen;
  const row = $("vacancies-toggle");
  row.setAttribute("aria-expanded", String(vacanciesOpen));
  row.classList.toggle("open", vacanciesOpen);
  $("vacancies-body").classList.toggle("hidden", !vacanciesOpen);
  if (vacanciesOpen) loadVacancies();
});

/// Раскрытие приглашений. Данные приходят с общим опросом, поэтому
/// подгружать здесь нечего — только показать.
$("invites-toggle").addEventListener("click", () => {
  invitesOpen = !invitesOpen;
  const row = $("invites-toggle");
  row.setAttribute("aria-expanded", String(invitesOpen));
  row.classList.toggle("open", invitesOpen);
  $("invites-body").classList.toggle("hidden", !invitesOpen);
});

document.querySelectorAll("#vacancy-filter .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document
      .querySelectorAll("#vacancy-filter .seg-btn")
      .forEach((b) => b.classList.toggle("active", b === btn));
    statusFilter = btn.dataset.status;
    loadVacancies();
  });
});

/// Changing the window must feel immediate: the debounced save would hold the
/// numbers back for a poll or two, and they are the point of the control.
$("f-dashboard-period").addEventListener("change", async () => {
  clearTimeout(configSaveTimer);
  configSaveTimer = null;
  lastPeriod = $("f-dashboard-period").value;
  try {
    await invoke("save_config", { view: collectConfig() });
  } catch (e) {
    fail(e);
  }
  await Promise.all([loadVacancies(), refresh()]);
});

$("check-auth").addEventListener("click", async () => {
  try {
    await invoke("check_auth");
    say("Проверяю сессию hh.ru…");
    refresh();
  } catch (e) {
    fail(e);
  }
});

$("do-login").addEventListener("click", async () => {
  try {
    await invoke("login");
    say("Открываю окно браузера — войди в hh.ru, оно закроется само");
    refresh();
  } catch (e) {
    fail(e);
  }
});

// ---------- polling ----------
// ---------- резюме: когда подняли и когда поднимут ----------
//
// hh.ru сортирует выдачу для работодателя по дате обновления резюме, поэтому
// «когда поднимали» — не справка, а состояние воронки: пока резюме тонет,
// отклики уходят от кандидата, которого в поиске почти нет.
//
// Показываются два срока, и это не педантизм. Площадка разрешает поднимать раз
// в четыре часа, а поднимает система в те часы, что стоят в расписании, — и до
// них обычно куда дольше. Обещать «через 4 часа», когда прогон будет утром,
// значило бы показывать не то, что произойдёт.

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** «18 ч 38 мин», «28 дней». Без секунд: панель перерисовывается каждые две
 *  секунды, и бегущие секунды превратили бы спокойный индикатор в таймер.
 *  Сутки появляются ради приглашений: «672 ч» не говорит ничего. */
function inWords(ms) {
  if (ms <= 0) return "вот-вот";
  const d = Math.floor(ms / DAY);
  if (d >= 1) return `${d} ${plural(d, "день", "дня", "дней")}`;
  const h = Math.floor(ms / HOUR);
  const m = Math.round((ms % HOUR) / MINUTE);
  if (h && m) return `${h} ч ${m} мин`;
  if (h) return `${h} ч`;
  return `${Math.max(m, 1)} мин`;
}

const hhmm = (ms) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

/** «12:22», «вчера в 12:22», «05.09 в 12:22» — вчерашнее время без слова «вчера»
 *  читается как сегодняшнее, и резюме кажется свежее, чем оно есть. */
function whenWords(ms) {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (ms >= midnight.getTime()) return hhmm(ms);
  if (ms >= midnight.getTime() - DAY) return `вчера в ${hhmm(ms)}`;
  return `${new Date(ms).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} в ${hhmm(ms)}`;
}

/** Ближайший прогон по расписанию позже `after`. null — планировщик не загружен
 *  или расписание пусто. */
function nextRunAt(s, after = Date.now()) {
  if (!s.agent_loaded || !s.schedule?.length) return null;
  let best = null;
  for (const t of s.schedule) {
    // Сегодня, завтра и послезавтра: слот, уже прошедший сегодня, наступит
    // завтра, а если и завтрашний раньше границы окна — послезавтра.
    for (const shift of [0, 1, 2]) {
      const at = new Date();
      at.setDate(at.getDate() + shift);
      at.setHours(t.hour, t.minute, 0, 0);
      const ms = at.getTime();
      if (ms > after && (best === null || ms < best)) best = ms;
    }
  }
  return best;
}

/**
 * Когда резюме поднимут в следующий раз.
 *
 * Поднимающих двое: агент поднятия каждые N часов и прогон по расписанию, у
 * которого это первый шаг. Берётся ближайшее из двух — но не раньше, чем
 * разрешит площадка: запуск внутри четырёхчасового окна честно ничего не
 * сделает, и обещать поднятие на него нельзя.
 *
 * Срабатывания агента считаются от `checked_at` — последнего запуска шага, а не
 * от последнего УСПЕШНОГО поднятия: launchd отсчитывает интервал от запуска
 * независимо от того, поднялось резюме или было рано. Точного времени следующего
 * срабатывания launchd не отдаёт вовсе — только интервал.
 */
function nextRaiseAt(s, r) {
  const floor = Math.max(Date.now(), r.next_touch_at ?? 0);
  const when = [];

  const run = nextRunAt(s, floor);
  if (run !== null) when.push(run);

  const step = (s.touch_interval_sec ?? 0) * 1000;
  // Точка отсчёта — прошлое срабатывание АГЕНТА, а не последнее поднятие:
  // поднять резюме мог прогон или рука, интервал агента от этого не сдвигается.
  const anchor = s.touch_last_run || r.checked_at || r.updated_at;
  if (step > 0 && anchor) {
    for (let k = 1; k <= 48; k++) {
      const at = anchor + k * step;
      if (at >= floor) {
        when.push(at);
        break;
      }
    }
  }
  return when.length ? Math.min(...when) : null;
}

/**
 * Одно приглашение карточкой — той же формы, что вакансия в списке ниже.
 *
 * Клик ведёт в ЧАТ работодателя, а не на вакансию: на приглашение отвечают
 * там, и лишний переход со страницы вакансии в переписку — ровно то трение,
 * из-за которого приглашения висят неделями.
 *
 * Узлы собираются по одному, а не строкой HTML: тексты приходят с hh.ru через
 * файл, который пишет агент, и превращаться в разметку они не должны.
 */
function invitationRow(inv) {
  const row = document.createElement("article");
  row.className = "vac";
  row.tabIndex = 0;
  row.title = inv.url;

  const open = () => invoke("open_url", { url: inv.url }).catch(fail);
  row.addEventListener("click", open);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });

  const head = document.createElement("div");
  head.className = "vac-head";
  const title = document.createElement("span");
  title.className = "vac-title";
  title.textContent = inv.title || `вакансия ${inv.id}`;
  const status = document.createElement("span");
  status.className = "vac-status interview";
  status.textContent = inv.at ? `ждёт ${inWords(Date.now() - inv.at)}` : "приглашение";
  head.append(title, status);

  const meta = document.createElement("div");
  meta.className = "vac-meta";
  meta.textContent = [inv.company, inv.unread ? "непрочитанное сообщение" : null]
    .filter(Boolean)
    .join(" · ");

  row.append(head, meta);
  return row;
}

/**
 * Блок приглашений.
 *
 * Отдельный блок, а не ячейка в ряду итогов: ряд считает за выбранный период, а
 * приглашение периоду не подчиняется — августовское ждёт ответа и сегодня. В
 * ряду это читалось как «сегодня пришло шесть приглашений».
 *
 * Блока нет вовсе, когда звать некому: пустой зелёный ноль приучает не смотреть
 * на это место, а оно единственное на панели требует действия человека.
 */
function renderInvitations(inv) {
  const group = $("invites-group");

  if (inv == null) {
    // Файл трекера не прочитался. Промолчать здесь значит спрятать именно то,
    // ради чего блок заведён, поэтому он остаётся видимым и признаётся.
    group.classList.remove("hidden");
    $("invites-count").textContent = "—";
    $("invites-toggle").title = "Не удалось прочитать data/responses.yaml";
    return;
  }
  if (!inv.count) {
    group.classList.add("hidden");
    return;
  }

  group.classList.remove("hidden");
  $("invites-count").textContent = inv.count;
  $("invites-toggle").title = inv.oldest_at
    ? `Самое давнее ждёт ${inWords(Date.now() - inv.oldest_at)}`
    : "";

  // Список перестраивается только при изменении данных: опрос идёт каждые две
  // секунды, а пересборка узлов на каждом тике сбивала бы наведение и фокус.
  const sig = JSON.stringify(inv.items);
  if (sig !== invitesSig) {
    invitesSig = sig;
    $("invites-list").replaceChildren(...inv.items.map(invitationRow));
  }
}

/** Русское число: 1 приглашение, 2 приглашения, 5 приглашений. */
function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/**
 * «· последний сегодня в 09:02» к слову «простаивает».
 *
 * Без этого ноль в итогах читался как поломка: прогон мог состояться и честно
 * не найти ни одной новой вакансии — панель показывала ровно то же, что и при
 * несработавшем планировщике. Время берётся из имени свежего отчёта, а его
 * пишет каждый прогон, включая запущенные при закрытом приложении.
 */
function lastRunSuffix(s) {
  if (!s.last_run_at) return "";
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  // `whenWords` отдаёт сегодняшнее время голым («09:02»), а рядом со словом
  // «последний» это читается как «в 9 утра какого-то дня».
  const when =
    s.last_run_at >= midnight.getTime()
      ? `сегодня в ${hhmm(s.last_run_at)}`
      : whenWords(s.last_run_at);
  return ` · последний ${when}`;
}

function renderResume(s) {
  const el = $("resume-status");
  const r = s.resume;

  if (!r || !r.updated_at) {
    paintBadge(el, "нет данных", "", "Резюме ещё ни разу не поднимали — данные появятся после первого прогона.");
    return;
  }

  // Скрытое резюме поднимать бессмысленно: работодатель не видит его в поиске
  // ни свежим, ни старым. Это перекрывает любые сроки.
  if (!r.searchable) {
    paintBadge(el, "скрыто из поиска", "bad", "Резюме не участвует в поиске работодателей — поднятие ничего не даст. Открой видимость на hh.ru.");
    return;
  }

  const now = Date.now();
  const age = now - r.updated_at;
  // Сутки — норма при прогоне раз в день; двое суток резюме уже заметно тонет.
  const kind = age < DAY ? "ok" : age < 2 * DAY ? "" : "bad";

  const allowedAt = r.next_touch_at ?? 0;
  const nextAt = nextRaiseAt(s, r);
  const step = (s.touch_interval_sec ?? 0) * 1000;
  const runAt = nextRunAt(s);

  const text = nextAt === null
    ? `поднято ${whenWords(r.updated_at)} · автоматически не поднимается`
    : `поднято ${whenWords(r.updated_at)} · следующее через ${inWords(nextAt - now)}`;

  const tip = [
    `Последнее поднятие: ${new Date(r.updated_at).toLocaleString("ru-RU")}.`,
    allowedAt > now
      ? `hh.ru разрешит следующее в ${hhmm(allowedAt)}.`
      : "hh.ru уже разрешает поднимать.",
    step > 0
      ? `Агент поднимает резюме каждые ${inWords(step)}.`
      : "Агента поднятия нет — резюме поднимает только прогон (включить: ./bin/install-touch-schedule.sh).",
    runAt === null
      ? "Планировщик прогонов выключен."
      : `Ближайший прогон: ${new Date(runAt).toLocaleString("ru-RU")}.`,
    `Данные последней проверки (${whenWords(r.checked_at)}).`,
  ].join(" ");

  paintBadge(el, text, kind, tip);
}

function paintBadge(el, text, kind = "", title = "") {
  el.textContent = text;
  el.className = "dot-badge" + (kind ? " " + kind : "");
  el.title = title;
}

async function refresh(first = false) {
  let s;
  try {
    s = await invoke("get_state");
  } catch {
    return; // backend momentarily unavailable
  }

  // pipeline
  const running = s.pipeline.running || s.pipeline.external;
  const runStatus = s.pipeline.status;
  if (s.pipeline.running) paintBadge($("pipeline-status"), "идёт (вручную)", "busy");
  else if (s.pipeline.external) paintBadge($("pipeline-status"), "идёт (по расписанию)", "busy");
  // Запись обёртки идёт раньше кода выхода, и вот почему. Код знает только про
  // прогоны, запущенные отсюда, — по расписанию их запускает launchd, и оттуда
  // кода не видно вовсе. А кондуктор и в поломку выходит нулём: упёршись в
  // стену, он пишет отчёт «остановлен на Stage 1» и считает работу сделанной.
  // Отсюда и бралось зелёное «завершён» над нулями во всех счётчиках.
  else if (runStatus && runStatus.state !== "ok")
    paintBadge(
      $("pipeline-status"),
      (runStatus.state === "blocked" ? "не запускался" : "оборвался") + lastRunSuffix(s),
      "bad",
      `${runStatus.reason} (${whenWords(runStatus.at)})`,
    );
  else if (runStatus) paintBadge($("pipeline-status"), "завершён" + lastRunSuffix(s), "ok");
  // Ниже — прогоны, запущенные до появления записи: своего итога они не
  // оставили, и код выхода остаётся единственным, что о них известно.
  else if (s.pipeline.last_exit === 0)
    paintBadge($("pipeline-status"), "завершён" + lastRunSuffix(s), "ok");
  else if (s.pipeline.last_exit != null)
    paintBadge($("pipeline-status"), `ошибка (${s.pipeline.last_exit})`, "bad");
  else paintBadge($("pipeline-status"), "простаивает" + lastRunSuffix(s));
  // While anything is running — ours or the scheduler's — the third slot is
  // Stop, because that is the only action that makes sense then. Idle → Log.
  $("run-now").classList.toggle("hidden", running);
  $("stop-run").classList.toggle("hidden", !running);
  // Кнопка называет режим: Dry run уехал в настройки, и без этого отсюда
  // не видно, боевая это отправка или холостая.
  const dry = $("dry-run").checked;
  $("run-now").textContent = dry ? "Холостой прогон" : "Запустить";
  $("run-now").classList.toggle("accent", !dry);
  $("run-now").classList.toggle("neutral", dry);

  // Планировщик: тумблер отражает состояние агента, но не перебивает
  // переключение, пока команда ещё выполняется.
  if (!agentToggleBusy) $("agent-enabled").checked = s.agent_loaded;

  // hh.ru session
  // «Профиль занят» — не отказ в авторизации, а невозможность проверить:
  // браузер держит кто-то другой. Красный бейдж в этом случае врал — аккаунт
  // мог быть в полном порядке, и звать на вход тут тоже не за чем.
  const busyProfile =
    !!s.auth.result && !s.auth.result.ok && s.auth.result.message.includes("занят");
  const signedOut = !!s.auth.result && !s.auth.result.ok && !busyProfile;

  if (s.login.running) paintBadge($("auth-status"), "вход…", "busy");
  else if (s.auth.checking) paintBadge($("auth-status"), "проверяю…", "busy");
  else if (s.auth.result) {
    paintBadge(
      $("auth-status"),
      busyProfile ? "профиль занят" : s.auth.result.ok ? "авторизован" : "не авторизован",
      busyProfile ? "" : s.auth.result.ok ? "ok" : "bad",
      s.auth.result.message,
    );
  }
  else paintBadge($("auth-status"), "не проверено");

  // Кнопка входа занимает место «Проверить» ровно тогда, когда проверка уже
  // сказала «не авторизован»: до этого перепроверка полезнее, чем окно браузера.
  const offerLogin = signedOut || s.login.running;
  $("check-auth").classList.toggle("hidden", offerLogin);
  $("do-login").classList.toggle("hidden", !offerLogin);
  $("check-auth").disabled = s.auth.checking || running || s.login.running;
  $("do-login").disabled = s.login.running || running;

  // Вход закончился — сразу перепроверяем сессию, чтобы бейдж не остался
  // красным после успешного входа.
  if (loginWasRunning && !s.login.running) {
    if (s.login.result) say(s.login.result.message, !s.login.result.ok);
    if (s.login.result?.ok) invoke("check_auth").catch(() => {});
  }
  loginWasRunning = s.login.running;

  renderResume(s);

  // setup: are config.yaml and resume.md in place
  const setup = s.setup;
  $("set-resume").disabled = setup.running;
  if (setup.running) paintBadge($("setup-status"), "импортирую…", "busy");
  else if (setup.ready) paintBadge($("setup-status"), "готово", "ok", setup.message || "");
  else if (setup.has_config) paintBadge($("setup-status"), "нет resume.md", "bad");
  else if (setup.has_resume) paintBadge($("setup-status"), "нет config.yaml", "bad");
  else paintBadge($("setup-status"), "не настроено", "bad");
  if (setup.message && setup.message !== lastSetupMessage) {
    lastSetupMessage = setup.message;
    say(setup.message, !setup.message.startsWith("Резюме импортировано"));
  }

  // progress: what the pipeline is doing right now, in plain numbers
  const p = s.progress;
  hasRunSnapshot = p.since_run;
  const stats = [
    ["st-found", p.found],
    ["st-analyzed", p.analyzed],
    ["st-skipped", p.skipped],
    ["st-applied", p.applied],
    ["st-failed", p.failed],
  ];
  for (const [id, value] of stats) {
    const el = $(id);
    el.textContent = value;
    el.parentElement.classList.toggle("on", value > 0 && id === "st-applied");
  }

  renderInvitations(s.invitations);
  $("st-failed-wrap").classList.toggle("hidden", p.failed === 0);
  // Заголовок свёрнутого списка обязан говорить, есть ли там что смотреть,
  // иначе сворачивание превращает его в чёрный ящик.
  $("vacancies-count").textContent = p.found ? String(p.found) : "";


  // A run just ended: say so in the app too. The system notification may be
  // suppressed (macOS blocks them for some unsigned builds), the footer never is.
  if (wasRunning && !running) {
    const brokenExit = s.pipeline.last_exit != null && s.pipeline.last_exit !== 0;
    const badRun = runStatus && runStatus.state !== "ok";
    let line;
    if (badRun) {
      line = `${runStatus.state === "blocked" ? "Прогон не запускался" : "Прогон оборвался"}: ${runStatus.reason}`;
    } else if (brokenExit) {
      line = `Прогон упал (код ${s.pipeline.last_exit}) — смотри лог`;
    } else {
      line = `Прогон завершён — собрано ${p.found}, откликов ${p.applied}, отсеяно ${p.skipped}`;
    }
    say(line, Boolean(badRun) || brokenExit);
    // Прогон обходит кабинет hh.ru целиком — это самая полная проверка сессии,
    // какая у приложения бывает. Если она умерла по дороге, бейдж обязан
    // покраснеть сейчас, а не через полчаса до очередной перепроверки.
    invoke("check_auth").catch(() => {});
  }
  wasRunning = running;

  // config.yaml is the single source of truth: pull in outside edits, but never
  // while a save is queued or the user has a control focused.
  const busyEditing = configSaveTimer !== null || isEditing();
  if (s.config_error) {
    if (first) say("config.yaml: " + s.config_error, true);
  } else if (first || (!busyEditing && s.config_mtime !== lastMtime)) {
    renderConfig(s.config);
    lastMtime = s.config_mtime;
  }

  if (s.schedule_error) {
    if (first) say("расписание: " + s.schedule_error, true);
  } else if (first || (scheduleSaveTimer === null && !isEditing())) {
    renderSchedule(s.schedule);
  }

  // Last, because both depend on the period selector, and the block above is
  // what puts config.yaml's value into it.
  const period = $("f-dashboard-period").value;

  // Entries collected before the registry carried dates can only appear in
  // "всё время" — say so, or a window reading zero looks like a broken panel.
  // Единственная подсказка, которая осталась под цифрами: пустое окно
  // «последний прогон» иначе читается как поломка, а не как «прогонов не было».
  const showNoRun = period === "run" && !hasRunSnapshot;
  const hint = $("undated-hint");
  hint.classList.toggle("hidden", !showNoRun);
  if (showNoRun) {
    hint.textContent =
      "Прогонов ещё не было — окно пустое. Запусти прогон или выбери другой период.";
  }

  // The list is fetched separately: shipping it on every poll would be tens of
  // kilobytes of JSON for data that changes a few times per run.
  if (period !== lastPeriod || s.registry_mtime !== lastRegistryMtime) {
    lastPeriod = period;
    lastRegistryMtime = s.registry_mtime;
    loadVacancies();
  }
}

if (navigator.platform.startsWith("Mac")) document.body.classList.add("mac");
// Строки групп должны существовать до первой отрисовки конфига: renderConfig
// расставляет по ним подсветку и молча ничего не сделает, если их ещё нет.
buildFilterGroups();
refresh(true);
// Проверяем сессию сразу при запуске: иначе бейдж висит «не проверено», и до
// кнопки «Авторизация» пришлось бы добираться лишним кликом — а узнать, что
// вход протух, хочется до того, как запустишь прогон. Отказ гасим: он значит
// «профиль занят прогоном», и это не повод для ошибки на старте.
invoke("check_auth").catch(() => {});
setInterval(refresh, 2000);

// Но одного замера на старте мало, и это стоило двух суток простоя. Куки hh.ru
// живут около двух недель и умирают молча: 21.09 сессия отвалилась, а бейдж до
// 22.09 горел зелёным «авторизован» — приложение было запущено 17.09 и с тех
// пор ни разу не спросило hh.ru заново. Поллинг в двух строках выше тут не
// помогает: он читает КЭШ последней проверки, а не площадку.
//
// Полчаса — компромисс между «узнать в тот же прогон» и «не ходить в кабинет
// без повода»: слоты прогонов стоят в 9:00 и 20:00, и получаса хватает, чтобы
// красный бейдж встретил человека задолго до следующего.
const AUTH_RECHECK = 30 * MINUTE;
setInterval(() => invoke("check_auth").catch(() => {}), AUTH_RECHECK);
