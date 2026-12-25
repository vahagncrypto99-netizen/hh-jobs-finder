#!/usr/bin/env node
// Проверка входа на hh.ru — точка входа.
//
//   node src/cli/check-auth.mjs
//
// Печатает маркер AUTH_OK / AUTH_FAIL: его читает приложение.

import { checkAuth } from "../application/check-auth.mjs";
import { run, EXIT } from "./args.mjs";

await run((log) => checkAuth({ log }), {
  onResult: (r) => {
    console.log(`${r.ok ? "AUTH_OK" : "AUTH_FAIL"} ${r.message}`);
    // Код выхода — часть контракта bin/check-auth.sh («2 — не авторизован»), и
    // до сих пор он не выполнялся: `checkAuth` возвращает `ok`, а не
    // `loginRequired`, поэтому общий разбор в run() оставлял 0. Оболочка,
    // смотрящая на `$?`, читала отказ как успех. Приложение не задето — оно
    // читает маркер AUTH_OK/AUTH_FAIL, а код смотрит только когда маркера нет.
    if (!r.ok) process.exitCode = EXIT.loginRequired;
  },
});
