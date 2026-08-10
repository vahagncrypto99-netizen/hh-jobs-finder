## 1. Детекция капчи и защитных страниц (`hh-browser.mjs`)

- [x] 1.1 Добавить списки сигналов: URL-маркеры редиректа, текстовые маркеры
      («вы не робот», «just a moment» и т.п.), CSS-селекторы (Cloudflare-
      челлендж, iframe капчи, характерные data-qa/class hh.ru)
- [x] 1.2 Реализовать `detectProtection(page)` — проверка URL, затем
      `page.evaluate()` по тексту и селекторам; вернуть `{ kind, reason }`
      либо `null`
- [x] 1.3 Добавить класс `ProtectionDetected extends Error`
- [x] 1.4 Реализовать `notifyProtection(reason)` через
      `execFileSync("osascript", ...)` со звуком `Sosumi`; ошибку вызова
      (не macOS) гасить внутри функции
- [x] 1.5 Экспортировать `detectProtection`, `ProtectionDetected`,
      `notifyProtection`

## 2. Управляемый headless (`hh-browser.mjs`)

- [x] 2.1 Добавить чтение `browser.headless` из `config.yaml` внутри
      `launch()` для случая, когда параметр `headless` не передан явно;
      дефолт `true` при отсутствии ключа или файла
- [x] 2.2 Сохранить поведение явного вызова (`{ headless: true|false }`) без
      изменений — конфиг не читается, если решение уже принято вызывающим
- [x] 2.3 Прокомментировать в коде: headless — более крупный класс сигналов
      для антифрода, чем скорость ввода; ключ существует, чтобы его можно
      было выключить без правки кода

## 3. Посимвольный ввод письма и сверка (`apply.mjs`)

- [x] 3.1 Реализовать `typeLikeHuman(page, selector, text, humanize)`:
      цикл по символам (`pressSequentially` на каждый), случайная задержка
      `humanize.typing_delay_ms` (дефолт `[30, 120]`), пауза «на подумать»
      раз в 80–140 символов из `humanize.think_pause_ms` (дефолт `[500,
      1500]`)
- [x] 3.2 После цикла прочитать `inputValue()` и сравнить с исходником;
      расхождение — `throw`
- [x] 3.3 Заменить оба вызова `page.fill(LETTER_INPUT, letter)` (сценарий A —
      `applyViaModal`, сценарий B — `attachLetter`) на `typeLikeHuman`
- [x] 3.4 Передать `cfg.humanize` в оба сценария от вызывающего кода
      (включая ветку дозаписи письма к уже отправленному отклику)

## 4. Эмуляция чтения перед откликом (`apply.mjs`)

- [x] 4.1 Реализовать `emulateReading(page, humanize)`: несколько шагов
      `page.mouse.wheel()` вниз с паузами, суммарно —
      `humanize.read_pause_sec` (дефолт `[3, 7]`), затем плавный возврат
      наверх
- [x] 4.2 Вызвать перед `respond.click()`, после проверки `!LIVE` — dry-run
      эмуляцию не проводит

## 5. Остановка на защите (`apply.mjs`)

- [x] 5.1 Проверять `detectProtection()` в трёх точках: сразу после открытия
      страницы вакансии, после клика «Откликнуться», после финального
      `page.goto()` при проверке результата
- [x] 5.2 При обнаружении — бросать `ProtectionDetected(reason)`
- [x] 5.3 В `main().catch()` отдельной веткой ловить `ProtectionDetected`:
      печатать понятное сообщение, вызывать `notifyProtection`, завершать
      процесс кодом `3`
- [x] 5.4 Обновить заголовочный комментарий файла: коды выхода, поведение
      `humanize`

## 6. Проверка механики (без реальных откликов)

- [x] 6.1 `node --check app/scripts/apply.mjs` и
      `node --check app/scripts/hh-browser.mjs`
- [x] 6.2 Автономный тест ввода на `page.setContent()` с `<textarea>`:
      посимвольный ввод функцией `typeLikeHuman`, счётчик `keydown` через
      `addEventListener` + `page.evaluate()`, сверка количества событий с
      длиной текста и побайтовое совпадение значения поля с исходником
- [x] 6.3 Тест `detectProtection()` на `page.setContent()`: разметка,
      похожая на защитную страницу, и обычная разметка вакансии — функция
      обязана различить оба случая
- [x] 6.4 Показать фактический вывод обеих проверок

## 7. OpenSpec

- [x] 7.1 `openspec validate safe-browser-behavior --strict` без ошибок
