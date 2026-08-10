// Браузерный уровень отклика на hh.ru.
//
// Та же причина выноса, что у search-page.mjs и vacancy-page.mjs: разметка
// сайта и механика Playwright (клики, ввод, скролл) — специфика внешнего
// мира, а не логика сценария отклика, который эти операции только вызывает
// по имени намерения («отправь письмо», а не «нажми вот эту кнопку»).

import { detectProtection, ProtectionDetected } from "./browser.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomBetween = (min, max) => min + Math.random() * (max - min);
const randomInt = (min, max) => Math.floor(randomBetween(min, max + 1));

// ---------- селекторы hh.ru ----------

const RESPOND_BUTTON = '[data-qa="vacancy-response-link-top"]';
const LETTER_INPUT = '[data-qa="vacancy-response-popup-form-letter-input"]';
const SUBMIT_POPUP = '[data-qa="vacancy-response-submit-popup"]';
const RELOCATION_OK = '[data-qa="relocation-warning-confirm"]';
/** Ссылка «перейти к отклику» — появляется вместо кнопки после отправки. */
const VIEW_TOPIC = '[data-qa="vacancy-response-link-view-topic"]';
/** Кнопка «прикрепить сопроводительное» и отправка этого письма. */
const ATTACH_LETTER = '[data-qa="responded-success-attach-cover-letter"]';
const LETTER_SUBMIT = '[data-qa="vacancy-response-letter-submit"]';
/**
 * Кнопка отправки формы теста работодателя (сценарий C).
 *
 * Конкретный `data-qa` этой формы нигде не задокументирован — агент в
 * SKILL.md находит её по снапшоту и тексту, не по фиксированному селектору,
 * а прогнать боевой режим на реальной форме в рамках этой задачи нельзя.
 * Родовой селектор стандартной HTML-формы — самое надёжное, что можно взять
 * без живой проверки; не найдётся кнопка — форма не отправится и вакансия
 * уйдёт в needs_llm, а не останется заполненной, но не поданной.
 */
const TEST_FORM_SUBMIT = "form button[type=submit], form input[type=submit]";
/** Типы полей, в которые можно ввести строку через `typeLikeHuman`. Выбор
 *  варианта (radio/checkbox/select) сюда не входит — `custom_answers` для
 *  таких вопросов не предусмотрен форматом `{ match, answer: "текст" }`. */
const TEXTY_FIELD_TYPES = ["text", "textarea", "email", "tel", "search", "url"];

// ---------- хуманизация ----------

/**
 * Посимвольный ввод текста с человеческим ритмом.
 *
 * Вставка всего текста одним тиком без единого события клавиатуры — самый
 * грубый сигнал для антифрода из всех, что тут есть. Задержка между символами
 * и редкие паузы «на подумать» — пороги из `config.yaml` → `humanize`;
 * дефолты в коде срабатывают, если секции нет, и поведение от этого не
 * ломается.
 *
 * Главная проверка — не ритм, а факт: то, что оказалось в поле, обязано
 * совпасть с исходником посимвольно. Расхождение — исключение, а не «наверное
 * сойдёт»: недошедшее письмо хуже, чем отданная агенту вакансия.
 *
 * `selector` принимает строку (как раньше) или готовый Playwright `Locator` —
 * поля формы теста работодателя находятся не по статичному CSS-селектору
 * (см. `readTestQuestions`), а уже привязанным `Locator`'ом.
 */
export async function typeLikeHuman(page, selector, text, humanize = {}) {
  const [minDelay, maxDelay] = humanize.typingDelayMs ?? [30, 120];
  const [minThink, maxThink] = humanize.thinkPauseMs ?? [500, 1500];

  const field = typeof selector === "string" ? page.locator(selector) : selector;
  await field.click();
  // На случай черновика, который hh.ru мог автосохранить в поле раньше нас —
  // чистим, только если там правда что-то есть: очистка уже пустого поля
  // всё равно эмулирует нажатие Delete, а лишнее событие клавиатуры перед
  // первым символом никакой цели не служит.
  if (await field.inputValue()) await field.fill("");

  let sinceThink = 0;
  let nextThinkAt = randomInt(80, 140);
  for (const ch of text) {
    await field.pressSequentially(ch);
    await sleep(randomBetween(minDelay, maxDelay));

    if (++sinceThink >= nextThinkAt) {
      await sleep(randomBetween(minThink, maxThink));
      sinceThink = 0;
      nextThinkAt = randomInt(80, 140);
    }
  }

  const typed = await field.inputValue();
  if (typed !== text) {
    throw new Error(
      `письмо в поле разошлось с исходником: ${typed.length} знаков вместо ${text.length}`,
    );
  }
}

