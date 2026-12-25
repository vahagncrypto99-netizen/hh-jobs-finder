// Разбор списка откликов hh.ru.
//
// Состояние отклика приходит значением — поле `lastState`. Раньше его
// выводили из русской подписи тега («Не просмотрен», «Отказ»), а полный
// словарь искали в переводах, вшитых в страницу: пять значений из восьми там
// ни разу не встречались на живых данных и проверить их было нечем.
//
// Ловушка, стоящая упоминания: рядом лежит `lastEmployerState`, и на всех 46
// откликах аккаунта он равен `null`. Взять его вместо `lastState` значит
// получить пустоту на каждой строке и не заметить этого.
//
// Названия вакансии в самом отклике нет — только `vacancyId`. Оно лежит
// отдельной веткой `vacanciesShort.vacanciesList` того же состояния страницы,
// по одной записи на каждый отклик страницы.

/**
 * Строки откликов из состояния страницы `/applicant/negotiations`.
 *
 * Просмотр и непрочитанные сообщения отдаются ПРИЗНАКАМИ, а не состоянием.
 * Прежде подпись тега была одна, и «Просмотрен» вытесняло «Отказ» — терялся
 * факт, что отказу предшествовал просмотр. Теперь это независимые поля, и
 * терять нечего.
 *
 * @returns {{rows: Array, total: number|null, pageCount: number|null}}
 */
export function negotiationRows(state) {
  const negotiations = state?.applicantNegotiations;
  if (!negotiations || !Array.isArray(negotiations.topicList)) {
    throw new Error("ответ без applicantNegotiations.topicList — форма ответа изменилась");
  }

  // Справочник вакансий этой страницы: id → название и компания.
  const vacancies = new Map();
  for (const v of state?.vacanciesShort?.vacanciesList ?? []) {
    if (v?.vacancyId == null) continue;
    vacancies.set(String(v.vacancyId), {
      title: v.name ?? null,
      company: v.company?.visibleName ?? v.company?.name ?? null,
    });
  }

  const rows = negotiations.topicList.map((topic) => {
    const id = topic?.vacancyId != null ? String(topic.vacancyId) : null;
    const vacancy = (id && vacancies.get(id)) || {};

    return {
      id,
      // Идентификатор самого отклика — по нему идёт дедупликация при обходе
      // страниц. По id вакансии дедуплицировать нельзя: на одну вакансию
      // может быть несколько откликов (разными резюме).
      topicId: topic?.id != null ? String(topic.id) : null,
      title: vacancy.title ?? null,
      company: vacancy.company ?? null,
      // Отсутствие `lastState` — не «нет состояния», а «сервер его не дал»:
      // вызывающий обязан отличить это от известного значения.
      lastState: topic?.lastState != null ? String(topic.lastState) : null,
      viewed: topic?.viewedByOpponent === true,
      hasNewMessages: topic?.hasNewMessages === true,
      declinedByApplicant: topic?.declinedByApplicant === true,
      messagesCount: Number(topic?.conversationMessagesCount ?? 0) || 0,
      // Чат лежит в двух местах и не всегда в обоих — берём то, что есть.
      chatId:
        topic?.chatId != null
          ? String(topic.chatId)
          : topic?.communicationContext?.chatData?.id != null
            ? String(topic.communicationContext.chatData.id)
            : null,
      // Даты приходят точными от сервера. Прежде здесь лежал текст страницы
      // («сегодня», «8 августа»), и разбирать его в дату означало бы
      // додумывать год и часовой пояс — теперь додумывать нечего.
      responded_at: topic?.creationTime ?? null,
      last_modified: topic?.lastModified ?? null,
    };
  });

  return {
    rows,
    total: Number(negotiations.total ?? 0) || null,
    pageCount: Number(negotiations.pageCount ?? 0) || null,
  };
}

/**
 * Сводка по всем страницам сразу — сервер считает её сам.
 *
 * Берём её, а не пересчитываем по обойдённым страницам: собственный подсчёт
 * дал бы второе число там, где уже есть одно, и разошёлся бы с сайтом при
 * неполном обходе.
 */
export function negotiationCounters(state) {
  return state?.applicantNegotiationsCounters ?? null;
}
