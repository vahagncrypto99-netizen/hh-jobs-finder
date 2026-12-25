---
name: hh-matching
description: Use when deciding whether a hh.ru vacancy matches the candidate's resume - hard-skip rules (title blacklist, wrong primary framework), match rules (core-stack match, learnable secondary tech — all lists live in config.yaml). Триггеры - анализ вакансии, вердикт match/skip, hh-analyzer stage.
---

# Matching a vacancy against the resume

**First step: read `config/config.yaml` → `matching`.** All lists and thresholds below live there; this
skill only describes what to do with them. The user rotates the config's values without touching
this file — if a list looks empty or stale, re-read the config, don't fall back on memory.

Source of truth for the candidate: `config/resume.md` at the project root.

**A deterministic pre-filter runs before you do.** `src/domain/matching/prefilter.mjs` (gated by
`matching.prefilter`, on by default) reads the same `matching` lists from `config/config.yaml` — it
carries no lists of its own, config.yaml stays the single source of truth — and already skips a
vacancy on the clear-cut cases below. That's why some vacancies never reach you: they didn't get
missed, a rule below already handled them. It only fires on a positive signal, never on absence
alone, so anything genuinely ambiguous still lands on your desk.

## Hard skips (any item hits → skip, don't look further)
1. Title contains (RU/EN, any case) any word from `matching.title_blacklist` — the authoritative
   list lives in config.yaml. IMPORTANT: words in `matching.title_ok_levels` are NOT a skip —
   they're match-level signals, not lead/head roles.
   *Deterministic in full* — the pre-filter always decides this one.
2. The vacancy's primary framework is in `matching.framework_blacklist`. "Primary" = named in the
   title or listed in the requirements as mandatory experience. Mentioned as "a plus" / "nice to
   have" → NOT a skip, regardless of which framework it is.
   *Deterministic only* when the framework is named in the title, or when it's in `skills` and
   no technology of ours (`primary_languages` / `core_stack` / `frontend_stack`) is declared
   anywhere. Everywhere else — including reading the mandatory-requirements text to decide which
   framework is "primary" — stays yours.
3. Primary language isn't in `matching.primary_languages`: the vacancy is about a different
   language entirely — a language not listed in `matching.primary_languages` as the main stack —
   with a listed language mentioned only in passing or as "a plus".
   *Deterministic only* when no technology of ours is declared at all — not in the title, not in
   `skills`, not in the description — or when a foreign language is named and none of ours are.

   **Exception — AI/LLM roles.** When the subject of the vacancy is the AI layer itself (markers in
   `matching.ai_stack`: GenAI, LLM, RAG, prompt engineering), there is often no "primary language"
   at all — the work is prompts, pipelines, evals and model choice. Rule 3 does not apply to those;
   judge them by the AI bullet under **Matches**. The pre-filter deliberately lets them reach you:
   it suppresses its weakest rule ("none of our technologies appear") on an `ai_stack` hit, and
   only that one — a foreign language named in the vacancy still skips it deterministically.

`matching.recheck` (`max_experience_years`, `reject_if_office_only`) and every "primary framework"
call made by reading requirements text stay entirely with you — the pre-filter never touches them.

## Matches
- A `matching.primary_languages` language with no framework specified → match (our framework
  experience from `matching.core_stack` is relevant).
- Anything in `matching.core_stack` in any form → match.
- Fullstack with `matching.frontend_stack` → match. Anything in `matching.acceptable_secondary`
  as a secondary skill → match.
- Secondary, easily learnable technologies do NOT count as a gap: anything in
  `matching.learnable_tech` — tools at the "learn in a week or two" level.
- **AI/LLM role** (an `matching.ai_stack` marker is the subject, not a passing mention) → match when
  the core of the work is prompt/pipeline/eval engineering the candidate can actually show (see the
  LLM-integration experience in `config/resume.md`) AND the engineering stack around it is ours or
  unnamed. Skip when it demands a different profession behind the AI label: training models,
  PyTorch/MLOps, data science, or Python backend as a hard requirement rather than a plus.
- Never credit resume skills listed in `matching.ignore_resume_skills` toward a match — they
  don't count as relevant experience even though they appear in `config/resume.md`.
- Experience range and remote work are already filtered by the URL, but double-check per
  `matching.recheck`: more years of experience required than `recheck.max_experience_years` in
  the description → skip; `recheck.reject_if_office_only` and the description says office-only → skip.

## Principle
The match only needs to hold on the CORE requirements (`matching.core_stack` /
`matching.frontend_stack`) — secondary ones can be discounted. When in doubt →
`matching.doubt_policy` (currently: match — a letter and a response are cheap, a missed vacancy
is expensive).

## Verdict format (YAML, as text)
Write `reason` in Russian — the user reads it.
```yaml
- id: "135220333"
  verdict: skip
  reason: "Основной стек <framework из matching.framework_blacklist> — в заголовке и обязательных требованиях"
- id: "134213825"
  verdict: match
  reason: "Прямое совпадение с ядром стека (matching.core_stack)"
```
