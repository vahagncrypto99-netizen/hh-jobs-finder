#!/usr/bin/env node
// Отправка откликов — точка входа.
//
//   node src/cli/apply.mjs [--live] [--limit=N] [--id=NNN] [--json]
//
// Без `--live` ничего не отправляется. Коды выхода: 0 — успех,
// 2 — нужен вход, 3 — hh.ru показал проверку, 1 — ошибка.

import { applyToVacancies } from "../application/apply.mjs";
import { parseArgs, run } from "./args.mjs";

const args = parseArgs();
const json = args.flag("json");

await run((log) => applyToVacancies({
  live: args.flag("live"),
  limit: args.number("limit"),
  id: args.value("id"),
  log,
}), {
  json,
  onResult: (r, log) => {
    log(`\nотправлено: ${r.applied}, нужен агент: ${r.needsLlm}, ошибок: ${r.failed}`);
    for (const w of r.warnings ?? []) log(`внимание: ${w}`);
  },
});