/**
 * Имитация чтения вакансии: скролл вниз в несколько шагов, пауза, плавный
 * возврат к кнопке отклика вверху. Длительность — `humanize.readPauseSec`.
 *
 * Вызывается только в боевом режиме: проверочный прогон не должен проводить
 * на странице лишнего времени сверх проверки, что кнопка на месте — решение
 * об этом остаётся за сценарием (`apply.mjs`), эта функция только исполняет.
 */
export async function emulateReading(page, humanize = {}) {
  const [minSec, maxSec] = humanize.readPauseSec ?? [3, 7];
  const totalMs = randomBetween(minSec, maxSec) * 1000;

  const steps = randomInt(4, 6);
  const perStep = totalMs / (steps + 1);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 300 + Math.random() * 400).catch(() => {});
    await sleep(perStep);
  }
  await sleep(perStep);

  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" })).catch(() => {});
  await sleep(400 + Math.random() * 300); // время на сам скролл вверх
}

/** Капча останавливает весь прогон, а не одну вакансию — исключение летит
 *  мимо `try/catch` сценариев отклика прямо в цикл applyToVacancies(). */
export async function assertNoProtection(page) {
  const hit = await detectProtection(page);
  if (hit) throw new ProtectionDetected(hit.reason);
}

// ---------- навигация и статус страницы ----------

/** Открыть страницу вакансии по URL. */
export async function openVacancy(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
}

/** Редирект на форму входа — сессия мертва целиком, а не только эта вакансия. */
export function isLoginRequired(page) {
  return page.url().includes("account/login");
}

/**
 * Отклик уже отправлен?
 *
 * Баннер «Вы откликнулись» hh.ru показывает только сразу после отправки, а на
 * странице, открытой позже, его нет — остаётся ссылка на отклик. Проверять
 * надо оба признака, иначе вакансия будет выглядеть неоткликнутой.
 * Слово «Чат» для этого не годится: чат-активатор есть в шапке всех страниц.
 */
export const verifyApplied = (page) =>
  page.evaluate(
    (topic) =>
      document.body.innerText.includes("Вы откликнулись") || !!document.querySelector(topic),
    VIEW_TOPIC,
  );

// ---------- кнопка «Откликнуться» и промежуточные модалки ----------

export async function hasRespondButton(page) {
  return (await page.locator(RESPOND_BUTTON).first().count()) > 0;
}

export async function clickRespondButton(page) {
  await page.locator(RESPOND_BUTTON).first().click();
  await page.waitForTimeout(2000);
}

/** Промежуточная модалка «вакансия из другой страны» — если есть, подтвердить
 *  и дать странице время перерисоваться; если нет, сразу выйти. */
export async function dismissRelocationWarning(page) {
  const relocation = page.locator(RELOCATION_OK).first();
  if ((await relocation.count()) > 0) {
    await relocation.click().catch(() => {});
    await page.waitForTimeout(1500);
  }
}

// ---------- сценарий A: модалка с полем письма ----------

export async function hasLetterModal(page) {
  return (await page.locator(LETTER_INPUT).count()) > 0;
}

/** Сценарий A: модалка с полем письма. `opts.resumeTitle` — несколько резюме
 *  на аккаунте, выбрать нужное по названию из config.yaml. */
export async function submitViaModal(page, letter, opts = {}) {
  const { resumeTitle, humanize } = opts;
  const picker = page.locator(`text=${resumeTitle}`).first();
  if (resumeTitle && (await picker.count()) > 0 && (await picker.isVisible().catch(() => false))) {
    await picker.click().catch(() => {});
  }
  await typeLikeHuman(page, LETTER_INPUT, letter, humanize);
  await page.click(SUBMIT_POPUP);
  await page.waitForTimeout(2500);
}

// ---------- сценарий B: письмо прикрепляется отдельно после мгновенного отклика ----------

export async function hasAttachLetterOption(page) {
  return (await page.locator(ATTACH_LETTER).first().count()) > 0;
}

