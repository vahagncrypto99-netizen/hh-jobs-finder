// Запись результата прогона: отчёт, строка истории, сравнение с эталоном.
//
// Отчёты живут в tests/results/, история — одной таблицей в history.tsv.
// Смысл истории: видеть, откуда куда дошли, а не только текущее состояние.
// Эталон (tests/baseline/<suite>.md) — точка возврата: с ним сравнивается
// каждый прогон, и «стало хуже» видно сразу, а не через неделю.

import { writeFileSync, appendFileSync, existsSync, readFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS = join(TESTS, "results");
const BASELINE = join(TESTS, "baseline");
const HISTORY = join(RESULTS, "history.tsv");

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");

/**
 * @param suite   letter | ai-check | lint
 * @param summary { passed, total, extra?: Record<string,string|number> }
 * @param body    полный текст отчёта (markdown)
 */
export function writeReport(suite, summary, body) {
  mkdirSync(RESULTS, { recursive: true });
  mkdirSync(BASELINE, { recursive: true });

  const when = stamp();
  const head = [
    `# ${suite} — ${when}`,
    "",
    `Пройдено: **${summary.passed} из ${summary.total}**`,
    ...Object.entries(summary.extra ?? {}).map(([k, v]) => `${k}: ${v}`),
    "",
  ].join("\n");
  const text = head + body.trimEnd() + "\n";

  const file = join(RESULTS, `${when}_${suite}.md`);
  writeFileSync(file, text);
  writeFileSync(join(RESULTS, `latest-${suite}.md`), text);

  if (!existsSync(HISTORY)) {
    appendFileSync(HISTORY, "when\tsuite\tpassed\ttotal\tnote\n");
  }
  const note = Object.entries(summary.extra ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
  appendFileSync(HISTORY, `${when}\t${suite}\t${summary.passed}\t${summary.total}\t${note}\n`);

  return { file, ...compareToBaseline(suite, summary) };
}

/** Сравнение с эталоном: стало лучше, хуже или так же. */
function compareToBaseline(suite, summary) {
  const baselineFile = join(BASELINE, `${suite}.md`);
  if (!existsSync(baselineFile)) {
    return { verdict: "нет эталона", hint: `зафиксировать: make test accept SUITE=${suite}` };
  }
  const prev = readFileSync(baselineFile, "utf8").match(/Пройдено: \*\*(\d+) из (\d+)\*\*/);
  if (!prev) return { verdict: "эталон не разобран" };

  const was = Number(prev[1]);
  const now = summary.passed;
  if (now > was) return { verdict: `лучше эталона: ${was} → ${now}`, better: true };
  if (now < was) return { verdict: `ХУЖЕ эталона: ${was} → ${now}`, worse: true };
  return { verdict: `как эталон: ${now}` };
}

/** `make test accept` — сделать последний прогон новой точкой возврата. */
export function acceptLatest(suite) {
  const latest = join(RESULTS, `latest-${suite}.md`);
  if (!existsSync(latest)) throw new Error(`нет прогона ${suite} — сначала запусти тест`);
  mkdirSync(BASELINE, { recursive: true });
  copyFileSync(latest, join(BASELINE, `${suite}.md`));
  return join(BASELINE, `${suite}.md`);
}

/** История прогонов одной сюитой — чтобы видеть динамику. */
export function history(suite) {
  if (!existsSync(HISTORY)) return [];
  return readFileSync(HISTORY, "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split("\t"))
    .filter(([, s]) => !suite || s === suite)
    .map(([when, s, passed, total, note]) => ({ when, suite: s, passed: +passed, total: +total, note }));
}
