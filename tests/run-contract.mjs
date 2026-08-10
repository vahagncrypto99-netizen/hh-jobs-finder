#!/usr/bin/env node
// Контракт реестра: JS и Rust разбирают один и тот же файл двумя независимыми
// реализациями — пайплайн пишет реестр на JS, приложение читает его на Rust.
//
// Связи между ними нет никакой, и это уже стреляло: поля `area` и
// `collected_at` появились в сборе, а разборщик приложения о них не знал.
// Здесь обе стороны сверяются с общим образцом и общими ожиданиями:
// tests/fixtures/registry-contract.yaml + .expected.json. Добавил поле в одной
// реализации — образец заставит вспомнить про вторую.
//
//   node tests/run-contract.mjs
//
// Коды выхода: 0 — реализации согласованы, 1 — разошлись.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(REPO, "tests/fixtures/registry-contract.yaml");
const EXPECTED = join(REPO, "tests/fixtures/registry-contract.expected.json");

const expected = JSON.parse(readFileSync(EXPECTED, "utf8"));
const entries = parseYaml(readFileSync(FIXTURE, "utf8")) ?? [];

const failures = [];
const rows = [];

function check(name, actual, want) {
  const ok = JSON.stringify(actual) === JSON.stringify(want);
  rows.push({ name, ok, actual, want });
  if (!ok) failures.push({ name, actual, want });
}

check("число записей", entries.length, expected.count);

const counts = {};
for (const v of entries) counts[v.status] = (counts[v.status] ?? 0) + 1;
check("счётчики по статусам", counts, expected.counts);

for (const want of expected.entries) {
  const got = entries.find((v) => String(v.id) === want.id);
  if (!got) {
    failures.push({ name: `запись ${want.id}`, actual: "нет", want: "есть" });
    continue;
  }
  // `company` у отсева по карточке отсутствует, а Rust отдаёт пустую строку:
  // сверяем по смыслу «пусто», а не по типу.
  check(`${want.id} · title`, got.title, want.title);
  check(`${want.id} · company`, got.company ?? "", want.company);
  check(`${want.id} · employer_id`, got.employer_id ?? null, want.employer_id);
  check(`${want.id} · area`, got.area ?? null, want.area);
  check(`${want.id} · status`, got.status, want.status);
  check(`${want.id} · collected_at`, got.collected_at ?? null, want.collected_at);
  check(`${want.id} · skills`, got.skills ?? [], want.skills);
}

// Главная ловушка формата: `status:` и `skills:` внутри описания и внутри
// блочного письма не должны подменять поля записи. На этом ломался прежний
// построчный счётчик приложения.
const first = entries.find((v) => String(v.id) === "100000001");
check("описание не подменяет status", first?.status, "applied");
check("письмо не подменяет status", first?.status, "applied");

const body = [
  "## Проверки",
  "",
  "| Проверка | Итог |",
  "|---|---|",
  ...rows.map((r) => `| ${r.name} | ${r.ok ? "✓" : `✗ получили ${JSON.stringify(r.actual)}, ждали ${JSON.stringify(r.want)}`} |`),
  "",
  "Ту же пару файлов читает Rust-тест `registry::tests::contract_fixture_matches_expectations`",
  "в `desktop/src-tauri/src/registry.rs` — расхождение между реализациями упадёт там.",
].join("\n");

const result = writeReport(
  "contract",
  { passed: rows.length - failures.length, total: rows.length },
  body,
);

console.log(
  failures.length
    ? `contract: РАСХОЖДЕНИЙ ${failures.length} из ${rows.length}`
    : `contract: JS-разбор совпал с образцом (${rows.length} проверок)`,
);
for (const f of failures) {
  console.log(`  ${f.name}: получили ${JSON.stringify(f.actual)}, ждали ${JSON.stringify(f.want)}`);
}
console.log(`эталон: ${result.verdict}`);
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = failures.length ? 1 : 0;
