// Разбор страницы поисковой выдачи hh.ru.
//
// Разметка выдачи — специфика внешнего сайта: ей место здесь, а не в
// сценарии сбора, который эти карточки только использует.

/**
 * По открытой странице выдачи возвращает карточки вакансий.
 *
 * `responded` и `discarded` проверяются оба — по любому из них карточка не
 * идёт на открытие страницы вакансии в сценарии сбора.
 */
export async function searchResultCards(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('article[data-qa="vacancy-serp__vacancy"]'))
      .map((a) => {
        const link = a.querySelector('a[data-qa="serp-item__title"]');
        const url = (link?.href || "").split("?")[0];
        return {
          id: (url.match(/vacancy\/(\d+)/) || [])[1] || null,
          title: a.querySelector('[data-qa="serp-item__title-text"]')?.textContent.trim() || null,
          url,
          responded: !!a.querySelector('[data-qa="vacancy-serp__vacancy_responded"]'),
          discarded: !!a.querySelector('[data-qa="vacancy-serp__vacancy_discard"]'),
        };
      })
      .filter((v) => v.id),
  );
}
