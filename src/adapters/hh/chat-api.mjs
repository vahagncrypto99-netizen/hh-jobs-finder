// Чаты откликов hh.ru.
//
// Ручка живёт не на hh.ru, а на отдельном поддомене — `chatik.hh.ru`, — и
// найти её стоило труда: на самой странице чата в бандле двадцать ручек, и
// чтения истории среди них нет. Полной переписки в REST не отдают вовсе,
// она идёт по websocket `websocket.hh.ru` на собственном протоколе.
//
// Нам этого и не нужно. `GET /chatik/api/chats` отдаёт по каждому чату
// ПОСЛЕДНЕЕ сообщение, счётчик непрочитанных и название вакансии с
// компанией — на уведомление о приглашении хватает с запасом, а цена
// несопоставима с реализацией websocket-протокола.
//
// Оговорка, которую нужно понимать читателю уведомления: последним сообщением
// часто оказывается шаблонное напоминание самого hh.ru («Ответьте на
// приглашение…»), а не письмо работодателя. Поэтому уведомление обязано нести
// и ссылку на чат: текст служит опознанием, а не заменой чтения.

import { CHAT_ORIGIN } from "./api.mjs";

const CHATS_PATH = `${CHAT_ORIGIN}/chatik/api/chats`;

/** Предохранитель обхода: 461 чат на аккаунте, по 20 на страницу. */
const MAX_PAGES = 50;

/**
 * Последние сообщения чатов.
 *
 * Обход идёт курсором `nextFrom` и прекращается, как только собраны все
 * нужные `chatId` — тянуть все 400+ чатов ради двух приглашений незачем.
 *
 * @param {Set<string>} wanted чаты, которые интересны; пустой — берём первую
 *   страницу и останавливаемся
 * @returns {Promise<Map<string, {text: string|null, at: string|null, unread: number, title: string|null, company: string|null}>>}
 */
export async function readChats(client, wanted = new Set()) {
  const out = new Map();
  let cursor = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await client.getJson(CHATS_PATH, cursor ? { from: cursor } : undefined);

    const items = data?.chats?.items;
    if (!Array.isArray(items)) {
      throw new Error("ответ чатов без chats.items — форма ответа изменилась");
    }
    const display = data?.chatsDisplayInfo ?? {};

    for (const item of items) {
      const id = item?.id != null ? String(item.id) : null;
      if (!id) continue;
      const info = display[id] ?? {};
      out.set(id, {
        text: item?.lastMessage?.text ?? null,
        at: item?.lastMessage?.creationTime ?? null,
        unread: Number(item?.unreadCount ?? 0) || 0,
        title: info.title ?? null,
        company: info.subtitle ?? null,
      });
    }

    // Всё нужное собрано — дальше страницы не нужны.
    if (wanted.size && [...wanted].every((id) => out.has(id))) break;
    if (!wanted.size) break;

    cursor = data?.chats?.nextFrom ?? null;
    if (!cursor) break; // чаты кончились
  }

  return out;
}
