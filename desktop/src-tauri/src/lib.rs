use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, State};

mod registry;
mod tray;

use registry::{Period, Vacancy};

// ---------- paths ----------

fn repo_root() -> PathBuf {
    if let Ok(p) = std::env::var("HHRU_ROOT") {
        return PathBuf::from(p);
    }
    // desktop/src-tauri -> desktop -> repo root
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("cannot resolve repo root")
}

fn config_path() -> PathBuf {
    repo_root().join("config/config.yaml")
}

fn plist_path() -> PathBuf {
    repo_root().join("config/launchd.plist")
}

fn manual_log_path() -> PathBuf {
    repo_root().join("data/run-reports/app-manual.log")
}

fn auth_log_path() -> PathBuf {
    repo_root().join("data/run-reports/app-auth-check.log")
}

fn login_log_path() -> PathBuf {
    repo_root().join("data/run-reports/app-login.log")
}

fn last_run_path() -> PathBuf {
    repo_root().join("data/last-run.json")
}

/// Итог последней попытки прогона — его пишет `bin/hh-snipe-work`.
///
/// Прогоны по расписанию приложение не порождает и кода их возврата не видит;
/// а кондуктор и в поломку выходит нулём, потому что свою задачу — написать
/// отчёт — выполнил. Этот файл и есть единственный канал правды о прогоне.
fn run_status_path() -> PathBuf {
    repo_root().join("data/run-status.json")
}

fn responses_path() -> PathBuf {
    repo_root().join("data/responses.yaml")
}

fn registry_path() -> PathBuf {
    repo_root().join("data/vacancies-registry.yaml")
}

fn resume_path() -> PathBuf {
    repo_root().join("config/resume.md")
}

fn init_log_path() -> PathBuf {
    repo_root().join("data/run-reports/app-init.log")
}


// ---------- приглашения ----------
//
// Единственный счётчик панели, который приходит не из реестра вакансий, а от
// трекера откликов. Он здесь потому, что реестр описывает воронку ДО отклика —
// сколько нашли, сколько отсеяли, — и в день, когда рынок не дал ни одной новой
// вакансии, панель показывает нули, хотя главное событие дня уже случилось:
// работодатель позвал на собеседование.

#[derive(Deserialize)]
struct ResponseRecord {
    #[serde(default)]
    id: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    company: Option<String>,
    #[serde(default)]
    chat_id: Option<String>,
    #[serde(default)]
    has_new_messages: bool,
    #[serde(default)]
    last_message_at: Option<String>,
}

#[derive(Serialize)]
pub struct Invitation {
    id: String,
    title: Option<String>,
    company: Option<String>,
    /// Куда ведёт карточка. Чат работодателя, если он есть: отвечают на
    /// приглашение там, а не на странице вакансии.
    url: String,
    /// Последнее сообщение работодателя, миллисекунды эпохи.
    at: Option<i64>,
    unread: bool,
}

#[derive(Serialize)]
pub struct Invitations {
    count: i64,
    /// Самое давнее письмо работодателя среди приглашений — миллисекунды эпохи.
    /// Именно оно показывает, сколько человек уже тянет с ответом.
    oldest_at: Option<i64>,
    items: Vec<Invitation>,
}

/// Приглашения, ждущие ответа. `None` — файл не прочитался: показать ноль
/// значило бы соврать молчанием ровно в том месте, ради которого счётчик и
/// заведён.
fn invitations() -> Option<Invitations> {
    let raw = std::fs::read_to_string(responses_path()).ok()?;
    let items: Vec<ResponseRecord> = serde_yaml::from_str(&raw).ok()?;

    let mut out = Vec::new();
    let mut oldest: Option<i64> = None;
    for r in items.iter().filter(|r| r.state == "interview") {
        let at = r
            .last_message_at
            .as_deref()
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| t.timestamp_millis());
        if let Some(ms) = at {
            oldest = Some(oldest.map_or(ms, |o: i64| o.min(ms)));
        }
        out.push(Invitation {
            url: match r.chat_id.as_deref() {
                Some(chat) if !chat.is_empty() => format!("https://chatik.hh.ru/chat/{chat}"),
                _ => format!("https://hh.ru/vacancy/{}", r.id),
            },
            id: r.id.clone(),
            title: r.title.clone(),
            company: r.company.clone(),
            at,
            unread: r.has_new_messages,
        });
    }
    // Самое давнее сверху: список читают сверху вниз, а отвечать первым делом
    // нужно тому, кто ждёт дольше всех.
    out.sort_by_key(|i| i.at.unwrap_or(i64::MAX));
    Some(Invitations {
        count: out.len() as i64,
        oldest_at: oldest,
        items: out,
    })
}

/// Когда закончился последний прогон — по имени свежего отчёта.
///
/// Имя, а не время изменения файла: прогон называет отчёт своим стартовым
/// штампом в местном времени, и это та же величина, которую человек видит
/// внутри отчёта. Отчёт пишет КАЖДЫЙ прогон — и по расписанию, и ручной, и
/// догоняющий, — поэтому источник не зависит от того, было ли открыто
/// приложение.
fn last_run_at() -> Option<i64> {
    use chrono::{Local, NaiveDateTime, TimeZone};

    let mut best: Option<NaiveDateTime> = None;
    for entry in std::fs::read_dir(repo_root().join("data/run-reports")).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(stamp) = name.strip_suffix(".md") else { continue };
        let Ok(dt) = NaiveDateTime::parse_from_str(stamp, "%Y-%m-%dT%H-%M-%S") else { continue };
        if best.is_none_or(|b| dt > b) {
            best = Some(dt);
        }
    }
    Local.from_local_datetime(&best?).single().map(|t| t.timestamp_millis())
}

// ---------- run progress ----------

#[derive(Serialize)]
pub struct Progress {
    /// The counts describe the run happening now rather than a date window.
    since_run: bool,
    found: i64,
    analyzed: i64,
    matched: i64,
    skipped: i64,
    applied: i64,
    failed: i64,
    /// Every entry in the registry, whatever the selected window.
    total: i64,
}

/// Entries belonging to the selected window.
///
/// `Run` is not a date window: it is "everything this run has touched", which
/// covers both freshly collected vacancies and the backlog of `pending` entries
/// a run picks up from previous ones. Without a baseline — the app was started
/// after the last run — there is no run to speak of, so it reads as the whole
/// registry — there is nothing to show, and the panel says so.
fn select<'a>(items: &'a [Vacancy], period: Period, baseline: &Option<registry::Baseline>) -> Vec<&'a Vacancy> {
    match (period, baseline) {
        (Period::Run, Some(b)) => items.iter().filter(|v| !b.settled.contains(&v.id)).collect(),
        // Снимка нет — значит прогонов ещё не было. Показать весь реестр
        // означало бы соврать подписью окна; честнее пусто и объяснение в UI.
        (Period::Run, None) => Vec::new(),
        _ => {
            let cutoff = registry::cutoff(period, Utc::now());
            items.iter().filter(|v| registry::in_window(v, cutoff)).collect()
        }
    }
}

/// Снимок последнего прогона: из памяти, а если её нет — с диска.
///
/// Приложение открывают ПОСЛЕ прогона, чтобы посмотреть итоги, и к этому
/// моменту процесс обычно уже перезапущен. Пока снимок жил только в памяти,
/// окно «последний прогон» в этот момент молча показывало весь реестр.
fn run_snapshot(state: &RunState) -> Option<registry::Baseline> {
    let mut guard = state.baseline.lock().unwrap();
    if guard.is_none() {
        *guard = registry::load_baseline(&last_run_path());
    }
    guard.clone()
}

fn progress(state: &RunState, period: Period) -> Progress {
    let items = state.registry.load(&registry_path());
    let baseline = run_snapshot(state);

    let selected = select(&items, period, &baseline);
    let c = registry::counts(selected.into_iter());

    // Отклики в датских окнах считаются по дате ОТПРАВКИ, а не находки: прогон
    // разбирает и вчерашний бэклог, и отклик на позавчерашнюю вакансию —
    // сегодняшнее событие. От этого «откликов» может оказаться больше, чем
    // «разобрано», и это правда о дне, а не рассогласование.
    let applied = match period {
        Period::Run | Period::All => c.applied,
        _ => {
            let cutoff = registry::cutoff(period, Utc::now());
            items.iter().filter(|v| registry::applied_in_window(v, cutoff)).count() as i64
        }
    };

    Progress {
        since_run: period == Period::Run && baseline.is_some(),
        found: c.total,
        analyzed: c.matched + c.skipped + c.applied + c.failed,
        matched: c.matched,
        skipped: c.skipped,
        applied,
        failed: c.failed,
        total: items.len() as i64,
    }
}

const PIPELINE_BIN: &str = "bin/hh-snipe-work";

/// A GUI app launched from Finder inherits a bare PATH, so spawned processes
/// would not find `claude`, `node` or `npx`. Rebuild the usual login PATH.
fn path_env() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    format!("{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
}

