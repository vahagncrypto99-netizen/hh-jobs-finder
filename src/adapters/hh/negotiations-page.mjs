// Разбор страницы списка откликов hh.ru (/applicant/negotiations).
//
// Та же причина выноса, что и у остальных файлов этой директории: разметка
// сайта — не логика трекера, который эти строки только использует.

/** По открытой странице списка откликов возвращает строки: id вакансии,
 *  заголовок, компания, дата отклика и теги статуса. */
export async function negotiationRows(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-qa="negotiations-item"]')).map((el) => {
      const link = el.querySelector('a[href^="/vacancy/"]');
      const href = link?.getAttribute("href") || "";
      return {
        id: (href.match(/vacancy\/(\d+)/) || [])[1] || null,
        title: el.querySelector('[data-qa="negotiations-item-vacancy"]')?.textContent.trim() || null,
        company: el.querySelector('[data-qa="negotiations-item-company"]')?.textContent.trim() || null,
        // Дата отклика на hh.ru относительная («сегодня») или без года («8
        // августа») — храним как есть, разбор в ISO внёс бы предположения о
        // годе и часовом поясе, которые скрипт проверить не может.
        responded_at: el.querySelector('[data-qa="negotiations-item-date"]')?.textContent.trim() || null,
        // `data-qa` тега статуса — два токена через пробел («negotiations-tag
        // negotiations-item-viewed»), поэтому селектор по префиксу; забираем
        // все совпадения, а не первое — если разметка когда-нибудь покажет
        // несколько сигналов на строке, приоритет разберёт normalizeState.
        tags: Array.from(el.querySelectorAll('[data-qa^="negotiations-tag"]')).map((t) =>
          t.textContent.trim(),
        ),
      };
    }),
  );
}
