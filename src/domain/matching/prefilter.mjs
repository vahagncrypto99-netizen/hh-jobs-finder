// Детерминированный отсев вакансий по спискам конфига — без ИИ.
//
// Снимает с LLM решения, которые выносятся совпадением по спискам: заголовок из
// стоп-листа, чужой фреймворк в заголовке, вакансия про другой язык. Всё, что
// требует разбора смысла — «основной» фреймворк по тексту требований, порог
// опыта, «только офис» — остаётся анализатору.
//
// Главное правило: отсев ТОЛЬКО по положительному признаку. Отсутствие наших
// маркеров само по себе основанием не является — на реальном реестре это
// валило живые вакансии с общим заголовком и пустыми тегами («Веб-программист»).
//
// Чистый модуль: правила получают уже разобранные `matching` параметром,
// файловую систему и конфиг не трогают — это забота вызывающего слоя.

import { lower, hasWord, firstHit } from "../text.mjs";

/**
 * Языки, чьё присутствие делает вакансию чужой, когда наших маркеров нет.
 *
 * Это словарь фактов о мире, а не о кандидате, поэтому он в коде, а не в
 * конфиге: пользователю нечего в нём настраивать. Согласованность с профилем
 * поиска даёт `rivalLanguages()` — она вычитает отсюда всё, что названо нашим.
 * Список намеренно узкий: сюда попало только то, что проверено на реестре.
 */
export const KNOWN_LANGUAGES = [
  "Java", "Go", "Golang", "C#", ".NET", "dotnet", "Python", "Ruby", "Rails",
  "Kotlin", "Scala", "Rust", "C++", "Swift", "Elixir", "Erlang", "1С", "1C",
  "Delphi", "Perl",
];

/** Наши маркеры: то, при виде чего вакансия точно заслуживает разбора. */
function ourMarkers(m) {
  return [...(m.primary_languages ?? []), ...(m.core_stack ?? []), ...(m.frontend_stack ?? [])];
}

/** Чужие языки минус всё, что названо нашим — иначе смена профиля поиска на
 *  Python превратила бы Python в признак чужой вакансии. */
export function rivalLanguages(m) {
  const ours = new Set(
    [...(m.primary_languages ?? []), ...(m.core_stack ?? []), ...(m.acceptable_secondary ?? [])]
      .map(lower),
  );
  return KNOWN_LANGUAGES.filter((lang) => !ours.has(lower(lang)));
}

const skillsText = (v) => (v.skills ?? []).map(lower).join(" | ");

/**
 * Вакансия про ИИ — значит решает модель, а не список.
 *
 * Маркеры намеренно узкие, роль-образующие: `GenAI`, `LLM`, `RAG`,
 * `промпт-инжиниринг`. Голые «AI» и «ИИ» в список не входят, и это замер, а не
 * вкус: с ними на реестре из 1111 записей к модели уезжали «Технический
 * писатель», «CRM-маркетолог» и «Product Manager (дейтинг)» — слово «AI»
 * сегодня есть в описании чего угодно. С узким списком делта — 12 записей, и
 * это настоящие AI-роли плюс несколько пограничных.
 */
function aiMarker(vacancy, m) {
  const ai = m.ai_stack ?? [];
  if (!ai.length) return null;
  const everywhere = `${lower(vacancy.title)} | ${skillsText(vacancy)} | ${lower(vacancy.description)}`;
  return firstHit(everywhere, ai);
}

/**
 * Вердикт по одной карточке выдачи — на руках только заголовок.
 *
 * Вызывается ДО открытия страницы вакансии: если правило сработало, страницу
 * открывать незачем.
 *
 * @returns {{rule: string, reason: string}|null}
 */
export function cardVerdict(card, matching) {
  const m = matching ?? {};
  const title = lower(card.title);
  if (!title) return null;

  const banned = firstHit(title, m.title_blacklist);
  // Уровневое слово стоп-словом не считается: «Senior» — сигнал уровня, а не
  // руководящая роль. Сегодня списки не пересекаются, но правило должно
  // пережить пополнение title_ok_levels пользователем.
  if (banned && !(m.title_ok_levels ?? []).some((ok) => hasWord(lower(ok), banned))) {
    return { rule: "title_blacklist", reason: `в заголовке «${banned}» — из title_blacklist` };
  }

  const framework = firstHit(title, m.framework_blacklist);
  if (framework) {
    return {
      rule: "framework_in_title",
      reason: `в заголовке фреймворк «${framework}» — из framework_blacklist`,
    };
  }

  return null;
}

/**
 * Вердикт по полной записи — заголовок, навыки и описание.
 *
 * Включает правила заголовка, поэтому годится и для разбора бэклога, собранного
 * до появления пре-фильтра.
 *
 * @returns {{rule: string, reason: string}|null}
 */
export function recordVerdict(vacancy, matching) {
  const m = matching ?? {};
  const byCard = cardVerdict(vacancy, m);
  if (byCard) return byCard;

  const title = lower(vacancy.title);
  const skills = skillsText(vacancy);
  const visible = `${title} | ${skills}`;
  const ours = ourMarkers(m);

  // Все правила ниже рассуждают от ОТСУТСТВИЯ наших маркеров. Если список
  // наших технологий пуст, «наших маркеров нет» становится тавтологией и
  // отсеивает вообще всё — включая идеально подходящую вакансию. Пустой конфиг
  // означает «правил нет», а не «всё чужое»: молчим.
  if (!ours.length) return null;

  const ourMarker = firstHit(visible, ours);

  // Чужой фреймворк в тегах сам по себе ничего не значит: у «PHP-разработчика»
  // Symfony в навыках — совпадение по ядру стека, а не отказ. Правило работает
  // только там, где нашего не видно вовсе.
  if (!ourMarker) {
    const framework = firstHit(skills, m.framework_blacklist);
    if (framework) {
      return {
        rule: "framework_without_our_stack",
        reason: `в навыках «${framework}» из framework_blacklist, наших технологий не заявлено`,
      };
    }

    const rival = firstHit(visible, rivalLanguages(m));
    if (rival) {
      return {
        rule: "rival_language",
        reason: `вакансия про ${rival}, наших технологий не заявлено`,
      };
    }

    // Последний рубеж — описание. Заголовок бывает общим, а теги пустыми, и
    // стек назван только в тексте; молчим, пока не убедимся, что его нет и там.
    //
    // И ровно здесь единственное исключение — роли про ИИ. Нашего стека в них
    // нет по определению («Senior GenAI Engineer»: промпты, eval-сьюты, выбор
    // моделей), а человек их рассматривает. Правило `no_our_stack` — самое
    // слабое из трёх: оно рассуждает от чистого отсутствия, без единого
    // положительного признака. Поэтому AI-маркер снимает только его.
    //
    // Соседние правила он НЕ трогает, и это проверено на реестре: сними им
    // `rival_language` — и к модели уедут «Android (AI-native) разработчик» и
    // «Senior Unity / .NET Developer», где ИИ упомянут как инструмент. Там
    // положительный признак чужой вакансии есть, и он весомее.
    if (!firstHit(lower(vacancy.description), ours) && !aiMarker(vacancy, m)) {
      return {
        rule: "no_our_stack",
        reason: "ни одна наша технология не упомянута — ни в заголовке, ни в навыках, ни в описании",
      };
    }
  }

  return null;
}
