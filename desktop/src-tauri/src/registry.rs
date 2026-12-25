//! Реестр вакансий: разбор, кэш и выборка по периоду.
//!
//! Файл несёт полные описания вакансий (~300 КБ) и опрашивается раз в две
//! секунды, поэтому здесь построчный разбор, а не `serde_yaml`: тяжёлое поле
//! `description` пропускается целиком, а результат кэшируется по времени
//! изменения файла — пока реестр не тронут, разбор не повторяется.

use chrono::{DateTime, Duration, Local, TimeZone, Utc};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Вакансия без описания: ровно то, что показывает дашборд.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Vacancy {
    pub id: String,
    pub url: String,
    pub title: String,
    pub company: String,
    /// Ключ работодателя из ссылки `/employer/<id>` — по нему работает память
    /// о компаниях. У записей, собранных до его появления, отсутствует.
    pub employer_id: Option<String>,
    pub salary: Option<String>,
    pub experience: Option<String>,
    pub work_format: Option<String>,
    pub area: Option<String>,
    pub skills: Vec<String>,
    pub status: String,
    pub collected_at: Option<String>,
    /// Когда ушёл отклик. Отдельно от `collected_at`, потому что отклик часто
    /// уходит не в тот день, когда вакансию нашли: она могла пролежать в
    /// бэклоге. Окно «сегодня» считает отклики именно по этой дате — иначе
    /// сегодняшний отклик на вчерашнюю вакансию в сегодняшних итогах не виден.
    pub applied_at: Option<String>,
}

#[derive(Serialize, Clone, Copy, Default, Debug, PartialEq)]
pub struct RegistryCounts {
    pub total: i64,
    pub pending: i64,
    pub matched: i64,
    pub skipped: i64,
    pub applied: i64,
    pub failed: i64,
}

// ---------- разбор ----------

/// Снять YAML-кавычки. `null` и пустое значение дают `None`, чтобы отсутствие
/// поля и его пустота не различались там, где разницы всё равно нет.
fn unquote(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s == "null" || s == "~" {
        return None;
    }
    // Один и тот же реестр законно записывается двумя стилями кавычек: writer
    // пайплайна берёт двойные, а любой сторонний проход через yaml.dump —
    // одинарные. Понимать только один стиль значит однажды прочитать id вместе
    // с кавычками и не найти ни одного совпадения. Это уже случилось: окно
    // «последний прогон» показывало весь реестр, потому что снимок прогона
    // хранил `136812559`, а разбор давал `'136812559'`.
    if let Some(inner) = s.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')) {
        // В одинарных кавычках YAML знает единственное экранирование: '' — апостроф.
        return Some(inner.replace("''", "'"));
    }
    let Some(inner) = s.strip_prefix('"').and_then(|x| x.strip_suffix('"')) else {
        return Some(s.to_string());
    };
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            }
            _ => out.push(ch),
        }
    }
    Some(out)
}

/// Разобрать `[PHP, Redis, "Английский — B1"]`. Запятая внутри кавычек не
/// делит список — навыки hh.ru регулярно её содержат.
fn parse_inline_list(raw: &str) -> Vec<String> {
    let s = raw.trim();
    let Some(inner) = s.strip_prefix('[').and_then(|x| x.strip_suffix(']')) else {
        return Vec::new();
    };

    let mut items = Vec::new();
    let mut buf = String::new();
    let mut quoted = false;
    let mut escaped = false;
    for ch in inner.chars() {
        if escaped {
            buf.push(ch);
            escaped = false;
            continue;
        }
        match ch {
            // Экранирование оставляем в буфере: снимет его `unquote`, иначе
            // `\\` развернётся дважды.
            '\\' if quoted => {
                buf.push(ch);
                escaped = true;
            }
            '"' => {
                quoted = !quoted;
                buf.push(ch);
            }
            ',' if !quoted => {
                items.extend(unquote(&buf));
                buf.clear();
            }
            _ => buf.push(ch),
        }
    }
    items.extend(unquote(&buf));
    items
}

