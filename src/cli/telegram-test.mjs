#!/usr/bin/env node
// Проверка настройки Telegram-уведомлений — точка входа.
//
//   node src/cli/telegram-test.mjs
//
// Без токена в config.yaml канал молчит — это не ошибка, а штатное состояние.

import { sendTestNotification } from "../adapters/notify/telegram.mjs";

const result = await sendTestNotification();
if (result?.sent) {
  console.log("отправлено — проверь чат");
} else if (result?.reason === "not_configured") {
  console.log("Telegram не настроен: заполни telegram.bot_token и telegram.chat_id в config.yaml");
} else {
  console.log(`не отправилось: ${result?.reason ?? "неизвестная причина"}`);
  process.exitCode = 1;
}
