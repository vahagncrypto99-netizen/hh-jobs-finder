// Клиент внутреннего API hh.ru — того самого, которым ходит сам сайт.
//
// Почему не официальный api.hh.ru: он закрыт. Замер 07.09.2026:
// `GET https://api.hh.ru/vacancies` отвечает 403 даже с корректным
// `HH-User-Agent`, открытыми остались только справочники `/areas` и
// `/dictionaries`. С апреля 2026 токены выдают работодателям после модерации —
// нам этот путь недоступен, и возвращаться к нему незачем.
//
// Почему не браузер: внутренний API отдаёт то же самое и больше, чистым JSON.
// Замер на боевом конфиге проекта — 195 найденных вакансий, 100 записей за один
// запрос, 1.4 секунды. Против запуска Chrome, ожидания рендера и разбора
// разметки, которая ломается от каждого редизайна.
//
// Серия из 12 запросов подряд без пауз прошла целиком (все 200): защита
// ddos-guard в заголовках присутствует, но на такой темп не реагирует.

import { notifyDesktop } from "../notify/macos.mjs";
import { sendNotification } from "../notify/telegram.mjs";
import {
  createSession,
  readStored,
  writeStored,
  parseCookieHeader,
  NO_SESSION_MESSAGE,
} from "./session.mjs";

const ORIGIN = "https://hh.ru";
/** Чат живёт на отдельном поддомене — общий клиент должен это уметь. */
export const CHAT_ORIGIN = "https://chatik.hh.ru";

const TIMEOUT_MS = 30_000;

/**
 * User-Agent обычного Chrome. Раньше версия и платформа снимались с живого
 * браузера, потому что headless выдавал себя строкой `HeadlessChrome` и
 * рассогласованными Client Hints. Браузера в прогоне больше нет, снимать не с
 * чего и не нужно: заголовок постоянный, как у любого HTTP-клиента.
 */
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** Ошибка обращения к hh.ru — отдельный класс, чтобы сценарии отличали отказ
 *  площадки от собственной ошибки разбора. */
export class HhRequestError extends Error {
  constructor(message, { url, status } = {}) {
    super(message);
    this.name = "HhRequestError";
    this.url = url;
    this.status = status;
  }
}

// ---------- капча и защитные страницы ----------
//
// Капча появляется, когда сессия уже помечена подозрительной: продолжать лить
// трафик с такой сессии — прямая дорога к теневому бану. Решать её не
// пытаемся (сервисы вроде 2captcha снимают симптом и позволяют работать с уже
// отмеченной сессии — усугубляют то, от чего защищает пауза); единственная
// реакция — остановиться и позвать человека.
//
// Признаки переехали сюда из браузерного слоя вместе с самой работой: раньше
// защиту искали в DOM открытой страницы, теперь она приходит ответом.

/** Редирект на такое сразу выдаёт защитную страницу — проверяется по адресу. */
const PROTECTION_URL_MARKERS = ["/captcha", "showcaptcha", "checkcaptcha"];

/** Фразы, которыми себя объявляют и Cloudflare, и капча-провайдеры. Русские и
 *  английские сразу: заранее неизвестно, на каком языке ответит защита. */
const PROTECTION_TEXT_MARKERS = [
  "Подтвердите, что вы не робот",
  "Вы не робот",
  "Just a moment",
  "Checking your browser",
  "проверка браузера",
  "unusual traffic",
];

/** Бросается при обнаружении защиты — отдельный класс, чтобы остановка всего
 *  прогона не смешивалась с обычным отказом по одной вакансии. */
export class ProtectionDetected extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ProtectionDetected";
  }
}

/** Защита по адресу ответа — самая дешёвая проверка, идёт на каждом запросе. */
function assertNoProtectionUrl(url) {
  const hit = PROTECTION_URL_MARKERS.find((marker) => String(url).includes(marker));
  if (hit) throw new ProtectionDetected(`редирект на страницу проверки (в адресе «${hit}»)`);
}

/** Защита по тексту — только там, где тело и так прочитано. */
function assertNoProtectionText(text) {
  const hit = PROTECTION_TEXT_MARKERS.find((marker) => text.includes(marker));
  if (hit) throw new ProtectionDetected(`текст защитной страницы: «${hit}»`);
}

