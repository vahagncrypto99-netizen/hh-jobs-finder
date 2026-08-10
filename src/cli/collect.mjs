#!/usr/bin/env node
// Сбор вакансий с hh.ru — точка входа.
//
//   node src/cli/collect.mjs [--count=N] [--query=...] [--period=N] [--dry-run] [--json]
//
// Коды выхода: 0 — успех, 2 — нужен вход на hh.ru, 1 — ошибка.

import { collectVacancies } from "../application/collect.mjs";
import { parseArgs, run } from "./args.mjs";

const args = parseArgs();
const json = args.flag("json");

await run((log) => collectVacancies({
  count: args.number("count"),
  query: args.value("query"),
  period: args.number("period"),
  dryRun: args.flag("dry-run"),
  log,
}), {
  json,
  onResult: (r, log) => {
    log(`\nсобрано новых: ${r.collected}${r.dryRun ? " (dry-run, реестр не тронут)" : ""}`);
    log(`отсеяно пре-фильтром: ${r.prefiltered}`);
    for (const [rule, n] of Object.entries(r.prefilteredByRule ?? {}).sort((a, b) => b[1] - a[1])) {
      log(`  ${rule}: ${n}`);
    }
    for (const w of r.warnings ?? []) log(`внимание: ${w}`);
  },
});
