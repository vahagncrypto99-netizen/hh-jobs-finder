#!/usr/bin/env node
// Зафиксировать последний прогон как точку возврата.
import { acceptLatest } from "./lib/report.mjs";

const suite = process.argv.find((a) => a.startsWith("--suite="))?.split("=")[1];
if (!suite) {
  console.log("укажи сюиту: make test accept SUITE=lint|letter|ai-check");
  process.exit(1);
}
console.log("новая точка возврата:", acceptLatest(suite));
