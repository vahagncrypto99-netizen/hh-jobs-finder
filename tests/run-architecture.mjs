#!/usr/bin/env node
// Проверка архитектурных границ.
//
// Слои разложены по зависимости: наружные знают о внутренних, внутренние о
// наружных — нет. Это правило держалось на ручных grep-ах, а правило, которое
// никто не проверяет автоматически, разрушается на третьем изменении. Здесь
// оно становится тестом.
//
//   node tests/run-architecture.mjs
//
// Коды выхода: 0 — границы целы, 1 — есть нарушения.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative as relPath } from "node:path";
import { fileURLToPath } from "node:url";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(REPO, "src");

/** Слой файла по его пути. */
function layerOf(file) {
  const rel = relPath(SRC, file);
  return rel.split("/")[0];
}

/**
 * Правила. Каждое — пара «где искать» и «чего там быть не должно».
 *
 * Формулировки намеренно про причину, а не про запрет: сообщение теста читает
 * тот, кто правило нарушил, и ему нужно понять, чем это плохо.
 */
const RULES = [
  {
    layer: "domain",
    pattern: /from\s+["'][^"']*\/(adapters|application|cli)\//,
    why: "домен не должен знать о внешних слоях — на этом стоит его проверяемость без диска и браузера",
  },
  {
    layer: "domain",
    pattern: /from\s+["']node:(fs|child_process|http|https|net)["']/,
    why: "домен не делает ввода-вывода: правила обязаны проверяться без файловой системы",
  },
  {
    layer: "domain",
    pattern: /\bprocess\.(argv|env|exit)\b/,
    why: "домен не знает о процессе — аргументы и коды возврата живут в слое cli",
  },
  {
    layer: "application",
    pattern: /\bprocess\.argv\b/,
    why: "сценарий не разбирает аргументы: иначе его нельзя импортировать и проверить",
  },
  {
    layer: "application",
    pattern: /from\s+["']node:fs["']/,
    why: "файловый ввод-вывод живёт в адаптерах — сценарий получает данные через них",
  },
  {
    layer: "application",
    pattern: /\bconsole\.(log|error)\b/,
    why: "сценарий пишет через переданный log: печать — дело слоя вывода",
  },
  {
    layer: "adapters",
    pattern: /from\s+["'][^"']*\/(application|cli)\//,
    why: "адаптер не зависит от сценариев — иначе зависимости замыкаются в кольцо",
  },
  {
    layer: "application",
    // Отрицательный lookbehind режет два ложных срабатывания разом: и
    // переменную вроде `homepage.foo` (перед «page» словный символ), и путь
    // адаптера `apply-page.mjs` (перед «page» дефис — так называются все
    // файлы уровня страницы в adapters/hh/). Lookahead то же самое проделывает
    // с хвостом «.mjs» у того же пути.
    pattern: /(?<![\w-])page\.(?!mjs\b)\w|\blocator\(|\.click\(|\.goto\(/,
    why: "сценарий не кликает и не скроллит сам — работа с браузером живёт в адаптере, иначе разметку hh.ru придётся чинить в логике сценария",
  },
];

/**
 * Правила присутствия — обратная сторона тех же границ: не «чего быть не
 * должно», а «что обязано лежать рядом».
 *
 * Правило здесь ровно одно, и оно куплено дорого. Сценарий, упёршийся в
 * разлогин, обязан сказать об этом человеку. Уведомление завели один раз — у
 * трекера откликов, шестой стадией прогона. А мёртвая сессия роняет прогон на
 * первой, до трекера дело не доходит никогда: уведомление о смерти сессии
 * оказалось заперто дверью, которую эта смерть и запирает. Итог — двое суток
 * тишины 21–22 сентября поверх девяти дней в августе, и оба раза лечилось одним
 * входом.
 *
 * `trigger` — признак того, что сценарий распознал разлогин; `require` —
 * то, что обязано найтись в том же файле.
 */
const PRESENCE = [
  {
    layer: "application",
    trigger: /loginRequired:\s*true/,
    require: /notifySessionDead\(/,
    why: "сценарий распознал разлогин, но никого не позвал — молчаливый login_required уже дважды оставлял пайплайн стоять сутками",
  },
];

/** Все .mjs под src/, кроме тестов. */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

/** Строка кода, а не комментарий: `// domain не импортирует adapters` — не нарушение. */
const isCode = (line) => {
  const t = line.trim();
  return t && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
};

const files = sourceFiles(SRC);
const violations = [];
let checked = 0;

for (const file of files) {
  const layer = layerOf(file);
  const applicable = RULES.filter((r) => r.layer === layer);
  if (!applicable.length) continue;
  checked++;

  const lines = readFileSync(file, "utf8").split("\n");
  for (const [i, line] of lines.entries()) {
    if (!isCode(line)) continue;
    for (const rule of applicable) {
      if (rule.pattern.test(line)) {
        violations.push({
          file: relPath(REPO, file),
          line: i + 1,
          layer,
          code: line.trim().slice(0, 90),
          why: rule.why,
        });
      }
    }
  }
}

// Присутствие проверяется по файлу целиком, а не построчно: `require` обычно
// стоит на несколько строк выше или ниже `trigger`, и построчная проверка
// требовала бы держать их рядом — правило о поведении превратилось бы в
// правило о вёрстке.
for (const file of files) {
  const layer = layerOf(file);
  const applicable = PRESENCE.filter((r) => r.layer === layer);
  if (!applicable.length) continue;

  const lines = readFileSync(file, "utf8").split("\n");
  const code = lines.filter(isCode).join("\n");
  for (const rule of applicable) {
    if (!rule.trigger.test(code) || rule.require.test(code)) continue;
    const at = lines.findIndex((l) => isCode(l) && rule.trigger.test(l));
    violations.push({
      file: relPath(REPO, file),
      line: at + 1,
      layer,
      code: lines[at].trim().slice(0, 90),
      why: rule.why,
    });
  }
}

const byLayer = {};
for (const f of files) byLayer[layerOf(f)] = (byLayer[layerOf(f)] ?? 0) + 1;

const body = [
  "## Нарушения",
  "",
  violations.length
    ? violations.map((v) => `- ❌ \`${v.file}:${v.line}\` — ${v.why}\n  \`${v.code}\``).join("\n")
    : "нет",
  "",
  "## Слои",
  "",
  "| Слой | Файлов |",
  "|---|---|",
  ...Object.entries(byLayer).sort().map(([l, n]) => `| ${l} | ${n} |`),
  "",
  `Проверено файлов под правилами: ${checked} из ${files.length}.`,
].join("\n");

const result = writeReport(
  "architecture",
  {
    passed: checked - new Set(violations.map((v) => v.file)).size,
    total: checked,
    extra: { правил: RULES.length + PRESENCE.length, нарушений: violations.length },
  },
  body,
);

console.log(
  violations.length
    ? `architecture: НАРУШЕНИЙ ${violations.length}`
    : `architecture: границы целы (${RULES.length + PRESENCE.length} правил, ${checked} файлов под ними)`,
);
for (const v of violations) {
  console.log(`  ${v.file}:${v.line} — ${v.why}`);
  console.log(`    ${v.code}`);
}
console.log(`эталон: ${result.verdict}`);
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = violations.length ? 1 : 0;
