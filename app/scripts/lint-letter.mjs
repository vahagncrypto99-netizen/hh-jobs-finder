#!/usr/bin/env node
// Стоп-лист и плотность фактов для сопроводительного письма — без ИИ.
//
// Ловит то, что модель воспроизводит из раза в раз: шаблонные зачины и
// концовки, продавливание созвона, перегруз стеком и цифрами. Проверка
// регулярками детерминирована: одинаковый текст — одинаковый вердикт, и
// модели нечего «уговаривать».
//
//   node app/scripts/lint-letter.mjs <файл|-->        # текст письма
//   node app/scripts/lint-letter.mjs --registry       # все письма реестра
//   node app/scripts/lint-letter.mjs --self-test
//
// Коды выхода: 0 — чисто, 1 — есть нарушения.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REGISTRY = join(REPO, "data/vacancies-registry.yaml");
const CONFIG = join(REPO, "config.yaml");

/** Фразы, по которым письмо опознаётся как машинное. */
// Внимание: `\b` в JS определён по ASCII, после кириллицы он не срабатывает
// («команда\b» не находит «команда VOID»). В русских шаблонах его не ставим.
export const BANNED = [
  [/Здравствуйте,?\s+команда/i, "«Здравствуйте, команда X» — так пишет только бот. Нужно «Добрый день!»"],
  [/Откликаюсь на (вакансию|позицию)/i, "«Откликаюсь на вакансию…» — формула отклика"],
  [/Судя по (описанию|вакансии)/i, "«Судя по описанию…» — канцелярский зачин"],
  [/Прочитал вакансию/i, "«Прочитал вакансию…» — заявление вместо дела"],
  [/(на встрече|на созвоне|на интервью).{0,40}(могу|готов)/i, "продавливание созвона"],
  [/готов (подробно )?(рассказать|обсудить|включиться)/i, "«готов рассказать/включиться» — штамп"],
  [/отдельным пунктом (стоит|указан)/i, "«отдельным пунктом стоит» — язык протокола"],
  [/меня заинтересовала ваканси/i, "«меня заинтересовала вакансия» — штамп"],
  [/(есть )?релевантный опыт/i, "«релевантный опыт» — пустая самоаттестация"],
  [/С уважением/i, "«С уважением» — на hh так не подписываются"],
  [/буду рад обсудить детали/i, "«буду рад обсудить детали» — штамп"],
  [/динамично развивающ|широкий спектр|ключевую роль/i, "канцелярит"],
];

/** Технологии считаем по корням: Postgres и PostgreSQL — одно и то же. */
const TECH = [
  ["php", /\bPHP\b/i], ["laravel", /\bLaravel\b/i], ["vue", /\bVue(\.js)?\b/i],
  ["nuxt", /\bNuxt\b/i], ["postgres", /\bPostgre(SQL)?s?\b/i], ["mysql", /\bMySQL\b/i],
  ["redis", /\bRedis\b/i], ["rabbitmq", /\bRabbitMQ\b/i], ["docker", /\bDocker\b/i],
  ["clickhouse", /\bClickHouse\b/i], ["graphql", /\bGraphQL\b/i], ["rest", /\bREST\b/i],
  ["js", /\bJavaScript\b/i], ["ts", /\bTypeScript\b/i], ["react", /\bReact\b/i],
  ["node", /\bNode(\.js)?\b/i], ["sql", /\bSQL\b/i], ["nginx", /\bNginx\b/i],
];

/** Число, которое читается как метрика: 440K, 2.2 млн, 10k RPS, 6 лет. */
const METRIC = /\b\d[\d\s.,]*\s*(k|к|m|млн|тыс|rps|req|запрос\w*|польз\w*|заказ\w*|лет|года?)\b/gi;

export function lintLetter(text, limits = {}) {
  // Пороги откалиброваны по эталонному живому письму (см. --self-test): оно
  // обязано проходить. Считать «не больше трёх технологий на всё письмо»
  // нельзя — живой текст спокойно называет стек одной фразой; ловить надо
  // перечисление в одном предложении.
  const {
    maxChars = 550,
    minChars = 220,
    maxTechPerSentence = 3,
    maxTechTotal = 5,
    maxMetrics = 2,
  } = limits;
  const problems = [];

  // Плотность и длину считаем по телу: в контактах ссылки и цифры по делу.
  const body = text.split(/\n(?=(?:Портфолио|Тг|Telegram|Гитлаб|GitLab|GitHub)\s*:)/i)[0].trim();

  // А стоп-лист — по всему тексту: «С уважением» живёт как раз в подписи.
  for (const [pattern, why] of BANNED) {
    const hit = text.match(pattern);
    if (hit) problems.push({ kind: "banned", quote: hit[0], why });
  }

  const techIn = (s) => TECH.filter(([, re]) => re.test(s)).map(([name]) => name);
  const tech = techIn(body);
  if (tech.length > maxTechTotal) {
    problems.push({
      kind: "density",
      quote: tech.join(", "),
      why: `${tech.length} технологий на письмо при пороге ${maxTechTotal} — читается как патч-ноут`,
    });
  }
  for (const sentence of body.split(/[.!?]\s+/)) {
    const inOne = techIn(sentence);
    if (inOne.length > maxTechPerSentence) {
      problems.push({
        kind: "density",
        quote: inOne.join(", "),
        why: `${inOne.length} технологий в одном предложении при пороге ${maxTechPerSentence} — это перечисление, а не речь`,
      });
    }
  }

  const metrics = body.match(METRIC) ?? [];
  if (metrics.length > maxMetrics) {
    problems.push({
      kind: "density",
      quote: metrics.join(" | "),
      why: `${metrics.length} метрик при пороге ${maxMetrics} — оставь одну, самую сильную`,
    });
  }

  if (body.length > maxChars) {
    problems.push({ kind: "length", quote: `${body.length} знаков`, why: `длиннее ${maxChars} — рекрутер видит первые строки` });
  }
  if (body.length < minChars) {
    problems.push({ kind: "length", quote: `${body.length} знаков`, why: `короче ${minChars} — нечего читать` });
  }

  // Однообразный ритм — ещё один машинный признак.
  const sentences = body.split(/[.!?]+\s/).map((s) => s.trim().split(/\s+/).length).filter((n) => n > 2);
  if (sentences.length >= 3) {
    const avg = sentences.reduce((a, b) => a + b, 0) / sentences.length;
    const spread = Math.max(...sentences) - Math.min(...sentences);
    if (avg > 12 && spread < 8) {
      problems.push({
        kind: "rhythm",
        quote: `предложения по ${Math.min(...sentences)}–${Math.max(...sentences)} слов`,
        why: "все предложения одной длины — добавь короткие",
      });
    }
  }

  return problems;
}