/**
 * Уведомление о защите: сначала системное macOS со звуком, затем best-effort в
 * Telegram. Каналы независимы и не должны мешать самой остановке прогона:
 * системное не достаёт человека при закрытом ноутбуке, Telegram достаёт, но
 * ключей может не быть. Отсутствие `osascript` и ошибка отправки гасятся
 * внутри своих модулей.
 */
export function notifyProtection(reason) {
  const title = "hh.ru: обнаружена защита";
  const body = `${reason}. Пройди проверку руками и запусти отклики заново.`;

  // Ссылка делает клик по баннеру полезным: он открывает ровно ту страницу,
  // на которой человеку и предстоит пройти проверку.
  notifyDesktop(title, body, { url: ORIGIN });
  sendNotification(title, body).catch(() => {});
}

/**
 * Уведомление о мёртвой сессии — теми же двумя каналами и по той же причине.
 *
 * Живёт здесь, а не в сценарии, нарочно. Первый раз его завели у трекера
 * откликов — то есть на шестой стадии прогона. Но разлогин роняет прогон на
 * первой, до трекера дело не доходит никогда, и уведомление о смерти сессии
 * оказалось заперто дверью, которую эта смерть и запирает: 21–22 сентября
 * пайплайн двое суток молча падал `login_required` каждые 4,5 часа, а
 * приложение показывало зелёное «авторизован». Место функции — рядом с самой
 * сессией, чтобы её звал любой, кто первым упёрся в стену.
 */
export function notifySessionDead(message) {
  const title = "hh.ru: сессия не действует";
  // Клик ведёт на форму входа — то единственное, что здесь нужно сделать.
  notifyDesktop(title, message, { url: `${ORIGIN}/account/login` });
  sendNotification(title, message).catch(() => {});
}

/** Сессия не авторизована. Лечится одним входом, поэтому отдельный класс. */
export class SessionExpired extends Error {
  constructor(message = NO_SESSION_MESSAGE) {
    super(message);
    this.name = "SessionExpired";
  }
}

/**
 * Достать встроенный стейт SPA из HTML.
 *
 * Где у hh.ru нет отдельной JSON-ручки, весь стейт страницы лежит в
 * `<template id="HH-Lux-InitialState">`. Это не разбор разметки: `data-qa`
 * меняются с каждым редизайном, а форма стейта — контракт между сервером и
 * собственным фронтендом hh.ru и живёт заметно дольше.
 *
 * Экранирование снимается вручную и ровно в том порядке, в каком его ставили:
 * `&amp;` последним, иначе `&amp;quot;` превратился бы в кавычку вместо `&quot;`.
 */
export function decodeEntities(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function extractInitialState(html, { url } = {}) {
  const match = String(html).match(
    /<template[^>]*id="HH-Lux-InitialState"[^>]*>([\s\S]*?)<\/template>/,
  );
  if (!match) {
    throw new HhRequestError("на странице нет HH-Lux-InitialState — форма ответа изменилась", {
      url,
    });
  }
  const raw = decodeEntities(match[1]);
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new HhRequestError(`HH-Lux-InitialState не разобрался: ${e.message}`, { url });
  }
}

/**
 * Клиент поверх банки cookies.
 *
 * `session` передаётся снаружи, а не создаётся здесь: клиенту незачем знать,
 * откуда взялись cookies — из файла или из окна входа. Это же делает его
 * проверяемым без файловой системы.
 */
