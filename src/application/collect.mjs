// Детерминированный сбор вакансий с hh.ru — без ИИ.
//
// Обходит поисковые запросы из config.yaml по очереди, отбрасывает уже
// известные/откликнутые/скрытые карточки, открывает страницу каждой новой
// вакансии и дописывает её в реестр со статусом `pending`.
//
// Импортируемый сценарий: логин-стена возвращается флагом `loginRequired`,
// а не остановкой процесса — код возврата выбирает точка входа.

import { launch, checkLogin, waitForVacancy, open } from "../adapters/hh/browser.mjs";
import { searchResultCards } from "../adapters/hh/search-page.mjs";
import { vacancyDetails } from "../adapters/hh/vacancy-page.mjs";
import { requireConfig, searchSettings, prefilterEnabled, matchingRules } from "../adapters/config.mjs";
import { knownIds, readAll, append, yamlString, nowStamp } from "../adapters/storage/registry.mjs";
import { cardVerdict, recordVerdict } from "../domain/matching/prefilter.mjs";
import { buildEmployerHistory, employerVerdict } from "../domain/matching/employer.mjs";

/** URL поиска: базовый адрес + фильтры из конфига + один поисковый запрос. */
function searchUrl(search, text, page) {
  const params = new URLSearchParams();
  params.set("text", text);
  for (const [key, value] of Object.entries(search.filters ?? {})) {
    if (key === "text" || value === null || value === undefined) continue;
    params.set(key, String(value));
  }
  if (page > 0) params.set("page", String(page));
  return `${search.baseUrl}?${params}`;
}

/**
 * Запись реестра в том же стиле, в каком её писал LLM-агент.
 *
 * `verdict` — вердикт пре-фильтра (`{ rule, reason, tier }`), если вакансия им
 * отсеяна; тогда запись уходит сразу со `status: skipped`, минуя `pending`.
 * Отсев по карточке (`tier: "card"`) видел только заголовок — навыков,
 * описания и зарплаты в нём нет, и подстановка `null` для них выдавала бы
 * отсутствие данных за факт о вакансии, поэтому эти поля просто не пишутся.
 */