// ---------- config view ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ConfigView {
    text: Vec<String>,
    salary: i64,
    currency_code: String,
    /// Списками, потому что hh.ru объединяет повторённый параметр по «или»:
    /// «3–6 лет ИЛИ более 6». Пустой список — фильтр не задан, и это ровно то
    /// «не указано», которого отдельным значением у площадки нет.
    experience: Vec<String>,
    work_format: Vec<String>,
    employment_form: Vec<String>,
    work_schedule_by_days: Vec<String>,
    working_hours: Vec<String>,
    only_with_salary: bool,
    salary_frequency: Vec<String>,
    salary_mode: Vec<String>,
    area: Vec<String>,
    professional_role: Vec<String>,
    industry: Vec<String>,
    education: Vec<String>,
    label: Vec<String>,
    search_field: Vec<String>,
    excluded_text: String,
    accept_temporary: bool,
    driver_license_types: Vec<String>,
    inclusiveness_types: Vec<String>,
    order_by: String,
    no_default_area: bool,
    enable_snippets: bool,
    search_period: i64,
    workers: i64,
    count: i64,
    letter_mode: String,
    /// Window the dashboard counts over: run | today | 3d | 7d | 30d | all.
    dashboard_period: String,
}

fn yaml_get<'a>(v: &'a serde_yaml::Value, path: &[&str]) -> Option<&'a serde_yaml::Value> {
    let mut cur = v;
    for key in path {
        cur = cur.get(key)?;
    }
    Some(cur)
}

/// Значение фильтра — списком. Одиночная строка читается как список из одного
/// элемента: так открываются конфиги, написанные до того, как фильтры стали
/// многозначными, и настройки не спотыкаются о чужой файл.
fn str_list(v: Option<serde_yaml::Value>) -> Vec<String> {
    match v {
        Some(serde_yaml::Value::Sequence(seq)) => {
            seq.iter().filter_map(|x| x.as_str().map(String::from)).collect()
        }
        Some(serde_yaml::Value::String(one)) if !one.is_empty() => vec![one],
        _ => Vec::new(),
    }
}

