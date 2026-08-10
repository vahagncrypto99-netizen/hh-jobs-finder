#!/usr/bin/env node
// Снятие статусов откликов с hh.ru — точка входа. Только чтение.
//
//   node src/cli/track-responses.mjs [--dry-run] [--json]
//
// Коды выхода: 0 — успех, 2 — нужен вход на hh.ru, 1 — ошибка.

import { trackResponses, normalizeState } from "../application/track-responses.mjs";
import { parseArgs, run } from "./args.mjs";

const args = parseArgs();

// Статусы hh.ru приходят с неразрывным пробелом. Замена на обычный уже дважды
// становилась пустой операцией — литеральный невидимый символ в регулярке не
// переживает ни перенос файла, ни автоформатирование, и молча ломает
// сопоставление со словарём. Тест держит именно этот случай.
if (args.flag("self-test")) {
  const NBSP = "\u00A0";
  const cases = [
    [[`Не${NBSP}просмотрен`], "sent"],
    [[`Просмотрен`], "viewed"],
    [[`Отказ`], "rejected"],
    [[`Приглашение`], "invited"],
    [[`Отказ`, `Просмотрен`], "rejected"],
    [[], "sent"],
  ];
  let failures = 0;
  for (const [tags, expected] of cases) {
    const { state, unknown } = normalizeState(tags);
    const ok = state === expected && !unknown;
    if (!ok) failures++;
    console.log(`${ok ? "OK  " : "ПРОВАЛ"} ${JSON.stringify(tags)} → ${state}${unknown ? ` (не опознан: ${unknown})` : ""}, ждали ${expected}`);
  }
  console.log(failures ? `\nПРОВАЛ: ${failures}` : "\nOK: статусы распознаются, неразрывный пробел не мешает");
  process.exit(failures ? 1 : 0);
}
const json = args.flag("json");

await run((log) => trackResponses({ dryRun: args.flag("dry-run"), log }), {
  json,
  onResult: (r, log) => {
    log(`\nоткликов: ${r.total}`);
    for (const [state, n] of Object.entries(r.byState ?? {})) log(`  ${state}: ${n}`);
    if (r.changes?.length) {
      log("изменилось с прошлой проверки:");
      for (const c of r.changes) log(`  ${c.id} ${c.title}: ${c.from} → ${c.to}`);
    }
  },
});
