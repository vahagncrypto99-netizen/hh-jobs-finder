#!/usr/bin/env node
// Стоп-лист и плотность фактов для сопроводительного письма — точка входа.
//
//   node src/cli/lint-letter.mjs <файл|->     # текст письма
//   node src/cli/lint-letter.mjs --registry   # все письма реестра
//   node src/cli/lint-letter.mjs --self-test  # калибровка порогов
//
// Коды выхода: 0 — чисто, 1 — есть нарушения.

import { readFileSync } from "node:fs";
import { letterLimits } from "../adapters/config.mjs";
import { readAll } from "../adapters/storage/registry.mjs";
import { lintLetter, CALIBRATION } from "../domain/letter/lint.mjs";
import { parseArgs } from "./args.mjs";

const args = parseArgs();
const limits = letterLimits();

if (args.flag("self-test")) {
  // Эталон живого письма гейт обязан пропускать. Если правка порогов начнёт
  // его валить — пороги оторвались от реальности, а не письмо стало плохим.
  const good = lintLetter(CALIBRATION.good, limits);
  const bad = lintLetter(CALIBRATION.bad, limits);
  console.log(`эталон живого письма — нарушений: ${good.length}`);
  good.forEach((p) => console.log("  -", p.kind, "|", p.why));
  console.log(`письмо старой генерации — нарушений: ${bad.length}`);
  const ok = good.length === 0 && bad.length >= 5;
  console.log(ok ? "\nOK: эталон проходит, старое падает" : "\nПРОВАЛ калибровки");
  process.exit(ok ? 0 : 1);
}

if (args.flag("registry")) {
  const entries = readAll().filter((v) => v.letter);
  let dirty = 0;
  for (const v of entries) {
    const problems = lintLetter(v.letter, limits);
    if (!problems.length) continue;
    dirty++;
    console.log(`${v.id} ${v.title ?? ""} — нарушений: ${problems.length}`);
    for (const p of problems) console.log(`   ${p.kind}: ${p.why}`);
  }
  console.log(`\nписем: ${entries.length}, с нарушениями: ${dirty}`);
  process.exit(dirty ? 1 : 0);
}

const source = args.positional();
const text = source && source !== "-" ? readFileSync(source, "utf8") : readFileSync(0, "utf8");
const problems = lintLetter(text, limits);
if (!problems.length) {
  console.log("OK — стоп-лист чист, плотность в норме");
  process.exit(0);
}
for (const p of problems) console.log(`${p.kind}: ${p.why}${p.quote ? ` → «${p.quote}»` : ""}`);
process.exit(1);
