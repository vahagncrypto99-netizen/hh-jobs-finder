// Разбор pending-бэклога пре-фильтром — без ИИ.
//
// Записи со `status: pending` могут остаться от прерванного прогона сбора или
// от периода до появления пре-фильтра в config.yaml — они собраны в обход
// правил и ушли бы к LLM-анализатору без разбора. Сценарий применяет к каждой
// такой записи те же правила полной записи (`recordVerdict`), что использует
// collect.mjs после открытия страницы вакансии, и переводит подошедшие под
// правило в `skipped` — закрывая разрыв, из-за которого такой бэклог обходил
// бы фильтр стороной.
//
// Реестр правится точечно (`registry.rewriteStatus`), а не пересобирается
// целиком: полный re-dump через YAML-сериализатор сломал бы блочные скаляры
// писем и комментарии в шапке файла (см. заголовок
// src/adapters/storage/registry.mjs).

import { requireConfig, matchingRules, prefilterEnabled } from "../adapters/config.mjs";
import { readAll, readRaw, rewriteStatus, writeRaw } from "../adapters/storage/registry.mjs";
import { recordVerdict } from "../domain/matching/prefilter.mjs";

/**
 * @param {{ dryRun?: boolean, log?: (msg: string) => void }} opts
 * @returns {Promise<{ decided: Array<{ id: string, title: string|null, rule: string, reason: string }> }>}
 */
export async function sweepBacklog({ dryRun = false, log = () => {} } = {}) {
  const cfg = requireConfig();
  if (!prefilterEnabled(cfg)) {
    log("пре-фильтр выключен в config.yaml (matching.prefilter: false) — бэклог не трогаем");
    return { decided: [] };
  }

  const matching = matchingRules(cfg);
  const pending = readAll().filter((v) => v.status === "pending");
  if (!pending.length) {
    log("pending-бэклога нет");
    return { decided: [] };
  }

  const decided = [];
  // Точечная правка идёт по нарастающему тексту: каждая следующая запись
  // ищется уже в результате предыдущей правки, а не в исходном файле —
  // иначе правки затирали бы друг друга смещёнными индексами.
  let text = readRaw();

  for (const v of pending) {
    const verdict = recordVerdict(v, matching);
    if (!verdict) continue;

    decided.push({ id: v.id, title: v.title ?? null, rule: verdict.rule, reason: verdict.reason });
    log(`  - ${v.title ?? v.id} — пре-фильтр (${verdict.rule})`);

    if (!dryRun) {
      const patched = rewriteStatus(text, v.id, {
        status: "skipped",
        fields: { verdict_reason: verdict.reason, verdict_by: "prefilter" },
      });
      if (patched == null) {
        log(`внимание: не удалось точечно поправить запись ${v.id} — статус не изменён`);
        continue;
      }
      text = patched;
    }
  }

  if (!dryRun && decided.length) writeRaw(text);

  log(`\nразобрано pending: ${pending.length}, отсеяно: ${decided.length}${dryRun ? " (dry-run, реестр не тронут)" : ""}`);

  return { decided };
}
