// Разбор страницы отдельной вакансии hh.ru.
//
// Та же причина выноса, что и у search-page.mjs: разметка сайта — не логика
// сценария сбора, который эти детали только использует.

/** По открытой странице вакансии возвращает её детали для реестра. */
export async function vacancyDetails(page) {
  return page.evaluate(() => ({
    title: document.querySelector('[data-qa="vacancy-title"]')?.textContent.trim() || null,
    // Города в шапке вакансии нет — он живёт в секции «Где предстоит работать»,
    // причём и у полностью удалённых вакансий тоже. Формат «Москва, Савёловская,
    // …», нам нужна первая часть. Атрибуты data-qa у этого блока меняются чаще
    // остальных, поэтому последним рубежом ищем по заголовку секции.
    area: (() => {
      const byAttr = [
        '[data-qa="vacancy-view-raw-address"]',
        '[data-qa="vacancy-view-location"]',
        '[data-qa="vacancy-address"]',
      ]
        .map((sel) => document.querySelector(sel)?.textContent?.trim())
        .find(Boolean);

      let raw = byAttr || "";
      if (!raw) {
        const heading = Array.from(document.querySelectorAll("h2, h3")).find((h) =>
          h.textContent.includes("Где предстоит работать"),
        );
        const block = heading?.parentElement?.textContent || "";
        raw = block.replace(heading?.textContent || "", "").trim();
      }
      return raw.split(",")[0].trim() || null;
    })(),
    salary:
      document.querySelector('[data-qa="vacancy-salary"]')?.textContent.replace(/\s+/g, " ").trim() ||
      null,
    experience: document.querySelector('[data-qa="vacancy-experience"]')?.textContent.trim() || null,
    employment: document.querySelector('[data-qa="common-employment-text"]')?.textContent.trim() || null,
    work_format:
      Array.from(document.querySelectorAll('[data-qa="work-formats-text"]'))
        // На странице подпись поля склеена со значением: «Формат работы: удалённо».
        .map((e) => e.textContent.trim().replace(/^Формат работы:\s*/i, ""))
        .join(", ") || null,
    company: document.querySelector('[data-qa="vacancy-company-name"]')?.textContent.trim() || null,
    // Ключ работодателя для памяти о нём: ИНН на странице вакансии нет вовсе, а
    // название пишут как попало («TRONK» / «ООО ТРОНК»). Ссылка на карточку
    // компании есть на любой странице вакансии — ищем по вхождению в href, а не
    // по data-qa, он вокруг этой ссылки меняется чаще прочих.
    employer_id: (() => {
      const link = document.querySelector('a[href*="/employer/"]');
      const match = link?.getAttribute("href")?.match(/\/employer\/(\d+)/);
      return match ? match[1] : null;
    })(),
    description:
      document.querySelector('[data-qa="vacancy-description"]')?.innerText.trim().replace(/\s+/g, " ") ||
      null,
    skills: Array.from(document.querySelectorAll('[data-qa="skills-element"]')).map((e) =>
      e.textContent.trim(),
    ),
    // Баннер «Вы откликнулись» держится только сразу после отправки; позже
    // остаётся ссылка на отклик. Проверяем оба признака.
    already_responded:
      document.body.innerText.includes("Вы откликнулись") ||
      !!document.querySelector('[data-qa="vacancy-response-link-view-topic"]'),
  }));
}
