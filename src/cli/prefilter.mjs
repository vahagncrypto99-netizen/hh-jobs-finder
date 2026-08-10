#!/usr/bin/env node
// Детерминированный пре-фильтр — точка входа.
//
//   node src/cli/prefilter.mjs --registry    # вердикты по всему реестру
//   node src/cli/prefilter.mjs --sweep       # разобрать pending-бэклог
//   node src/cli/prefilter.mjs --self-test   # калибровка на известных случаях
//
// Коды выхода: 0 — успех, 1 — ошибка либо провал калибровки.

import { matchingRules } from "../adapters/config.mjs";
import { readAll } from "../adapters/storage/registry.mjs";
import { recordVerdict } from "../domain/matching/prefilter.mjs";
import { sweepBacklog } from "../application/sweep-backlog.mjs";
import { parseArgs } from "./args.mjs";

const args = parseArgs();
const matching = matchingRules();

if (args.flag("self-test")) {
  // Вакансии, на которых наивные формулировки правил ошибались. Реальные
  // записи реестра: LLM признал их подходящими. Фильтр обязан молчать.
  const mustPass = [
    { id: "134828603", title: "PHP-разработчик", skills: ["PHP", "Symfony", "MySQL"], description: "Laravel и Symfony" },
    { id: "135768671", title: "Middle PHP-разработчик в команду админки", skills: ["PHP", "Yii2"], description: "PHP, Yii2" },
    { id: "135795000", title: "Веб-программист", skills: [], description: "Разработка на PHP и Laravel, вёрстка" },
    { id: "135826974", title: "FullStack-разработчик", skills: [], description: "Наш стек: PHP, Laravel, Vue" },
  ];
  const mustSkip = [
    { id: "1", title: "Senior Backend Developer / Technical Lead [PHP] [Yii2]", skills: ["PHP"], description: "" },
    { id: "2", title: "Middle/Senior Java Developer", skills: ["Java", "Spring Boot"], description: "Java и Spring" },
    { id: "3", title: "Старший Go-разработчик, ML платформа", skills: ["Go", "Kubernetes"], description: "Go, Python" },
  ];

  let failures = 0;
  for (const v of mustPass) {
    const verdict = recordVerdict(v, matching);
    if (verdict) {
      failures++;
      console.log(`ЛОЖНЫЙ ОТСЕВ ${v.id} «${v.title}» — ${verdict.rule}: ${verdict.reason}`);
    }
  }
  for (const v of mustSkip) {
    if (!recordVerdict(v, matching)) {
      failures++;
      console.log(`ПРОПУЩЕНА ${v.id} «${v.title}» — правило не сработало`);
    }
  }
  console.log(
    failures
      ? `\nПРОВАЛ калибровки: ${failures}`
      : `\nOK: ${mustPass.length} живых пропущены, ${mustSkip.length} чужих отсеяны`,
  );
  process.exit(failures ? 1 : 0);
}

if (args.flag("sweep")) {
  const dryRun = args.flag("dry-run");
  const { decided } = await sweepBacklog({ dryRun, log: (m) => console.log(m) });
  for (const d of decided) console.log(`${d.id} ${d.title} — ${d.rule}: ${d.reason}`);
  console.log(`\nразобрано бэклога: ${decided.length}${dryRun ? " (dry-run, реестр не тронут)" : ""}`);
  process.exit(0);
}

if (args.flag("registry")) {
  const registry = readAll();
  const byRule = {};
  for (const v of registry) {
    const verdict = recordVerdict(v, matching);
    if (!verdict) continue;
    byRule[verdict.rule] = (byRule[verdict.rule] ?? 0) + 1;
    console.log(`${v.id} ${(v.title ?? "").slice(0, 46)} — ${verdict.rule}`);
  }
  const total = Object.values(byRule).reduce((a, b) => a + b, 0);
  console.log(`\nотсеял бы ${total} из ${registry.length}`);
  for (const [rule, n] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${rule}: ${n}`);
  }
  process.exit(0);
}

console.log("usage: prefilter.mjs --registry | --sweep [--dry-run] | --self-test");
process.exit(1);
