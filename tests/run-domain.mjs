#!/usr/bin/env node
// Юнит-сюита домена: граничные случаи функций из src/domain, каждый — реальный
// баг, который уже случался или мог бы случиться незаметно.
//
// Сверка с реестром (run-prefilter.mjs, run-lint.mjs) ловит «стало хуже на
// живых данных», но не «функция врёт на конкретном граничном случае» — реестр
// может просто не содержать нужного примера. Здесь примеры собраны нарочно.
//
// Без внешнего фреймворка: простой прогон утверждений с накоплением провалов —
// один упавший кейс не должен прятать остальные.
//
//   node tests/run-domain.mjs

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hasWord, firstHit } from "../src/domain/text.mjs";
import { cardVerdict, recordVerdict } from "../src/domain/matching/prefilter.mjs";
import { buildEmployerHistory, employerVerdict } from "../src/domain/matching/employer.mjs";
import { lintLetter, CALIBRATION } from "../src/domain/letter/lint.mjs";
import { matchAnswer, answerAll } from "../src/domain/answers.mjs";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

const failures = [];
let total = 0;

/** Утверждение с накоплением: провал одного кейса не останавливает прогон. */
function check(name, actual, expected) {
  total++;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures.push({ name, expected, actual });
}

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

// ---------------------------------------------------------------------------
// text.mjs → hasWord / firstHit — главный примитив, на нём стоит весь отсев.
// ---------------------------------------------------------------------------

// Штатный `\b` в JS определён по ASCII: на чисто кириллической строке границы
// вообще не находятся (ни один кириллический символ не входит в его \w), а
// наивный `includes` ловит слово внутри слова. Оба провала должны быть закрыты.
check(
  "hasWord: «дар» не находится внутри «Государство» (граница на кириллице)",
  hasWord("Государство", "дар"),
  false,
);
check(
  "hasWord: целое кириллическое слово в конце строки находится",
  hasWord("опыт работы с базами данных", "данных"),
  true,
);
check(
  "hasWord: кириллическое слово через дефис находится",
  hasWord("Python-разработчик", "Python"),
  true,
);

// Классический ложный отсев: латинские короткие маркеры внутри других слов.
check("hasWord: «Go» не находится внутри «Google»", hasWord("Google Cloud", "Go"), false);
check("hasWord: «Go» находится как отдельное слово", hasWord("Go разработчик", "Go"), true);
check("hasWord: «1C» не находится внутри «11C»", hasWord("версия 11C", "1C"), false);
check("hasWord: «1C» находится как отдельное слово", hasWord("опыт с 1C", "1C"), true);

// Спецсимволы регулярки должны быть экранированы — иначе `C++` и `C#` либо не
// находятся, либо (что хуже) роняют весь вызов исключением.
check("hasWord: «C#» находится как есть", hasWord("Опыт в C#", "C#"), true);
check("hasWord: «C++» находится как есть", hasWord("быстрый C++ бэкенд", "C++"), true);

// Регистр не должен быть значимым — конфиг и заголовки вакансий пишут по-разному.
check("hasWord: регистр не важен", hasWord("PYTHON developer", "python"), true);

// Пустые входы — частый случай (вакансия без описания, конфиг без списка) —
// не должны ронять вызывающий код.
check("hasWord: пустая строка не находит и не падает", hasWord("", "test"), false);
check("firstHit: пустой список не находит и не падает", firstHit("любой текст", []), null);
check("firstHit: пустая строка не находит и не падает", firstHit("", ["слово"]), null);

// ---------------------------------------------------------------------------
// matching/prefilter.mjs → cardVerdict — решение по одной карточке (заголовок).
// ---------------------------------------------------------------------------

check(
  "cardVerdict: стоп-слово в заголовке отсеивает",
  cardVerdict({ title: "Тимлид разработки" }, { title_blacklist: ["Тимлид"] })?.rule,
  "title_blacklist",
);
check(
  "cardVerdict: уровневое слово из title_ok_levels НЕ считается стоп-словом",
  cardVerdict(
    { title: "Senior PHP-разработчик" },
    { title_blacklist: ["Senior"], title_ok_levels: ["Senior"] },
  ),
  null,
);
check(
  "cardVerdict: чужой фреймворк в заголовке отсеивает",
  cardVerdict({ title: "Django-разработчик" }, { framework_blacklist: ["Django"] })?.rule,
  "framework_in_title",
);
check("cardVerdict: пустой заголовок молчит", cardVerdict({ title: "" }, { title_blacklist: ["x"] }), null);
check("cardVerdict: заголовок вовсе отсутствует — молчит", cardVerdict({}, { title_blacklist: ["x"] }), null);