export function createClient({ session, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const call = async (url, { method = "GET", body, headers = {} } = {}) => {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          "user-agent": USER_AGENT,
          cookie: session.cookieHeader(),
          ...headers,
        },
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const reason = e.name === "TimeoutError" ? `нет ответа за ${timeoutMs / 1000} с` : e.message;
      throw new HhRequestError(`hh.ru не ответил: ${reason}`, { url });
    }
    // Впитываем ДО проверки статуса: даже отказ несёт свежие cookies, и терять
    // их значит идти в следующий запрос с заведомо устаревшей банкой.
    session.absorb(response);
    // Адрес после редиректов — здесь и виден увод на страницу проверки.
    assertNoProtectionUrl(response.url || url);
    return response;
  };

  /**
   * `_xsrf` живёт сессионно и в файле не хранится: сервер выдаёт его на первом
   * же ответе. Один дешёвый GET, если его ещё нет.
   */
  const ensureXsrf = async () => {
    if (session.xsrf()) return session.xsrf();
    await call(`${ORIGIN}/`);
    const token = session.xsrf();
    if (!token) throw new HhRequestError("hh.ru не выдал _xsrf", { url: ORIGIN });
    return token;
  };

  const client = {
    /** Сырой ответ — нужен там, где важен статус или заголовки. */
    call,

    /** Проверка авторизации: один запрос, вердикт по cookie `hhrole`. */
    async authorized() {
      await call(`${ORIGIN}/applicant/resumes`);
      return session.authorized();
    },

    /**
     * Вердикт по уже полученным cookies, без нового запроса.
     *
     * hh.ru выставляет `hhrole` на любом ответе, поэтому после первого же
     * обращения ответ известен, и отдельный запрос ради него был бы лишним.
     * До первого запроса банка пуста и метод честно вернёт false — спрашивать
     * его раньше первого обращения бессмысленно.
     */
    authorizedNow: () => session.authorized(),

    /** Сессия точно мертва: сервер назвал нас анонимом. Незнание — не смерть. */
    sessionExpired: () => session.expired(),

    /** Запрос, который обязан вернуть JSON. */
    async getJson(url, params) {
      const target = params ? `${url}?${new URLSearchParams(params)}` : url;
      const response = await call(target, { headers: { accept: "application/json" } });
      if (!response.ok) {
        throw new HhRequestError(`hh.ru ответил ${response.status}`, {
          url: target,
          status: response.status,
        });
      }
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new HhRequestError(`ответ не разобрался как JSON: ${e.message}`, {
          url: target,
          status: response.status,
        });
      }
    },

    /** Страница, из которой нужен встроенный стейт SPA. */
    async getState(url, params) {
      const target = params ? `${url}?${new URLSearchParams(params)}` : url;
      const response = await call(target);
      if (!response.ok) {
        throw new HhRequestError(`hh.ru ответил ${response.status}`, {
          url: target,
          status: response.status,
        });
      }
      const html = await response.text();
      assertNoProtectionText(html);
      return extractInitialState(html, { url: target });
    },

    /**
     * POST формой. hh.ru принимает от собственного фронтенда именно
     * `multipart/form-data` с `_xsrf` и в теле, и заголовком.
     */
    async postForm(url, fields) {
      const token = await ensureXsrf();
      const form = new FormData();
      for (const [name, value] of Object.entries(fields)) {
        form.append(name, value === undefined || value === null ? "" : String(value));
      }
      form.append("_xsrf", token);

      const response = await call(url, {
        method: "POST",
        body: form,
        headers: { "x-xsrftoken": token, "x-requested-with": "XMLHttpRequest" },
      });
      if (!response.ok) {
        throw new HhRequestError(`hh.ru ответил ${response.status}`, { url, status: response.status });
      }
      return response;
    },
  };

  return client;
}

/**
 * Клиент из сохранённой сессии — то, чем пользуются сценарии.
 *
 * Ротацию cookies пишем на диск сразу: перезапись файла происходит только при
 * реальной смене значения (см. `absorb`), поэтому дешёвая.
 */
/**
 * Живая проверка cookies-кандидата — та самая, что идёт ДО записи в файл.
 *
 * Ничего не сохраняет нарочно: банка временная, и если сессия окажется мёртвой,
 * на диске не должно остаться следа от неудачной попытки.
 */
export async function probeCookies(cookieHeader) {
  const session = createSession({ stored: parseCookieHeader(cookieHeader) });
  try {
    return await createClient({ session }).authorized();
  } catch {
    // Сеть не ответила — это «не подтвердилось», а не «сессия мертва».
    // Разница важна: писать негодные cookies нельзя в обоих случаях.
    return false;
  }
}

export function clientFromStored() {
  const stored = readStored();
  if (!stored) throw new SessionExpired();
  const session = createSession({ stored, onRotate: writeStored });
  return { client: createClient({ session }), session };
}

export { ORIGIN };