fn read_config_view() -> Result<ConfigView, String> {
    let raw = std::fs::read_to_string(config_path()).map_err(|e| e.to_string())?;
    let doc: serde_yaml::Value = serde_yaml::from_str(&raw).map_err(|e| e.to_string())?;

    let f = |p: &[&str]| yaml_get(&doc, p).cloned();
    let text = f(&["search", "filters", "text"])
        .and_then(|v| v.as_sequence().cloned())
        .map(|seq| {
            seq.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    Ok(ConfigView {
        text,
        salary: f(&["search", "filters", "salary"]).and_then(|v| v.as_i64()).unwrap_or(0),
        currency_code: f(&["search", "filters", "currency_code"]).and_then(|v| v.as_str().map(String::from)).unwrap_or_default(),
        experience: str_list(f(&["search", "filters", "experience"])),
        work_format: str_list(f(&["search", "filters", "work_format"])),
        employment_form: str_list(f(&["search", "filters", "employment_form"])),
        work_schedule_by_days: str_list(f(&["search", "filters", "work_schedule_by_days"])),
        working_hours: str_list(f(&["search", "filters", "working_hours"])),
        salary_frequency: str_list(f(&["search", "filters", "salary_frequency"])),
        salary_mode: str_list(f(&["search", "filters", "salary_mode"])),
        area: str_list(f(&["search", "filters", "area"])),
        professional_role: str_list(f(&["search", "filters", "professional_role"])),
        industry: str_list(f(&["search", "filters", "industry"])),
        education: str_list(f(&["search", "filters", "education"])),
        label: str_list(f(&["search", "filters", "label"])),
        search_field: str_list(f(&["search", "filters", "search_field"])),
        driver_license_types: str_list(f(&["search", "filters", "driver_license_types"])),
        inclusiveness_types: str_list(f(&["search", "filters", "inclusiveness_types"])),
        only_with_salary: f(&["search", "filters", "only_with_salary"]).and_then(|v| v.as_bool()).unwrap_or(false),
        accept_temporary: f(&["search", "filters", "accept_temporary"]).and_then(|v| v.as_bool()).unwrap_or(false),
        excluded_text: f(&["search", "filters", "excluded_text"]).and_then(|v| v.as_str().map(String::from)).unwrap_or_default(),
        order_by: f(&["search", "filters", "order_by"]).and_then(|v| v.as_str().map(String::from)).unwrap_or_default(),
        no_default_area: f(&["search", "filters", "no_default_area"]).and_then(|v| v.as_bool()).unwrap_or(false),
        enable_snippets: f(&["search", "filters", "enable_snippets"]).and_then(|v| v.as_bool()).unwrap_or(false),
        search_period: f(&["search", "filters", "search_period"]).and_then(|v| v.as_i64()).unwrap_or(1),
        workers: f(&["defaults", "workers"]).and_then(|v| v.as_i64()).unwrap_or(1),
        count: f(&["defaults", "count"]).and_then(|v| v.as_i64()).unwrap_or(10),
        letter_mode: f(&["letter", "mode"])
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_else(|| "ai".into()),
        // The section is absent from configs written before this panel existed;
        // the first save adds it.
        dashboard_period: f(&["dashboard", "period"])
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_else(|| "run".into()),
    })
}

// ---------- comment-preserving YAML editing ----------

/// Split a simple YAML line into (content, comment) where comment starts at the
/// first `#` outside of quotes. Returns the comment with its leading whitespace.
fn split_comment(line: &str) -> (&str, &str) {
    let mut in_squote = false;
    let mut in_dquote = false;
    for (i, ch) in line.char_indices() {
        match ch {
            '\'' if !in_dquote => in_squote = !in_squote,
            '"' if !in_squote => in_dquote = !in_dquote,
            '#' if !in_squote && !in_dquote => {
                let start = line[..i].trim_end().len();
                return (&line[..start], &line[start..]);
            }
            _ => {}
        }
    }
    (line, "")
}

/// Top-level section of a config line ("search", "defaults", ...).
fn is_top_level_key(line: &str) -> Option<&str> {
    if line.starts_with(' ') || line.starts_with('#') || line.trim().is_empty() {
        return None;
    }
    line.split_once(':').map(|(k, _)| k.trim())
}

/// Line holding `key:` inside top-level `section`. `None` means it is absent;
/// more than one match is an error, because guessing which to edit would
/// silently corrupt the file.
fn find_key(lines: &[String], section: &str, key: &str) -> Result<Option<usize>, String> {
    let mut current_section = String::new();
    let mut hits = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if let Some(sec) = is_top_level_key(line) {
            current_section = sec.to_string();
        }
        if current_section == section && line.trim_start().starts_with(&format!("{key}:")) {
            hits.push(i);
        }
    }
    match hits.len() {
        0 => Ok(None),
        1 => Ok(Some(hits[0])),
        n => Err(format!("key `{section}.{key}`: found {n} matches, expected 1")),
    }
}

/// Replace the value of `key:` inside top-level `section`, preserving indent,
/// trailing comment and its column.
fn update_scalar(lines: &mut Vec<String>, section: &str, key: &str, new_value: &str) -> Result<(), String> {
    let i = find_key(lines, section, key)?
        .ok_or_else(|| format!("key `{section}.{key}`: found 0 matches, expected 1"))?;
    let old = &lines[i];
    let indent: String = old.chars().take_while(|c| c.is_whitespace()).collect();
    let (content, comment) = split_comment(old);
    let comment_col = if comment.is_empty() { 0 } else { content.len() + (old.len() - content.len() - comment.trim_start().len()) };
    let mut rebuilt = format!("{indent}{key}: {new_value}");
    if !comment.is_empty() {
        if rebuilt.len() + 1 < comment_col {
            rebuilt.push_str(&" ".repeat(comment_col - rebuilt.len()));
        } else {
            rebuilt.push(' ');
        }
        rebuilt.push_str(comment.trim_start());
    }
    lines[i] = rebuilt;
    Ok(())
}

/// Like `update_scalar`, but writes the key when it is not there yet: into an
/// existing section, or as a fresh section at the end of the file. Needed for
/// settings added after a user's config.yaml was written — refusing to save
/// because a section is missing would be a dead end for them.
fn upsert_scalar(
    lines: &mut Vec<String>,
    section: &str,
    key: &str,
    value: &str,
    heading: &str,
) -> Result<(), String> {
    if find_key(lines, section, key)?.is_some() {
        return update_scalar(lines, section, key, value);
    }
    if let Some(i) = lines.iter().position(|l| is_top_level_key(l) == Some(section)) {
        lines.insert(i + 1, format!("  {key}: {value}"));
        return Ok(());
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines.push(String::new());
    if !heading.is_empty() {
        lines.push(heading.to_string());
    }
    lines.push(format!("{section}:"));
    lines.push(format!("  {key}: {value}"));
    Ok(())
}

/// Как `update_scalar`, но для ключа внутри `search.filters`.
///
/// Общий `upsert_scalar` здесь не годится: ключа нет — он кладёт его сразу под
/// `search:` с отступом секции, то есть МИМО `filters:`, и пайплайн такого
/// фильтра не увидит. Нужен конфиг, написанный до появления этих фильтров:
/// отказывать в сохранении из-за отсутствующего ключа — тупик для человека.
fn upsert_filter(lines: &mut Vec<String>, key: &str, value: &str) -> Result<(), String> {
    if find_key(lines, "search", key)?.is_some() {
        return update_scalar(lines, "search", key, value);
    }
    let at = lines
        .iter()
        .position(|l| l.trim_start().starts_with("filters:"))
        .ok_or("в config.yaml нет search.filters")?;
    lines.insert(at + 1, format!("    {key}: {value}"));
    Ok(())
}

/// Replace the `- ...` entries directly under `search.filters.text:`.
fn update_text_list(lines: &mut Vec<String>, entries: &[String]) -> Result<(), String> {
    let mut current_section = String::new();
    let mut text_idx = None;
    for (i, line) in lines.iter().enumerate() {
        if let Some(sec) = is_top_level_key(line) {
            current_section = sec.to_string();
        }
        if current_section == "search" && line.trim_start().starts_with("text:") {
            text_idx = Some(i);
            break;
        }
    }
    let text_idx = text_idx.ok_or("search.filters.text not found")?;

    // consecutive `- ` lines right after text:
    let mut end = text_idx + 1;
    let mut entry_indent = None;
    while end < lines.len() {
        let t = lines[end].trim_start();
        if t.starts_with("- ") || t == "-" {
            if entry_indent.is_none() {
                entry_indent = Some(
                    lines[end]
                        .chars()
                        .take_while(|c| c.is_whitespace())
                        .collect::<String>(),
                );
            }
            end += 1;
        } else {
            break;
        }
    }
    let indent = entry_indent.unwrap_or_else(|| {
        let base: String = lines[text_idx].chars().take_while(|c| c.is_whitespace()).collect();
        format!("{base}  ")
    });

    let new_lines: Vec<String> = entries
        .iter()
        .map(|e| format!("{indent}- \"{}\"", e.replace('\\', "\\\\").replace('"', "\\\"")))
        .collect();
    lines.splice(text_idx + 1..end, new_lines);
    Ok(())
}

/// Список в одну строку: `["a", "b"]`.
///
/// Именно в одну — `update_scalar` переписывает значение по месту строки
/// ключа, и многострочный блок (`- a` под ключом) он разорвал бы, оставив
/// висячие элементы от прежнего значения.
fn yaml_flow_list(items: &[String]) -> String {
    let inner: Vec<String> = items.iter().map(|s| format!("\"{s}\"")).collect();
    format!("[{}]", inner.join(", "))
}

/// Apply the view onto the original YAML text, preserving comments and layout.
/// Pure: no I/O, so it can be tested against the real config file.
fn render_config(original: &str, view: &ConfigView) -> Result<String, String> {
    let mut lines: Vec<String> = original.lines().map(String::from).collect();

    let queries: Vec<String> = view
        .text
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if queries.is_empty() {
        return Err("нужен хотя бы один поисковый запрос".into());
    }

    update_text_list(&mut lines, &queries)?;
    update_scalar(&mut lines, "search", "salary", &view.salary.to_string())?;
    update_scalar(&mut lines, "search", "currency_code", &format!("\"{}\"", view.currency_code))?;
    upsert_filter(&mut lines, "experience", &yaml_flow_list(&view.experience))?;
    upsert_filter(&mut lines, "work_format", &yaml_flow_list(&view.work_format))?;
    upsert_filter(&mut lines, "employment_form", &yaml_flow_list(&view.employment_form))?;
    upsert_filter(&mut lines, "work_schedule_by_days", &yaml_flow_list(&view.work_schedule_by_days))?;
    upsert_filter(&mut lines, "working_hours", &yaml_flow_list(&view.working_hours))?;
    upsert_filter(&mut lines, "salary_frequency", &yaml_flow_list(&view.salary_frequency))?;
    upsert_filter(&mut lines, "salary_mode", &yaml_flow_list(&view.salary_mode))?;
    upsert_filter(&mut lines, "area", &yaml_flow_list(&view.area))?;
    upsert_filter(&mut lines, "professional_role", &yaml_flow_list(&view.professional_role))?;
    upsert_filter(&mut lines, "industry", &yaml_flow_list(&view.industry))?;
    upsert_filter(&mut lines, "education", &yaml_flow_list(&view.education))?;
    upsert_filter(&mut lines, "label", &yaml_flow_list(&view.label))?;
    upsert_filter(&mut lines, "search_field", &yaml_flow_list(&view.search_field))?;
    upsert_filter(&mut lines, "driver_license_types", &yaml_flow_list(&view.driver_license_types))?;
    upsert_filter(&mut lines, "inclusiveness_types", &yaml_flow_list(&view.inclusiveness_types))?;
    upsert_filter(&mut lines, "only_with_salary", if view.only_with_salary { "true" } else { "false" })?;
    upsert_filter(&mut lines, "accept_temporary", if view.accept_temporary { "true" } else { "false" })?;
    upsert_filter(&mut lines, "excluded_text", &format!("\"{}\"", view.excluded_text))?;
    upsert_filter(&mut lines, "order_by", &format!("\"{}\"", view.order_by))?;
    update_scalar(&mut lines, "search", "no_default_area", if view.no_default_area { "true" } else { "false" })?;
    update_scalar(&mut lines, "search", "enable_snippets", if view.enable_snippets { "true" } else { "false" })?;
    update_scalar(&mut lines, "search", "search_period", &view.search_period.to_string())?;
    update_scalar(&mut lines, "defaults", "workers", &view.workers.to_string())?;
    update_scalar(&mut lines, "defaults", "count", &view.count.to_string())?;

    if !matches!(view.letter_mode.as_str(), "ai" | "template") {
        return Err(format!("letter.mode: ожидается ai|template, получено {}", view.letter_mode));
    }
    update_scalar(&mut lines, "letter", "mode", &view.letter_mode)?;

    if !Period::ALLOWED.contains(&view.dashboard_period.as_str()) {
        return Err(format!(
            "dashboard.period: ожидается {}, получено {}",
            Period::ALLOWED.join("|"),
            view.dashboard_period
        ));
    }
    upsert_scalar(
        &mut lines,
        "dashboard",
        "period",
        &view.dashboard_period,
        "# --- Дашборд приложения ---",
    )?;

    let mut out = lines.join("\n");
    if original.ends_with('\n') {
        out.push('\n');
    }

    // must still be valid YAML — otherwise the caller keeps the original file
    serde_yaml::from_str::<serde_yaml::Value>(&out)
        .map_err(|e| format!("итог невалиден, файл не тронут: {e}"))?;
    Ok(out)
}

fn write_config_view(view: &ConfigView) -> Result<(), String> {
    let path = config_path();
    let original = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let out = render_config(&original, view)?;
    std::fs::write(&path, out).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- schedule (launchd plist) ----------

/// Пункт расписания — либо час дня, либо периодичность.
///
/// launchd умеет и то, и другое, но по-разному: список часов живёт в
/// `StartCalendarInterval`, а периодичность — в `StartInterval`, и она там
/// ОДНА на агента. Отсюда правило ниже: времён сколько угодно, интервал один.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ScheduleEntry {
    Time { hour: u8, minute: u8 },
    Every { minutes: u32 },
}

/// Реже пяти минут запускать нельзя, и это не вкус. Прогон живёт минутами и
/// пишет в общий реестр: два наложившихся прогона подерутся за файл. Обёртка
/// теперь ещё и пропускает слот, если предыдущий прогон не закончился, но
/// нижняя граница нужна и здесь — иначе расписание молча вырождается в
/// «постоянно пропускаем».
const MIN_EVERY_MINUTES: u32 = 5;

fn read_schedule() -> Result<Vec<ScheduleEntry>, String> {
    let v = plist::Value::from_file(plist_path()).map_err(|e| e.to_string())?;
    let dict = v.as_dictionary().ok_or("plist: not a dict")?;
    let mut out = Vec::new();
    if let Some(arr) = dict.get("StartCalendarInterval").and_then(|x| x.as_array()) {
        for item in arr {
            if let Some(d) = item.as_dictionary() {
                let hour = d.get("Hour").and_then(|x| x.as_signed_integer()).unwrap_or(0) as u8;
                let minute = d.get("Minute").and_then(|x| x.as_signed_integer()).unwrap_or(0) as u8;
                out.push(ScheduleEntry::Time { hour, minute });
            }
        }
    }
    if let Some(secs) = dict.get("StartInterval").and_then(|x| x.as_signed_integer()) {
        // Секунды — единица launchd, минуты — единица человека. Округляем
        // вверх, чтобы 90 секунд не превратились в «каждые 1 мин» и не
        // сохранились обратно как 60.
        let minutes = ((secs.max(0) as u32) + 59) / 60;
        if minutes > 0 {
            out.push(ScheduleEntry::Every { minutes });
        }
    }
    Ok(out)
}

/// Разложить пункты расписания на то, чем их знает launchd: список часов дня и
/// одну периодичность. Отдельной функцией — чтобы правила проверялись тестом, а
/// не записью в настоящий plist с перезагрузкой агента.
fn split_schedule(entries: &[ScheduleEntry]) -> Result<(Vec<(u8, u8)>, Option<u32>), String> {
    if entries.is_empty() {
        return Err("нужно хотя бы одно время запуска или интервал".into());
    }

    let mut times: Vec<(u8, u8)> = Vec::new();
    let mut every: Option<u32> = None;
    for e in entries {
        match *e {
            ScheduleEntry::Time { hour, minute } => {
                if hour > 23 || minute > 59 {
                    return Err(format!("некорректное время {hour:02}:{minute:02}"));
                }
                times.push((hour, minute));
            }
            ScheduleEntry::Every { minutes } => {
                if minutes < MIN_EVERY_MINUTES {
                    return Err(format!(
                        "интервал меньше {MIN_EVERY_MINUTES} мин — прогоны начнут накладываться друг на друга"
                    ));
                }
                // launchd держит один `StartInterval` на агента: второй просто
                // затёр бы первый, и человек получил бы не то расписание,
                // которое видит на экране.
                if every.is_some() {
                    return Err("интервал может быть только один — часов дня можно сколько угодно".into());
                }
                every = Some(minutes);
            }
        }
    }
    times.sort_unstable();
    times.dedup();
    Ok((times, every))
}

fn write_schedule(entries: &[ScheduleEntry]) -> Result<String, String> {
    let (times, every) = split_schedule(entries)?;

    let path = plist_path();
    let v = plist::Value::from_file(&path).map_err(|e| e.to_string())?;
    let mut dict = v.as_dictionary().cloned().ok_or("plist: not a dict")?;

    // Ключ, под который пунктов не осталось, именно УДАЛЯЕТСЯ: оставленный от
    // прошлой правки, он продолжал бы будить агента в часы, которых человек на
    // экране уже не видит.
    if times.is_empty() {
        dict.remove("StartCalendarInterval");
    } else {
        let arr: Vec<plist::Value> = times
            .iter()
            .map(|&(hour, minute)| {
                let mut d = plist::Dictionary::new();
                d.insert("Hour".into(), plist::Value::Integer((hour as i64).into()));
                d.insert("Minute".into(), plist::Value::Integer((minute as i64).into()));
                plist::Value::Dictionary(d)
            })
            .collect();
        dict.insert("StartCalendarInterval".into(), plist::Value::Array(arr));
    }

    match every {
        Some(minutes) => {
            dict.insert(
                "StartInterval".into(),
                plist::Value::Integer(((minutes as i64) * 60).into()),
            );
        }
        None => {
            dict.remove("StartInterval");
        }
    }

    // config.yaml is the single source of truth for workers/count: scheduled
    // runs must not override them with CLI flags. `--verbose` stays, so the
    // scheduled log carries the same stage markers the progress view reads.
    let bin = repo_root().join(PIPELINE_BIN).to_string_lossy().into_owned();
    dict.insert(
        "ProgramArguments".into(),
        plist::Value::Array(vec![
            plist::Value::String(bin),
            plist::Value::String("--verbose".into()),
        ]),
    );

    plist::Value::Dictionary(dict)
        .to_file_xml(&path)
        .map_err(|e| e.to_string())?;

    // reload the launchd agent
    let out = Command::new("bash")
        .arg(repo_root().join("bin/install-schedule.sh"))
        .current_dir(repo_root())
        .output()
        .map_err(|e| e.to_string())?;
    let combined = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if !out.status.success() {
        return Err(format!("install-schedule.sh failed: {combined}"));
    }
    Ok(combined)
}

const AGENT_LABEL: &str = "com.hh-snipe-work";

/// Агент, догоняющий слоты, пропущенные из-за отсутствия сети (тёмное
/// пробуждение, закрытая крышка). Живёт и умирает вместе с основным.
const CATCHUP_AGENT_LABEL: &str = "com.hh-snipe-work.catchup";

/// Домен launchd текущего пользователя — `gui/<uid>`.
fn launchd_domain() -> String {
    let uid = Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    format!("gui/{uid}")
}

fn label_loaded(label: &str) -> bool {
    Command::new("launchctl")
        .args(["print", &format!("{}/{label}", launchd_domain())])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn agent_loaded() -> bool {
    label_loaded(AGENT_LABEL)
}

/// Включить или выключить запуск по расписанию.
///
/// Раньше строка «Планировщик» только сообщала состояние, а управлять им можно
/// было лишь из терминала. Включение переиспользует тот же скрипт, что и
/// установка расписания: он собирает plist под текущую машину и загружает
/// агента — дублировать эту логику в приложении значило бы завести второй
/// источник правды о том, как выглядит задача launchd.
fn set_agent_enabled(enabled: bool) -> Result<(), String> {
    if enabled {
        let out = Command::new("bash")
            .arg(repo_root().join("bin/install-schedule.sh"))
            .current_dir(repo_root())
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!(
                "не удалось включить расписание: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        return Ok(());
    }

    // Догоняющий снимается вместе с основным. Иначе выключенный планировщик
    // однажды всё равно запустил бы прогон: у догоняющего на руках могла
    // остаться отметка о слоте, пропущенном до выключения.
    let _ = Command::new("launchctl")
        .args([
            "bootout",
            &format!("{}/{CATCHUP_AGENT_LABEL}", launchd_domain()),
        ])
        .output();

    let out = Command::new("launchctl")
        .args(["bootout", &format!("{}/{AGENT_LABEL}", launchd_domain())])
        .output()
        .map_err(|e| e.to_string())?;
    // launchctl ругается, если агента уже нет — для нас это желаемый итог.
    if out.status.success() || !agent_loaded() {
        Ok(())
    } else {
        Err(format!(
            "не удалось выключить расписание: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

// ---------- pipeline run ----------

#[derive(Default)]
pub struct RunState {
    child: Mutex<Option<Child>>,
    last_exit: Mutex<Option<i32>>,
    auth_child: Mutex<Option<Child>>,
    auth_result: Mutex<Option<AuthResult>>,
    /// The manual hh.ru login started from the "Авторизация" button. Holds the
    /// browser window open, so it blocks runs and checks the same way a run
    /// does: all three want the one browser profile.
    login_child: Mutex<Option<Child>>,
    login_result: Mutex<Option<AuthResult>>,
    /// Registry snapshot taken when a run starts, so progress can be shown as
    /// "this run" rather than lifetime totals.
    baseline: Mutex<Option<registry::Baseline>>,
    /// Parsed registry, re-read only when the file actually changes.
    registry: registry::Cache,
    /// The `/hh:init` onboarding run started from "Set resume".
    init_child: Mutex<Option<Child>>,
    init_result: Mutex<Option<String>>,
    /// Was a scheduled run visible on the previous poll — the edge that tells
    /// us a launchd run started or finished while the app was open.
    prev_external: Mutex<bool>,
    /// A finished run waiting to be announced, consumed by the notifier.
    finish_pending: Mutex<Option<FinishEvent>>,
}

#[derive(Clone, Copy)]
pub struct FinishEvent {
    scheduled: bool,
    exit: Option<i32>,
}

/// Watch the run edges: a start snapshots the registry (so progress and the
/// notification report this run, not lifetime totals), a finish queues the
/// notification. Called once per poll — the only place with side effects.
fn track_run_edges(state: &RunState, pipe: &PipelineStatus) {
    let mut prev_external = state.prev_external.lock().unwrap();
    if pipe.external && !*prev_external {
        {
        // Код выхода в памяти остался от ПРОШЛОГО прогона — того, что запустили
        // из приложения, возможно неделю назад. Прогон по расписанию своего
        // кода приложению не оставит (процесс не наш), и старый ноль склеился
        // бы со свежим временем в зелёное «завершён · сегодня в 09:02» —
        // ровно то, что приложение показывало 22.09 над нулями во всех
        // счётчиках. Чужой прогон начался — прошлый код больше не про него.
        *state.last_exit.lock().unwrap() = None;
        let snapshot = registry::baseline(&state.registry.load(&registry_path()));
        registry::save_baseline(&last_run_path(), &snapshot);
        *state.baseline.lock().unwrap() = Some(snapshot);
    }
    } else if !pipe.external && *prev_external {
        // Never overwrite a manual finish queued in the same poll: the tail of
        // a manual run can register as "external" for a single tick and would
        // otherwise produce a second, wrong notification.
        let mut pending = state.finish_pending.lock().unwrap();
        if pending.is_none() {
            *pending = Some(FinishEvent {
                scheduled: true,
                exit: None,
            });
        }
    }
    *prev_external = pipe.external;
}

/// Show a system notification for a run that just ended.
fn announce_finish(app: &tauri::AppHandle, event: FinishEvent, p: &Progress) {
    use tauri_plugin_notification::NotificationExt;

    let what = if event.scheduled { "Прогон по расписанию" } else { "Прогон" };
    // Запись обёртки идёт первой: код выхода знает только про наши прогоны, а
    // «завершён» над нулями счётчиков — та самая ложь, ради которой файл и
    // заведён.
    let (title, body) = match (run_status(), event.exit) {
        (Some(s), _) if s.state == "blocked" => (format!("{what} не запускался"), s.reason),
        (Some(s), _) if s.state == "broken" => (format!("{what} оборвался"), s.reason),
        (_, Some(code)) if code != 0 => (
            format!("{what} упал"),
            format!("Код выхода {code} — смотри лог прогона"),
        ),
        _ => (
            format!("{what} завершён"),
            format!(
                "Собрано {}, откликов {}, отсеяно {}",
                p.found, p.applied, p.skipped
            ),
        ),
    };

    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
}

// ---------- onboarding from a CV ----------

#[derive(Serialize)]
pub struct SetupStatus {
    /// Both private files exist, so the pipeline has what it needs.
    ready: bool,
    has_config: bool,
    has_resume: bool,
    running: bool,
    message: Option<String>,
}

fn setup_status(state: &RunState) -> SetupStatus {
    let mut guard = state.init_child.lock().unwrap();
    let mut running = false;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                let msg = if status.success() {
                    "Резюме импортировано".to_string()
                } else {
                    let log = std::fs::read_to_string(init_log_path()).unwrap_or_default();
                    let tail = log.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("");
                    format!("Импорт не удался: {}", tail.chars().take(120).collect::<String>())
                };
                *state.init_result.lock().unwrap() = Some(msg);
                *guard = None;
            }
            Ok(None) => running = true,
            Err(_) => *guard = None,
        }
    }
    let has_config = config_path().exists();
    let has_resume = resume_path().exists();
    SetupStatus {
        ready: has_config && has_resume,
        has_config,
        has_resume,
        running,
        message: state.init_result.lock().unwrap().clone(),
    }
}

/// Run `/hh:init <cv>` headlessly: it fills config.yaml and resume.md from the
/// CV. `auto` tells the command not to ask questions — the numeric preferences
/// (salary, queries, filters) are edited in this app's Settings tab anyway.
fn start_init(state: &RunState, cv: &std::path::Path) -> Result<(), String> {
    let log_path = init_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let child = Command::new("claude")
        .arg("-p")
        .arg(format!("/hh:init {} auto", cv.display()))
        .args([
            "--allowedTools",
            "Read,Write,Edit,Bash,Glob,Grep,Skill,ToolSearch",
            "--output-format",
            "text",
        ])
        .current_dir(repo_root())
        .env("PATH", path_env())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| format!("не удалось запустить claude: {e}"))?;

    *state.init_child.lock().unwrap() = Some(child);
    *state.init_result.lock().unwrap() = None;
    Ok(())
}

#[derive(Serialize, Clone, Debug)]
pub struct AuthResult {
    ok: bool,
    message: String,
}

#[derive(Serialize)]
pub struct AuthStatus {
    checking: bool,
    result: Option<AuthResult>,
}

/// Pull an `<OK> / <FAIL>` marker out of a script's log, newest line first.
///
/// Both the session check and the manual login report the same way — a marker
/// line plus a human-readable tail — so the reading is one function. The exit
/// code is only a fallback: a script that printed its verdict is believed over
/// its exit status, because the verdict carries the reason.
fn parse_marker_output(
    text: &str,
    exit_code: Option<i32>,
    markers: (&str, &str),
    defaults: (&str, &str),
) -> AuthResult {
    for line in text.lines().rev() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix(markers.0) {
            return AuthResult {
                ok: true,
                message: if rest.trim().is_empty() { defaults.0.into() } else { rest.trim().into() },
            };
        }
        if let Some(rest) = line.strip_prefix(markers.1) {
            return AuthResult {
                ok: false,
                message: if rest.trim().is_empty() { defaults.1.into() } else { rest.trim().into() },
            };
        }
    }
    AuthResult {
        ok: false,
        message: match exit_code {
            Some(c) => format!("проверка завершилась без ответа (код {c})"),
            None => "проверка завершилась без ответа".into(),
        },
    }
}

fn parse_auth_output(text: &str, exit_code: Option<i32>) -> AuthResult {
    parse_marker_output(
        text,
        exit_code,
        ("AUTH_OK", "AUTH_FAIL"),
        ("вход активен", "вход не найден"),
    )
}

fn parse_login_output(text: &str, exit_code: Option<i32>) -> AuthResult {
    parse_marker_output(
        text,
        exit_code,
        ("LOGIN_OK", "LOGIN_FAIL"),
        ("вход выполнен", "вход не выполнен"),
    )
}

fn auth_status(state: &RunState) -> AuthStatus {
    let mut guard = state.auth_child.lock().unwrap();
    let mut checking = false;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                let text = std::fs::read_to_string(auth_log_path()).unwrap_or_default();
                *state.auth_result.lock().unwrap() = Some(parse_auth_output(&text, status.code()));
                *guard = None;
            }
            Ok(None) => checking = true,
            Err(_) => *guard = None,
        }
    }
    AuthStatus {
        checking,
        result: state.auth_result.lock().unwrap().clone(),
    }
}

