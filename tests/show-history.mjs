#!/usr/bin/env node
// Динамика прогонов: откуда куда дошли.
import { history } from "./lib/report.mjs";

const suite = process.argv.find((a) => a.startsWith("--suite="))?.split("=")[1];
const rows = history(suite);
if (!rows.length) {
  console.log("прогонов пока не было");
  process.exit(0);
}
const width = Math.max(...rows.map((r) => r.suite.length));
for (const r of rows) {
  const pct = r.total ? Math.round((r.passed / r.total) * 100) : 0;
  const bar = "█".repeat(Math.round(pct / 5)).padEnd(20, "·");
  console.log(`${r.when.slice(0, 16)}  ${r.suite.padEnd(width)}  ${bar} ${String(pct).padStart(3)}%  ${r.passed}/${r.total}  ${r.note}`);
}
