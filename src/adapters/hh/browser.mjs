// Браузер — только для ручного входа.
//
// Раньше этот файл был несущим: он искал профиль Chrome в кеше операционной
// системы, запускал его без окна и снимал с headless-браузера метки автомата
// (строку `HeadlessChrome` в User-Agent, `navigator.webdriver`, согласованные
// Client Hints). Всё это обслуживало одну задачу — ходить на hh.ru браузером.
//
// Задачи больше нет: сбор, отклик, трекер и проверка сессии работают запросами
// (см. ./api.mjs). Вместе с ней ушли:
//
//   * `findProfile()` и поиск в `~/Library/Caches/ms-playwright-mcp/` — именно
//     он однажды подобрал чужой профиль и оставил проект без вакансий на девять
//     дней. Сессия теперь живёт в репозитории (см. ./session.mjs);
//   * маскировка headless целиком — скрывать нечего, когда браузера нет;
//   * детекция капчи — она переехала в ./api.mjs, туда, где защита теперь
//     проявляется: не в DOM, а в ответе.
//
// Осталось единственное, что человек делает руками: вводит логин, пароль и код
// из СМС. Автоматизировать тут нечего, и окно здесь уместно — в отличие от
// прогона по расписанию, где активация Chrome утаскивала macOS на его Space.

import { mkdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

/** Playwright подгружается лениво: часть инструментов работает без браузера
 *  вовсе, и падать на его отсутствии им незачем. */
async function loadChromium() {
  try {
    const { chromium } = await import("playwright-core");
    return chromium;
  } catch {
    throw new Error("нет playwright-core — запусти ./install.sh");
  }
}

/** Отказ запуска на человеческом языке. Занятый профиль Chrome опознаётся не
 *  типом ошибки, а его собственным текстом — отсюда регулярка. */
function launchError(e) {
  const msg = String(e.message || e);
  if (/ProcessSingleton|already (in use|running)|SingletonLock/i.test(msg)) {
    return new Error("профиль занят — закрой окно браузера и повтори вход");
  }
  return new Error(`не удалось открыть браузер: ${msg.split("\n")[0]}`);
}

/**
 * Каталог профиля для окна входа.
 *
 * Профиль по-прежнему живёт в кеше ОС, и это больше не имеет значения: сессия
 * из него СНИМАЕТСЯ и сохраняется в репозиторий сразу после входа. Пропадёт
 * каталог — пропадёт лишь удобство «не вводить пароль второй раз», а не работа
 * пайплайна.
 *
 * Формула имени не наша, а Playwright MCP: `mcp-<канал>-<7 знаков sha256 от
 * рабочего каталога>` — так вход попадает в тот же профиль, которым человек
 * мог уже пользоваться.
 */
export function loginProfileDir() {
  const hash = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 7);
  const root =
    platform() === "darwin"
      ? join(homedir(), "Library/Caches/ms-playwright-mcp")
      : join(homedir(), ".cache/ms-playwright-mcp");
  return join(root, `mcp-chrome-${hash}`);
}

/**
 * Браузер для ручного входа: с окном и на профиле, которого может ещё не быть.
 *
 * Канал строго `chrome` — тот же, которым профиль создан. Возьмёшь бандлед
 * chromium, и macOS Keychain не отдаст ключ шифрования: cookies не
 * расшифруются, и вход будет выглядеть несостоявшимся.
 */
export async function launchForLogin() {
  const dir = loginProfileDir();
  mkdirSync(dir, { recursive: true });

  const chromium = await loadChromium();
  try {
    const context = await chromium.launchPersistentContext(dir, {
      channel: "chrome",
      headless: false,
      args: ["--no-first-run", "--no-default-browser-check"],
    });
    return { context, dir };
  } catch (e) {
    throw launchError(e);
  }
}

/** Рабочая страница контекста: переиспользуем пустую, которую persistent-
 *  контекст открывает сам, — лишняя вкладка ни к чему. */
export async function newPage(context) {
  const [first] = context.pages();
  return first && first.url() === "about:blank" ? first : await context.newPage();
}

/** Проверка входа в окне: hh.ru не должен предлагать форму логина. */
export async function checkLogin(page) {
  return page.evaluate(() => ({
    loggedIn:
      !document.querySelector('[data-qa="login"]') && !location.href.includes("account/login"),
    url: location.href,
  }));
}

/** Открыть страницу и дождаться разметки. */
export async function open(page, url, { timeout = 30_000 } = {}) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout });
  return page.url();
}