#[derive(Serialize)]
pub struct LoginStatus {
    running: bool,
    result: Option<AuthResult>,
}

fn login_status(state: &RunState) -> LoginStatus {
    let mut guard = state.login_child.lock().unwrap();
    let mut running = false;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                let text = std::fs::read_to_string(login_log_path()).unwrap_or_default();
                *state.login_result.lock().unwrap() = Some(parse_login_output(&text, status.code()));
                *guard = None;
            }
            Ok(None) => running = true,
            Err(_) => *guard = None,
        }
    }
    LoginStatus {
        running,
        result: state.login_result.lock().unwrap().clone(),
    }
}

#[derive(Deserialize, Serialize, Clone)]
pub struct RunStatus {
    /// `ok` — отработал, `blocked` — не запускался, `broken` — кончился плохо.
    state: String,
    /// Человеческая причина для не-`ok`. Время идёт рядом нарочно: человек мог
    /// войти сразу после пропущенного слота, и «нужен вход» без даты читалось
    /// бы как «нужен прямо сейчас» — снова неправда, только с другой стороны.
    reason: String,
    at: i64,
}

/// Отсутствие файла — это не «всё хорошо», а «сказать нечего»: прогон идёт
/// прямо сейчас или его прервали. Обёртка снимает файл на старте и пишет заново
/// в конце.
fn run_status() -> Option<RunStatus> {
    let raw = std::fs::read_to_string(run_status_path()).ok()?;
    let mut status: RunStatus = serde_json::from_str(&raw).ok()?;
    // Обёртка пишет секунды (`date +%s`), фронт везде считает в миллисекундах.
    status.at *= 1000;
    Some(status)
}

