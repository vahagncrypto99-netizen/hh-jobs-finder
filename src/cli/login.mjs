#!/usr/bin/env node
// Ручной вход в hh.ru — точка входа.
//
//   node src/cli/login.mjs
//
// Печатает маркер LOGIN_OK / LOGIN_FAIL: его читает приложение.
// Коды выхода: 0 — вход выполнен, 1 — нет.

import { login } from "../application/login.mjs";
import { run, EXIT } from "./args.mjs";

await run((log) => login({ log }), {
  onResult: (r) => {
    console.log(`${r.ok ? "LOGIN_OK" : "LOGIN_FAIL"} ${r.message}`);
    if (!r.ok) process.exitCode = EXIT.error;
  },
});
