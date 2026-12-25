#!/usr/bin/env node
// Снятие статусов откликов с hh.ru — точка входа. Только чтение.
//
//   node src/cli/track-responses.mjs [--dry-run] [--json]
//
// Коды выхода: 0 — успех, 2 — нужен вход на hh.ru, 1 — ошибка.

import { trackResponses, normalizeState } from "../application/track-responses.mjs";
import { parseArgs, run } from "./args.mjs";

const args = parseArgs();

// Быстрая проверка словаря состояний без сети. Прежде она держала другой
// случай — неразрывный пробел в русских подписях тегов, — но подписей больше
// нет: hh.ru отдаёт состояние значением (`lastState`), и ломаться теперь может
// только сам словарь.
if (args.flag("self-test")) {
  const cases = [
    ["RESPONSE", "response", false],
    ["DISCARD", "discard", false],
    ["DISCARD_BY_APPLICANT", "discard", false],
    ["INTERVIEW", "interview", false],
    ["HIRED", "hired", false],
    [null, "response", false],
    // Незнакомое значение не сводится к ближайшему по смыслу: hh.ru мог
    // завести статус, которого не было на разведке.
    ["SOMETHING_NEW", "something_new", true],
  ];
  let failures = 0;
  for (const [input, expected, wantUnknown] of cases) {
    const { state, unknown } = normalizeState(input);
    const ok = state === expected && Boolean(unknown) === wantUnknown;
    if (!ok) failures++;
    console.log(`${ok ? "OK  " : "ПРОВАЛ"} ${JSON.stringify(input)} → ${state}${unknown ? ` (незнакомое: ${unknown})` : ""}, ждали ${expected}`);
  }
  console.log(failures ? `\nПРОВАЛ: ${failures}` : "\nOK: словарь состояний цел");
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