#[derive(Serialize)]
pub struct PipelineStatus {
    running: bool,
    external: bool,
    last_exit: Option<i32>,
    /// Чем кончилась последняя попытка прогона. Отдельно от `last_exit`: тот
    /// живёт в памяти и знает только про прогоны, запущенные из приложения.
    status: Option<RunStatus>,
}

fn pipeline_status(state: &RunState) -> PipelineStatus {
    let mut child_guard = state.child.lock().unwrap();
    let mut running = false;
    if let Some(child) = child_guard.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                *state.last_exit.lock().unwrap() = status.code();
                *state.finish_pending.lock().unwrap() = Some(FinishEvent {
                    scheduled: false,
                    exit: status.code(),
                });
                *child_guard = None;
            }
            Ok(None) => running = true,
            Err(_) => {
                *child_guard = None;
            }
        }
    }
    // a run started by launchd (not by us)
    let external = !running
        && Command::new("pgrep")
            .args(["-f", PIPELINE_BIN])
            .stdout(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    PipelineStatus {
        running,
        external,
        last_exit: *state.last_exit.lock().unwrap(),
        status: run_status(),
    }
}

// ---------- resume: when it was last raised ----------
//
// Читается из файла, который пишет шаг поднятия (`bin/touch-resume.sh`), а не
// спрашивается у hh.ru: панель опрашивает состояние раз в две секунды, и сеть в
// этом цикле означала бы под две тысячи запросов в час ради двух чисел, которые
// меняются раз в сутки.
//
// Отсюда `checked_at` в ответе: панель показывает не «как сейчас», а «что видел
// последний прогон», и обязана уметь это признать.

#[derive(Serialize, Deserialize)]
pub struct ResumeState {
    title: Option<String>,
    /// Миллисекунды эпохи — в таком виде их отдаёт hh.ru и читает панель.
    updated_at: Option<i64>,
    next_touch_at: Option<i64>,
    #[serde(default)]
    searchable: bool,
    #[serde(default)]
    checked_at: i64,
}

/// Отдельный агент, поднимающий резюме между прогонами.
///
/// Он существует потому, что частоты разные по своей природе: прогон стоит
/// запросов к модели и рассылает отклики, а поднятие — один HTTP-запрос.
/// Загонять их в одно расписание значило бы платить моделью за операцию ценой в
/// один запрос.
const TOUCH_AGENT_LABEL: &str = "com.hh-snipe-work.touch";

fn touch_plist_path() -> PathBuf {
    repo_root().join("config/launchd-touch.plist")
}

