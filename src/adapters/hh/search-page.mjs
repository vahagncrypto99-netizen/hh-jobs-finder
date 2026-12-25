// Поиск вакансий через внутренний API hh.ru.
//
// Раньше здесь разбиралась разметка выдачи (`article[data-qa=...]`) в открытом
// браузере. Теперь тот же список приходит готовым JSON по ручке, которой ходит
// сам сайт: `/shards/vacancy/search`. Замер 07.09.2026 на боевом конфиге
// проекта — 195 найденных, 100 записей за один запрос, 1.4 секунды.
//
// Главное для нас: ручка принимает РОВНО те же параметры, что уже лежат в
// config.yaml (`text`, `experience`, `work_format`, `search_period`,
// `currency_code`, `no_default_area`), переименовывать нечего. Сверх них —
// `items_on_page` до 100 против 50 у HTML-выдачи и `page` с нуля.

import { ORIGIN } from "./api.mjs";

const SEARCH_PATH = `${ORIGIN}/shards/vacancy/search`;

/** Потолок ручки. Больше сотни она всё равно не отдаст. */
const MAX_PER_PAGE = 100;

/**
 * Метки, которые hh.ru вешает на вакансию для этого соискателя.
 * Значения сняты из бандла фронтенда, а не угаданы.
 */
const LABEL = {
  favorite: "FAVORITE",
  response: "RESPONSE",
  invite: "INVITE",
  discardByEmployer: "DISCARD",
  discardByApplicant: "DISCARD_BY_APPLICANT",
};

/** Взаимодействие уже было: откликались или нас позвали. */
const RESPONDED = [LABEL.response, LABEL.invite];

/** Вакансия убрана из выдачи — работодателем или самим соискателем. */
const DISCARDED = [LABEL.discardByEmployer, LABEL.discardByApplicant];

/**
 * Значения одного фильтра — всегда списком, пусть даже из одного элемента.
 *
 * Пустое место (нет ключа, `null`, пустая строка, пустой список) значит «этот
 * фильтр не задан» — параметр просто не уходит, и hh.ru отдаёт все градации.
 * Это и есть «не указано»: отдельного значения под него у площадки нет.
 *
 * Почему список превращается в ПОВТОРЁННЫЙ параметр, а не в строку через
 * запятую. Замер 22.09.2026 по запросу «Laravel», окно 7 суток:
 *
 *   experience=between3And6                       → 58
 *   experience=moreThan6                          → 19
 *   experience=between3And6&experience=moreThan6  → 77   (ровно 58 + 19)
 *   experience=between3And6%2CmoreThan6           → 115  (столько же, сколько БЕЗ фильтра)
 *
 * То есть повторённый параметр площадка объединяет по «или», а значение с
 * запятой не понимает и молча выбрасывает — вместе со всем фильтром. Молча
 * отключившийся фильтр опаснее строгого: строгий виден по скудной выдаче, а
 * этот выглядит как удача. Отсюда и `append` вместо `set`.
 */
function filterValues(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== "")
    .map(String);
}

/**
 * Параметры запроса из конфига плюс один поисковый запрос.
 *
 * `text` задаётся отдельно, а не берётся из фильтров: в конфиге под этим ключом
 * лежит СПИСОК запросов, которые обходятся по очереди, а в запрос уходит один.
 */
export function searchParams(filters, text, page = 0, perPage = MAX_PER_PAGE) {
  const params = new URLSearchParams();
  params.set("text", text);
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (key === "text") continue;
    for (const one of filterValues(value)) params.append(key, one);
  }
  params.set("items_on_page", String(Math.min(perPage, MAX_PER_PAGE)));
  if (page > 0) params.set("page", String(page));
  return params;
}

/**
 * Одна страница выдачи.
 *
 * @returns {Promise<{cards: Array, total: number}>} `total` — сколько вакансий
 *   нашлось всего; он приходит от сервера и позволяет не обходить страницы
 *   вслепую, как приходилось делать с разметкой
 */
export async function searchVacancies(client, { filters, text, page = 0, perPage = MAX_PER_PAGE }) {
  const params = searchParams(filters, text, page, perPage);
  const data = await client.getJson(`${SEARCH_PATH}?${params}`);

  const result = data?.vacancySearchResult;
  // Отсутствие ветки — смена формы ответа, а не «вакансий нет». Пустой список
  // здесь означал бы «выдача кончилась» и молча оборвал бы обход.
  if (!result || !Array.isArray(result.vacancies)) {
    throw new Error(
      `ответ поиска без vacancySearchResult.vacancies — форма ответа изменилась (запрос «${text}», стр. ${page + 1})`,
    );
  }

  const cards = result.vacancies
    .map((v) => {
      const id = v.vacancyId ? String(v.vacancyId) : null;
      const labels = Array.isArray(v.userLabels) ? v.userLabels : [];
      return {
        id,
        title: v.name ?? null,
        url: id ? `${ORIGIN}/vacancy/${id}` : null,
        responded: labels.some((l) => RESPONDED.includes(l)),
        discarded: labels.some((l) => DISCARDED.includes(l)),
      };
    })
    .filter((v) => v.id);

  return { cards, total: Number(result.totalResults ?? 0) };
}
