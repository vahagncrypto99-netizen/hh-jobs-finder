// Отправка откликов на hh.ru без ИИ — механические сценарии.
//
// Берёт из реестра вакансии со статусом `matched` и готовым письмом и
// откликается: модалка с полем письма (A) или письмо в чат после мгновенного
// отклика (B). Тест работодателя (C) обычно требует осмысленных ответов по
// резюме и уходит агенту как `needs_llm` — кроме случая, когда КАЖДЫЙ вопрос
// формы размечен правилом `custom_answers` в config.yaml (список ключевых
// слов → готовый ответ). Совпало не всё — форма не трогается вообще: полумеры
// тут хуже, чем передача вакансии агенту целиком. Любая неожиданная разметка —
// туда же: лучше передать человеку/модели, чем кликать наугад.
//
// В боевом режиме (`live: true`) письмо вводится посимвольно (`humanize` в
// config.yaml) со сверкой с исходником, а перед кликом «Откликнуться» —
// имитация чтения вакансии. Появление капчи или защитной страницы
// останавливает весь прогон, а не только текущую вакансию — сценарий не
// бросает исключение наружу, а возвращает это флагом `protectionDetected`,
// решение о коде возврата — за точкой входа.
//
// Без `live: true` ничего не отправляется: функция только проверяет, что
// кнопка отклика на месте, — защита от случайной массовой рассылки.
//
// Браузерная механика (клики, ввод, чтение разметки hh.ru) вынесена в
// ../adapters/hh/apply-page.mjs — этот файл только решает, ЧТО делать
// (очередь, выбор сценария, паузы, реестр), не КАК.

import { launch, ProtectionDetected, notifyProtection } from "../adapters/hh/browser.mjs";
import {
  openVacancy,
  isLoginRequired,
  verifyApplied,
  assertNoProtection,
  emulateReading,
  hasRespondButton,
  clickRespondButton,
  dismissRelocationWarning,
  hasLetterModal,
  submitViaModal,
  hasAttachLetterOption,
  attachCoverLetter,
  readTestQuestions,
  fillTestForm,
} from "../adapters/hh/apply-page.mjs";
import { requireConfig, humanizeSettings, customAnswers } from "../adapters/config.mjs";
import { readAll, readRaw, rewriteStatus, writeRaw } from "../adapters/storage/registry.mjs";
import { answerAll } from "../domain/answers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- реестр ----------

/** Заменить статус (и приложить деталь) у одной записи реестра точечно —
 *  не трогая соседние записи и блочные скаляры писем. */
function setStatus(id, status, detail) {
  const text = readRaw();
  const patched = rewriteStatus(text, id, {
    status,
    fields: detail ? { apply_detail: detail } : {},
  });
  if (patched == null) return false;
  writeRaw(patched);
  return true;
}

// ---------- типовые ответы на вопросы работодателя ----------
// matchAnswer/answerAll — в src/domain/answers.mjs, импортированы выше.

/**
 * Закрыть форму теста работодателя, если распознаны ВСЕ вопросы. Частично
 * закрытая форма хуже, чем форма, отданная агенту целиком (решено заранее) —
 * при первом же нераспознанном вопросе функция не трогает форму вообще и
 * возвращает `false`.
 *
 * @returns {Promise<boolean>} true — форма заполнена и отправлена
 */
async function tryCloseTestForm(page, rules, humanize) {
  if (!rules?.length) return false; // секции нет — ни одной попытки

  const questions = await readTestQuestions(page);
  if (!questions.length) return false;

  const answers = answerAll(questions.map((q) => q.question), rules);
  if (!answers.every((a) => a != null)) return false; // хоть один вопрос не размечен — форма не трогается

  return fillTestForm(page, answers, humanize);
}

/** Один отклик. Возвращает {status, detail}. Бросает ProtectionDetected при
 *  капче — это останавливает весь прогон, а не только эту вакансию. */
