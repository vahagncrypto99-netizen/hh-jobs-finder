#!/usr/bin/env node
// Прогон скилла ru-ai-check по реальным письмам из реестра.
//
// Проверяет не текст, а сам гейт: письма старой генерации он обязан валить,
// прошедшие Gate 1 — пропускать. Расхождение означает, что скилл разъехался
// с детерминированной проверкой, и это ловится здесь, а не на живом отклике.
//
//   node tests/run-ai-check.mjs [--count=N] [--ids=1,2]

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import { lintLetter } from "../app/scripts/lint-letter.mjs";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const THRESHOLD = 7.0;

const registry = parseYaml(readFileSync(join(REPO, "data/vacancies-registry.yaml"), "utf8")) ?? [];
const withLetters = registry.filter((v) => v.letter);

const ids = arg("ids")?.split(",").map((s) => s.trim());
const count = Number(arg("count")) || 4;

// Берём смесь: письма, которые Gate 1 валит, и те, что он пропускает —
// иначе прогон покажет только одну сторону.
const failing = withLetters.filter((v) => lintLetter(v.letter).length);
const clean = withLetters.filter((v) => !lintLetter(v.letter).length);
// Если одна из корзин пуста (например, все письма пока старого стиля),
// добираем из другой — иначе выборка молча окажется меньше запрошенной.
function mix(a, b, n) {
  const out = [...a.slice(0, Math.ceil(n / 2)), ...b.slice(0, Math.floor(n / 2))];
  const rest = [...a, ...b].filter((v) => !out.includes(v));
  return [...out, ...rest.slice(0, n - out.length)];
}
const sample = ids
  ? withLetters.filter((v) => ids.includes(String(v.id)))
  : mix(clean, failing, count);

if (!sample.length) {
  console.log("в реестре нет писем для проверки");
  process.exit(0);
}

console.log(`оцениваю ${sample.length} реальных писем скиллом ru-ai-check…`);

const rows = [];
let agreed = 0;

for (const v of sample) {
  const gate1 = lintLetter(v.letter);
  const expect = gate1.length ? "fail" : "pass";

  const prompt = `Оцени сопроводительное письмо скиллом ru-ai-check.

Рабочая директория: ${REPO}
Прочитай \`.claude/skills/ru-ai-check/SKILL.md\`, затем ОБЯЗАТЕЛЬНО
\`.claude/skills/ru-ai-check/references/cover-letter.md\` и раздел «Профиль сопроводительное
письмо» в \`references/scoring.md\` — это отклик на вакансию, значит применяется этот профиль
(типографика не оценивается, веса перенормированы).

ПИСЬМО:
---
${v.letter}
---

Верни РОВНО одну строку и ничего больше:
SCORE=<балл с одним знаком> VERDICT=<pass|fail> WHY=<одна фраза, главное замечание>
Порог прохождения — ${THRESHOLD}. Файлы не изменяй.`;

  process.stdout.write(`  ${v.id} (Gate 1: ${expect})… `);
  let out = "";
  try {
    out = execFileSync("claude", ["-p", prompt, "--allowedTools", "Read,Glob,Grep,Skill", "--output-format", "text"], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 6 * 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (e) {
    console.log("ошибка");
    rows.push({ v, expect, got: "error", score: null, why: String(e.message).split("\n")[0] });
    continue;
  }

  const score = Number(out.match(/SCORE=([\d.]+)/)?.[1] ?? NaN);
  const got = out.match(/VERDICT=(pass|fail)/)?.[1] ?? (score >= THRESHOLD ? "pass" : "fail");
  const why = out.match(/WHY=(.+)/)?.[1]?.trim() ?? "";
  const ok = got === expect;
  if (ok) agreed++;
  console.log(`${score} → ${got} ${ok ? "✓" : "✗ расхождение"}`);
  rows.push({ v, expect, got, score, why, ok });
}

const body = [
  "Сверка двух гейтов: детерминированный Gate 1 и смысловая оценка ru-ai-check.",
  "Расхождение — повод править не письмо, а один из гейтов.",
  "",
  "| id | Gate 1 | ru-ai-check | Балл | Сходится | Замечание |",
  "|---|---|---|---|---|---|",
  ...rows.map((r) => `| \`${r.v.id}\` | ${r.expect} | ${r.got} | ${r.score ?? "—"} | ${r.ok ? "✅" : "❌"} | ${(r.why ?? "").slice(0, 70)} |`),
].join("\n");

const result = writeReport("ai-check", { passed: agreed, total: rows.length, extra: { порог: THRESHOLD } }, body);
console.log(`\nгейты сходятся: ${agreed} из ${rows.length}`);
console.log(`эталон: ${result.verdict}`);
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = result.worse ? 1 : 0;
