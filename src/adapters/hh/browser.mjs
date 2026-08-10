// Общее для всех скриптов, которые ходят на hh.ru: поиск профиля Playwright MCP,
// запуск браузера с этим профилем, проверка входа и детекция капчи/защитных
// страниц — тоже общая, чтобы список признаков не разъезжался между скриптами.

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { browserHeadless } from "../config.mjs";
import { notifyDesktop } from "../notify/macos.mjs";
import { sendNotification } from "../notify/telegram.mjs";

function profileRoots() {
  const home = homedir();
  return platform() === "darwin"
    ? [join(home, "Library/Caches/ms-playwright-mcp"), join(home, "Library/Caches/ms-playwright")]
    : [join(home, ".cache/ms-playwright-mcp"), join(home, ".cache/ms-playwright")];
}

/** Сколько cookies hh.ru лежит в профиле (чтение SQLite, без расшифровки). */
function hhCookieCount(profileDir) {
  const db = join(profileDir, "Default", "Cookies");
  if (!existsSync(db)) return 0;
  try {
    const out = execFileSync(
      "sqlite3",
      [`file:${db}?immutable=1`, "select count(*) from cookies where host_key like '%hh.ru'"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return Number(out.trim()) || 0;
  } catch {
    return 0;
  }
}

/**
 * Самый свежий профиль Playwright MCP, в котором есть cookies hh.ru.
 * `HH_PROFILE_DIR` переопределяет выбор — нужен, чтобы прогнать скрипт на копии
 * профиля, пока основной занят работающим пайплайном.
 */
export function findProfile() {
  const override = process.env.HH_PROFILE_DIR;
  if (override) {
    return { dir: override, mtime: 0, cookies: hhCookieCount(override), name: "override" };
  }
  const candidates = [];
  for (const root of profileRoots()) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (!name.startsWith("mcp-")) continue;
      const dir = join(root, name);
      let mtime;
      try {
        mtime = statSync(dir).mtimeMs;
      } catch {
        continue;
      }
      const cookies = hhCookieCount(dir);
      if (cookies > 0) candidates.push({ dir, mtime, cookies, name });
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0] ?? null;
}

/**
 * Открыть браузер на профиле MCP.
 *
 * Канал строго `chrome` — тот же, которым профиль создан. Возьмёшь бандлед
 * chromium, и macOS Keychain не отдаст ключ шифрования: cookies не
 * расшифруются, и будет выглядеть как «разлогинен».
 *
 * `headless` не передан вызывающим (`undefined`) — режим берётся из
 * `config.yaml` → `browser.headless`; передан явно — конфиг не читается,
 * решение уже принято вызывающим (так делает `apply.mjs`, всегда открывая
 * обычное окно).
 */
export async function launch({ headless } = {}) {
  const resolvedHeadless = headless === undefined ? browserHeadless() : headless;
  const profile = findProfile();
  if (!profile) {
    throw new Error("профиль браузера без cookies hh.ru — выполни вход: claude → /hh:login");
  }

  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new Error("нет playwright-core — запусти ./install.sh");
  }

  try {
    const context = await chromium.launchPersistentContext(profile.dir, {
      channel: "chrome",
      headless: resolvedHeadless,
      args: ["--no-first-run", "--no-default-browser-check"],
    });
    return { context, profile };
  } catch (e) {
    const msg = String(e.message || e);
    if (/ProcessSingleton|already (in use|running)|SingletonLock/i.test(msg)) {
      throw new Error("профиль занят — браузер пайплайна уже открыт");
    }
    throw new Error(`не удалось открыть браузер: ${msg.split("\n")[0]}`);
  }
}

/** Проверка входа: hh.ru не должен редиректить на форму логина. */
export async function checkLogin(page) {
  return page.evaluate(() => ({
    loggedIn:
      !document.querySelector('[data-qa="login"]') && !location.href.includes("account/login"),
    url: location.href,
  }));
}

/** Ждём, пока страница вакансии отрисуется. */
export async function waitForVacancy(page) {
  await page.waitForSelector('[data-qa="vacancy-title"]', { timeout: 20_000 });
}

// ---------- капча и защитные страницы ----------
//
// Капча появляется, когда сессия уже помечена подозрительной: продолжать лить
// трафик с такой сессии — прямая дорога к теневому бану. Решать капчу здесь не
// пытаемся (сервисы вроде 2captcha снимают симптом и позволяют продолжать
// работу с уже отмеченной сессии — усугубляют то, от чего защищает пауза);
// единственная реакция — остановиться и позвать человека.

/** Редирект на подобное сразу выдаёт защитную страницу — проверяется первым,
 *  без обращения к DOM. */
