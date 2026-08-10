#!/usr/bin/env node
// Прогон скилла hh-letter на РЕАЛЬНЫХ вакансиях из реестра и реальном резюме.
//
// Для каждой выбранной вакансии поднимает `claude -p` со скиллом, получает
// письмо и тут же гоняет его через Gate 1. Метрика — сколько писем проходит
// гейт с первого раза; тексты писем целиком уходят в отчёт, чтобы можно было
// глазами оценить, стало лучше или хуже.
//
//   node tests/run-letter.mjs [--count=N] [--ids=1,2,3]
//
// Дорого: каждое письмо — отдельная сессия модели. По умолчанию три вакансии.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import { lintLetter } from "../app/scripts/lint-letter.mjs";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

const registry = parseYaml(readFileSync(join(REPO, "data/vacancies-registry.yaml"), "utf8")) ?? [];

/** Выбор вакансий: явные id или разнообразная выборка по темам. */
function pickVacancies() {
  const ids = arg("ids")?.split(",").map((s) => s.trim());
  if (ids) return registry.filter((v) => ids.includes(String(v.id)));

  const count = Number(arg("count")) || 3;
  // Берём те, что реально прошли матчинг: на них письмо и пишется в бою.
  const matched = registry.filter((v) => v.status === "applied" || v.status === "matched");
  const pool = matched.length ? matched : registry;

  // Разные компании и темы, а не три подряд из одной выдачи.
  const seen = new Set();
  const picked = [];
  for (const v of pool) {
    const key = (v.company ?? "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(v);
    if (picked.length >= count) break;
  }
  return picked;
}

const vacancies = pickVacancies();
if (!vacancies.length) {
  console.log("в реестре нет подходящих вакансий");
  process.exit(0);
}

console.log(`пишу письма для ${vacancies.length} реальных вакансий (это займёт пару минут)…`);

const rows = [];
let passed = 0;

for (const v of vacancies) {
  const prompt = `Напиши сопроводительное письмо для вакансии id \`${v.id}\`.

Рабочая директория: ${REPO}
Данные вакансии возьми из \`data/vacancies-registry.yaml\` (найди запись по id).
Резюме — \`resume.md\`, контакты и пороги — \`config.yaml\`.

Перечитай скилл hh-letter целиком: разделы Letter shape, Density, Openers, Voice, Gate 1.
Прогони черновик через Gate 1 (\`./scripts/lint-letter.sh -\`) и правь, пока не вернёт код 0.

Верни ТОЛЬКО текст письма, без YAML, без пояснений, без служебных блоков.`;

  process.stdout.write(`  ${v.id} ${(v.title ?? "").slice(0, 40)}… `);
  let letter = "";
  try {
    letter = execFileSync(
      "claude",
      ["-p", prompt, "--allowedTools", "Read,Bash,Glob,Grep,Skill", "--output-format", "text"],
      { cwd: REPO, encoding: "utf8", timeout: 8 * 60_000, maxBuffer: 10 * 1024 * 1024 },
    ).trim();
  } catch (e) {
    console.log("ошибка");
    rows.push({ v, letter: "", problems: [{ kind: "error", why: String(e.message).split("\n")[0] }] });
    continue;
  }

  const problems = lintLetter(letter);
  if (!problems.length) passed++;
  console.log(problems.length ? `${problems.length} замечаний` : "чисто");
  rows.push({ v, letter, problems });
}

const body = rows
  .map(({ v, letter, problems }) => {
    const body = letter.split(/\n(?=(?:Портфолио|Тг|Telegram|Гитлаб)\s*:)/i)[0].trim();
    return [
      `## ${v.id} — ${v.title ?? ""} (${v.company ?? ""})`,
      "",
      problems.length
        ? problems.map((p) => `- ❌ **${p.kind}**: ${p.why}`).join("\n")
        : `- ✅ Gate 1 чист · ${body.length} знаков`,
      "",
      "```",
      letter,
      "```",
      "",
    ].join("\n");
  })
  .join("\n");

const result = writeReport("letter", { passed, total: rows.length, extra: { "письма по реальным вакансиям": rows.length } }, body);
console.log(`\nGate 1 с первого раза: ${passed} из ${rows.length}`);
console.log(`эталон: ${result.verdict}`);
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = result.worse ? 1 : 0;