function renderEntry(v, verdict = null) {
  const lines = [
    `- id: ${yamlString(v.id)}`,
    `  url: ${v.url}`,
    `  title: ${yamlString(v.title ?? "")}`,
  ];

  if (!verdict || verdict.tier !== "card") {
    const skills = (v.skills ?? []).map(yamlString).join(", ");
    lines.push(
      `  company: ${yamlString(v.company ?? "")}`,
      `  employer_id: ${v.employer_id ? yamlString(v.employer_id) : "null"}`,
      `  salary: ${v.salary ? yamlString(v.salary) : "null"}`,
      `  experience: ${v.experience ? yamlString(v.experience) : "null"}`,
      `  work_format: ${v.work_format ? yamlString(v.work_format) : "null"}`,
      `  area: ${v.area ? yamlString(v.area) : "null"}`,
      `  employment: ${v.employment ? yamlString(v.employment) : "null"}`,
      `  skills: [${skills}]`,
      `  description: ${yamlString(v.description ?? "")}`,
    );
  }

  // Дата сбора — то, на чём стоит фильтр периода в дашборде. Без неё запись
  // видна только в окне «всё время».
  lines.push(`  collected_at: ${yamlString(v.collected_at ?? nowStamp())}`);

  if (verdict) {
    lines.push(
      `  status: skipped`,
      `  verdict_reason: ${yamlString(verdict.reason)}`,
      `  verdict_by: prefilter`,
    );
  } else {
    lines.push(`  status: pending`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * @param {{
 *   count?: number,
 *   dryRun?: boolean,
 *   query?: string,
 *   period?: number|string,
 *   log?: (msg: string) => void,
 * }} opts
 */
export async function collectVacancies({ count, dryRun = false, query, period, log = () => {} } = {}) {
  const cfg = requireConfig();
  const search = searchSettings(cfg);
  const limit = count || search.count;
  const maxPages = search.maxPages;

  // Разовые переопределения (config.yaml не трогают): удобно, когда нужно
  // добрать вакансий по конкретному запросу или заглянуть глубже по времени.
  const queries = query ? [query] : search.queries;
  if (!queries.length) throw new Error("в config.yaml нет поисковых запросов");
  const filters = period ? { ...search.filters, search_period: Number(period) } : search.filters;

  // Матчинг и флаг включения читаются один раз на весь прогон, а не на
  // каждую вакансию: список правил внутри прогона не меняется.
  const prefilterOn = prefilterEnabled(cfg);
  const matching = prefilterOn ? matchingRules(cfg) : null;

  // История откликов по работодателям для reapply_after_days — строится один
  // раз из уже собранного реестра, а не на каждую вакансию: список прошлых
  // откликов внутри прогона не меняется.
  const employerHistory = matching ? buildEmployerHistory(readAll()) : new Map();

  const known = knownIds();
  // Порядок обхода — источник правды для реестра: и собранные, и отсеянные
  // пре-фильтром вакансии пишутся одним проходом append() в этом порядке.
  const entries = [];
  let collectedCount = 0; // лимит считает только то, что дошло до анализа
  const skippedByRule = {};
  const warnings = [];
  let loginRequired = false;

  const { context, profile } = await launch();
  log(`профиль: ${profile.name} (${profile.cookies} cookies)`);
  const page = await context.newPage();

  try {
    outer: for (const q of queries) {
      if (collectedCount >= limit) break;

      for (let pageNum = 0; pageNum < maxPages; pageNum++) {
        if (collectedCount >= limit) break;

        await open(page, searchUrl({ baseUrl: search.baseUrl, filters }, q, pageNum));

        if (pageNum === 0 && q === queries[0]) {
          const auth = await checkLogin(page);
          if (!auth.loggedIn) {
            loginRequired = true;
            break outer;
          }
        }

        const cards = await searchResultCards(page);
        if (!cards.length) break; // выдача кончилась

        const fresh = cards.filter((c) => !known.has(c.id) && !c.responded && !c.discarded);
        log(`«${q}» стр.${pageNum + 1}: ${cards.length} карточек, новых ${fresh.length}`);

        for (const card of fresh) {
          if (collectedCount >= limit) break;
          known.add(card.id); // запросы пересекаются — второй раз не открываем

          // Ярус карточки: заголовок уже на руках, страницу открывать незачем,
          // если вердикт по нему уже ясен.
          if (matching) {
            const verdict = cardVerdict({ title: card.title }, matching);
            if (verdict) {
              entries.push({ data: card, verdict: { ...verdict, tier: "card" } });
              skippedByRule[verdict.rule] = (skippedByRule[verdict.rule] ?? 0) + 1;
              log(`  - ${card.title} — пре-фильтр по карточке (${verdict.rule})`);
              continue;
            }
          }

          try {
            await open(page, card.url);
            await waitForVacancy(page);
            const details = await vacancyDetails(page);

            if (details.already_responded) continue; // отклик уже был
            if (!details.title || !details.description) {
              warnings.push(`${card.id}: не извлеклись title/description — селекторы могли поменяться`);
              continue;
            }

            const vacancy = { id: card.id, url: card.url, ...details };

            // Ярус полной записи: заголовок, навыки и описание уже собраны —
            // до анализатора не должны доходить только выжившие. Сюда же —
            // память о работодателе: чёрный список и окно повторного отклика
            // видны только после открытия страницы (employer_id идёт с неё).
            const verdict = matching
              ? (recordVerdict(vacancy, matching) ?? employerVerdict(vacancy, matching, employerHistory))
              : null;
            if (verdict) {
              entries.push({ data: vacancy, verdict: { ...verdict, tier: "record" } });
              skippedByRule[verdict.rule] = (skippedByRule[verdict.rule] ?? 0) + 1;
              log(`  - ${details.title} — пре-фильтр (${verdict.rule})`);
              continue;
            }

            entries.push({ data: vacancy, verdict: null });
            collectedCount++;
            log(`  + ${details.title} — ${details.company}`);
          } catch (e) {
            warnings.push(`${card.id}: ${String(e.message || e).split("\n")[0]}`);
          }
        }
      }
    }
  } finally {
    await context.close().catch(() => {});
  }

  const skippedEntries = entries.filter((e) => e.verdict);
  const collectedEntries = entries.filter((e) => !e.verdict);

  if (loginRequired) {
    // Логин-стена бьёт на первом же обращении к выдаче — до неё карточки ещё
    // не открывались, entries пуст, писать в реестр нечего.
  } else if (dryRun) {
    // Показать ровно то, что ушло бы в реестр — иначе dry-run проверяет
    // только обход страниц, но не формат записи. Отсеянные пре-фильтром
    // записи входят сюда же: без них dry-run не подтверждает их формат.
    if (entries.length) {
      log("\n--- что было бы дописано в реестр ---");
      log(entries.map((e) => renderEntry(e.data, e.verdict)).join("\n"));
    }
  } else {
    append(entries.map((e) => renderEntry(e.data, e.verdict)));
  }

  return {
    collected: collectedEntries.length,
    ids: collectedEntries.map((e) => e.data.id),
    // Отсеянные пре-фильтром в лимит count не входят — это к вопросу о том,
    // что их подсчёт живёт отдельным полем, а не портит существующие.
    prefiltered: skippedEntries.length,
    prefilteredIds: skippedEntries.map((e) => e.data.id),
    // Разбивка по правилам — то, по чему видно, ЧЕМ именно отсеяно;
    // без неё цифра отсева ничего не объясняет.
    prefilteredByRule: skippedByRule,
    queriesUsed: queries.length,
    dryRun,
    warnings,
    loginRequired,
  };
}