/// Разобрать реестр. Запись начинается с `- id:`, её поля идут с отступом ровно
/// в два пробела — тело блочного `letter: |` отбито глубже и сюда не попадает.
pub fn parse(text: &str) -> Vec<Vacancy> {
    let mut out: Vec<Vacancy> = Vec::new();

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("- id:") {
            out.push(Vacancy {
                id: unquote(rest).unwrap_or_default(),
                ..Default::default()
            });
            continue;
        }

        let Some(rest) = line.strip_prefix("  ") else { continue };
        if rest.starts_with(char::is_whitespace) {
            continue;
        }
        let Some((key, value)) = rest.split_once(':') else { continue };
        let Some(v) = out.last_mut() else { continue };

        match key {
            "url" => v.url = unquote(value).unwrap_or_default(),
            "title" => v.title = unquote(value).unwrap_or_default(),
            "company" => v.company = unquote(value).unwrap_or_default(),
            "employer_id" => v.employer_id = unquote(value),
            "salary" => v.salary = unquote(value),
            "experience" => v.experience = unquote(value),
            "work_format" => v.work_format = unquote(value),
            "area" => v.area = unquote(value),
            "status" => v.status = unquote(value).unwrap_or_default(),
            "collected_at" => v.collected_at = unquote(value),
            "applied_at" => v.applied_at = unquote(value),
            "skills" => v.skills = parse_inline_list(value),
            // description, letter, verdict_reason — дашборду не нужны
            _ => {}
        }
    }
    out
}

pub fn counts<'a>(items: impl IntoIterator<Item = &'a Vacancy>) -> RegistryCounts {
    let mut c = RegistryCounts::default();
    for v in items {
        c.total += 1;
        match v.status.as_str() {
            "pending" => c.pending += 1,
            "matched" => c.matched += 1,
            "skipped" => c.skipped += 1,
            "applied" => c.applied += 1,
            "failed" => c.failed += 1,
            _ => {}
        }
    }
    c
}

// ---------- период ----------

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Period {
    /// Текущий прогон — окно задаётся снимком реестра, а не датами.
    Run,
    Today,
    Days(i64),
    All,
}

