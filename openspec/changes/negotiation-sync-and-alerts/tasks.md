## 1. Чтение откликов из API

- [x] 1.1 `src/adapters/hh/negotiations-api.mjs`: `GET /applicant/negotiations?page=N`, извлечение `HH-Lux-InitialState`
- [x] 1.2 Разбор `applicantNegotiations.topicList[]`: `vacancyId`, `lastState`, `viewedByOpponent`, `hasNewMessages`, `chatId`, `conversationMessagesCount`, `declinedByApplicant`, `creationTime`, `lastModified`
- [x] 1.3 Разбор `applicantNegotiationsCounters` — сводка `total` и `new`
- [x] 1.4 Обход страниц по `pageCount`; дедупликация по `id` топика
- [x] 1.5 Незнакомое `lastState` → записывается как есть плюс предупреждение
- [x] 1.6 Отсутствие `lastState` → предупреждение, прежнее состояние сохраняется
- [x] 1.7 Удалить прежний разбор разметки из `negotiations-page.mjs`

## 2. Чат

- [x] 2.1 `src/adapters/hh/chat-api.mjs`: `GET https://chatik.hh.ru/chatik/api/chats`
- [x] 2.2 Разбор `chats.items[]` (`id`, `unreadCount`, `lastMessage.text`, `lastMessage.creationTime`) и `chatsDisplayInfo`
- [x] 2.3 Пагинация курсором `nextFrom` до покрытия нужных `chatId`
- [x] 2.4 Недоступность хоста — предупреждение, а не отказ синхронизации

## 3. Архивность вакансии

- [x] 3.1 Чтение `vacancyView.status.archived` для откликов, которых нет в реестре как архивные
- [x] 3.2 Недоступность карточки — признак не выставляется, синхронизация продолжается

## 4. Хранилище

- [x] 4.1 Новый набор состояний в `data/responses.yaml`: `response`, `discard`, `interview`, `hired`
- [x] 4.2 Новые поля: `viewed`, `has_new_messages`, `chat_id`, `archived`, `last_message`, `last_message_at`
- [x] 4.3 Слияние по `vacancyId` upsert-ом, записи вне скана сохраняются (поведение из `response-tracker` не меняется)
- [x] 4.4 Вычисление переходов состояния относительно прошлой записи

## 5. Уведомления

- [x] 5.1 Уведомление о приглашении: переход в `interview` или `hired`, текст с вакансией, компанией, последним сообщением и ссылкой на чат
- [x] 5.2 Повторных уведомлений о том же приглашении нет
- [x] 5.3 На первом прогоне (записи не было) приглашение уведомляется
- [x] 5.4 `discard` и просмотр не уведомляют
- [x] 5.5 Уведомление о смерти сессии на входе в прогон, до сбора
- [x] 5.6 Сбой канала не меняет код выхода прогона

## 6. Проверка

- [x] 6.1 `npm run lint` и существующие тесты проходят
- [x] 6.2 Тест разбора `topicList` на сохранённом фрагменте: все четыре состояния, незнакомое значение, запись без `lastState`
- [x] 6.3 Тест переходов: `response → interview` уведомляет, `interview → interview` нет, `response → discard` нет
- [x] 6.4 Тест: недоступный `chatik.hh.ru` не роняет синхронизацию
- [x] 6.5 Живой прогон трекера — сверить с сайтом: 46 откликов, 25/17/4, четыре приглашения
- [x] 6.6 Живая проверка уведомления о приглашении (два непрочитанных от 03.09 дают его на первом же прогоне)
