// Страница резюме — по ней проверяется, жива ли сессия hh.ru.
//
// Адрес сам по себе не доказывает НИЧЕГО, и это замерено: разлогиненному hh.ru
// отдаёт /applicant/resumes тем же адресом, без редиректа на форму входа. Пока
// вывод делался по адресу, проверка на мёртвой сессии отвечала «жива» — а
// пайплайн в это же время останавливался с login_required.
//
// Поэтому решают два сигнала ПРИСУТСТВИЯ, каждый из которых утверждает, а не
// отрицает: разметка личного кабинета — сессия жива, кнопка «Войти» — сессии
// нет. Не нашлось ни того, ни другого — это «не знаю», и вызывающий обязан
// трактовать его как «не подтвердилось», а не как «всё хорошо».

import { open } from "./browser.mjs";

const RESUME_URL = "https://hh.ru/applicant/resumes";

/** Разметка личного кабинета. Пункт меню — на случай, если резюме ещё ни
 *  одного: заголовка резюме тогда не будет, а меню будет. */
const SIGNED_IN = '[data-qa="resume-title"], [data-qa="mainmenu_applicantResumes"]';

/** hh.ru предлагает войти — значит сессии нет. */
const SIGNED_OUT = '[data-qa="login"]';

/** @returns {{loggedIn: boolean, hasResume: boolean, loginOffered: boolean, url: string}} */
export async function readAuthState(page) {
  const url = await open(page, RESUME_URL);

  const signedIn = page.locator(SIGNED_IN).first();
  const signedOut = page.locator(SIGNED_OUT).first();

  // Ждём, пока проявится ХОТЬ ОДИН из двух: кабинет дорисовывается скриптами
  // уже после domcontentloaded, и мгновенная проверка читала бы пустой каркас —
  // на нём живая сессия выглядела бы мёртвой. Свой `catch` у каждого ожидания,
  // а не общий на `race`: проигравший таймаут иначе останется необработанным
  // отклонением, а на нём Node роняет процесс.
  await Promise.race([
    signedIn.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {}),
    signedOut.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {}),
  ]);

  const hasResume = await signedIn.isVisible().catch(() => false);
  const loginOffered = await signedOut.isVisible().catch(() => false);
  const redirected = url.includes("/account/login") || url.includes("/auth");

  return { loggedIn: hasResume && !loginOffered && !redirected, hasResume, loginOffered, url };
}

// ---------- резюме через API ----------
//
// Ниже — та же сущность (резюме), но другим транспортом. Функция выше нужна
// ровно одному месту — окну ручного входа; всё остальное ходит запросами.

import { ORIGIN } from "./api.mjs";

// Ручек со списком резюме у hh.ru две, и берём мы НЕ очевидную:
// `/shards/applicant/resumes` отдаёт хеш, но не название («title»: null), а
// выбрать резюме по `resume_title` из config.yaml без названия невозможно.
// `header_resumes` отдаёт и то и другое.
//
// Состояние поднятия читается отсюда же, и второй ручки ради него не нужно:
// замер 07.09.2026 — `_attributes` у обеих совпадают до поля (те же 33 ключа,
// включая `canTouch`, `nextTouchAt`, `updated` и `isSearchable`). Спрашивать
// про одно резюме два адреса значило бы завести второй источник правды о нём.
const RESUMES_PATH = `${ORIGIN}/shards/applicant/header_resumes`;

/**
 * Резюме аккаунта: хеш и признаки состояния.
 *
 * `hash` — это и есть `resume_hash`, которым подписывается отклик. Раньше он не
 * извлекался вовсе: браузер подставлял его сам, выбирая резюме кликом по
 * названию в модалке. Константой в конфиге его держать нельзя — hh.ru меняет
 * хеш при пересоздании резюме, и отклики молча уходили бы от несуществующего.
 */
export async function readResumes(client) {
  const data = await client.getJson(RESUMES_PATH);
  const list = data?.resumes;
  if (!Array.isArray(list)) {
    throw new Error("ответ списка резюме без ветки resumes — форма ответа изменилась");
  }
  return list.map((item) => {
    const a = item?._attributes ?? {};
    return {
      hash: a.hash ?? null,
      id: a.id != null ? String(a.id) : null,
      // Название приходит списком обёрток `[{string: "…"}]` — форма старого
      // XML-подобного API, просочившаяся в JSON.
      title: item?.title?.[0]?.string ?? null,
      searchable: a.isSearchable === true,
      canTouch: a.canTouch === true,
      nextTouchAt: a.nextTouchAt ?? null,
      updated: a.updated ?? null,
    };
  });
}

/**
 * Резюме, которым откликаемся.
 *
 * Одно резюме — берём его, не спрашивая названия: требовать совпадения там, где
 * выбора нет, значит ломать работу из-за опечатки в конфиге. Несколько — выбор
 * только по `resume_title`, и промах здесь ошибка, а не повод взять первое
 * попавшееся: отклик уходит от чужого имени.
 */
export function pickResume(resumes, resumeTitle) {
  if (!resumes.length) throw new Error("на аккаунте hh.ru нет резюме");
  if (resumes.length === 1) return resumes[0];

  if (!resumeTitle) {
    throw new Error(
      `резюме несколько (${resumes.length}) — укажи resume_title в config.yaml, чтобы выбрать нужное`,
    );
  }
  const found = resumes.find((r) => r.title === resumeTitle);
  if (!found) {
    const titles = resumes.map((r) => r.title ?? "без названия").join(", ");
    throw new Error(`резюме «${resumeTitle}» не найдено среди: ${titles}`);
  }
  return found;
}

// ---------- поднятие резюме ----------
//
// Поднятие возвращает резюме в начало выдачи работодателя — hh.ru сортирует её
// по дате обновления. Это половина воронки, о которой проект не знал: отклики
// уходили, а само резюме тонуло.
//
// Тело запроса у фронтенда hh.ru несёт ещё `fingerprintIteration2` и
// `fingerprintSp` — антифрод-отпечатки браузера. Проверено живым вызовом: без
// них запрос проходит и резюме действительно поднимается. Собирать отпечатки не
// нужно; а если однажды станут обязательными, это увидит сверка `updated` —
// отказ придёт тем же `200`, что и успех.
const TOUCH_PATH = `${ORIGIN}/applicant/resumes/touch`;

/**
 * Поднять резюме.
 *
 * Возвращает тело ответа, и это НЕ признак успеха: и поднятие, и отказ отвечают
 * `200` с `<?xml version='1.0' encoding='utf-8'?><doc/>`. Тело нужно другому —
 * попасть в объяснение неудачи: читателю важно видеть, что именно ответил
 * hh.ru, когда `updated` не сдвинулся.
 */
export async function submitTouch(client, resumeHash) {
  const response = await client.postForm(TOUCH_PATH, {
    resume: resumeHash,
    // Поле собственного фронтенда hh.ru; наружу его смысл не документирован.
    // Шлём как есть: расхождение с браузерным запросом — лишний повод для
    // отказа, а выгоды от экономии на одном поле нет.
    undirectable: true,
  });
  return (await response.text()).trim().slice(0, 200);
}
