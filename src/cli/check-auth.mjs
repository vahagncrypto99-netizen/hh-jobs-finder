#!/usr/bin/env node
// Проверка входа на hh.ru — точка входа.
//
//   node src/cli/check-auth.mjs
//
// Печатает маркер AUTH_OK / AUTH_FAIL: его читает приложение.

import { checkAuth } from "../application/check-auth.mjs";
import { run } from "./args.mjs";

await run((log) => checkAuth({ log }), {
  onResult: (r) => console.log(`${r.ok ? "AUTH_OK" : "AUTH_FAIL"} ${r.message}`),
});
