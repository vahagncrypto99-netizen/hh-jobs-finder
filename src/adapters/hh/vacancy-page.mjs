// Разбор карточки вакансии hh.ru.
//
// Отдельной JSON-ручки у карточки нет (`/shards/vacancy/{id}` отвечает 404), но
// страница несёт весь стейт SPA в `<template id="HH-Lux-InitialState">` — 656 КБ
// JSON, из которых нам нужна ветка вакансии (см. `vacancyBranch`). Это не возврат к разбору
// разметки: `data-qa` меняются с каждым редизайном, а форма стейта — контракт
// между сервером и собственным фронтендом hh.ru и живёт заметно дольше.
//
// Поля реестра при этом НЕ меняются: те же `title`, `area`, `salary`,
// `experience`, `work_format`, `employment`, `company`, `employer_id`,
// `description`, `skills`. Переезд должен быть сверяем со старыми записями
// один в один, иначе неясно, что сломалось — API или отбор.
//
// Тонкость, ради которой стоит читать дальше: `vacancyView` отдаёт КОДЫ
// (`between3And6`, `FULL`, `REMOTE`), а реестр хранит человеческий текст —
// его читает LLM-анализатор. Словарь для перевода берётся не из головы: hh.ru
// кладёт его в тот же стейт, в ветку `vacancyFieldsDictionary`.

import { ORIGIN, decodeEntities } from "./api.mjs";

/**
 * Опыт работы — единственное, чего нет в словаре hh.ru.
 *
 * Тексты взяты не из головы: ровно так их писала страница вакансии, и ровно так
 * они лежат в 579 записях реестра («3–6 лет»). Тире здесь среднее (–), а не
 * дефис — тоже как в реестре.
 */
const EXPERIENCE = {
  noExperience: "не требуется",
  between1And3: "1–3 года",
  between3And6: "3–6 лет",
  moreThan6: "более 6 лет",
};

/**
 * Занятость: словарь hh.ru даёт короткие подписи для фильтра («Полная»), а на
 * странице вакансии к двум из них добавляется слово «занятость» — и в реестре
 * лежит именно страничный вариант («Полная занятость», 543 записи). Остальные
 * коды словарь и страница пишут одинаково, поэтому здесь только исключения.
 */
const EMPLOYMENT_SUFFIX = { FULL: " занятость", PART: " занятость" };

/**
 * Обычный пробел вместо неразрывного.
 *
 * hh.ru пишет по типографским правилам: «на месте работодателя», «за месяц» и
 * разряды сумм у него склеены U+00A0. Реестру это вредит трижды, и все три раза
 * уже случились: YAML сохраняет такой пробел как escape `\_`, приложение
 * показывает его как подчёркивание («за_месяц»), а в реестре одно и то же
 * значение начинает лежать в двух видах — 108 записей «на\_месте работодателя»
 * против 9 прежних «на месте работодателя».
 *
 * Поэтому чужая типографика остаётся за границей провода: внутрь идёт текст в
 * том виде, в каком реестр писал его все прошлые месяцы.
 */
const plain = (value) => (value == null ? null : String(value).replace(/[\u00a0\u202f]/g, " "));

/** Перевод кода в текст по словарю страницы: `[{id, text}]` → текст. */
function fromDictionary(dictionary, section, code) {
  if (!code) return null;
  const entry = (dictionary?.[section] ?? []).find((item) => item.id === code);
  return plain(entry?.text ?? code); // неизвестный код отдаём как есть, а не теряем
}

/**
 * HTML описания в плоский текст.
 *
 * Блочные теги превращаются в пробел до срезания разметки: без этого
 * «…опыт работы</li><li>знание SQL…» склеилось бы в «работызнание».
 */
