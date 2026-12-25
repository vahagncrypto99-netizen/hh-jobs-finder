## 1. Чтение состояния резюме

- [x] 1.1 Чтение `GET /shards/applicant/resumes`: `hash`, `canTouch`, `nextTouchAt`, `updated`, `isSearchable`
- [x] 1.2 Выбор резюме по `resume_title` из `config.yaml`; отсутствие совпадения — ошибка
- [x] 1.3 Переиспользовать выбор резюме вместе с откликом, не заводя второе правило

## 2. Поднятие

- [x] 2.1 `src/application/touch-resume.mjs`: `POST /applicant/resumes/touch` (FormData: `resume`, `undirectable`, `_xsrf`), заголовок `X-Xsrftoken`
- [x] 2.2 `canTouch === false` → запрос не шлётся, успешное завершение с временем из `nextTouchAt`
- [x] 2.3 Повторное чтение состояния после запроса, сверка `updated`
- [x] 2.4 `updated` не сдвинулся → явная неудача с объяснением
- [x] 2.5 `isSearchable === false` → предупреждение в сводке: поднятие не даст эффекта

## 3. Точка входа

- [x] 3.1 `src/cli/touch-resume.mjs` с флагами `--dry-run` и `--json` по образцу существующих
- [x] 3.2 `bin/touch-resume.sh` по образцу `bin/track-responses.sh`, `chmod +x`
- [x] 3.3 Встроить шаг в общий прогон

## 4. Проверка

- [x] 4.1 `npm run lint` и существующие тесты проходят
- [x] 4.2 Тест: `canTouch === false` не шлёт запрос
- [x] 4.3 Тест: неизменившийся `updated` даёт неудачу
- [ ] 4.4 Живой прогон — резюме поднимается, `updated` сдвигается, повторный запуск не шлёт запрос