/// Как часто резюме поднимают, в секундах. `None` — агента нет или он выгружен,
/// и тогда поднимает только прогон.
///
/// Интервал читается из самого plist, а не из конфига приложения: launchd
/// исполняет plist, и второе число где-то ещё разошлось бы с ним в первый же
/// раз, когда файл поправят руками.
fn touch_interval_sec() -> Option<u64> {
    if !label_loaded(TOUCH_AGENT_LABEL) {
        return None;
    }
    let value = plist::Value::from_file(touch_plist_path()).ok()?;
    let secs = value.as_dictionary()?.get("StartInterval")?.as_signed_integer()?;
    u64::try_from(secs).ok().filter(|s| *s > 0)
}

/// Когда агент поднятия срабатывал в последний раз, миллисекунды эпохи.
///
/// Берётся из времени изменения его лога: launchd дописывает туда вывод на
/// каждом срабатывании, а время СЛЕДУЮЩЕГО не отдаёт вовсе — `launchctl print`
/// показывает только интервал. Отсчитывать же от последнего поднятия нельзя:
/// поднять резюме мог и прогон, и рука, а интервал агента к ним не привязан.
fn touch_agent_last_run() -> Option<i64> {
    let meta = std::fs::metadata(repo_root().join("data/run-reports/touch.log")).ok()?;
    let secs = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis();
    i64::try_from(secs).ok()
}

fn resume_state_path() -> PathBuf {
    repo_root().join("data/resume-state.json")
}

/// `None` — файла нет или он не разобрался. Панель скажет об этом словами:
/// пустое место читалось бы как «резюме в порядке».
fn read_resume_state() -> Option<ResumeState> {
    let raw = std::fs::read_to_string(resume_state_path()).ok()?;
    serde_json::from_str(&raw).ok()
}

// ---------- state for the UI ----------

#[derive(Serialize)]
pub struct AppState {
    config: Option<ConfigView>,
    config_error: Option<String>,
    config_mtime: u64,
    schedule: Vec<ScheduleEntry>,
    schedule_error: Option<String>,
    agent_loaded: bool,
    pipeline: PipelineStatus,
    auth: AuthStatus,
    login: LoginStatus,
    progress: Progress,
    setup: SetupStatus,
    /// Lets the front end re-request the vacancy list only when the registry
    /// actually changed, instead of shipping it on every two-second poll.
    registry_mtime: u64,
    resume: Option<ResumeState>,
    /// Приглашения на собеседование — из данных трекера, а не реестра.
    invitations: Option<Invitations>,
    /// Конец последнего прогона, миллисекунды эпохи.
    last_run_at: Option<i64>,
    /// Интервал агента поднятия, секунды. Панель считает по нему, когда резюме
    /// поднимут в следующий раз.
    touch_interval_sec: Option<u64>,
    /// Последнее срабатывание того же агента — точка отсчёта интервала.
    touch_last_run: Option<i64>,
}

#[tauri::command]
fn get_state(app: tauri::AppHandle, state: State<RunState>) -> AppState {
    let (config, config_error) = match read_config_view() {
        Ok(c) => (Some(c), None),
        Err(e) => (None, Some(e)),
    };
    let (schedule, schedule_error) = match read_schedule() {
        Ok(s) => (s, None),
        Err(e) => (Vec::new(), Some(e)),
    };
    let config_mtime = std::fs::metadata(config_path())
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let pipeline = pipeline_status(&state);
    track_run_edges(&state, &pipeline);
    let period = config
        .as_ref()
        .map(|c| Period::parse(&c.dashboard_period))
        .unwrap_or(Period::Run);
    let progress = progress(&state, period);
    if let Some(event) = state.finish_pending.lock().unwrap().take() {
        announce_finish(&app, event, &progress);
    }
    AppState {
        config,
        config_error,
        config_mtime,
        schedule,
        schedule_error,
        agent_loaded: agent_loaded(),
        resume: read_resume_state(),
        invitations: invitations(),
        last_run_at: last_run_at(),
        touch_interval_sec: touch_interval_sec(),
        touch_last_run: touch_agent_last_run(),
        pipeline,
        auth: auth_status(&state),
        login: login_status(&state),
        progress,
        setup: setup_status(&state),
        registry_mtime: registry::mtime_secs(&registry_path()),
    }
}

/// Vacancies of the selected window, newest first.
///
/// Kept out of `get_state` on purpose: the whole list is tens of kilobytes of
/// JSON and the panel polls twice a second-ish. The front end calls this when
/// the filter changes or `registry_mtime` moves.
#[tauri::command]
fn get_vacancies(period: String, status: String, state: State<RunState>) -> Vec<Vacancy> {
    const MAX_ROWS: usize = 300;

    let items = state.registry.load(&registry_path());
    let baseline = run_snapshot(&state);

    let mut out: Vec<Vacancy> = select(&items, Period::parse(&period), &baseline)
        .into_iter()
        .filter(|v| match status.as_str() {
            "applied" => v.status == "applied",
            // "отсеяно" — всё, что до отклика не дошло, включая сорвавшиеся
            "skipped" => matches!(v.status.as_str(), "skipped" | "failed"),
            _ => true,
        })
        .cloned()
        .collect();

    out.reverse(); // реестр дописывается в конец — новые наверх
    out.truncate(MAX_ROWS);
    out
}

/// Адрес, который панели позволено открыть.
///
/// И реестр, и файл откликов пишутся агентом, поэтому ссылка оттуда — не
/// доверенный ввод: отдать системному `open` произвольную строку значит
/// выполнить то, что в ней названо. Проходят ровно две формы, на которые
/// списки панели законно ссылаются: карточка вакансии и чат отклика — в чате
/// отвечают на приглашение.
fn is_allowed_url(url: &str) -> bool {
    let tail = url
        .strip_prefix("https://hh.ru/vacancy/")
        .or_else(|| url.strip_prefix("https://chatik.hh.ru/chat/"));
    let Some(id) = tail else { return false };
    !id.is_empty() && id.chars().all(|c| c.is_ascii_digit())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !is_allowed_url(&url) {
        return Err(format!("недопустимый адрес: {url}"));
    }
    Command::new("open")
        .arg(&url)
        .status()
        .map_err(|e| e.to_string())
        .and_then(|s| if s.success() { Ok(()) } else { Err("open failed".into()) })
}

/// "Set resume": pick a CV, then let `/hh:init` write config.yaml + resume.md.
#[tauri::command]
fn set_resume(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    if app.state::<RunState>().init_child.lock().unwrap().is_some() {
        return Err("импорт резюме уже идёт".into());
    }

    // Non-blocking: the picker must not stall the main thread.
    app.dialog()
        .file()
        .set_title("Select your resume")
        .add_filter("Resume", &["pdf", "docx", "doc", "rtf", "md", "txt"])
        .pick_file(move |picked| {
            let Some(file) = picked else { return }; // cancelled
            let state = app.state::<RunState>();
            let path = match file.into_path() {
                Ok(p) => p,
                Err(_) => return,
            };
            if let Err(e) = start_init(&state, &path) {
                *state.init_result.lock().unwrap() = Some(e);
            }
        });
    Ok(())
}

#[tauri::command]
fn check_auth(state: State<RunState>) -> Result<(), String> {
    if state.auth_child.lock().unwrap().is_some() {
        return Err("проверка уже идёт".into());
    }
    if state.login_child.lock().unwrap().is_some() {
        return Err("идёт вход — окно браузера держит профиль".into());
    }
    let pipe = pipeline_status(&state);
    if pipe.running || pipe.external {
        return Err("пайплайн выполняется — профиль браузера занят".into());
    }

    let log_path = auth_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let child = Command::new("bash")
        .arg(repo_root().join("bin/check-auth.sh"))
        .current_dir(repo_root())
        .env("PATH", path_env())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;

    *state.auth_child.lock().unwrap() = Some(child);
    *state.auth_result.lock().unwrap() = None;
    Ok(())
}

/// Manual hh.ru login: opens a real browser window and waits for the human.
///
/// Deliberately a window — the password is typed by a person, and this is the
/// one place in the project where a window belongs. Everything else runs
/// headless. The script closes the window itself once the session is confirmed,
/// because an open window keeps the browser profile locked.
#[tauri::command]
fn login(state: State<RunState>) -> Result<(), String> {
    if state.login_child.lock().unwrap().is_some() {
        return Err("вход уже идёт — окно браузера открыто".into());
    }
    if state.auth_child.lock().unwrap().is_some() {
        return Err("идёт проверка сессии — подожди пару секунд".into());
    }
    let pipe = pipeline_status(&state);
    if pipe.running || pipe.external {
        return Err("пайплайн выполняется — профиль браузера занят".into());
    }

    let log_path = login_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let child = Command::new("bash")
        .arg(repo_root().join("bin/login.sh"))
        .current_dir(repo_root())
        .env("PATH", path_env())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;

    *state.login_child.lock().unwrap() = Some(child);
    *state.login_result.lock().unwrap() = None;
    Ok(())
}

#[tauri::command]
fn save_config(view: ConfigView) -> Result<(), String> {
    write_config_view(&view)
}

