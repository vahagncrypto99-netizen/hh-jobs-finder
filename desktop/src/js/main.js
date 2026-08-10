const { invoke } = window.__TAURI__.core;

const $ = (id) => document.getElementById(id);

// Fields that map 1:1 onto ConfigView scalars: [element id, ConfigView key, kind].
const FIELDS = [
  ["f-letter-mode", "letter_mode", "str"],
  ["f-salary", "salary", "num"],
  ["f-currency", "currency_code", "str"],
  ["f-experience", "experience", "str"],
  ["f-work-format", "work_format", "str"],
  ["f-period", "search_period", "num"],
  ["f-no-area", "no_default_area", "bool"],
  ["f-snippets", "enable_snippets", "bool"],
  ["f-workers", "workers", "num"],
  ["f-count", "count", "num"],
  ["f-dashboard-period", "dashboard_period", "str"],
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
let lastPeriod = null; // period the list was last built for
let lastRegistryMtime = -1; // so the list is re-fetched only when the registry moves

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
  input.placeholder = "e.g. Laravel";
  input.addEventListener("input", saveConfigSoon);

  const del = document.createElement("button");
  del.className = "row-x";
  del.textContent = "✕";
  del.title = "Remove query";
  del.addEventListener("click", () => {
    row.remove();
    saveConfigSoon();
  });

  row.append(input, del);
  return row;
}

function renderConfig(cfg) {
  const list = $("query-list");
  list.innerHTML = "";
  cfg.text.forEach((q) => list.appendChild(queryRow(q)));

  for (const [id, key, kind] of FIELDS) {
    const el = $(id);
    if (kind === "bool") el.checked = cfg[key];
    else el.value = cfg[key];
  }
}

function collectConfig() {
  const view = {
    text: [...document.querySelectorAll(".query-input")].map((i) => i.value),
  };
  for (const [id, key, kind] of FIELDS) {
    const el = $(id);
    if (kind === "bool") view[key] = el.checked;
    else if (kind === "num") view[key] = Number(el.value) || 0;
    else view[key] = el.value;
  }
  return view;
}

function saveConfigSoon() {
  clearTimeout(configSaveTimer);
  configSaveTimer = setTimeout(async () => {
    configSaveTimer = null;
    try {
      await invoke("save_config", { view: collectConfig() });
      say("Saved");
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
  del.title = "Remove time";
  del.addEventListener("click", () => {
    chip.remove();
    saveScheduleSoon();
  });

  chip.append(input, del);
  return chip;
}

const schedSignature = (times) =>
  times.map((t) => `${t.hour}:${t.minute}`).join(",");

function renderSchedule(times) {
  // Rebuilding the chips on every poll would yank them out from under the
  // cursor mid-click, so only redraw when the plist actually differs.
  if (schedSignature(times) === schedSignature(collectSchedule())) return;
  const list = $("schedule-list");
  list.innerHTML = "";
  times.forEach((t) => list.appendChild(schedChip(t.hour, t.minute)));
}

function collectSchedule() {
  return [...document.querySelectorAll(".sched-chip input")]
    .map((i) => i.value)
    .filter(Boolean)
    .map((v) => {
      const [hour, minute] = v.split(":").map(Number);
      return { hour, minute };
    });
}

function saveScheduleSoon() {
  clearTimeout(scheduleSaveTimer);
  scheduleSaveTimer = setTimeout(async () => {
    scheduleSaveTimer = null;
    try {
      await invoke("save_schedule", { times: collectSchedule() });
      say("Schedule saved, agent reloaded");
    } catch (e) {
      fail(e); // e.g. the last time removed — the plist is left untouched
    }
  }, SCHEDULE_SAVE_MS);
}

$("add-time").addEventListener("click", () => {
  $("schedule-list").appendChild(schedChip(9, 0));
  saveScheduleSoon();
});

// ---------- run controls ----------
$("run-now").addEventListener("click", async () => {
  const dry = $("dry-run").checked;
  try {
    await invoke("run_now", { dry });
    say(dry ? "Dry run started" : "Pipeline started");
    refresh();
  } catch (e) {
    fail(e);
  }
});

$("stop-run").addEventListener("click", async () => {
  try {
    await invoke("stop_run");
    say("Run stopped");
    wasRunning = false; // stopping is not a finish — no "run finished" line
    refresh();
  } catch (e) {
    fail(e);
  }
});

$("open-log").addEventListener("click", () => invoke("open_log").catch(fail));

/// Progress bar. While the collector is still working the total is unknown —
/// a determinate bar would jump backwards with every vacancy found, so it runs
/// indeterminate until collection ends and only then measures analyzed/found.
function renderProgressBar(p, running) {
  const bar = document.querySelector(".bar");
  const fill = $("bar-fill");
  const label = $("bar-label");
  const collecting = p.stage.startsWith("Searching") || p.stage === "Starting up";

  if (running && (collecting || p.found === 0)) {
    bar.classList.add("indeterminate");
    fill.style.width = "";
    label.textContent = p.found ? `collecting — ${p.found} found so far` : "collecting…";
    return;
  }

  bar.classList.remove("indeterminate");
  const total = p.found;
  const done = Math.min(p.analyzed, total);
  const pct = total ? Math.round((done / total) * 100) : running ? 0 : 100;
  fill.style.width = `${pct}%`;
  label.textContent = total
    ? `${done} of ${total} processed · ${pct}%`
    : running
      ? "waiting for the first vacancy"
      : "no vacancies in this run";
}

/// What the pipeline is doing right now, in one line. The full feed lives in
/// the log file — down here the space belongs to the vacancies themselves.
function renderActivityLine(lines) {
  const el = $("activity-line");
  const last = lines.length ? lines[lines.length - 1] : "";
  el.textContent = last;
  el.classList.toggle("hidden", !last);
}

// ---------- vacancy list ----------

const MAX_SKILLS = 5;
const STATUS_LABEL = {
  applied: "отклик",
  matched: "подошла",
  skipped: "отсеяна",
  failed: "ошибка",
  pending: "в очереди",
};

/// Russian plural for a count: 1 запись, 2 записи, 5 записей.
function plural(n, one, few, many) {
  const tens = n % 100;
  if (tens > 10 && tens < 20) return many;
  const ones = n % 10;
  if (ones === 1) return one;
  if (ones >= 2 && ones <= 4) return few;
  return many;
}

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
    return "Прогон ещё ничего не собрал.";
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

  $("vacancies-count").textContent = items.length ? ` · ${items.length}` : "";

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
    say("Checking hh.ru session…");
    refresh();
  } catch (e) {
    fail(e);
  }
});