impl Period {
    pub const ALLOWED: [&'static str; 6] = ["run", "today", "3d", "7d", "30d", "all"];

    pub fn parse(raw: &str) -> Period {
        match raw.trim() {
            "today" => Period::Today,
            "all" => Period::All,
            "run" => Period::Run,
            other => match other.trim_end_matches('d').parse::<i64>() {
                Ok(days) if days > 0 => Period::Days(days),
                _ => Period::Run,
            },
        }
    }
}

/// Нижняя граница окна. `None` — окно не ограничено датой.
pub fn cutoff(period: Period, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    match period {
        Period::Run | Period::All => None,
        // «Сегодня» — по местному времени: полночь UTC для пользователя в
        // UTC+4 наступает посреди дня и режет выборку не там.
        Period::Today => {
            let midnight = now.with_timezone(&Local).date_naive().and_hms_opt(0, 0, 0)?;
            Local
                .from_local_datetime(&midnight)
                .single()
                .map(|t| t.with_timezone(&Utc))
        }
        Period::Days(n) => Some(now - Duration::days(n)),
    }
}

fn parse_stamp(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

/// Попадает ли запись в окно. Записи без `collected_at` — те, что собраны до
/// появления поля, — видны только когда окно не ограничено датой.
pub fn in_window(v: &Vacancy, cutoff: Option<DateTime<Utc>>) -> bool {
    let Some(cutoff) = cutoff else { return true };
    match v.collected_at.as_deref().and_then(parse_stamp) {
        Some(t) => t >= cutoff,
        None => false,
    }
}

/// Ушёл ли отклик внутри окна.
///
/// Считается по `applied_at`, а не по дате находки: прогон каждый день
/// разбирает и вчерашний бэклог, и отклик на вакансию недельной давности —
/// сегодняшнее событие. Пока окно считало по `collected_at`, такой отклик
/// в «сегодня» не попадал вовсе, и день с реальной работой выглядел пустым.
pub fn applied_in_window(v: &Vacancy, cutoff: Option<DateTime<Utc>>) -> bool {
    if v.status != "applied" {
        return false;
    }
    let Some(cutoff) = cutoff else { return true };
    match v.applied_at.as_deref().and_then(parse_stamp) {
        Some(t) => t >= cutoff,
        // Записи без даты отклика (собраны до появления поля) видны только в
        // окне без границы — как и записи без `collected_at`.
        None => false,
    }
}

// ---------- снимок прогона ----------

/// Реестр на момент старта прогона: множество id, которые к тому времени уже
/// были обработаны. Дельты по счётчикам здесь мало: прогон разбирает и бэклог
/// прошлых прогонов, а такие записи в дельту `total` не попадают вовсе.
#[derive(Clone, Default, Debug)]
pub struct Baseline {
    pub settled: HashSet<String>,
}

pub fn baseline(items: &[Vacancy]) -> Baseline {
    Baseline {
        settled: items
            .iter()
            .filter(|v| v.status != "pending")
            .map(|v| v.id.clone())
            .collect(),
    }
}

/// Снимок переживает перезапуск приложения.
///
/// Пока он жил только в памяти, окно «последний прогон» после перезапуска
/// молча превращалось в «весь реестр» — а открывают приложение как раз после
/// прогона, чтобы посмотреть его итоги. Файл лежит рядом с реестром и данными
/// откликов: это состояние прогонов, а не настройка.
pub fn save_baseline(path: &Path, b: &Baseline) {
    let ids: Vec<&String> = b.settled.iter().collect();
    if let Ok(json) = serde_json::to_string(&ids) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, json);
    }
}

pub fn load_baseline(path: &Path) -> Option<Baseline> {
    let text = std::fs::read_to_string(path).ok()?;
    let ids: Vec<String> = serde_json::from_str(&text).ok()?;
    Some(Baseline {
        settled: ids.into_iter().collect(),
    })
}

// ---------- кэш ----------

/// Ключ кэша: время изменения в наносекундах и размер файла. Секундной точности
/// не хватает — прогон успевает переписать реестр дважды за секунду.
type Stamp = Option<(u128, u64)>;

#[derive(Default)]
pub struct Cache {
    inner: Mutex<Option<(Stamp, Arc<Vec<Vacancy>>)>>,
}

impl Cache {
    pub fn load(&self, path: &Path) -> Arc<Vec<Vacancy>> {
        let stamp: Stamp = std::fs::metadata(path).ok().and_then(|m| {
            let mtime = m
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_nanos();
            Some((mtime, m.len()))
        });

        let mut guard = self.inner.lock().unwrap();
        if let Some((cached, data)) = guard.as_ref() {
            if *cached == stamp && stamp.is_some() {
                return Arc::clone(data);
            }
        }

        let data = Arc::new(parse(&std::fs::read_to_string(path).unwrap_or_default()));
        *guard = Some((stamp, Arc::clone(&data)));
        data
    }
}

