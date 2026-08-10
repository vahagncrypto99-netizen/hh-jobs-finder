// Трекер откликов hh.ru — только чтение, без ИИ.
//
// Заходит на hh.ru/applicant/negotiations и читает состояние каждого отклика:
// приглашение, отказ, просмотрен, отправлен без реакции. Ни одного клика,
// меняющего состояние на hh.ru, — это самая безопасная часть системы, такой
// она и должна остаться. Результат пишется в data/responses.yaml, ключ —
// id вакансии; реестр data/vacancies-registry.yaml не читается и не
// изменяется — сопоставление даёт общий ключ id, а не join внутри сценария.

import { launch, checkLogin, open } from "../adapters/hh/browser.mjs";
import { negotiationRows } from "../adapters/hh/negotiations-page.mjs";
import { readAll, upsert, render, writeAll } from "../adapters/storage/responses.mjs";
import { searchSettings } from "../adapters/config.mjs";
import { nowStamp } from "../adapters/storage/registry.mjs";

// ---------- нормализация статуса ----------

/**
 * Соответствие текста статуса hh.ru нашим четырём состояниям.
 *
 * Ключи — те же строки, что hh.ru показывает пользователю (и что вшиты в
 * переводы самой страницы `applicant.negotiations.topicStatus.*`). Текст
 * надёжнее, чем догадка о суффиксе `data-qa`: три значения ниже подтверждены
 * живой страницей, остальные пять взяты из словаря переводов, но на реальных
 * откликах ещё не встречались — сверить на живых данных нечем.
 */
const STATE_TEXT_MAP = {
  "Приглашение": "invited",
  "Собеседование": "invited",
  "Выход на работу": "invited",
  "Отказ": "rejected",
  "Вы отказались": "rejected",
  "Архив": "rejected",
  "Удалён": "rejected",
  "Просмотрен": "viewed",
  "Не просмотрен": "sent",
};

/** Порядок силы состояний — при нескольких сигналах на одной строке
 *  побеждает то, что раньше в списке. */
const STATE_PRIORITY = ["invited", "rejected", "viewed", "sent"];

/** hh.ru рендерит неразрывный пробел символом, и он ломает точное сравнение
 *  со словарём. Схлопываем любые пробельные через `\s+`, а не литеральный
 *  символ в регулярке: невидимый символ в исходнике не переживает ни перенос
 *  файла, ни автоформатирование — эта замена уже однажды стала пустой. */
const normalizeText = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/**
 * Вердикт по текстам тегов одной строки отклика.
 *
 * Тега может не быть вовсе (тогда состояние — `sent`, самое нейтральное) или
 * его текст может не входить в словарь (hh.ru завёл статус, которого не было
 * на разведке) — такая строка не пропадает: тоже `sent`, но с пометкой в
 * `unknown`, чтобы не потерять сигнал молча.
 *
 * @returns {{state: string, unknown: string|null}}
 */
export function normalizeState(tagTexts) {
  const texts = (tagTexts ?? []).map(normalizeText).filter(Boolean);
  if (!texts.length) return { state: "sent", unknown: null };

  const matched = [];
  const unknown = [];
  for (const text of texts) {
    const state = STATE_TEXT_MAP[text];
    if (state) matched.push(state);
    else unknown.push(text);
  }

  if (matched.length) {
    const state = STATE_PRIORITY.find((s) => matched.includes(s));
    return { state, unknown: null };
  }
  return { state: "sent", unknown: unknown[0] };
}

// ---------- основной проход ----------

/**
 * @param {{ dryRun?: boolean, log?: (msg: string) => void }} opts
 */
export async function trackResponses({ dryRun = false, log = () => {} } = {}) {
  // Тот же предохранитель пагинации, что у collect.mjs; своего ключа не
  // заводим. Конфига может не быть вовсе — searchSettings() безопасно
  // достаёт дефолт и без него.
  const { maxPages } = searchSettings();

  const known = readAll();
  const seen = new Map(); // то, что прочитано в этом прогоне
  const warnings = [];
  let loginRequired = false;

  const { context, profile } = await launch();
  log(`профиль: ${profile.name} (${profile.cookies} cookies)`);
  const page = await context.newPage();

  try {
    for (let pageNum = 0; pageNum < maxPages; pageNum++) {
      await open(page, `https://hh.ru/applicant/negotiations?page=${pageNum}`);

      if (pageNum === 0) {
        const auth = await checkLogin(page);
        if (!auth.loggedIn) {
          loginRequired = true;
          break;
        }
      }

      // Список рендерится клиентским JS уже после domcontentloaded; ждём его,
      // но не роняем прогон, если откликов нет вовсе (пустой список — законный
      // исход, а не ошибка селектора).
      await page
        .waitForSelector('[data-qa="negotiations-list"], [data-qa="negotiations-item"]', {
          timeout: 10_000,
        })
        .catch(() => {});

      const rows = await negotiationRows(page);
      if (!rows.length) break; // список кончился

      for (const row of rows) {
        if (!row.id) {
          warnings.push(`строка без распознанного id вакансии: «${row.title ?? "без заголовка"}»`);
          continue;
        }
        const { state, unknown } = normalizeState(row.tags);
        if (unknown) {
          warnings.push(`${row.id}: неопознанный статус «${unknown}» — записан как sent`);
        }
        seen.set(row.id, {
          id: row.id,
          title: row.title,
          company: row.company,
          responded_at: row.responded_at,
          state,
        });
      }

      log(`стр.${pageNum + 1}: ${rows.length} откликов`);
    }
  } finally {
    await context.close().catch(() => {});
  }

  const checkedAt = nowStamp();
  const merged = new Map(known);
  const changes = [];

  for (const [id, fresh] of seen) {
    const prev = known.get(id);
    const record = upsert(prev, fresh, checkedAt);
    merged.set(id, record);
    // Изменение состояния — самое ценное, что даёт этот сценарий: новый
    // отклик отмечается отдельно от смены состояния уже известного (from:
    // null), а не как «изменение» без прежнего значения.
    if (!prev) changes.push({ id, title: record.title, from: null, to: record.state });
    else if (prev.state !== record.state) {
      changes.push({ id, title: record.title, from: prev.state, to: record.state });
    }
  }

  const finalList = [...merged.values()];
  const byState = { invited: 0, rejected: 0, viewed: 0, sent: 0 };
  for (const r of finalList) byState[r.state] = (byState[r.state] ?? 0) + 1;

  if (loginRequired) {
    // Логин-стена бьёт до первого чтения строк — seen пуст, писать нечего.
  } else if (!dryRun) {
    writeAll(finalList);
  } else {
    log("\n--- что было бы записано в data/responses.yaml ---");
    log(render(finalList));
  }

  if (!loginRequired) {
    log(`\nвсего откликов: ${finalList.length}${dryRun ? " (dry-run, файл не тронут)" : ""}`);
    log(`  invited: ${byState.invited} · rejected: ${byState.rejected} · viewed: ${byState.viewed} · sent: ${byState.sent}`);
    if (changes.length) {
      log(`изменения с прошлой проверки: ${changes.length}`);
      for (const c of changes) {
        log(`  ${c.id} ${c.title ?? ""} — ${c.from ?? "новый"} → ${c.to}`);
      }
    } else {
      log("изменений с прошлой проверки нет");
    }
    for (const w of warnings) log(`внимание: ${w}`);
  }

  return {
    total: finalList.length,
    scanned: seen.size,
    byState,
    changes,
    warnings,
    dryRun,
    loginRequired,
  };
}