// ---------------------------------------------------------------------------
// matching/prefilter.mjs → recordVerdict — главное: отсев только по
// ПОЛОЖИТЕЛЬНОМУ признаку, отсутствие наших маркеров само по себе не отсев.
// Кейсы ниже — реальные вакансии, на которых наивные правила уже ошибались.
// ---------------------------------------------------------------------------

check(
  "recordVerdict: «PHP-разработчик» с Symfony в навыках молчит (Symfony у нас в стеке — не чужой фреймворк)",
  recordVerdict(
    { title: "PHP-разработчик", skills: ["Symfony"], description: "" },
    { core_stack: ["PHP"], framework_blacklist: ["Symfony"] },
  ),
  null,
);
check(
  "recordVerdict: «Веб-программист» с пустыми навыками и PHP только в описании — молчит",
  recordVerdict(
    { title: "Веб-программист", skills: [], description: "Требуется опыт разработки на PHP" },
    { core_stack: ["PHP"] },
  ),
  null,
);
check(
  "recordVerdict: вакансия про Java без наших маркеров — отсев",
  recordVerdict(
    { title: "Java-разработчик", skills: ["Java", "Spring"], description: "Пишем на Java" },
    { core_stack: ["PHP"], primary_languages: ["PHP"] },
  )?.rule,
  "rival_language",
);
// Внимание: буквально пустой matching={} — это НЕ «наших маркеров нет», а
// «наши маркеры не заданы вовсе», и тогда ourMarkers(m) всегда [] — «наша
// технология не упомянута» становится верно для любой вакансии, и recordVerdict
// вернёт verdict всегда (проверено: даже для полностью пустой вакансии). Так что
// у пустой секции matching «не отсеивает ничего» означает конкретно отсутствие
// СПИСКОВ ОТСЕВА (title_blacklist/framework_blacklist) при заданном core_stack —
// именно это и не должно добавлять фильтрации сверх основного распознавания.
// AI-роли: единственное исключение из «нашего стека не видно — отсев». Кейсы
// взяты с реестра, на них и мерялась ширина списка ai_stack.
const AI_M = { core_stack: ["PHP"], primary_languages: ["PHP"], ai_stack: ["GenAI", "LLM", "RAG"] };

check(
  "recordVerdict: «Senior GenAI Engineer» без нашего стека — молчит, решать модели",
  recordVerdict(
    { title: "Senior GenAI Engineer", skills: [], description: "Промпты, eval-сьюты, выбор моделей" },
    AI_M,
  ),
  null,
);
check(
  "recordVerdict: AI-маркер только в описании тоже снимает отсев",
  recordVerdict(
    { title: "Fullstack-разработчик", skills: [], description: "Строим RAG поверх наших данных" },
    AI_M,
  ),
  null,
);
check(
  "recordVerdict: AI-маркер НЕ отменяет чужой язык — Android с LLM всё равно отсев",
  recordVerdict(
    { title: "Android-разработчик", skills: ["Kotlin"], description: "Внедряем LLM в приложение" },
    AI_M,
  )?.rule,
  "rival_language",
);
check(
  "recordVerdict: без ai_stack в конфиге правило работает как прежде",
  recordVerdict(
    { title: "Senior GenAI Engineer", skills: [], description: "Промпты и eval-сьюты" },
    { core_stack: ["PHP"], primary_languages: ["PHP"] },
  )?.rule,
  "no_our_stack",
);
check(
  "recordVerdict: отсутствующие title_blacklist/framework_blacklist не добавляют фильтрации, если core_stack узнан",
  recordVerdict(
    { title: "PHP-разработчик", skills: [], description: "" },
    { core_stack: ["PHP"] },
  ),
  null,
);
check(
  "cardVerdict: полностью пустая секция matching не роняет и не отсеивает (нет списков — нечего сверять)",
  cardVerdict({ title: "Тимлид Java-разработки" }, {}),
  null,
);
check(
  "cardVerdict: отсутствующая секция matching (undefined) не роняет и не отсеивает",
  cardVerdict({ title: "Тимлид Java-разработки" }, undefined),
  null,
);

// ---------------------------------------------------------------------------
// matching/employer.mjs → buildEmployerHistory
// ---------------------------------------------------------------------------

const history = buildEmployerHistory([
  { employer_id: 1, status: "applied", applied_at: "2024-01-01T00:00:00Z" },
  { employer_id: 1, status: "applied", applied_at: "2024-06-01T00:00:00Z" }, // самый свежий
  { employer_id: 1, status: "skipped", applied_at: "2024-12-01T00:00:00Z" }, // не applied — игнор
  { employer_id: null, status: "applied", applied_at: "2024-01-01T00:00:00Z" }, // без id — игнор
  { employer_id: 2, status: "applied", applied_at: "2023-01-01T00:00:00Z" },
  { employer_id: 3, status: "applied", applied_at: null }, // без даты — игнор
]);
check(
  "buildEmployerHistory: несколько откликов одному работодателю схлопываются в самый свежий",
  history.get("1"),
  "2024-06-01T00:00:00Z",
);
check("buildEmployerHistory: запись без employer_id в карту не попадает", history.has("null"), false);
check("buildEmployerHistory: одиночная запись сохраняется как есть", history.get("2"), "2023-01-01T00:00:00Z");
check("buildEmployerHistory: запись без applied_at игнорируется", history.has("3"), false);