function limitsFromConfig() {
  if (!existsSync(CONFIG)) return {};
  const cfg = parseYaml(readFileSync(CONFIG, "utf8"));
  const v = cfg.letter_validation ?? {};
  const [minChars, maxChars] = v.length_range ?? [220, 550];
  return {
    minChars,
    maxChars,
    maxTechPerSentence: v.max_technologies_per_sentence ?? 3,
    maxTechTotal: v.max_technologies ?? 5,
    maxMetrics: v.max_metrics ?? 2,
  };
}

// ---------- CLI ----------
// Только когда файл запущен напрямую: без этой проверки импорт модуля из
// другого скрипта выполнял бы разбор аргументов и чтение stdin.

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const args = isMain ? process.argv.slice(2) : ["--noop"];

if (!isMain) {
  // используемся как библиотека — ничего не делаем
} else {

if (args.includes("--self-test")) {
  // Эталон живого письма из разбора — гейт обязан его пропускать. Если правка
  // порогов начнёт его валить, значит пороги оторвались от реальности.
  const good = `Добрый день!

Увидал у вас в вакансии упор на оптимизацию SQL и узких мест в БД — это как раз мой основной профиль.

На vsesdal.com (нагрузка до 10k RPS) регулярно занимался профилированием и пересборкой индексов в Postgres, плюс выносил тяжелые таски в очереди Redis/RabbitMQ. С Laravel работаю более 6 лет.

Резюме прикрепил, код и примеры конфигов можно посмотреть в Гитлабе: https://gitlab.com/example
На связи в Telegram: @example`;

  // Типичное письмо старой генерации — должно падать по многим признакам.
  const bad = `Здравствуйте, команда VOID!

Откликаюсь на вакансию «Backend-разработчик». Судя по описанию, отдельным пунктом стоит глубокая оптимизация сложных SQL-запросов — последние годы занимаюсь ровно этим на маркетплейсе vsesdal.com: 440K+ пользователей, 2.2M+ заказов, нагрузка 10K+ запросов/сек. Стек: PHP, Laravel, PostgreSQL, Redis и RabbitMQ, тяжёлую обработку выношу в очереди.

На встрече могу разобрать, как устроен платёжный контур.

С уважением,
Вааг Гукасян`;

  const g = lintLetter(good);
  const b = lintLetter(bad);
  console.log(`эталон живого письма (${good.split("\nРезюме")[0].trim().length} знаков) — нарушений: ${g.length}`);
  g.forEach((p) => console.log("  -", p.kind, "|", p.why));
  console.log(`письмо старой генерации — нарушений: ${b.length}`);
  b.forEach((p) => console.log("  -", p.kind, "|", p.why));

  const ok = g.length === 0 && b.length >= 5;
  console.log(ok ? "\nOK: эталон проходит, старое падает" : "\nПРОВАЛ калибровки");
  process.exit(ok ? 0 : 1);
}

if (args.includes("--registry")) {
  const limits = limitsFromConfig();
  const entries = parseYaml(readFileSync(REGISTRY, "utf8")).filter((v) => v.letter);
  let dirty = 0;
  for (const v of entries) {
    const problems = lintLetter(v.letter, limits);
    if (problems.length) {
      dirty++;
      console.log(`${v.id} ${v.title ?? ""} — нарушений: ${problems.length}`);
      for (const p of problems) console.log(`   ${p.kind}: ${p.why}`);
    }
  }
  console.log(`\nписем: ${entries.length}, с нарушениями: ${dirty}`);
  process.exit(dirty ? 1 : 0);
}

const source = args.find((a) => !a.startsWith("--"));
const text = source && source !== "-" ? readFileSync(source, "utf8") : readFileSync(0, "utf8");
const problems = lintLetter(text, limitsFromConfig());
if (!problems.length) {
  console.log("OK — стоп-лист чист, плотность в норме");
  process.exit(0);
}
for (const p of problems) console.log(`${p.kind}: ${p.why}${p.quote ? ` → «${p.quote}»` : ""}`);
process.exit(1);
}
