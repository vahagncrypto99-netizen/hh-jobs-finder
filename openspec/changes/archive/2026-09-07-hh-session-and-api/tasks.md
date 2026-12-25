## 1. Хранилище сессии

- [x] 1.1 `src/adapters/hh/session.mjs`: чтение/запись `data/session.json` (только `hhtoken`, `hhuid`, `hhul`), создание с правами `600`
- [x] 1.2 Сборка заголовка `Cookie` из хранимых значений плюс полученных от сервера `hhrole`/`_xsrf`
- [x] 1.3 `absorb(response)`: разбор `Set-Cookie`, обновление значений, запись в файл только при фактическом изменении
- [x] 1.4 `accept(cookies, probe)`: проверка кандидата живым запросом до записи; при неудаче файл не трогается
- [x] 1.5 Определение авторизации по `hhrole` (`applicant` / `anonymous`)
- [x] 1.6 Добавить `data/session.json` в `.gitignore`

## 2. Вход

- [x] 2.1 `src/application/login.mjs`: после подтверждения входа снять `context.cookies()`, отфильтровать домен hh.ru
- [x] 2.2 Прогнать снятые cookies через `accept()` и записать; окно закрыть как сейчас
- [x] 2.3 Закрытие окна до входа — файл не изменяется, возврат ошибки

## 3. Клиент внутреннего API

- [x] 3.1 `src/adapters/hh/api.mjs`: `fetch`-обёртка с cookies, `absorb` ответа, таймаутом и понятной ошибкой на отказ соединения
- [x] 3.2 Обработка `_xsrf`: получить из первого ответа, слать заголовком `X-Xsrftoken` на POST-запросах
- [x] 3.3 Отказ при неожиданной форме ответа — громкий (ошибка с указанием запроса), а не пустой результат

## 4. Поиск и карточка вакансии

- [x] 4.1 `search-page.mjs` переписать на `GET /shards/vacancy/search`: параметры из `config.yaml` без переименования, `items_on_page` до 100, `page` с нуля
- [x] 4.2 Использовать `totalResults` для ограничения глубины обхода
- [x] 4.3 `vacancy-page.mjs` переписать на разбор `HH-Lux-InitialState` → `vacancyView`; вынести извлечение состояния в общую функцию (нужна и другим страницам)
- [x] 4.4 Отсутствие состояния или ключевых полей → предупреждение и пропуск, не запись с пустыми полями
- [x] 4.5 Сверить поля с прежним DOM-парсером: `title`, `company`, `employer_id`, `salary`, `experience`, `work_format`, `area`, `employment`, `skills`, `description`

## 5. Отклик

- [x] 5.1 `apply-page.mjs` переписать на `POST /applicant/vacancy_response/popup` (FormData)
- [x] 5.2 Предварительный `GET ...?isCheckingResponseType=true`, разбор `type`
- [x] 5.3 Проверка `topic_id === "SPAM"` → отклик не считается отправленным
- [x] 5.4 Проверка длины письма против `letterMaxLength`
- [x] 5.5 Тест работодателя → вакансия уходит агенту, как сейчас
- [x] 5.6 Удалить `typeLikeHuman` и `emulateReading`; сохранить задержки между откликами из `humanize`

## 6. Резюме

- [x] 6.1 Чтение `GET /shards/applicant/resumes`, взять `_attributes.hash`
- [x] 6.2 Выбор по `resume_title` при нескольких резюме; отсутствие совпадения — ошибка

## 7. Проверка авторизации

- [x] 7.1 `check-auth.mjs` перевести на один HTTP-запрос и `hhrole`, убрать запуск браузера
- [x] 7.2 Сохранить прежние коды выхода, чтобы приложение и `Makefile` не менялись

## 8. Уборка

- [x] 8.1 `browser.mjs`: оставить только `launchForLogin()`; удалить `findProfile`, `mcpProfileDir`, `hhCookieCount`, маскировку headless, `normalizeUserAgent`, `userAgentMetadata`
- [x] 8.2 Удалить `browser.headless` из `config.yaml` и `config.yaml.example`
- [x] 8.3 Убрать дубль шести запросов в `search.filters.text`
- [x] 8.4 Обновить README: вход, хранение сессии, отсутствие браузера в прогоне

## 9. Проверка

- [x] 9.1 `npm run lint` и существующие тесты проходят
- [x] 9.2 Тест разбора `HH-Lux-InitialState` на сохранённом фрагменте (без сети)
- [x] 9.3 Тест `absorb`: смена значения пишет файл, повтор того же значения — нет
- [x] 9.4 Тест `accept`: негодные cookies не перезаписывают годные
- [x] 9.5 Живой `./bin/check-auth.sh` → `AUTH_OK` без запуска браузера
- [x] 9.6 Живой `./bin/collect.sh --dry-run --json` — сверить поля с записями от 29.08
- [x] 9.7 Живой отклик на одну вакансию в боевом режиме, проверить `topic_id` и появление отклика в списке
