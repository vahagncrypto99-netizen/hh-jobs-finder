---
name: hh-letter
description: "Write concise, tailored Russian hh.ru cover letters from a vacancy and resume. Preserve exact contacts and facts; use the X-Y-Z method to select evidence, not as a rigid prose template. Triggers: cover letter, сопроводительное письмо, hh-letter stage."
---

# hh.ru Cover Letter

Candidate data: `config/resume.md` ("Достижения с метриками" section). Contacts, signature, and all
validation thresholds below: `config/config.yaml` → `letter_validation` (and top-level `contacts` /
`signature`).

**Letters are ALWAYS written in Russian.**

## Mode switch — read this FIRST

`config/config.yaml` → `letter.mode` decides who writes the letter:

- **`template`** — no AI writing. Read the file at `letter.template` (default
  `config/letter-template.md`), substitute its variables, pick exactly ONE experience block by the
  vacancy topic, and output the result. **Skip the whole validation pipeline below** (the
  template text is human-written; re-running gates on it only invites pointless rewrites).
  Still enforce: contacts/signature byte-for-byte, no invented facts, letter in Russian.
- **`ai`** (default) — everything below applies: X-Y-Z evidence selection, the openers rules,
  drafting rules, and all three gates.

If `letter.mode` is missing or unreadable, assume `ai`.

## Goal

Write a short reply from one engineer to another: you saw the vacancy, one thing in it is
exactly your profile, here is the closest piece of your experience. Not a mini-CV, not a
report, not a sales pitch.

A recruiter sees the first two or three lines in the response list — the rest is read only if
those lines earn it. So the whole letter is 3 short paragraphs, and the first one carries the
point.

Evidence selection: pick ONE achievement from `config/resume.md` closest to the vacancy's main task.
One. Do not add a second one "for weight" — that is what turns a letter into a patch note.

## Letter shape

```
Добрый день!

<1–2 предложения: конкретная задача из вакансии, которая совпадает с профилем. Без мета-фраз
о том, что ты прочитал вакансию.>

<2–3 предложения: один релевантный кусок опыта. Максимум одна цифра, технологии — как речь,
а не список.>

<Одна короткая фраза-приглашение. Без продавливания созвона.>

Тг: <contacts.telegram>
Гитлаб: <contacts.portfolio>
```

Substitute `<contacts.*>` from `config/config.yaml` byte-for-byte. Phone only when the vacancy
explicitly asks for it — on hh the recruiter answers in the response chat.

If the recruiter's name is in the vacancy, «Добрый день, <Имя>!» is better than «Добрый день!».
**Never «Здравствуйте, команда <Компания>»** — no living person writes that.

## Density — the rule that keeps letters human

| | Limit |
|---|---|
| Length of the body (without contacts) | 220–550 characters |
| Metrics (numbers: users, RPS, years, orders) | at most 2, ideally 1 |
| Technologies named in the whole letter | at most 5 |
| Technologies in a single sentence | at most 3 |

Fifteen technical terms across four sentences is a patch note, not a message. Name the stack
the way you would say it out loud: «Laravel, Postgres, очереди» — not
«PHP, Laravel, PostgreSQL, Redis, RabbitMQ, Docker».

`bin/lint-letter.sh` enforces these limits mechanically — see Gate 1 below.

## Openers

The first sentence is the whole letter's fate, and it is also where the model reverts to
formulas fastest. Every one of these is banned outright:

- «Откликаюсь на вакансию/позицию …»
- «Судя по описанию …», «Прочитал вакансию целиком …» — a claim instead of substance
- «Здравствуйте, команда X!»
- «Меня заинтересовала вакансия …», «У меня есть релевантный опыт …»

Start with the thing itself. Working patterns, to be varied between letters:

- Reaction to a specific requirement: «Увидел упор на оптимизацию SQL — это мой основной профиль.»
- Straight into the overlap: «Сложная логика поверх большого объёма связанных данных — то, чем
  занимаюсь последние годы.»
- A pointed question about the task, when the vacancy leaves a real ambiguity.

An opener that would fit an unrelated vacancy unchanged is filler. Two letters in the same run
must not start with the same construction.

## Voice

- **Spoken professional Russian.** «Таски», «выкатили», «фикс», «под нагрузкой» are normal.
  Канцелярит and marketing adjectives are not.
- **Vary sentence length.** A short sentence after a long one is what makes text sound alive;
  four sentences of equal length read as generated even when every word is right.
- **No book typography required.** Plain `-` instead of `—`, plain quotes instead of «» are
  fine here. Perfect typography on top of a template structure is exactly what reads as
  ChatGPT. Spelling and grammar still have to be correct.
- **No forced casualness either**: no planted typos, no slang for slang's sake, no emoji.
- **Never pitch a call.** «На встрече могу разобрать …», «готов подробно рассказать» — out.
  «Если интересно, расскажу подробнее» is enough.

