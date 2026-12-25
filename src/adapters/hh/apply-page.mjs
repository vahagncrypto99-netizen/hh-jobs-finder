// Отправка отклика на hh.ru через внутренний API.
//
// Адрес неочевиден и стоил отдельной разведки: кнопка «Откликнуться» ведёт на
// `/applicant/vacancy_response`, а форма уходит на
// `/applicant/vacancy_response/popup`. POST на первый адрес не работает —
// состав тела снят из бандла фронтенда, а не угадан.
//
// Что исчезло вместе с браузером и почему это не потеря:
//
//   * посимвольный ввод письма и имитация чтения вакансии — они маскировали
//     браузер, которого больше нет; HTTP-клиент печатать не умеет вовсе, и
//     подделывать тут нечего. Паузы МЕЖДУ откликами остаются: темп — это
//     по-прежнему поведение, которое видно со стороны;
//   * три сценария (модалка, чат, тест) — со стороны API модалка и мгновенный
//     отклик оказались одним и тем же запросом, разной была только отрисовка.
//     Тест работодателя по-прежнему уходит агенту.
//
// Ловушка, которую нельзя не обработать: при `topic_id === "SPAM"` hh.ru
// отвечает кодом 200. Отклик при этом НЕ отправлен, и без явной проверки он
// выглядел бы успешным.

import { ORIGIN, HhRequestError } from "./api.mjs";
import { vacancyBranch, vacancyDetails, vacancyUrl } from "./vacancy-page.mjs";

const RESPONSE_PATH = `${ORIGIN}/applicant/vacancy_response/popup`;

/** Ответ, означающий «hh.ru зарезал отклик антиспамом». */
const SPAM = "SPAM";

/**
 * Состояние вакансии перед откликом — всё, что решает судьбу записи, одним
 * запросом.
 *
 * Раньше на это уходило несколько проверок разметки (баннер «Вы откликнулись»,
 * два селектора архива, наличие кнопки). Теперь каждое из них — поле.
 */
export async function readVacancyState(client, id) {
  const state = await client.getState(vacancyUrl(id));
  const view = vacancyBranch(state) ?? {};
  const status = state?.applicantVacancyResponseStatuses?.[String(id)] ?? {};

  return {
    details: vacancyDetails(state, id),
    archived: view.status?.archived === true,
    alreadyApplied: status.alreadyApplied === true,
    // «Откликнуться нельзя» бывает и по причинам, не связанным с архивом:
    // вакансия закрыта для соискателей, работодатель ограничил отклики.
    responseImpossible: status.responseImpossible === true,
    // Тест работодателя виден ДО отклика — прежде он обнаруживался только
    // после клика, когда мы уже были в середине сценария.
    //
    // Смотреть надо ВНУТРЬ `test`, а не на само поле: hh.ru отдаёт его всегда,
    // и у вакансии без теста это `{hasTests: false}`. Проверка на истинность
    // самого объекта объявляла тест на каждой вакансии подряд — ни один отклик
    // не уходил, все уезжали в needs_llm (поймано живым прогоном 07.09.2026).
    hasTest: status.test?.hasTests === true || view.userTestId != null,
    letterMaxLength: Number(status.letterMaxLength) || null,
  };
}

/**
 * Сценарий отклика, который назначил сам hh.ru.
 *
 * GET и только GET: `isCheckingResponseType` — проверка, ничего не отправляет.
 * Отсутствие поля `type` в ответе — не ошибка: так отвечает hh.ru для вакансии,
 * где отклик уже есть.
 */
export async function checkResponseType(client, id) {
  const data = await client.getJson(RESPONSE_PATH, {
    isCheckingResponseType: true,
    vacancyId: id,
    isTest: "no",
    withoutTest: "no",
    lux: true,
  });
  return data?.type ?? null;
}

/**
 * Отправить отклик.
 *
 * Состав тела — из бандла фронтенда. `ignore_postponed` и `lux` фронтенд шлёт
 * всегда; `withoutTest` относится к тесту работодателя, и мы сюда с ним не
 * приходим — тест уходит агенту раньше.
 *
 * @returns {Promise<{ok: boolean, detail: string, topicId?: string, chatId?: number}>}
 */
export async function submitResponse(client, { vacancyId, resumeHash, letter }) {
  let response;
  try {
    response = await client.postForm(RESPONSE_PATH, {
      vacancy_id: vacancyId,
      resume_hash: resumeHash,
      letter: letter ?? "",
      lux: true,
      ignore_postponed: true,
      withoutTest: "no",
    });
  } catch (e) {
    if (e instanceof HhRequestError) return { ok: false, detail: e.message };
    throw e;
  }

  let data;
  try {
    data = JSON.parse(await response.text());
  } catch {
    // Тело не разобралось — считать это успехом нельзя: отправка не
    // подтверждена, а повторить отклик безопаснее, чем записать ложный applied.
    return { ok: false, detail: "ответ на отклик не разобрался как JSON" };
  }

  const topicId = data?.topic_id != null ? String(data.topic_id) : null;
  if (topicId === SPAM) {
    return { ok: false, detail: "hh.ru пометил отклик как спам (topic_id=SPAM) — отклик не отправлен" };
  }
  if (!topicId) {
    return { ok: false, detail: "hh.ru не вернул topic_id — отправка не подтверждена" };
  }

  return {
    ok: true,
    detail: "письмо отправлено",
    topicId,
    chatId: data?.chat_id != null ? Number(data.chat_id) : undefined,
  };
}