const PROTECTION_URL_MARKERS = ["/captcha", "showcaptcha", "checkcaptcha"];

/** Фразы, которыми себя объявляют и Cloudflare, и капча-провайдеры — русские и
 *  английские варианты, потому что заранее не знаем, на каком языке ответит
 *  конкретная защита. */
const PROTECTION_TEXT_MARKERS = [
  "Подтвердите, что вы не робот",
  "Вы не робот",
  "Just a moment",
  "Checking your browser",
  "проверка браузера",
  "unusual traffic",
];

/** Разметка Cloudflare-челленджа, iframe-виджетов капчи и возможных
 *  data-qa/class hh.ru. Список открыт для расширения: если реальная капча
 *  всплывёт с разметкой, не попавшей сюда, это единственное место правки. */
const PROTECTION_SELECTORS = [
  "#challenge-running",
  "#cf-challenge-running",
  ".cf-browser-verification",
  "iframe[src*='captcha']",
  "iframe[src*='recaptcha']",
  "iframe[src*='hcaptcha']",
  "[data-qa*='captcha']",
  "[class*='captcha']",
  "[class*='Captcha']",
];

/** Бросается, когда `detectProtection()` нашёл капчу или защитную страницу —
 *  отдельный класс, чтобы остановка пайплайна не смешивалась с обычными
 *  сбоями механики отклика (те превращаются в `needs_llm`, эта — в код выхода
 *  `3` для всего прогона). */
export class ProtectionDetected extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ProtectionDetected";
  }
}

/**
 * Показана ли на открытой странице капча или защитная проверка.
 *
 * Три вида сигналов, потому что защитная страница проявляется по-разному:
 * URL — самый дешёвый и надёжный, текст — то, чем себя объявляют и Cloudflare,
 * и капча-провайдеры, селекторы — конкретная разметка. Хватает одного
 * сработавшего, разбор идёт по возрастанию цены проверки.
 *
 * @returns {{kind: string, reason: string}|null}
 */
export async function detectProtection(page) {
  const url = page.url();
  const urlHit = PROTECTION_URL_MARKERS.find((marker) => url.includes(marker));
  if (urlHit) {
    return { kind: "redirect", reason: `редирект на страницу проверки (в URL «${urlHit}»)` };
  }

  const found = await page
    .evaluate(
      ({ texts, selectors }) => {
        const body = document.body?.innerText ?? "";
        const text = texts.find((t) => body.includes(t));
        if (text) return { type: "text", value: text };
        const selector = selectors.find((s) => document.querySelector(s));
        return selector ? { type: "selector", value: selector } : null;
      },
      { texts: PROTECTION_TEXT_MARKERS, selectors: PROTECTION_SELECTORS },
    )
    .catch(() => null); // страница в процессе навигации — не считаем это капчей

  if (!found) return null;
  return found.type === "text"
    ? { kind: "captcha", reason: `текст защитной страницы: «${found.value}»` }
    : { kind: "captcha", reason: `селектор защитной страницы: ${found.value}` };
}

/**
 * Уведомление о капче — сначала системное macOS со звуком (`notifyDesktop`),
 * затем best-effort в Telegram. Оба канала независимы и не должны мешать
 * самой остановке пайплайна: macOS-уведомление не достаёт до человека, если
 * терминал свёрнут или ноутбук закрыт, Telegram — достаёт, но токена может
 * не быть (см. ../notify/telegram.mjs — без ключей в config.yaml он молчит).
 * Отсутствие `osascript` (не macOS) и ошибка отправки в Telegram гасятся
 * внутри своих модулей, а не здесь.
 *
 * Функция намеренно синхронная: единственный вызывающий (`apply.mjs`) не
 * делает `await` в `catch`-обработчике, поэтому отправка в Telegram не
 * ожидается — она fire-and-forget (`.catch(() => {})` страхует от
 * необработанного отклонения промиса), а Node не завершит процесс, пока
 * запрос не закончится, — тем же способом, каким уже работает выход через
 * `process.exitCode`.
 */
export function notifyProtection(reason) {
  const title = "hh.ru: обнаружена защита";
  const body = `${reason}. Пройди проверку руками и запусти отклики заново.`;

  notifyDesktop(title, body);
  sendNotification(title, body).catch(() => {});
}

/**
 * Открыть страницу и дождаться разметки.
 *
 * Навигация — та же работа с браузером, что клики: сценарию незачем знать ни
 * про `waitUntil`, ни про таймауты, ни про то, что hh.ru иногда отвечает
 * редиректом. Здесь это в одном месте и настраивается одним числом.
 */
export async function open(page, url, { timeout = 30_000 } = {}) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout });
  return page.url();
}
