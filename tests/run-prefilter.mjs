#!/usr/bin/env node
// Сверка пре-фильтра с историей реестра: совпадают ли его вердикты с решениями
// LLM и, главное, не отсеивает ли он ни одной вакансии, которую LLM счёл
// подходящей — единственный провальный исход этой сюиты.
//
// Сверяемся только с записями без verdict_by: если поле стоит `prefilter`,
// вердикт уже вынес сам фильтр, и сверка с ним была бы проверкой фильтра
// самим собой.
//
//   node tests/run-prefilter.mjs

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { recordVerdict } from "../src/domain/matching/prefilter.mjs";
import { matchingRules } from "../src/adapters/config.mjs";
import { readAll } from "../src/adapters/storage/registry.mjs";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

const registry = readAll();
const matching = matchingRules();

// Только записи, вердикт по которым вынес LLM — иначе фильтр подтверждал бы
// сам себя на собственных же отсевах.
const byLlm = registry.filter((v) => v.verdict_by == null);
const skippedByLlm = byLlm.filter((v) => v.status === "skipped").length;

const byRule = {};
const falsePositives = [];
let filterSkips = 0;

for (const v of byLlm) {
  const verdict = recordVerdict(v, matching);
  if (!verdict) continue;
  filterSkips++;
  byRule[verdict.rule] = (byRule[verdict.rule] ?? 0) + 1;
  // Ложное срабатывание — единственный провальный исход: LLM принял вакансию,
  // а фильтр её отсеивает. Расхождение в обратную сторону — норма: LLM решал
  // по смыслу там, где совпадение по списку ничего не знает.
  if (v.status === "applied") {
    falsePositives.push({ id: v.id, title: v.title ?? "", rule: verdict.rule, reason: verdict.reason });
  }
}

// ---------------------------------------------------------------------------
// Профессии не нашего профиля.
//
// Реестр показал дыру: у QA-вакансии единственным «нашим маркером» оказался тег
// Docker, и его хватило, чтобы гейт `!ourMarker` в `recordVerdict` закрыл разом
// все правила про чужой профиль — вакансия ушла к модели. То же у чисто
// фронтовой: «нашим» там оказался JavaScript из frontend_stack, который живёт в
// списках ради fullstack-вакансий, а не ради фронта целиком.
//
// Ловится это заголовком: профессия названа в нём прямо, и card-ярус
// срабатывает ещё до открытия страницы. Правило проверяется вместе с ИМЕНЕМ —
// иначе тест зазеленел бы от срабатывания любого другого, то есть по неверной
// причине.
//
// Обратную ошибку — перекрыть лишнего — ловит проверка ложных срабатываний
// выше: она гоняет фильтр по всем записям, на которые уже ушёл отклик.
// ---------------------------------------------------------------------------

const FOREIGN_PROFESSIONS = [
  {
    title: "QA Engineer / Тестировщик (Web, API, Интеграции)",
    skills: ["QA", "REST API", "Postman", "Playwright", "Cypress", "Docker", "CI/CD"],
    description: "Ищем инженера по тестированию: 2+ года опыта в QA, Postman, Playwright.",
  },
  {
    title: "Frontend-разработчик (React + TypeScript)",
    skills: ["React", "TypeScript", "JavaScript", "Redux", "Docker", "CI/CD"],
    description: "Разработка интерфейсов на React и TypeScript.",
  },
  {
    title: "DevOps-инженер",
    skills: ["Docker", "Kubernetes", "CI/CD", "PostgreSQL"],
    description: "Поддержка инфраструктуры, Kubernetes, мониторинг.",
  },
  {
    title: "Системный аналитик",
    skills: ["SQL", "PostgreSQL", "REST API", "Docker"],
    description: "Сбор требований, постановка задач разработчикам, интеграции.",
  },
];

const professionMisses = [];
for (const v of FOREIGN_PROFESSIONS) {
  const verdict = recordVerdict(v, matching);
  if (verdict?.rule !== "title_blacklist") {
    professionMisses.push({
      title: v.title,
      got: verdict ? `${verdict.rule}: ${verdict.reason}` : "дошла бы до LLM",
    });
  }
}

const passed = byLlm.length - falsePositives.length;
const coverage = skippedByLlm ? Math.round((filterSkips / skippedByLlm) * 100) : 0;

const ruleRows = Object.entries(byRule).sort((a, b) => b[1] - a[1]);
const body = [
  "## Ложные срабатывания",
  "",
  falsePositives.length
    ? falsePositives.map((f) => `- ❌ \`${f.id}\` ${f.title} — ${f.rule}: ${f.reason}`).join("\n")
    : "нет",
  "",
  "## Отсев по правилам",
  "",
  "| Правило | Отсеяно |",
  "|---|---|",
  ...ruleRows.map(([rule, n]) => `| ${rule} | ${n} |`),
  "",
  `Всего отсеял бы фильтр: ${filterSkips} из ${byLlm.length}; из них ${skippedByLlm} у LLM тоже skipped — покрытие ${coverage}%.`,
].join("\n");

const result = writeReport(
  "prefilter",
  { passed, total: byLlm.length, extra: { отсев: `${filterSkips} из ${byLlm.length}`, покрытие: `${coverage}%` } },
  body,
);

console.log(`prefilter: ${passed} из ${byLlm.length} без ложных срабатываний, отсеяно ${filterSkips} (покрытие ${coverage}% от skipped)`);
console.log(`эталон: ${result.verdict}`);
if (falsePositives.length) {
  console.log("\nЛОЖНЫЕ СРАБАТЫВАНИЯ:");
  for (const f of falsePositives) console.log(`  ${f.id} ${f.title} — ${f.rule}: ${f.reason}`);
}
if (professionMisses.length) {
  console.log("\nЧУЖИЕ ПРОФЕССИИ ДОХОДЯТ ДО LLM:");
  for (const p of professionMisses) console.log(`  ${p.title} — ${p.got}`);
} else {
  console.log(`чужие профессии: ${FOREIGN_PROFESSIONS.length} из ${FOREIGN_PROFESSIONS.length} отсеяны по заголовку`);
}
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = falsePositives.length || professionMisses.length || result.worse ? 1 : 0;
