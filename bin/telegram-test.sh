#!/usr/bin/env bash
# Проверка доставки Telegram-уведомлений — без ИИ, без браузера.
#   ./bin/telegram-test.sh
# Шлёт тестовое сообщение по telegram.bot_token/chat_id из config.yaml.
# Коды выхода: 0 — отправлено, 1 — не настроено либо ошибка отправки.
set -uo pipefail
cd "$(dirname "$0")/.."

command -v node >/dev/null 2>&1 || { echo "не найден node — запусти ./install.sh"; exit 1; }

exec node src/cli/telegram-test.mjs
