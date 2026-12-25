#!/usr/bin/env node
// Поднятие резюме на hh.ru — точка входа.
//
//   node src/cli/touch-resume.mjs [--dry-run] [--json]
//
// Коды выхода: 0 — резюме поднято ИЛИ поднимать ещё рано, 2 — нужен вход на
// hh.ru, 1 — запрос ушёл, а резюме не поднялось.

import { touchResume } from "../application/touch-resume.mjs";
import { parseArgs, run, EXIT } from "./args.mjs";

const args = parseArgs();

const result = await run((log) => touchResume({ dryRun: args.flag("dry-run"), log }), {
  json: args.flag("json"),
});

// Код возврата ставится здесь, а не в `onResult`: при `--json` общий разбор его
// не зовёт, и неудачное поднятие уходило бы нулём — то есть незамеченным именно
// в том режиме, которым сценарий читает конвейер.
//
// Уже выбранный код не трогаем: `login_required` (2) точнее общей ошибки.
if (result && !result.ok && !process.exitCode) process.exitCode = EXIT.error;
