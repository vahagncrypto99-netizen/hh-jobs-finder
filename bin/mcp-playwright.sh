#!/usr/bin/env bash
# Playwright MCP для этого проекта: без окна и без клейма «HeadlessChrome».
#
# Кого это касается. Пайплайн ходит на hh.ru двумя разными браузерами. Сбор,
# отклики, проверка входа и трекинг — свой запуск через
# src/adapters/hh/browser.mjs, и там маскировка полная. Через MCP остался ровно
# один путь: агент hh-applier, которому скрипт отдал вакансию со статусом
# needs_llm (тест работодателя, нестандартная разметка). Этот файл — про него.
#
# Зачем обёртка, а не готовая строка в .mcp.json. UA обязан совпадать с
# настоящей версией Chrome, а Chrome обновляется сам. Захардкоженный UA рано
# или поздно разъедется с брендами в Sec-CH-UA — их браузер шлёт от себя, и
# подмена начнёт выдавать сильнее, чем её отсутствие. Поэтому версия
# спрашивается у самого Chrome при каждом старте сервера.
#
# Чего обёртка НЕ чинит. Client Hints: получив --user-agent, Playwright
# вычисляет их из текста UA, а не спрашивает браузер, поэтому на arm-машине
# getHighEntropyValues() вернёт architecture "x86" (замерено). Строка UA при
# этом чистая, а бренды в Sec-CH-UA остаются настоящими. Полностью честный
# отпечаток умеет только свой запуск (src/adapters/hh/browser.mjs): там
# метаданные берутся у браузера на локальном file:// и передаются как есть.
set -euo pipefail

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

MAJOR=""
if [[ -x "$CHROME" ]]; then
  # «Google Chrome 151.0.7922.138» → 151. В UA Chrome и сам печатает только
  # старшую цифру, остальное обнуляя: Chrome/151.0.0.0.
  MAJOR="$("$CHROME" --version 2>/dev/null | grep -oE '[0-9]+' | head -1)"
fi

if [[ -z "$MAJOR" ]]; then
  # Версию не узнать — значит и подменить UA нечем. Запускать headless в таком
  # виде нельзя: он объявил бы автомата в каждом заголовке. Видимое окно —
  # меньшее зло, чем явная метка на сессии, которая отправляет отклики.
  echo "mcp-playwright: версия Chrome не определилась — запускаю с окном, без подмены UA" >&2
  exec npx -y @playwright/mcp@latest "$@"
fi

UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Safari/537.36"

exec npx -y @playwright/mcp@latest --headless --user-agent "$UA" "$@"