// ---------- polling ----------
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
  if (s.pipeline.running) paintBadge($("pipeline-status"), "running (manual)", "busy");
  else if (s.pipeline.external) paintBadge($("pipeline-status"), "running (scheduled)", "busy");
  else if (s.pipeline.last_exit === 0) paintBadge($("pipeline-status"), "finished", "ok");
  else if (s.pipeline.last_exit != null)
    paintBadge($("pipeline-status"), `failed (${s.pipeline.last_exit})`, "bad");
  else paintBadge($("pipeline-status"), "idle");
  // While anything is running — ours or the scheduler's — the third slot is
  // Stop, because that is the only action that makes sense then. Idle → Log.
  $("run-now").disabled = running;
  $("stop-run").classList.toggle("hidden", !running);
  $("open-log").classList.toggle("hidden", running);

  // scheduler
  paintBadge(
    $("agent-status"),
    s.agent_loaded ? "loaded" : "not loaded",
    s.agent_loaded ? "ok" : "bad",
  );

  // hh.ru session
  $("check-auth").disabled = s.auth.checking || running;
  if (s.auth.checking) paintBadge($("auth-status"), "checking…", "busy");
  else if (s.auth.result)
    paintBadge(
      $("auth-status"),
      s.auth.result.ok ? "signed in" : "signed out",
      s.auth.result.ok ? "ok" : "bad",
      s.auth.result.message,
    );
  else paintBadge($("auth-status"), "not checked");

  // setup: are config.yaml and resume.md in place
  const setup = s.setup;
  $("set-resume").disabled = setup.running;
  if (setup.running) paintBadge($("setup-status"), "importing…", "busy");
  else if (setup.ready) paintBadge($("setup-status"), "ready", "ok", setup.message || "");
  else if (setup.has_config) paintBadge($("setup-status"), "resume.md missing", "bad");
  else if (setup.has_resume) paintBadge($("setup-status"), "config.yaml missing", "bad");
  else paintBadge($("setup-status"), "not set up", "bad");
  if (setup.message && setup.message !== lastSetupMessage) {
    lastSetupMessage = setup.message;
    say(setup.message, !setup.message.startsWith("Resume imported"));
  }

  // progress: what the pipeline is doing right now, in plain numbers
  const p = s.progress;
  const stageEl = $("stage-label");
  stageEl.textContent = p.stage;
  stageEl.classList.toggle("busy", running);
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
  $("st-failed-wrap").classList.toggle("hidden", p.failed === 0);

  renderProgressBar(p, running);
  renderActivityLine(p.activity);

  // A run just ended: say so in the app too. The system notification may be
  // suppressed (macOS blocks them for some unsigned builds), the footer never is.
  if (wasRunning && !running) {
    const failed = s.pipeline.last_exit != null && s.pipeline.last_exit !== 0;
    say(
      failed
        ? `Run failed (exit ${s.pipeline.last_exit}) — open the log`
        : `Run finished — found ${p.found}, applied ${p.applied}, skipped ${p.skipped}`,
      failed,
    );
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
    if (first) say("plist: " + s.schedule_error, true);
  } else if (first || (scheduleSaveTimer === null && !isEditing())) {
    renderSchedule(s.schedule);
  }

  // Last, because both depend on the period selector, and the block above is
  // what puts config.yaml's value into it.
  const period = $("f-dashboard-period").value;

  // Entries collected before the registry carried dates can only appear in
  // "всё время" — say so, or a window reading zero looks like a broken panel.
  const dateWindow = period !== "run" && period !== "all";
  const showUndated = dateWindow && p.undated > 0;
  $("undated-hint").classList.toggle("hidden", !showUndated);
  if (showUndated) {
    const word = plural(p.undated, "запись", "записи", "записей");
    const seen = plural(p.undated, "видна", "видны", "видны");
    $("undated-hint").textContent =
      `${p.undated} ${word} без даты сбора — ${seen} только во «Всё время».`;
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
refresh(true);
setInterval(refresh, 2000);
