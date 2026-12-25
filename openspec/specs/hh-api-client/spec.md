# hh-api-client Specification

## Purpose

Работа с hh.ru по HTTP без браузера: поиск вакансий, чтение карточки вакансии,
определение сценария отклика, отправка отклика и получение хеша резюме.

## Requirements

### Requirement: Работа с hh.ru без браузера

Сбор вакансий, отправка отклика и проверка авторизации SHALL выполняться
HTTP-запросами с cookies сессии. Эти операции MUST NOT запускать браузер.

#### Scenario: Сбор вакансий

- **WHEN** запущен сбор
- **THEN** данные получены HTTP-запросами, процесс браузера не создаётся

#### Scenario: Отправка отклика

- **WHEN** отправляется отклик
- **THEN** запрос уходит напрямую, процесс браузера не создаётся

### Requirement: Поиск вакансий через `/shards/vacancy/search`

Поиск SHALL выполняться запросом `GET /shards/vacancy/search` с параметрами из
`config.yaml`, передаваемыми без переименования. Ответ разбирается как JSON,
список берётся из `vacancySearchResult.vacancies[]`.

#### Scenario: Обычный запрос

- **WHEN** выполняется поиск по запросу из `search.filters.text`
- **THEN** фильтры `experience`, `work_format`, `search_period`, `currency_code`,
  `no_default_area` передаются под теми же именами, что записаны в `config.yaml`

#### Scenario: Постраничный обход

- **WHEN** нужно больше вакансий, чем отдано за один запрос
- **THEN** используется `page` (с нуля) и `items_on_page` не более 100, а глубина
  обхода ограничивается известным `vacancySearchResult.totalResults`

#### Scenario: Ответ изменил форму

- **WHEN** в ответе отсутствует `vacancySearchResult.vacancies`
- **THEN** операция завершается ошибкой с указанием запроса, и MUST NOT
  возвращать пустой список как признак «вакансий нет»

### Requirement: Карточка вакансии из встроенного состояния

Данные вакансии SHALL извлекаться из `GET /vacancy/{id}` — из JSON внутри
`<template id="HH-Lux-InitialState">`, ветка `vacancyView`. Разбор HTML-разметки
по `data-qa` MUST NOT использоваться.

#### Scenario: Разбор карточки

- **WHEN** открыта страница вакансии
- **THEN** `description`, `keySkills`, `compensation`, `company`, `area` читаются
  из `vacancyView`

#### Scenario: Состояние не найдено

- **WHEN** `<template id="HH-Lux-InitialState">` отсутствует или не разбирается
- **THEN** вакансия помечается предупреждением и пропускается, и MUST NOT
  записываться в реестр с пустыми полями

### Requirement: Отправка отклика

Отклик SHALL отправляться запросом `POST /applicant/vacancy_response/popup` с
телом `multipart/form-data`, содержащим `vacancy_id`, `resume_hash`, `letter`,
`lux`, `ignore_postponed` и `withoutTest`, с заголовком `X-Xsrftoken`.

#### Scenario: Обычный отклик с письмом

- **WHEN** вакансия прошла отбор и письмо написано
- **THEN** отклик уходит одним запросом, вакансия получает статус `applied`

#### Scenario: Ответ помечен как спам

- **WHEN** ответ содержит `topic_id` равный `"SPAM"`
- **THEN** отклик считается неотправленным, статус `applied` MUST NOT
  проставляться, причина фиксируется в реестре

#### Scenario: Письмо превышает ограничение

- **WHEN** длина письма больше `letterMaxLength`
- **THEN** отклик не отправляется, вакансия уходит в предупреждения

### Requirement: Сценарий отклика определяется до отправки

Перед отправкой система SHALL запрашивать
`GET /applicant/vacancy_response/popup?isCheckingResponseType=true` и учитывать
поле `type` ответа.

#### Scenario: Быстрый отклик

- **WHEN** `type` равен `quickResponse`
- **THEN** отклик отправляется обычным путём

#### Scenario: Тест работодателя

- **WHEN** ответ или карточка вакансии указывают на тест работодателя
- **THEN** отклик не отправляется, вакансия помечается для разбора агентом —
  тем же способом, каким это делается сейчас

### Requirement: Резюме берётся из API

Хеш резюме для отклика SHALL читаться из `GET /shards/applicant/resumes`, поле
`resumes[]._attributes.hash`. Хеш MUST NOT задаваться константой в конфигурации.

#### Scenario: Одно резюме

- **WHEN** в ответе одно резюме
- **THEN** его `hash` используется как `resume_hash` при отклике

#### Scenario: Несколько резюме

- **WHEN** резюме несколько
- **THEN** выбирается то, чьё название совпадает с `resume_title` из
  `config.yaml`; при отсутствии совпадения операция завершается ошибкой
