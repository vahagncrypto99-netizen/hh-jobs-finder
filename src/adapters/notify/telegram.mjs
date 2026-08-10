// Доставка уведомлений в Telegram — дополнительный канал, а не критический путь.
//
// Токена нет и не будет на момент поставки: если telegram.bot_token или
// telegram.chat_id в config.yaml отсутствуют или пустые, модуль молча ничего
// не делает — ни исключений, ни единого сетевого обращения. Тот же принцип
// для сетевых ошибок и ответов не-200 от Telegram Bot API: они гасятся и
// логируются в stderr, но не пробрасываются вызывающему коду — потеря этого
// канала не должна останавливать пайплайн откликов.
//
// Сборка текста сообщения (buildNotification) отдельна от отправки
// (sendNotification), чтобы разметку и экранирование можно было проверить
// тестом без сети.
//
// Точка входа для ручной проверки (`--test`) переехала в src/cli/ — этот
// модуль отдаёт только `sendTestNotification()`, чтобы CLI было что вызвать.

import { telegramSettings } from "../config.mjs";

// ---------- сборка сообщения (чистая функция, без сети) ----------

/** Спецсимволы Telegram MarkdownV2 — каждый обязан быть экранирован обратным
 *  слэшем, иначе Bot API отвечает 400 Bad Request вместо доставки. Причина
 *  капчи или заголовок вакансии может содержать любой из них («Middle+»,
 *  точка в конце фразы), так что это не косметика, а условие доставки. */
const MARKDOWN_V2_SPECIALS = /[_*[\]()~`>#+\-=|{}.!\\]/g;

/** Экранировать текст для parse_mode MarkdownV2. */
export function escapeMarkdown(text) {
  return String(text ?? "").replace(MARKDOWN_V2_SPECIALS, (ch) => `\\${ch}`);
}

/**
 * Собрать текст и разметку уведомления — без единого сетевого вызова.
 *
 * `title` идёт жирным, `body` — обычным текстом с переносом строки между
 * ними. Экранирование применяется к обеим частям отдельно, чтобы синтаксис
 * жирного начертания заголовка не потерялся под собственным экранированием.
 *
 * @returns {{text: string, parse_mode: "MarkdownV2"}}
 */
export function buildNotification(title, body) {
  const text = `*${escapeMarkdown(title)}*\n${escapeMarkdown(body)}`;
  return { text, parse_mode: "MarkdownV2" };
}

// ---------- конфиг ----------

/** Заполнены ли оба ключа. Пустая строка считается «не заполнено» — так
 *  пользователь может держать закомментированные/пустые строки в конфиге, не
 *  удаляя их, пока не появится токен. */
export function isConfigured(telegramCfg) {
  return Boolean(telegramCfg?.botToken) && Boolean(telegramCfg?.chatId);
}

// ---------- отправка ----------

/** Убрать токен из текста перед логированием. Токен встроен в URL запроса
 *  (так работает Telegram Bot API), а текст сетевой ошибки fetch/undici
 *  иногда несёт URL запроса целиком — эта функция не даёт токену просочиться
 *  ни в stdout, ни в текст ошибки. */
function redactToken(text, token) {
  if (!token) return String(text);
  return String(text).split(token).join("[bot_token]");
}

/**
 * Отправить уведомление в Telegram.
 *
 * Best-effort: любая причина не отправить (нет конфигурации, сетевая ошибка,
 * ответ не 200) гасится здесь и не бросает исключение — вызывающий пайплайн
 * не должен падать из-за дополнительного канала уведомлений.
 *
 * @returns {Promise<{sent: boolean, reason?: string}>}
 */
export async function sendNotification(title, body, telegramCfg = telegramSettings()) {
  if (!isConfigured(telegramCfg)) return { sent: false, reason: "not_configured" };

  const { botToken: token, chatId } = telegramCfg;
  const { text, parse_mode } = buildNotification(title, body);

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode }),
    });
    if (!res.ok) {
      // Тело ответа не логируем — оно может нести эхо запроса; хватает кода.
      console.error(`telegram: сервер ответил ${res.status} ${res.statusText}`);
      return { sent: false, reason: `http_${res.status}` };
    }
    return { sent: true };
  } catch (e) {
    console.error(`telegram: ошибка отправки — ${redactToken(e.message ?? String(e), token)}`);
    return { sent: false, reason: "network_error" };
  }
}

/** Тестовое сообщение для ручной проверки доставки — то же, что раньше слал
 *  CLI-флаг `--test`; точка входа для него живёт в src/cli/. */
export async function sendTestNotification(telegramCfg = telegramSettings()) {
  return sendNotification(
    "hh.ru: тест уведомлений",
    "Если это сообщение дошло — доставка в Telegram настроена верно.",
    telegramCfg,
  );
}