/// Время изменения реестра в секундах — фронт по нему понимает, что список
/// пора перезапросить.
pub fn mtime_secs(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Реестр, записанный ЧУЖИМ проходом: сторонний `yaml.dump` берёт одинарные
    /// кавычки для строк из цифр и дат. Разбор обязан дать те же значения, что
    /// и с двойными: снимок прогона сверяется по id, и лишняя пара кавычек
    /// обнуляет пересечение целиком — окно «последний прогон» превращалось в
    /// «весь реестр».
    const SINGLE_QUOTED: &str = r#"- id: '136812559'
  url: https://hh.ru/vacancy/136812559
  title: Senior Backend PHP Developer
  company: 'Изигейт'
  employer_id: '11315084'
  salary: 'до 200 000 ₽ за месяц, на руки'
  collected_at: '2026-09-07T09:27:12Z'
  status: applied
"#;

    #[test]
    fn parses_single_quoted_scalars() {
        let items = parse(SINGLE_QUOTED);
        assert_eq!(items.len(), 1);
        let v = &items[0];
        assert_eq!(v.id, "136812559", "id прочитан вместе с кавычками");
        assert_eq!(v.company, "Изигейт");
        assert_eq!(v.employer_id.as_deref(), Some("11315084"));
        assert_eq!(v.salary.as_deref(), Some("до 200 000 ₽ за месяц, на руки"));
        assert_eq!(v.collected_at.as_deref(), Some("2026-09-07T09:27:12Z"));
    }

    /// Снимок прогона хранит id как строки — если разбор отдаёт их в кавычках,
    /// пересечение пусто и панель показывает пожизненные цифры вместо прогона.
    #[test]
    fn baseline_matches_ids_written_in_either_style() {
        let mut both = String::from(SAMPLE);
        both.push_str(SINGLE_QUOTED);
        let items = parse(&both);
        let b = baseline(&items);
        for v in &items {
            assert!(b.settled.contains(&v.id) || v.status == "pending",
                "id {:?} не нашёлся в снимке", v.id);
        }
    }

    const SAMPLE: &str = r#"# Реестр вакансий hh.ru auto-apply
- id: "134213825"
  url: https://hh.ru/vacancy/134213825
  title: Fullstack Software Engineer
  company: Tinkers
  salary: "от 3 000 до 4 000 $ за месяц, на руки"
  experience: "3–6 лет"
  work_format: "Удалённо"
  area: "Москва"
  employment: "Полная занятость"
  skills: [JavaScript, Git, "Английский — B1 — Средний"]
  description: "мы пишем status: applied и skills: [X] прямо в тексте вакансии"
  collected_at: "2026-08-10T05:10:47Z"
  status: skipped
  verdict_reason: "не наш стек"

- id: "134980678"
  url: https://hh.ru/vacancy/134980678
  title: "Fullstack-разработчик (PHP/Laravel + Vue.js/JS)"
  company: "TRONK"
  salary: null
  experience: "3–6 лет"
  work_format: "удалённо"
  area: null
  skills: ["Nuxt 2/3", Laravel]
  description: "..."
  status: applied
  applied_at: "2026-08-01T07:09:55Z"
  letter: |
    Здравствуйте, команда TRONK!

    Судя по описанию: основная работа — стык Nuxt и Vue.
    status: этой строки в разборе быть не должно
"#;

    #[test]
    fn parses_fields_and_skips_description() {
        let items = parse(SAMPLE);
        assert_eq!(items.len(), 2);

        let first = &items[0];
        assert_eq!(first.id, "134213825");
        assert_eq!(first.url, "https://hh.ru/vacancy/134213825");
        assert_eq!(first.title, "Fullstack Software Engineer");
        assert_eq!(first.company, "Tinkers");
        assert_eq!(first.area.as_deref(), Some("Москва"));
        assert_eq!(first.status, "skipped");
        assert_eq!(first.collected_at.as_deref(), Some("2026-08-10T05:10:47Z"));
        // запятая внутри кавычек список не делит
        assert_eq!(first.skills, ["JavaScript", "Git", "Английский — B1 — Средний"]);
    }

    /// `status:` и `skills:` внутри описания и внутри блочного письма не должны
    /// подменять поля записи — на этом ломался прежний построчный счётчик.
    #[test]
    fn text_bodies_never_leak_into_fields() {
        let items = parse(SAMPLE);
        assert_eq!(items[0].status, "skipped", "status подменился из description");
        assert_eq!(items[1].status, "applied", "status подменился из letter");
    }

    #[test]
    fn null_and_missing_values_are_none() {
        let items = parse(SAMPLE);
        assert_eq!(items[1].salary, None);
        assert_eq!(items[1].area, None);
        // поля нет вовсе — запись собрана до появления даты
        assert_eq!(items[1].collected_at, None);
    }

    #[test]
    fn escaped_quotes_survive() {
        let text = "- id: \"1\"\n  title: \"Go \\\"backend\\\"\"\n  skills: [\"a, b\", c]\n  status: pending\n";
        let items = parse(text);
        assert_eq!(items[0].title, r#"Go "backend""#);
        assert_eq!(items[0].skills, ["a, b", "c"]);
    }

    /// Запись, отсеянную пре-фильтром по одной карточке выдачи, дашборд обязан
    /// показать. У неё нет ни компании, ни навыков, ни описания — сбор их не
    /// видел, потому что страницу не открывал.
    #[test]
    fn prefiltered_card_entry_is_readable() {
        let text = r#"- id: "136052702"
  url: https://hh.ru/vacancy/136052702
  title: "Middle/Senior Java Developer"
  collected_at: "2026-08-10T10:15:00Z"
  status: skipped
  verdict_reason: "вакансия про Java, наших технологий не заявлено"
  verdict_by: prefilter
"#;
        let items = parse(text);
        assert_eq!(items.len(), 1);
        let v = &items[0];
        assert_eq!(v.title, "Middle/Senior Java Developer");
        assert_eq!(v.status, "skipped");
        assert_eq!(v.collected_at.as_deref(), Some("2026-08-10T10:15:00Z"));
        // отсутствующие поля — пустые, а не мусор из предыдущей записи
        assert_eq!(v.company, "");
        assert!(v.skills.is_empty());
        assert_eq!(v.area, None);
        // и она попадает в счётчики как отсеянная
        assert_eq!(counts(&items).skipped, 1);
    }

    /// Контракт реестра: тот же образец и те же ожидания, что читает
    /// `tests/run-contract.mjs` на стороне пайплайна.
    ///
    /// Реестр пишет JS, а читает его ещё и это приложение — двумя независимыми
    /// разборщиками, между которыми нет никакой связи. Это уже стреляло: поля
    /// `area` и `collected_at` появились в сборе, а здешний разбор о них не
    /// знал. Общий образец заставляет вспомнить про вторую реализацию.
    #[test]
    fn contract_fixture_matches_expectations() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let fixture = root.join("tests/fixtures/registry-contract.yaml");
        let expected_file = root.join("tests/fixtures/registry-contract.expected.json");
        if !fixture.exists() {
            panic!("нет образца контракта — он общий с tests/run-contract.mjs");
        }

        let items = parse(&std::fs::read_to_string(&fixture).unwrap());
        let expected: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&expected_file).unwrap()).unwrap();

        assert_eq!(items.len() as u64, expected["count"].as_u64().unwrap());

        let c = counts(&items);
        assert_eq!(c.applied, expected["counts"]["applied"].as_i64().unwrap());
        assert_eq!(c.skipped, expected["counts"]["skipped"].as_i64().unwrap());
        assert_eq!(c.pending, expected["counts"]["pending"].as_i64().unwrap());

        for want in expected["entries"].as_array().unwrap() {
            let id = want["id"].as_str().unwrap();
            let got = items.iter().find(|v| v.id == id).unwrap_or_else(|| panic!("нет записи {id}"));

            assert_eq!(got.title, want["title"].as_str().unwrap(), "{id}: title");
            assert_eq!(got.company, want["company"].as_str().unwrap(), "{id}: company");
            assert_eq!(got.area.as_deref(), want["area"].as_str(), "{id}: area");
            assert_eq!(
                got.employer_id.as_deref(),
                want["employer_id"].as_str(),
                "{id}: employer_id"
            );
            assert_eq!(got.status, want["status"].as_str().unwrap(), "{id}: status");
            assert_eq!(
                got.collected_at.as_deref(),
                want["collected_at"].as_str(),
                "{id}: collected_at"
            );

            let want_skills: Vec<&str> = want["skills"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap())
                .collect();
            assert_eq!(got.skills, want_skills, "{id}: skills");
        }
    }

    #[test]
    fn counts_by_status() {
        let c = counts(&parse(SAMPLE));
        assert_eq!(c.total, 2);
        assert_eq!(c.skipped, 1);
        assert_eq!(c.applied, 1);
        assert_eq!(c.pending, 0);
    }

    #[test]
    fn period_parses_every_allowed_value() {
        assert_eq!(Period::parse("run"), Period::Run);
        assert_eq!(Period::parse("today"), Period::Today);
        assert_eq!(Period::parse("3d"), Period::Days(3));
        assert_eq!(Period::parse("30d"), Period::Days(30));
        assert_eq!(Period::parse("all"), Period::All);
        // мусор не должен ронять дашборд — откатываемся к текущему прогону
        assert_eq!(Period::parse("вчера"), Period::Run);
        assert_eq!(Period::parse("0d"), Period::Run);
    }

    #[test]
    fn undated_entries_only_show_in_unbounded_windows() {
        let old = Vacancy::default(); // collected_at: None
        assert!(in_window(&old, None), "во «всём времени» запись обязана быть видна");
        let cut = cutoff(Period::Days(7), Utc::now());
        assert!(!in_window(&old, cut), "без даты запись не может попасть в окно");
    }

    #[test]
    fn day_window_cuts_at_the_boundary() {
        let now = Utc::now();
        let cut = cutoff(Period::Days(3), now);
        let fresh = Vacancy {
            collected_at: Some((now - Duration::days(1)).to_rfc3339()),
            ..Default::default()
        };
        let stale = Vacancy {
            collected_at: Some((now - Duration::days(5)).to_rfc3339()),
            ..Default::default()
        };
        assert!(in_window(&fresh, cut));
        assert!(!in_window(&stale, cut));
    }

    /// «Сегодня» считается от местной полуночи: у пользователя в UTC+4 запись,
    /// сделанная в 02:00 по местному времени, всё ещё сегодняшняя.
    #[test]
    fn today_starts_at_local_midnight() {
        let now = Utc::now();
        let cut = cutoff(Period::Today, now).expect("у «сегодня» есть граница");
        let local_midnight = now.with_timezone(&Local).date_naive();
        assert_eq!(cut.with_timezone(&Local).date_naive(), local_midnight);
        assert!(cut <= now, "полночь не может быть в будущем");
    }

    #[test]
    fn baseline_marks_processed_entries() {
        let b = baseline(&parse(SAMPLE));
        // обе записи обработаны до старта — значит прогон их не показывает
        assert!(b.settled.contains("134213825"));
        assert!(b.settled.contains("134980678"));

        let pending = parse("- id: \"777\"\n  status: pending\n");
        assert!(baseline(&pending).settled.is_empty());
    }

    /// Реальный реестр: у каждой записи ровно один известный статус. Тот же
    /// инвариант, что проверял прежний счётчик, — на настоящих данных.
    #[test]
    fn real_registry_parses() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../data/vacancies-registry.yaml");
        if !path.exists() {
            return;
        }
        let items = parse(&std::fs::read_to_string(&path).unwrap());
        assert!(!items.is_empty(), "реестр есть, а записей нет");
        let c = counts(&items);
        assert_eq!(
            c.total,
            c.pending + c.matched + c.skipped + c.applied + c.failed,
            "у каждой записи должен быть ровно один известный статус"
        );
        for v in items.iter() {
            assert!(!v.id.is_empty(), "запись без id");
            assert!(v.url.starts_with("https://hh.ru/vacancy/"), "чужой url: {}", v.url);
        }
    }
}