// ---------------------------------------------------------------------------
// matching/employer.mjs → employerVerdict
// ---------------------------------------------------------------------------

check(
  "employerVerdict: чёрный список — id числом в конфиге, строкой у вакансии",
  employerVerdict({ employer_id: "123" }, { employer_blacklist: [123] }, new Map())?.rule,
  "employer_blacklist",
);
check(
  "employerVerdict: чёрный список — id строкой в конфиге, числом у вакансии",
  employerVerdict({ employer_id: 456 }, { employer_blacklist: ["456"] }, new Map())?.rule,
  "employer_blacklist",
);
check(
  "employerVerdict: повторный отклик внутри окна reapply_after_days отсеивает",
  employerVerdict(
    { employer_id: 7 },
    { reapply_after_days: 90 },
    new Map([["7", daysAgo(5)]]),
  )?.rule,
  "reapply_after_days",
);
check(
  "employerVerdict: тот же отклик за пределами окна — молчит",
  employerVerdict(
    { employer_id: 7 },
    { reapply_after_days: 90 },
    new Map([["7", daysAgo(200)]]),
  ),
  null,
);
check(
  "employerVerdict: employer_id: null молчит всегда, даже с чёрным списком и историей",
  employerVerdict(
    { employer_id: null },
    { employer_blacklist: [1, 2, 3] },
    new Map([["null", daysAgo(1)]]),
  ),
  null,
);

// ---------------------------------------------------------------------------
// letter/lint.mjs → калибровка порогов на живых письмах
// ---------------------------------------------------------------------------

check("lintLetter: CALIBRATION.good проходит без нарушений", lintLetter(CALIBRATION.good).length, 0);
check(
  "lintLetter: CALIBRATION.bad падает минимум по пяти признакам",
  lintLetter(CALIBRATION.bad).length >= 5,
  true,
);
// Порог — параметр, а не константа внутри функции: с заведомо узким maxChars
// даже эталонное письмо обязано начать падать по длине. Если это не так,
// значит параметр в функцию на самом деле не доходит.
check(
  "lintLetter: узкий maxChars валит даже эталонное письмо по длине",
  lintLetter(CALIBRATION.good, { maxChars: 10 }).some((p) => p.kind === "length"),
  true,
);

// ---------------------------------------------------------------------------
// answers.mjs → matchAnswer / answerAll
// ---------------------------------------------------------------------------

const salaryRule = { match: ["желаемая", "зарплата"], answer: "150000" };
check(
  "matchAnswer: совпали все слова правила — ответ",
  matchAnswer("Какая у вас желаемая зарплата?", [salaryRule]),
  "150000",
);
check(
  "matchAnswer: совпала только часть слов правила — null (частичного совпадения не бывает)",
  matchAnswer("Какая у вас зарплата?", [salaryRule]),
  null,
);
check("matchAnswer: нет правил (пустой список) — null", matchAnswer("любой вопрос", []), null);
check("matchAnswer: нет правил (undefined) — null", matchAnswer("любой вопрос", undefined), null);
check(
  "answerAll: ответ на каждый вопрос независимо, null там, где правило не подошло",
  answerAll(["Какая у вас желаемая зарплата?", "Готовы к переезду?"], [salaryRule]),
  ["150000", null],
);

// ---------------------------------------------------------------------------
// Отчёт
// ---------------------------------------------------------------------------

const passed = total - failures.length;
const body = [
  "## Провалившиеся проверки",
  "",
  failures.length
    ? failures
        .map(
          (f) =>
            `- ❌ ${f.name}\n  ожидалось: \`${JSON.stringify(f.expected)}\`\n  получено:  \`${JSON.stringify(f.actual)}\``,
        )
        .join("\n")
    : "нет",
].join("\n");

const result = writeReport("domain", { passed, total }, body);

console.log(`domain: ${passed} из ${total} проверок пройдено`);
console.log(`эталон: ${result.verdict}`);
if (failures.length) {
  console.log("\nПРОВАЛИВШИЕСЯ ПРОВЕРКИ:");
  for (const f of failures) {
    console.log(`  ❌ ${f.name}`);
    console.log(`     ожидалось: ${JSON.stringify(f.expected)}`);
    console.log(`     получено:  ${JSON.stringify(f.actual)}`);
  }
}
console.log(`отчёт: ${result.file.replace(REPO + "/", "")}`);
process.exitCode = failures.length || result.worse ? 1 : 0;
