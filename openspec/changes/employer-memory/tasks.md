## 1. Извлечение employer_id

- [x] 1.1 Добавить в `DETAILS_JS` (`app/scripts/collect.mjs`) извлечение
      `employer_id`: `a[href*="/employer/"]`, число из `href` регулярным
      выражением `/\/employer\/(\d+)/`; не нашли — `null`
- [x] 1.2 Добавить `employer_id` в `renderEntry` рядом с `company`, тем же
      паттерном, что у `salary`/`experience` (`v.employer_id ? yamlString(...)
      : "null"`), — только для записей полного яруса (`verdict.tier !==
      "card"`, как и остальные поля этой группы)

## 2. Движок правил памяти о работодателе

- [x] 2.1 Реализовать `buildEmployerHistory(registry)` в `prefilter.mjs` —
      чистая функция: на входе распарсенный реестр, на выходе
      `Map<employer_id, applied_at>` с самой свежей датой отклика на каждого
      работодателя (`status: applied`)
- [x] 2.2 Реализовать `employerVerdict(vacancy, matching, history)` —
      отдельно от `recordVerdict`, без изменения её сигнатуры
- [x] 2.3 Правило `employer_blacklist`: сравнение `employer_id` со списком
      `matching.employer_blacklist` через `String()` на обеих сторонах
- [x] 2.4 Правило `reapply_after_days`: если история содержит отклик тому же
      `employer_id` моложе `matching.reapply_after_days` (по умолчанию 90)
      дней — отсев; дата сравнивается через `new Date(...).getTime()`
- [x] 2.5 Обе проверки молчат при `vacancy.employer_id == null`
- [x] 2.6 Причина отсева — по-русски, с id работодателя, а для окна повтора —
      с числом дней с прошлого отклика

## 3. Встраивание в сбор

- [x] 3.1 Построить `employerHistory` один раз перед циклом по выдаче:
      прочитать и распарсеть реестр (`parseYaml`), передать в
      `buildEmployerHistory`; пропустить, если `matching` выключен
- [x] 3.2 На ярусе полной записи объединить вердикты: `recordVerdict(vacancy,
      matching) ?? employerVerdict(vacancy, matching, employerHistory)`
- [x] 3.3 Убедиться, что срабатывание любого из двух новых правил идёт по
      тому же пути записи в реестр (`status: skipped`, `verdict_reason`,
      `verdict_by: prefilter`), что и существующие правила `recordVerdict`

## 4. Проверка

- [x] 4.1 `node --check app/scripts/prefilter.mjs` и
      `node --check app/scripts/collect.mjs`
- [x] 4.2 `./scripts/prefilter.sh --self-test` проходит без изменений
- [x] 4.3 `make test prefilter` проходит без ложных срабатываний; отдельно
      проверить, что записи без `employer_id` не начали отсеиваться
- [x] 4.4 Временный скрипт на синтетических данных: работодатель в чёрном
      списке (отсев); отклик той же компании 10 дней назад при окне 90
      (отсев); отклик 200 дней назад (пропуск); `employer_id: null` (пропуск)
      — вывод показать, файл удалить
- [x] 4.5 `./scripts/collect.sh --dry-run --count=3 --period=30` — сбор не
      падает, `employer_id` виден в выводе dry-run