/**
 * Сценарий B: отклик ушёл мгновенно, письмо прикрепляется отдельно.
 *
 * Не через чат: после отправки на самой странице вакансии появляется кнопка
 * «прикрепить сопроводительное», по ней открывается та же textarea, что и в
 * модалке, со своей кнопкой отправки. Проверено на живой странице.
 */
export async function attachCoverLetter(page, letter, humanize) {
  const attach = page.locator(ATTACH_LETTER).first();
  if ((await attach.count()) === 0) {
    throw new Error("нет кнопки «прикрепить сопроводительное»");
  }
  await attach.click();
  await page.waitForSelector(LETTER_INPUT, { timeout: 10_000 });
  await typeLikeHuman(page, LETTER_INPUT, letter, humanize);
  await page.click(LETTER_SUBMIT);
  await page.waitForTimeout(2500);
}

// ---------- сценарий C: тест работодателя ----------

/**
 * Вопросы формы вместе с локатором поля ответа. Общий для `readTestQuestions`
 * и `fillTestForm` — оба должны видеть одни и те же поля в одном порядке.
 *
 * Верстка этой формы на hh.ru нигде не задокументирована и не проверялась
 * вживую (условие задачи запрещает боевой режим), поэтому вопросы ищутся не
 * по специфичному `data-qa`, а по общей accessibility-разметке: каждый
 * `<label>` внутри `<form>` с вложенным полем — один вопрос, текст вопроса —
 * содержимое label без текста самого поля. Label без вложенного поля в
 * список не попадает — это не ошибка, а безопасная деградация: не нашли
 * вопрос, значит дальше по цепочке `custom_answers` просто не сработает и
 * вакансия честно уйдёт в needs_llm, как и раньше.
 */
async function collectQuestionFields(page) {
  const labels = page.locator("form label");
  const count = await labels.count();
  const out = [];

  for (let i = 0; i < count; i++) {
    const label = labels.nth(i);
    const field = label.locator("input, textarea, select").first();
    if ((await field.count()) === 0) continue;

    const meta = await label.evaluate((el) => {
      const input = el.querySelector("input, textarea, select");
      const tag = input.tagName.toLowerCase();
      const type = tag === "input" ? (input.getAttribute("type") || "text") : tag;
      const clone = el.cloneNode(true);
      clone.querySelectorAll("input, textarea, select").forEach((n) => n.remove());
      return { type, question: clone.textContent.replace(/\s+/g, " ").trim() };
    });
    if (!meta.question) continue;

    out.push({ question: meta.question, type: meta.type, field });
  }

  return out;
}

/**
 * Вопросы формы теста работодателя — только данные (без `Locator`), чтобы
 * сценарий мог сопоставить их с правилами `custom_answers`, не трогая
 * Playwright напрямую.
 */
export async function readTestQuestions(page) {
  const fields = await collectQuestionFields(page);
  return fields.map(({ question, type }) => ({ question, type }));
}

/**
 * Заполнить и отправить форму теста работодателя готовыми ответами (индекс в
 * `answers` соответствует порядку вопросов из `readTestQuestions`).
 *
 * Решение «отвечать или нет» — за вызывающим кодом (там же, где вопросы
 * сверяются с правилами `custom_answers` по принципу «закрыты все или ни
 * одного»): эта функция ничего не решает, только исполняет и подстраховывает
 * от рассинхронизации формы между двумя проходами по ней — если состав полей
 * успел измениться или тип поля не годится для текстового ввода (radio/select
 * не наш случай — под них `custom_answers` не рассчитан), форма не трогается
 * вообще и возвращается `false`.
 *
 * @returns {Promise<boolean>} true — форма заполнена и отправлена
 */
export async function fillTestForm(page, answers, humanize) {
  const fields = await collectQuestionFields(page);
  if (!fields.length || fields.length !== answers.length) return false;
  if (!fields.every((f) => TEXTY_FIELD_TYPES.includes(f.type))) return false;

  for (let i = 0; i < fields.length; i++) {
    await typeLikeHuman(page, fields[i].field, answers[i], humanize);
  }

  const submit = page.locator(TEST_FORM_SUBMIT).first();
  if ((await submit.count()) === 0) return false; // поля заполнены, но подать некому — лучше needs_llm, чем зависшая форма
  await submit.click();
  await page.waitForTimeout(2000);
  return true;
}