#[tauri::command]
fn save_schedule(entries: Vec<ScheduleEntry>) -> Result<String, String> {
    write_schedule(&entries)
}

#[tauri::command]
fn set_schedule_enabled(enabled: bool) -> Result<(), String> {
    set_agent_enabled(enabled)
}

#[tauri::command]
fn run_now(dry: bool, state: State<RunState>) -> Result<(), String> {
    let status = pipeline_status(&state);
    if status.running || status.external {
        return Err("пайплайн уже выполняется".into());
    }
    // Открытое окно входа держит тот самый профиль, которым пойдёт прогон:
    // стартуй мы сейчас, сбор упал бы с «профиль занят».
    if state.login_child.lock().unwrap().is_some() {
        return Err("идёт вход — закончи в окне браузера".into());
    }
    let log_path = manual_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let mut cmd = Command::new(repo_root().join(PIPELINE_BIN));
    cmd.arg("--verbose");
    if dry {
        cmd.arg("--dry-run");
    }
    cmd.current_dir(repo_root())
        .env("PATH", path_env())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0); // own group so stop_run can kill the whole tree
    }
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    *state.child.lock().unwrap() = Some(child);
    *state.last_exit.lock().unwrap() = None;
    // Snapshot the registry so progress reads as "this run", not lifetime.
    {
        let snapshot = registry::baseline(&state.registry.load(&registry_path()));
        registry::save_baseline(&last_run_path(), &snapshot);
        *state.baseline.lock().unwrap() = Some(snapshot);
    }
    Ok(())
}

#[tauri::command]
fn stop_run(state: State<RunState>) -> Result<(), String> {
    let mut guard = state.child.lock().unwrap();

    if let Some(child) = guard.as_mut() {
        let pid = child.id();
        // negative pid -> the whole process group we started
        let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
        let _ = child.wait();
        *guard = None;
    } else {
        // A run we do not own: started by launchd, from a terminal, or before
        // this app process existed. Killing the wrapper alone would orphan the
        // `claude` child and it would keep applying — so end both.
        drop(guard);
        let killed = [PIPELINE_BIN, "claude -p /hh:run"]
            .iter()
            .map(|pattern| {
                Command::new("pkill")
                    .args(["-TERM", "-f", pattern])
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            })
            .any(|hit| hit);
        if !killed {
            return Err("активных прогонов не найдено".into());
        }
    }

    // The user asked for this: do not announce it as a finished run.
    *state.finish_pending.lock().unwrap() = None;
    *state.prev_external.lock().unwrap() = false;
    Ok(())
}