## Drafting rules
- Read the vacancy, `config/resume.md`, and `config/config.yaml` before drafting. Pick one main overlap:
  match the vacancy's core topic to an achievement in the same topic from `config/resume.md` (e.g.
  payments → payment-integration achievement; high-load → performance/scaling achievement);
  for a fullstack vacancy, pick an achievement using technologies from `matching.frontend_stack`.
  Never invent metrics or responsibilities absent from `config/resume.md`.
- Open per the «Openers» section above: a short human entry sentence tied to a role
  requirement or task, never the «Откликаюсь…» formula and never generic interest in the vacancy.
- Ground the letter in ONE concrete anchor: a project, a task or a constraint from the vacancy.
  Mention overlapping technologies in prose, within the density limits above — never as a list.
- Add a connection to one specific vacancy requirement only when it is real. Do not praise the
  company or claim to understand its projects unless that follows from the vacancy text.
- Use first person and direct verbs: `собрал`, `настроил`, `вынес`, `подключал`. Prefer one
  precise term over synonym cycling.
- Three short paragraphs, uneven by design. Do not make every paragraph perform an identical
  "claim → proof → conclusion" arc.
- Never use these empty formulas or close variants: `Меня заинтересовала вакансия`, `у меня
  есть релевантный опыт`, `готов сразу включиться`, `меня привлекают ваши проекты`, `буду рад
  обсудить детали на собеседовании`, `legacy-код меня не пугает`, `С уважением`.
- Avoid канцелярит and AI-speak: `в динамично развивающуюся компанию`, `обладаю широким
  спектром`, `данная вакансия`, `в рамках`, `осуществлял`, `ключевой`, `уникальная возможность`.
- A sentence that would fit unchanged in an application to an unrelated employer is filler.
  Delete it or replace it with a sourced fact.
- Length and density: enforced by Gate 1 (`letter_validation.length_range`, `max_metrics`,
  `max_technologies`, `max_technologies_per_sentence`). Name 1–2 overlapping technologies
  explicitly — that is enough to show you read the vacancy.
- Job title and company name must match the vacancy exactly.

## Validation pipeline

Every drafted letter passes the gates below in order. **Any gate fails → rewrite → restart from
Gate 1.** Maximum `letter_validation.max_iterations` iterations; if it still has not converged,
output the best draft with `validation_warning: <what failed>` in the YAML.

### Gate 1 — Stop-list and density (deterministic, no LLM)

```bash
printf '%s' "<letter>" | ./bin/lint-letter.sh -
```

Exit code 0 — clean. Non-zero — the script prints every violation with the offending quote:
banned formulas, too many technologies or metrics, wrong length, monotone rhythm. Fix exactly
what it names, then run it again. It is regex-based and identical every time, so there is
nothing to argue with — and it costs no tokens.

This gate exists because the same phrases came back in run after run: 31 of 31 letters in the
registry opened with «Здравствуйте, команда X» and closed with «С уважением».

### Gate 1.5 — Naturalness (ru-ai-check)

Score the letter with the `ru-ai-check` skill. It carries the cover-letter register itself —
`references/cover-letter.md` plus the «Профиль сопроводительное письмо» section in
`references/scoring.md`: typography is not scored (book typography on top of a letter is an AI
tell of its own), structure is not required to be symmetric, and the banned formulas count as
strong signals. Nothing to configure here, just say the text is an отклик на вакансию.

The gate passes at `letter_validation.ru_ai_check_min_score` with no High-severity addendum
(AD-14/AD-15).

Apply the cited fixes rather than rewriting freestyle. Never plant typos or forced slang to
game the score: faked sloppiness reads as machine-made just as loudly as over-polish.

### Gate 3 — Context checklist
Every item below must hold:
- job title and company name match the vacancy exactly
- `letter_validation.required_tech_mentions` overlapping technologies from the vacancy are
  named explicitly
- the letter contains one specific, truthful connection to the vacancy description
- the X-Y-Z achievement is drawn from `config/resume.md` (metrics not invented)
- the body contains at least two concrete anchors from the resume or vacancy
- the opening is not generic, does NOT start with «Откликаюсь на вакансию/позицию …», and
  (in a batch run) does not repeat the opener pattern of the other letters in the same run;
  the closing, if present, is specific rather than ritual
- no filler sentence could be reused unchanged for an unrelated employer
- the contacts block and signature are present byte-for-byte
- the letter is written in Russian

Any item fails → restart at Gate 1.

**Do not resume from the gate that failed — always restart the whole check from Gate 1.**
A letter edited to fix Gate 3 can reintroduce an AI-sounding phrase or break the length, so
Gate 1 and Gate 2 must be re-verified against every rewrite, not assumed still valid.

## Output format (YAML, as text)
```yaml
- id: "134213825"
  letter: |
    Здравствуйте, команда Tinkers!
    ...
  validation_warning: "Gate 2 length still out of range after max_iterations"  # only if gates never converged
```