export function htmlToText(html) {
  return decodeEntities(
    String(html ?? "")
      .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr)>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Зарплата строкой — в том же виде, в каком её писал прежний разбор страницы.
 *
 * `noCompensation` — не «ноль», а «не указана»: реестр в этом случае хранит
 * null, и подставлять сюда цифру значило бы выдумывать факт о вакансии.
 */
export function formatCompensation(compensation, dictionary) {
  const c = compensation ?? {};
  if (c.noCompensation || (!c.from && !c.to)) return null;

  // Разряды — обычным пробелом: именно так лежат сотни прежних записей
  // («от 3 000 до 4 000 $ за месяц, на руки»), и разнобой в реестре дороже
  // типографской строгости. `toLocaleString` разделяет разряды неразрывным.
  const money = (n) => plain(Number(n).toLocaleString("ru-RU"));
  const currency = { RUR: "₽", RUB: "₽", USD: "$", EUR: "€", KZT: "₸", BYN: "Br", BYR: "Br", UZS: "сум" };
  const sign = currency[c.currencyCode] ?? c.currencyCode ?? "";

  // Три формы, ровно как в реестре: «от X до Y», «до Y», «X» — последняя при
  // равных границах или единственном значении.
  let range;
  if (c.from && c.to && c.from !== c.to) range = `от ${money(c.from)} до ${money(c.to)}`;
  else if (c.to && !c.from) range = `до ${money(c.to)}`;
  else range = money(c.from ?? c.to);

  const mode = fromDictionary(dictionary, "mode", c.mode);
  const period = mode ? ` ${mode.toLowerCase()}` : "";
  const gross = c.gross === true ? ", до вычета налогов" : c.gross === false ? ", на руки" : "";
  return `${range} ${sign}${period}${gross}`.trim();
}

/**
 * Ветка вакансии в стейте страницы — в той форме, в какой её отдал hh.ru.
 *
 * До 25.09.2026 поля вакансии (`name`, `description`, `status`, `company`…)
 * лежали прямо в `vacancyView`. Вечером того же дня площадка обернула их в
 * `vacancyView.vacancyFull.vacancy`, а в самом `vacancyView` оставила только
 * обвязку (`translations`, `isAdv`, ссылки). Замер: в 15:37 карточка ещё
 * разбиралась, в 22:35 все восемь новых вакансий пришли без title и
 * description. Прежняя форма остаётся на случай отката: фронтенд hh.ru
 * выкатывается волнами, и два ответа подряд могут прийти разной формы.
 *
 * Это единственное место, которое знает про обе формы: остальные читатели
 * (детали, архив, тест работодателя) берут ветку отсюда.
 */
export function vacancyBranch(state) {
  const view = state?.vacancyView;
  return view?.vacancyFull?.vacancy ?? view ?? null;
}

/**
 * Детали вакансии для реестра.
 *
 * @param {object} state разобранный HH-Lux-InitialState страницы вакансии
 * @param {string|number} id id вакансии — нужен, чтобы найти свою ветку в
 *   `applicantVacancyResponseStatuses`, где ключ строковый
 */
export function vacancyDetails(state, id) {
  const v = vacancyBranch(state);
  if (!v) throw new Error("в состоянии страницы нет vacancyView — форма ответа изменилась");

  const dictionary = state.vacancyFieldsDictionary;
  const status = state.applicantVacancyResponseStatuses?.[String(id)] ?? {};

  return {
    title: plain(v.name) ?? null,
    area: plain(v.area?.name) ?? null,
    salary: formatCompensation(v.compensation, dictionary),
    experience: EXPERIENCE[v.workExperience] ?? v.workExperience ?? null,
    employment: (() => {
      const text = fromDictionary(dictionary, "employmentForm", v.employmentForm);
      return text ? `${text}${EMPLOYMENT_SUFFIX[v.employmentForm] ?? ""}` : null;
    })(),
    // Строчная буква и запятая — доминирующий вид в реестре («удалённо»,
    // «на месте работодателя, удалённо или гибрид»). Регистр там разъезжался
    // сам собой, потому что прежний разбор брал текст как есть из разной
    // вёрстки; здесь он наконец один.
    work_format:
      (v.workFormats ?? [])
        .map((code) => fromDictionary(dictionary, "workFormats", code))
        .filter(Boolean)
        .map((text) => text.charAt(0).toLowerCase() + text.slice(1))
        .join(", ") || null,
    company: plain(v.company?.visibleName ?? v.company?.name),
    employer_id: v.company?.id ? String(v.company.id) : null,
    description: htmlToText(v.description) || null,
    // Навыки: до 25.09.2026 приходили обёрткой `{keySkill: [...]}`, с переездом
    // в `vacancyFull` — плоским массивом; у вакансии без навыков всё поле
    // равно null — не пустому объекту. Обе формы читаются по той же причине,
    // что и в `vacancyBranch`.
    skills: (Array.isArray(v.keySkills) ? v.keySkills : v.keySkills?.keySkill ?? []).map(plain),
    // Прямой признак вместо прежнего поиска баннера «Вы откликнулись» в тексте
    // страницы: тот держался только сразу после отправки.
    already_responded: status.alreadyApplied === true,
  };
}

/** Адрес карточки — в одном месте, чтобы не собирать строку по вызывающим. */
export const vacancyUrl = (id) => `${ORIGIN}/vacancy/${id}`;