#[tauri::command]
fn open_config() -> Result<(), String> {
    Command::new("open")
        .arg(config_path())
        .status()
        .map_err(|e| e.to_string())
        .and_then(|s| if s.success() { Ok(()) } else { Err("open failed".into()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Расписание: часов дня сколько угодно, интервал один и не чаще пяти
    /// минут. Проверяется разбор, а не запись, — писать настоящий plist в
    /// тесте значило бы перезагружать агент пользователя.
    #[test]
    fn schedule_rules() {
        use ScheduleEntry::*;

        let (times, every) = split_schedule(&[
            Time { hour: 20, minute: 0 },
            Time { hour: 9, minute: 0 },
            Time { hour: 9, minute: 0 },
            Every { minutes: 60 },
        ])
        .expect("смешанное расписание допустимо");
        assert_eq!(times, vec![(9, 0), (20, 0)], "часы сортируются и дедуплицируются");
        assert_eq!(every, Some(60));

        assert!(split_schedule(&[]).is_err(), "пустое расписание — ошибка");
        assert!(
            split_schedule(&[Every { minutes: 30 }, Every { minutes: 60 }]).is_err(),
            "второй интервал launchd просто затёр бы первый"
        );
        assert!(
            split_schedule(&[Every { minutes: MIN_EVERY_MINUTES - 1 }]).is_err(),
            "интервал ниже порога — прогоны наложатся"
        );
        assert!(split_schedule(&[Time { hour: 24, minute: 0 }]).is_err(), "24 часа не бывает");

        // Только интервал, без часов дня — законное расписание.
        let (times, every) = split_schedule(&[Every { minutes: MIN_EVERY_MINUTES }]).unwrap();
        assert!(times.is_empty());
        assert_eq!(every, Some(MIN_EVERY_MINUTES));
    }

    /// Итог прогона пишет shell (`bin/hh-snipe-work`), а читает Rust — две
    /// независимые реализации одного файла. Ровно на таком стыке проект уже
    /// расходился однажды (поля реестра, см. `tests/run-contract.mjs`), поэтому
    /// он закрыт с обеих сторон: разбор образца и проверка, что скрипт всё ещё
    /// пишет те же ключи и те же состояния.
    #[test]
    fn run_status_parses_what_the_wrapper_writes() {
        let sample = "{\n  \"at\": 1790059037,\n  \"state\": \"broken\",\n  \"reason\": \"сессия hh.ru умерла во время прогона\"\n}\n";
        let parsed: RunStatus = serde_json::from_str(sample).expect("итог не разобрался");
        assert_eq!(parsed.at, 1790059037);
        assert_eq!(parsed.state, "broken");
        assert!(parsed.reason.contains("умерла"));

        let script = std::fs::read_to_string(repo_root().join("bin/hh-snipe-work")).unwrap();
        assert!(script.contains(r#""at": %s"#), "обёртка перестала писать at");
        assert!(script.contains(r#""state": "%s""#), "обёртка перестала писать state");
        assert!(script.contains(r#""reason": "%s""#), "обёртка перестала писать reason");
        // Состояния, которые разбирает фронт и announce_finish.
        for state in ["ok", "blocked", "broken"] {
            assert!(
                script.contains(&format!("write_status {state}")),
                "обёртка больше не пишет состояние {state}"
            );
        }
    }

    const SAMPLE: &str = r#"# Конфигурация
search:
  base_url: "https://hh.ru/search/vacancy"
  filters:
    text:                        # поисковые запросы
      - "Laravel"
      - "Backend разработчик"

    salary: 2000                 # минимальная зарплата
    currency_code: "USD"
    search_period: 3 # искать за три сутки

defaults:
  workers: 1   # параллельных субагентов
  count: 20     # максимум вакансий
"#;

    fn lines(s: &str) -> Vec<String> {
        s.lines().map(String::from).collect()
    }

    #[test]
    fn scalar_update_keeps_comment_and_column() {
        let mut l = lines(SAMPLE);
        update_scalar(&mut l, "search", "salary", "3000").unwrap();
        let line = l.iter().find(|x| x.contains("salary:")).unwrap();
        assert_eq!(line, "    salary: 3000                 # минимальная зарплата");
    }

    #[test]
    fn scalar_update_inline_comment_without_padding() {
        let mut l = lines(SAMPLE);
        update_scalar(&mut l, "search", "search_period", "7").unwrap();
        let line = l.iter().find(|x| x.contains("search_period:")).unwrap();
        assert_eq!(line, "    search_period: 7 # искать за три сутки");
    }

    #[test]
    fn scalar_update_respects_section() {
        let mut l = lines(SAMPLE);
        update_scalar(&mut l, "defaults", "count", "5").unwrap();
        assert!(l.iter().any(|x| x.starts_with("  count: 5")));
        // a key that exists only in another section must error
        assert!(update_scalar(&mut l, "defaults", "salary", "1").is_err());
    }

    #[test]
    fn text_list_replaced_in_place() {
        let mut l = lines(SAMPLE);
        update_text_list(&mut l, &["PHP".into(), "Go \"backend\"".into()]).unwrap();
        let joined = l.join("\n");
        assert!(joined.contains("      - \"PHP\""));
        assert!(joined.contains("      - \"Go \\\"backend\\\"\""));
        assert!(!joined.contains("Laravel"));
        // the blank line and the following key survive
        assert!(joined.contains("\n\n    salary:"));
        // still valid YAML
        serde_yaml::from_str::<serde_yaml::Value>(&joined).unwrap();
    }

    /// The real config.yaml must survive a no-op edit byte-for-byte: every
    /// comment, blank line and column stays put. Guards against config drift.
    #[test]
    fn real_config_round_trips_unchanged() {
        let original = std::fs::read_to_string(config_path()).expect("config.yaml readable");
        let view = read_config_view().expect("config.yaml parses");
        let rendered = render_config(&original, &view).expect("render succeeds");
        assert_eq!(rendered, original, "no-op save must not alter config.yaml");
    }

    #[test]
    fn letter_mode_is_validated() {
        let view = read_config_view().unwrap();
        let bad = ConfigView { letter_mode: "magic".into(), ..view };
        let original = std::fs::read_to_string(config_path()).unwrap();
        assert!(render_config(&original, &bad).is_err());
    }

    #[test]
    fn run_window_covers_new_entries_and_backlog() {
        let before = registry::parse("- id: \"1\"\n  status: applied\n- id: \"2\"\n  status: pending\n");
        let base = Some(registry::baseline(&before));

        // the run finished the backlog entry (2) and collected a new one (3)
        let after = registry::parse(
            "- id: \"1\"\n  status: applied\n- id: \"2\"\n  status: skipped\n- id: \"3\"\n  status: applied\n",
        );
        let ids: Vec<&str> = select(&after, Period::Run, &base)
            .iter()
            .map(|v| v.id.as_str())
            .collect();
        assert_eq!(ids, ["2", "3"]);

        // Без снимка окно пустое, а не «весь реестр»: снимок теперь лежит на
        // диске и переживает перезапуск, поэтому его отсутствие означает ровно
        // одно — прогонов ещё не было. Показать всё значило бы соврать подписью.
        assert!(select(&after, Period::Run, &None).is_empty());
    }

    /// Снимок обязан переживать перезапуск приложения — иначе окно «последний
    /// прогон» врёт как раз тогда, когда его открывают: после прогона.
    #[test]
    fn run_snapshot_survives_a_restart() {
        let items = registry::parse("- id: \"1\"\n  status: applied\n- id: \"2\"\n  status: pending\n");
        let snapshot = registry::baseline(&items);

        let file = std::env::temp_dir().join("hh-snipe-work-test-last-run.json");
        registry::save_baseline(&file, &snapshot);
        let restored = registry::load_baseline(&file).expect("снимок читается обратно");
        let _ = std::fs::remove_file(&file);

        assert_eq!(restored.settled, snapshot.settled);
        assert!(restored.settled.contains("1"));
        assert!(!restored.settled.contains("2"), "pending не считается обработанным");
    }

    /// On the real registry: "всё время" holds everything, and a dated window
    /// holds only entries that carry a date. Undated entries must not silently
    /// leak into "today".
    #[test]
    fn real_registry_windows_agree_with_the_dates_present() {
        let items = registry::parse(&std::fs::read_to_string(registry_path()).unwrap());
        assert_eq!(select(&items, Period::All, &None).len(), items.len());

        let dated = items.iter().filter(|v| v.collected_at.is_some()).count();
        for window in ["today", "3d", "7d", "30d"] {
            let shown = select(&items, Period::parse(window), &None).len();
            assert!(
                shown <= dated,
                "окно {window} показало {shown} записей, а датированных всего {dated}"
            );
        }
    }

    #[test]
    fn upsert_writes_a_missing_section() {
        let mut l = lines(SAMPLE);
        upsert_scalar(&mut l, "dashboard", "period", "today", "# --- Дашборд ---").unwrap();
        let out = l.join("\n");
        assert!(out.contains("# --- Дашборд ---\ndashboard:\n  period: today"));
        // existing content untouched, and the result is still YAML
        assert!(out.contains("  workers: 1"));
        serde_yaml::from_str::<serde_yaml::Value>(&out).unwrap();
    }

    #[test]
    fn upsert_writes_a_missing_key_into_an_existing_section() {
        let mut l = lines(SAMPLE);
        upsert_scalar(&mut l, "defaults", "period", "3d", "").unwrap();
        let out = l.join("\n");
        assert!(out.contains("defaults:\n  period: 3d\n  workers: 1"));
        serde_yaml::from_str::<serde_yaml::Value>(&out).unwrap();
    }

    /// Once the key is there, upsert must behave exactly like update — comment
    /// and column intact, no second copy appended.
    #[test]
    fn upsert_updates_in_place_when_the_key_exists() {
        let mut l = lines(SAMPLE);
        upsert_scalar(&mut l, "search", "salary", "3000", "").unwrap();
        assert_eq!(
            l.iter().find(|x| x.contains("salary:")).unwrap(),
            "    salary: 3000                 # минимальная зарплата"
        );
        assert_eq!(l.iter().filter(|x| x.contains("salary:")).count(), 1);
    }

    /// Switching the window rewrites one value in config.yaml and nothing else:
    /// the trailing comment stays, the file stays valid, no duplicate key.
    #[test]
    fn switching_the_period_only_touches_its_own_line() {
        let original = std::fs::read_to_string(config_path()).unwrap();
        let view = ConfigView {
            dashboard_period: "7d".into(),
            ..read_config_view().unwrap()
        };
        let out = render_config(&original, &view).unwrap();

        assert_eq!(out.matches("  period:").count(), 1);
        assert!(out.contains("  period: 7d"));
        assert!(out.contains("# run | today"), "комментарий к ключу пропал");
        assert_eq!(
            out.lines().count(),
            original.lines().count(),
            "правка значения не должна менять число строк"
        );
        serde_yaml::from_str::<serde_yaml::Value>(&out).unwrap();
    }

    #[test]
    fn dashboard_period_is_validated() {
        let view = read_config_view().unwrap();
        let bad = ConfigView { dashboard_period: "вчера".into(), ..view };
        let original = std::fs::read_to_string(config_path()).unwrap();
        assert!(render_config(&original, &bad).is_err());
    }

    /// The list links straight into the system `open`, and the registry it
    /// reads is written by an agent — anything but a vacancy address must die
    /// at the door.
    #[test]
    fn only_hh_vacancy_and_chat_urls_open() {
        assert!(is_allowed_url("https://hh.ru/vacancy/134213825"));
        // Чат отклика — вторая разрешённая форма: в нём отвечают на приглашение.
        assert!(is_allowed_url("https://chatik.hh.ru/chat/5608149185"));
        assert!(!is_allowed_url("https://hh.ru/vacancy/"));
        assert!(!is_allowed_url("https://chatik.hh.ru/chat/"));
        assert!(!is_allowed_url("https://hh.ru/vacancy/12?x=1"));
        assert!(!is_allowed_url("https://chatik.hh.ru/chat/12/../../etc"));
        assert!(!is_allowed_url("https://evil.example/vacancy/1"));
        // Поддомен не должен пролезать подстрокой.
        assert!(!is_allowed_url("https://chatik.hh.ru.evil.example/chat/1"));
        assert!(!is_allowed_url("http://hh.ru/vacancy/1"));
        assert!(!is_allowed_url("file:///etc/passwd"));
        assert!(!is_allowed_url("-a/Calculator"));
    }

    #[test]
    fn split_comment_ignores_hash_in_quotes() {
        let (content, comment) = split_comment(r#"  url: "http://x#y" # real"#);
        assert_eq!(content, r#"  url: "http://x#y""#);
        assert_eq!(comment.trim_start(), "# real");
    }
}

#[tauri::command]
fn hide_window(app: tauri::AppHandle) {
    tray::hide_main(&app);
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

pub fn run() {
    let builder = tauri::Builder::default();
    // A non-activating NSPanel takes keyboard focus without activating the
    // app, so macOS never switches Spaces to follow it (Spotlight approach).
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(RunState::default())
        .setup(|app| {
            // Pure menu-bar app: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            tray::setup(app)?;

            #[cfg(target_os = "macos")]
            #[allow(deprecated)] // the plugin's API still takes the cocoa type
            {
                use tauri_nspanel::cocoa::appkit::NSWindowCollectionBehavior;
                use tauri_nspanel::{panel_delegate, WebviewWindowExt as _};

                let w = app
                    .get_webview_window("main")
                    .expect("main window must exist");

                // Native translucent material under the UI. State must be
                // forced Active: a non-activating panel is never "active" in
                // AppKit terms and the material would render flat.
                let _ = window_vibrancy::apply_vibrancy(
                    &w,
                    window_vibrancy::NSVisualEffectMaterial::Popover,
                    Some(window_vibrancy::NSVisualEffectState::Active),
                    Some(16.0),
                );

                let panel = w.to_panel().expect("failed to convert window to panel");
                panel.set_level(4); // NSFloatingWindowLevel
                panel.set_style_mask(1 << 7); // NSWindowStyleMaskNonActivatingPanel
                panel.set_collection_behaviour(
                    NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces
                        | NSWindowCollectionBehavior::NSWindowCollectionBehaviorFullScreenAuxiliary,
                );

                // Popover behavior: hide when focus leaves. The delayed
                // keyWindow check keeps our own dialogs from closing it.
                let delegate = panel_delegate!(HhJobsPanelDelegate {
                    window_did_resign_key
                });
                let handle = app.handle().clone();
                delegate.set_listener(Box::new(move |name: String| {
                    if name != "window_did_resign_key" {
                        return;
                    }
                    let handle = handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(150));
                        let h = handle.clone();
                        let _ = handle.run_on_main_thread(move || {
                            use objc2::MainThreadMarker;
                            use objc2_app_kit::NSApplication;
                            let Some(mtm) = MainThreadMarker::new() else {
                                return;
                            };
                            if NSApplication::sharedApplication(mtm).keyWindow().is_none() {
                                tray::hide_main(&h);
                            }
                        });
                    });
                }));
                panel.set_delegate(delegate);
            }

            tray::make_windows_join_all_spaces(app.handle());
            tray::show_main(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            check_auth,
            login,
            set_resume,
            save_config,
            save_schedule,
            set_schedule_enabled,
            run_now,
            stop_run,
            get_vacancies,
            open_config,
            open_url,
            hide_window,
            quit_app
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    tray::hide_main(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building hh-snipe-work")
        .run(|_app_handle, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                tray::show_main(_app_handle);
            }
        });
}


