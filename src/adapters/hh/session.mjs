// Сессия hh.ru: банка cookies, которая переживает перезапуск и живёт внутри
// репозитория.
//
// Почему не профиль браузера, как было раньше. Профиль искался перебором в
// `~/Library/Caches/ms-playwright-mcp/` — это общий кеш операционной системы, не
// принадлежащий проекту. Посторонний процесс сходил через тот же MCP на другой
// сайт, профиль пересоздался, и вход на hh.ru исчез: в каталоге остались десять
// cookies, все чужого домена, и ни одной hh.ru. Шесть прогонов подряд вернули
// «профиль браузера без cookies hh.ru», и по коду выхода отсутствующий профиль
// был неотличим от профиля без входа. Файл в репозитории посторонним процессам
// не виден, и этот класс отказов закрывается целиком.
//
// Что здесь хранится, а что нет — не вкусовщина, а замер (07.09.2026). Из 39
// cookies hh.ru браузер отдаёт 29: `hhrole` и `_xsrf` сессионные и перезапуск не
// переживают. Сохранять их бессмысленно и вредно — они выглядели бы свежими и
// молча не работали. Проверено, что долгоживущих хватает: запрос без них вернул
// `Set-Cookie: hhrole=applicant` и новый `_xsrf`, а страница профиля отдала
// владельца сессии.

import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { SESSION_FILE, relative } from "../paths.mjs";

/**
 * Cookies, которые переживают перезапуск и потому сохраняются.
 * Замер 07.09.2026: срок жизни всех трёх — до 2027-10-12.
 */
const STORED = ["hhtoken", "hhuid", "hhul"];

/** Сессионные: их выдаёт сервер на первом же запросе, хранить нечего. */
const XSRF = "_xsrf";
const ROLE = "hhrole";

/** Значения `hhrole`: соискатель вошёл — и не вошёл. */
const APPLICANT = "applicant";
const ANONYMOUS = "anonymous";

/** Разбор строки `name=value; name=value` в пары. */
export function parseCookieHeader(header) {
  const pairs = [];
  for (const part of String(header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    pairs.push([part.slice(0, at).trim(), part.slice(at + 1).trim()]);
  }
  return pairs;
}

/**
 * Прочитать сохранённые cookies.
 *
 * @returns {Map<string,string>|null} null — файла нет или он пуст; вход не
 *   выполнялся или сессию стёрли
 */
export function readStored() {
  if (!existsSync(SESSION_FILE)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(SESSION_FILE, "utf8"));
  } catch {
    // Битый файл — то же самое, что его отсутствие: чинится тем же входом.
    return null;
  }
  const jar = new Map();
  for (const name of STORED) {
    const value = parsed?.cookies?.[name];
    if (typeof value === "string" && value !== "") jar.set(name, value);
  }
  return jar.size ? jar : null;
}

/**
 * Записать cookies.
 *
 * Права 600 выставляются отдельным вызовом, а не только режимом создания:
 * `mode` у writeFileSync действует лишь при создании, и файл, заведённый
 * когда-то с другими правами, так и остался бы читаемым для всех.
 */
export function writeStored(jar) {
  const cookies = {};
  for (const name of STORED) {
    const value = jar.get(name);
    if (value) cookies[name] = value;
  }
  writeFileSync(SESSION_FILE, `${JSON.stringify({ cookies }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(SESSION_FILE, 0o600);
}

/**
 * Банка cookies поверх сохранённых.
 *
 * `onRotate` вызывается только когда изменилось значение ХРАНИМОЙ cookie:
 * hh.ru шлёт `Set-Cookie` почти на каждый ответ, и запись без сравнения
 * переписывала бы файл по кругу одним и тем же.
 */
export function createSession({ stored, onRotate } = {}) {
  const jar = new Map(stored ?? []);

  const cookieHeader = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  return {
    cookieHeader,

    /** `_xsrf` для POST-запросов; до первого ответа сервера его нет. */
    xsrf: () => jar.get(XSRF) ?? null,

    /** Сырое значение `hhrole`: `applicant`, `anonymous` или ничего. */
    role: () => jar.get(ROLE) ?? null,

    /** Авторизована ли сессия. Единственный признак — по нему судит всё. */
    authorized: () => jar.get(ROLE) === APPLICANT,

    /**
     * Сервер ЯВНО сказал, что мы аноним.
     *
     * Не то же самое, что «не авторизована»: `hhrole` выставляют только
     * страницы кабинета, а shard-ручки поиска её не трогают вовсе (замер
     * 07.09.2026). После одного лишь поиска роль неизвестна, и считать это
     * протухшей сессией — ложная тревога, которая уже однажды оборвала прогон
     * на пустом месте.
     */
    expired: () => jar.get(ROLE) === ANONYMOUS,

    /**
     * Впитать `Set-Cookie` ответа.
     *
     * Без этого сессия умирает от собственных запросов: площадка ротирует
     * cookies, и банка, которая не принимает обновления, отстаёт от сервера.
     * Тот же урок оплачен отладкой в voala_v3 (`src/vk/cookie-store.ts`).
     */
    absorb(response) {
      let storedChanged = false;
      for (const raw of response.headers.getSetCookie()) {
        const [pair] = parseCookieHeader(raw.split(";")[0]);
        if (!pair) continue;
        const [name, value] = pair;
        if (jar.get(name) === value) continue;
        jar.set(name, value);
        if (STORED.includes(name)) storedChanged = true;
      }
      if (storedChanged) onRotate?.(jar);
    },

    /** Заменить банку целиком — после нового входа. */
    replace(pairs) {
      jar.clear();
      for (const [name, value] of pairs) jar.set(name, value);
    },
  };
}

/**
 * Принять cookies из окна входа: сохраняем только то, что живо.
 *
 * Проверка идёт ДО записи, и это главное здесь. Негодные cookies, легшие поверх
 * годных, ломают конвейер молча и обнаруживаются лишь на первом отклике — а
 * именно непроверенная подмена сессии и стоила девяти дней простоя.
 *
 * @param {Array<[string,string]>} pairs снятые пары имя-значение
 * @param {(header: string) => Promise<boolean>} probe живая проверка: отдаёт
 *   ли hh.ru `hhrole=applicant` по этим cookies
 * @param {(jar: Map<string,string>) => void} [write] куда писать. Подменяется
 *   только тестом: боевой сценарий обязан писать в единственное место, и выбор
 *   этого места не должен быть решением вызывающего.
 */
export async function acceptCookies(pairs, probe, write = writeStored) {
  const jar = new Map();
  for (const [name, value] of pairs) {
    if (STORED.includes(name) && value) jar.set(name, value);
  }

  const missing = STORED.filter((name) => !jar.has(name));
  if (missing.length) {
    throw new Error(`в снятых cookies нет обязательных: ${missing.join(", ")}`);
  }

  const header = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  if (!(await probe(header))) {
    throw new Error("hh.ru не признал снятые cookies — прежняя сессия оставлена как была");
  }

  write(jar);
  return jar;
}

/** Сообщение об отсутствующей сессии — одно на все сценарии. */
export const NO_SESSION_MESSAGE =
  `нет сессии hh.ru (${relative(SESSION_FILE)}) — выполни вход: ` +
  "кнопка «Авторизация» в приложении или ./bin/login.sh";