async function applyToVacancy(page, vacancy, cfg, live) {
  const humanize = humanizeSettings(cfg);
  await openVacancy(page, vacancy.url);
  if (live) await assertNoProtection(page);

  // Логин-стена бьёт на уровне всей сессии — вернуть сигнал наверх, а не
  // пытаться откликнуться на мёртвой сессии дальше по очереди.
  if (isLoginRequired(page)) return { status: "login_required", detail: "нужен вход на hh.ru" };

  if (await verifyApplied(page)) {
    // Отклик мог уйти без письма — например, прошлый заход оборвался между
    // отправкой и прикреплением. Кнопка «прикрепить сопроводительное» жива
    // ограниченное время, так что дописываем письмо, пока она есть.
    const canAttach = live && vacancy.letter && (await hasAttachLetterOption(page));
    if (canAttach) {
      try {
        await attachCoverLetter(page, vacancy.letter, humanize);
        return { status: "applied", detail: "отклик был отправлен ранее, письмо дописано" };
      } catch (e) {
        return { status: "applied", detail: `отклик есть, письмо прикрепить не вышло: ${String(e.message || e).split("\n")[0]}` };
      }
    }
    return { status: "applied", detail: "отклик уже был на странице" };
  }

  if (!(await hasRespondButton(page))) {
    return { status: "needs_llm", detail: "кнопка отклика не найдена — нестандартная страница" };
  }

  if (!live) {
    return { status: "dry_run_ok", detail: "кнопка отклика на месте; в боевом режиме ушло бы письмо" };
  }

  // Читаем вакансию, прежде чем откликнуться — не мгновенный переход к кнопке.
  await emulateReading(page, humanize);
  await clickRespondButton(page);
  await assertNoProtection(page);

  // Промежуточная модалка «вакансия из другой страны».
  await dismissRelocationWarning(page);

  try {
    if (await hasLetterModal(page)) {
      await submitViaModal(page, vacancy.letter, { resumeTitle: cfg.resume_title, humanize });
    } else if (await verifyApplied(page)) {
      await attachCoverLetter(page, vacancy.letter, humanize);
    } else {
      // Форма с вопросами работодателя: если все вопросы размечены правилами
      // custom_answers — закрываем её сами; иначе отвечать по резюме — работа
      // для модели, а не для скрипта (полумеры тут хуже, чем передача целиком).
      const closed = await tryCloseTestForm(page, customAnswers(cfg), humanize);
      if (!closed) {
        return { status: "needs_llm", detail: "похоже на тест работодателя — нужен агент" };
      }
      // Форма отправлена — письмо, как и в сценарии B, уходит отдельным шагом
      // через прикрепление (SKILL.md → Scenario C, шаг 3).
      await attachCoverLetter(page, vacancy.letter, humanize);
    }
  } catch (e) {
    if (e instanceof ProtectionDetected) throw e;
    return { status: "needs_llm", detail: `механика не отработала: ${String(e.message || e).split("\n")[0]}` };
  }

  // Проверка результата — единственный источник правды об успехе.
  await openVacancy(page, vacancy.url);
  await assertNoProtection(page);
  return (await verifyApplied(page))
    ? { status: "applied", detail: "письмо отправлено" }
    : { status: "failed", detail: "после отправки страница не показывает «Вы откликнулись»" };
}

// ---------- основной проход ----------

/**
 * @param {{
 *   live?: boolean,
 *   limit?: number,
 *   id?: string|number,
 *   log?: (msg: string) => void,
 * }} opts
 */
export async function applyToVacancies({ live = false, limit, id, log = () => {} } = {}) {
  const registry = readAll();
  const queue = registry
    .filter((v) => (id ? String(v.id) === String(id) : v.status === "matched" && v.letter))
    .slice(0, limit ?? Infinity);

  if (!queue.length) {
    log("нечего отправлять");
    return { applied: 0, needsLlm: [], failed: [], results: [], dryRun: !live, warnings: [], loginRequired: false, protectionDetected: false };
  }

  const cfg = requireConfig();
  const [minPause, maxPause] = cfg.pause_between_applies_sec ?? [5, 15];
  const { context, profile } = await launch({ headless: false });
  log(`профиль: ${profile.name}${live ? "" : " · DRY-RUN, отклики не отправляются"}`);
  const page = await context.newPage();

  const results = [];
  const warnings = [];
  let loginRequired = false;
  let protectionDetected = false;

  try {
    for (const [i, vacancy] of queue.entries()) {
      let r;
      try {
        r = await applyToVacancy(page, vacancy, cfg, live);
      } catch (e) {
        if (e instanceof ProtectionDetected) {
          // Сигнал «сбавь темп» для всей сессии, не для одной вакансии:
          // остальная очередь остаётся необработанной — дирижёр должен
          // остановиться, а не пробовать следующую запись с той же (уже
          // отмеченной) сессии.
          protectionDetected = true;
          warnings.push(`обнаружена защита hh.ru — ${e.message}`);
          notifyProtection(e.message);
          break;
        }
        throw e; // неожиданная ошибка — не наша забота гасить её тут
      }

      if (r.status === "login_required") {
        loginRequired = true;
        break;
      }

      log(`${vacancy.id} ${vacancy.title ?? ""} → ${r.status}: ${r.detail}`);
      results.push({ id: vacancy.id, title: vacancy.title ?? null, status: r.status, detail: r.detail });

      if (live && (r.status === "applied" || r.status === "failed")) {
        const ok = setStatus(vacancy.id, r.status, r.detail);
        if (!ok) warnings.push(`${vacancy.id}: не удалось точечно обновить статус в реестре`);
      }

      if (i < queue.length - 1) {
        const pause = minPause + Math.random() * (maxPause - minPause);
        await sleep(pause * 1000);
      }
    }
  } finally {
    await context.close().catch(() => {});
  }

  const applied = results.filter((r) => r.status === "applied").length;
  const needsLlm = results.filter((r) => r.status === "needs_llm").map((r) => ({ id: r.id, detail: r.detail }));
  const failed = results.filter((r) => r.status === "failed").map((r) => ({ id: r.id, detail: r.detail }));

  log(`\nотправлено: ${applied} · передать агенту: ${needsLlm.length} · ошибок: ${failed.length}`);

  return { applied, needsLlm, failed, results, dryRun: !live, warnings, loginRequired, protectionDetected };
}
