#!/usr/bin/env node
// Детерминированный прогон Gate 1 по всем письмам реестра. Без ИИ, мгновенно.
//
// Метрика: доля писем, проходящих стоп-лист и плотность. По ней и видно
// динамику — старые письма её держат внизу, новые поднимают.
//
//   node tests/run-lint.mjs [--limit=N]

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { lintLetter } from "../app/scripts/lint-letter.mjs";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const limit = Number(process.argv.find((a) => a.startsWith("--limit="))?.split("=")[1]) || Infinity;

const registry = parseYaml(readFileSync(join(REPO, "data/vacancies-registry.yaml"), "utf8")) ?? [];
const letters = registry.filter((v) => v.letter).slice(0, limit);

if (!letters.length) {
  console.log("в реестре нет писем — сначала прогони пайплайн");
  process.exit(0);
}

const reasons = {};
const rows = [];
let passed = 0;

for (const v of letters) {
  const problems = lintLetter(v.letter);
  if (!problems.length) passed++;
  for (const p of problems) reasons[p.why] = (reasons[p.why] ?? 0) + 1;
  rows.push({ id: v.id, title: (v.title ?? "").slice(0, 42), problems });
}

const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
const body = [
  "## Что валит письма",
  "",
  "| Писем | Причина |",
  "|---|---|",
  ...top.map(([why, n]) => `| ${n} | ${why} |`),
  "",
  "## По письмам",
  "",
  ...rows.map((r) =>
    r.problems.length
      ? `- ❌ \`${r.id}\` ${r.title} — ${r.problems.map((p) => p.kind).join(", ")}`
      : `- ✅ \`${r.id}\` ${r.title}`,
  ),
].join("\n");

const result = writeReport("lint", { passed, total: letters.length, extra: { доля: `${Math.round((passed / letters.length) * 100)}%` } }, body);

console.log(`Gate 1: ${passed} из ${letters.length} писем проходят (${Math.round((passed / letters.length) * 100)}%)`);
console.log(`эталон: ${result.verdict}`);
if (top.length) console.log(`\nчаще всего валит: ${top[0][1]}× — ${top[0][0]}`);
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = result.worse ? 1 : 0;
