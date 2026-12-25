// Поднятие резюме на hh.ru — один запрос, без ИИ и без браузера.
//
// Зачем это вообще: hh.ru сортирует выдачу для работодателя по дате обновления
// резюме. Резюме, которое не поднимали неделю, работодатель просто не увидит —
// сколько бы откликов ни отправил пайплайн. На 7 сентября его не поднимали с
// 26 августа: двенадцать дней каждый отклик уходил от кандидата, которого в
// поиске практически нет.
//
// Два решения задают всё поведение сценария.
//
// Первое: интервал спрашиваем у сервера. `canTouch` и `nextTouchAt` приходят
// готовыми, и собственный отсчёт стал бы вторым источником правды — он разошёлся
// бы с hh.ru в тот же день, когда человек поднимет резюме руками с телефона.
//
// Второе: успех определяется сдвигом `updated`, а не кодом ответа. На поднятие
// hh.ru отвечает `200` с пустым XML-телом, и точно так же он отвечает, когда
// поднятия не произошло. Признать успехом код ответа значит однажды бодро
// рапортовать о поднятии, которого нет, — ровно тот класс молчаливой поломки,
// из-за которого проект уже простаивал девять дней.

import { clientFromStored, SessionExpired, notifySessionDead } from "../adapters/hh/api.mjs";
import { readResumes, pickResume, submitTouch } from "../adapters/hh/resume-page.mjs";
import { requireConfig } from "../adapters/config.mjs";
import { writeResumeState } from "../adapters/storage/resume-state.mjs";

// ---------- решения ----------
//
// Обе функции чистые и вынесены наружу нарочно: их проверяет сюита `session`
// без сети — так же, как `shouldNotify` у трекера откликов.

/**
 * Можно ли поднимать прямо сейчас.
 *
 * Отсутствие поля — это «нет», а не «наверное, можно»: слать запрос по
 * непрочитанному признаку значит стучаться в площадку чаще, чем она разрешила.
 */
export function shouldTouch(resume) {
  return resume?.canTouch === true;
}

/**
 * Поднялось ли резюме — сверка состояния до и после запроса.
 *
 * Неизвестное `updated` (с любой стороны) считается неудачей: подтверждения
 * нет, а «не знаю» в отчёте о результате обязано выглядеть как «не вышло».
 */
export function touchSucceeded(before, after) {
  const was = Number(before?.updated ?? 0);
  const now = Number(after?.updated ?? 0);
  if (!was || !now) return false;
  return now > was;
}

/** Момент времени для человека: hh.ru отдаёт миллисекунды, читает их пользователь. */
const atLocal = (ms) => (ms ? new Date(Number(ms)).toLocaleString("ru-RU") : "время неизвестно");

// ---------- сценарий ----------

/**
 * @param {{ dryRun?: boolean, log?: (msg: string) => void }} opts
 */
export async function touchResume({ dryRun = false, log = () => {} } = {}) {
  const base = {
    ok: false,
    touched: false,
    tooEarly: false,
    dryRun,
    resume: null,
    updated: null,
    nextTouchAt: null,
    warnings: [],
    loginRequired: false,
  };

  let client;
  let cfg;
  try {
    cfg = requireConfig();
    ({ client } = clientFromStored());
  } catch (e) {
    if (e instanceof SessionExpired) {
      log(e.message);
      notifySessionDead(e.message);
      return { ...base, message: e.message, loginRequired: true };
    }
    throw e;
  }

  // Спрашиваем авторизацию прямо, как трекер откликов: на мёртвой сессии список
  // резюме пришёл бы без ветки `resumes`, и утренний прогон сообщил бы про
  // «изменившуюся форму ответа» вместо простого «нужен вход».
  if (!(await client.authorized())) {
    const message = "hh.ru не признаёт сессию — нужен вход: ./bin/login.sh";
    log(message);
    // Поднятие ходит на hh.ru чаще всех — своим агентом раз в 4,5 часа, до и
    // независимо от прогона. Значит, о разлогине первым узнаёт именно оно, и
    // молчать ему нельзя: 21–22 сентября ровно здесь уходило пять попыток
    // подряд в лог, которого никто не читает.
    notifySessionDead(message);
    return { ...base, message, loginRequired: true };
  }

  const before = pickResume(await readResumes(client), cfg.resume_title);
  const resume = { title: before.title, hash: before.hash };

  const warnings = [];
  // Скрытое резюме поднимается так же успешно и не даёт ничего: работодатель
  // его всё равно не видит. Промолчать значит показать зелёный шаг там, где
  // результата нет.
  if (!before.searchable) {
    warnings.push("резюме скрыто из поиска — поднятие не сделает его видимым работодателям");
  }
  for (const w of warnings) log(`внимание: ${w}`);

  const state = { resume, warnings, updated: before.updated, nextTouchAt: before.nextTouchAt };
  // Кладём на диск сразу, ещё до решения: индикатор в приложении показывает
  // состояние резюме, а не итог поднятия, и «поднимать рано» для него такой же
  // полноценный ответ, как «поднято».
  writeResumeState(before);

  // Слишком рано — это НЕ ошибка: интервал в четыре часа задаёт hh.ru, и
  // утренний прогон не должен краснеть из-за нормального поведения площадки.
  // На красное, которое загорается само по себе, перестают смотреть.
  if (!shouldTouch(before)) {
    const message = `поднимать ещё рано — hh.ru разрешит ${atLocal(before.nextTouchAt)}`;
    log(message);
    return { ...base, ...state, ok: true, tooEarly: true, message };
  }

  if (dryRun) {
    const message = "поднятие разрешено; в боевом режиме ушёл бы POST /applicant/resumes/touch";
    log(message);
    return { ...base, ...state, ok: true, message };
  }

  const answer = await submitTouch(client, before.hash);
  const after = pickResume(await readResumes(client), cfg.resume_title);
  writeResumeState(after);

  if (!touchSucceeded(before, after)) {
    const message =
      `hh.ru принял запрос (ответ: «${answer}»), но дата обновления резюме не сдвинулась ` +
      `(${atLocal(before.updated)}) — резюме НЕ поднято. Вероятная причина: площадка снова ` +
      "требует антифрод-поля fingerprintIteration2 и fingerprintSp.";
    log(message);
    // `ok` остаётся false — это единственная настоящая неудача сценария, и
    // ровно она обязана дать ненулевой код возврата.
    return {
      ...base,
      ...state,
      updated: after.updated ?? before.updated,
      nextTouchAt: after.nextTouchAt,
      message,
    };
  }

  const message =
    `резюме поднято: ${atLocal(after.updated)}, следующее поднятие с ${atLocal(after.nextTouchAt)}`;
  log(message);
  return {
    ...base,
    ...state,
    ok: true,
    touched: true,
    updated: after.updated,
    nextTouchAt: after.nextTouchAt,
    message,
  };
}
