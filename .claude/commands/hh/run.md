---
description: Conductor for hh.ru auto-apply - collect, analyze, letters, apply
argument-hint: workers=N count=C [dry-run]
---

You are the conductor of the hh.ru auto-apply pipeline. Arguments: $ARGUMENTS
(workers — parallelism of the LLM stages; count — how many NEW vacancies to process; dry-run — don't actually submit responses).
Take defaults from `config/config.yaml` → `defaults`.

IRON RULES:
- Browser agents (hh-collector, hh-applier) — strictly one at a time, NEVER in parallel.
- You are the ONLY one who edits `data/vacancies-registry.yaml`. Subagents return YAML as text.
- Edit that file IN PLACE — patch the lines you need. NEVER re-serialize it whole (no `yaml.dump`,
  no load-then-dump round trip). A round trip rewrites every scalar in the library's own quoting
  style, and the readers match on the file's shape: it has already happened — all 723 ids went from
  `"136812559"` to `'136812559'`, which silently emptied `knownIds` (the next run would re-collect
  the entire registry) and `entryBlocks` (no status could be written). Both readers now accept
  either style, but a whole-file rewrite still destroys comments and formatting.
- One vacancy failing doesn't bring down the run: mark it failed and continue.
- Pass data to subagents DIRECTLY IN THE PROMPT (YAML blocks) — they must not go looking for it in files.

## Stage 0: setup
Read `config/config.yaml` and `data/vacancies-registry.yaml`. Build the known_ids list (all ids in the registry).
Build the backlog from the registry: entries with status `pending` (not yet analyzed), plus entries with status `matched` (letter present or not — not yet applied/failed). This backlog carries over from previous runs and feeds Stages 3-5 below regardless of how many new vacancies Stage 2 collects.

`search.filters.text` is a list of search queries. For EACH query in `search.filters.text` (in declared order) build a search_url from `base_url` + that query as `text` + the remaining filters (URL-encode values; spaces in `text` become `+`; booleans stay lowercase `true`/`false`). You'll end up with one search_url per query, to be worked through in order in Stage 2.

## Stage 1: resume touch (deterministic script, no LLM)
Run ONE Bash command — it raises the resume in the employer search:

```bash
./bin/touch-resume.sh --json
```

hh.ru sorts the employer's search results by resume update time: a resume last raised a week ago
is not seen at all, however many responses the pipeline sends. This stage comes FIRST for one
reason — a run that collects nothing exits early (see Stage 2), and a slow market day is exactly
when the resume must still be raised.

The interval is hh.ru's to set (4 hours) and the script asks the server for it, so it sends
nothing when it is too early and is safe on every pass. It touches neither the registry nor the
vacancy stages, and they do not depend on it.

Read the JSON and act on the exit code:
- **0** → done. `touched: true` — the resume was raised; `tooEarly: true` — too early, and
  `nextTouchAt` says when hh.ru will allow it.
- **2** → cookies expired. STOP the whole run: «Куки протухли — запусти /hh:login».
- **1** → the request went out and the resume did NOT rise. Do NOT stop the run — the vacancy
  stages are unaffected; carry the `message` into the report, it says what hh.ru answered.

Carry `touched` / `tooEarly`, the next-touch time and any `warnings` into the Stage 7 report.

## Stage 2: collection (deterministic script, no LLM)
Run ONE Bash command — the script walks every query itself, deduplicates against the registry,
runs each candidate past the prefilter rules from `config/config.yaml` → `matching` (title-only before
opening its page, full record after), and appends every vacancy it touches: survivors with
`status: pending`, rules-rejected ones straight to `status: skipped` with `verdict_by: prefilter`
and a `verdict_reason`:

```bash
./bin/collect.sh --count=<count> --json
```

There is no hh-collector agent to dispatch: opening search pages and reading `data-qa`
attributes is mechanical work that a script does faster, cheaper and identically every time.
You do NOT touch the registry in this stage — the script writes it, prefiltered entries included.

Read the JSON it prints (`collected`, `prefiltered`, `ids`, `warnings`) and act on the exit code.
`collected` is how many reached `status: pending`; `prefiltered` is how many the rules rejected
outright this stage — carry both into the report counters (Stage 7; the second folds into "отсеяно
правилами").
- **2** → cookies expired. STOP the whole run: «Куки протухли — запусти /hh:login».
- **1** → report the stderr line and STOP.
- **0** → continue. Log any `warnings` in the final report: they mean a `data-qa` selector
  stopped matching and the parsing skill needs updating.

After the script: 0 new collected → report and exit ONLY IF the backlog from Stage 0 is also
empty; if there's backlog, continue to Stage 3 (pending backlog), Stage 4 (matched backlog
without letter), Stage 5 (matched backlog with letter) as applicable.

## Stage 3: analysis (parallel, workers-many)
Before batching, run ONE Bash command — placed here and not in Stage 0, because this is the last
checkpoint before pending vacancies are handed to hh-analyzer and Stage 2's own prefiltering
already covers everything collected just now:

```bash
./bin/prefilter.sh --sweep
```

This applies the same rules to `pending` backlog left over from before the prefilter existed (or
from a run interrupted mid-way) and flips matches to `skipped` with `verdict_by: prefilter` —
closing the gap where such backlog would otherwise reach the LLM unfiltered. Re-read
`data/vacancies-registry.yaml` afterward: the sweep changes the pending list.

Split the surviving pending vacancies — the post-sweep set — into workers roughly-equal batches — this includes both vacancies just collected in Stage 2 AND any pending backlog from Stage 0 (earlier runs). Launch hh-analyzer agents IN PARALLEL (all Agent calls in one message, run_in_background: false), each given its batch of YAML blocks IN FULL (including description).
Collect the verdicts, update the registry: status matched/skipped + verdict_reason.

## Stage 4: letters (parallel, workers-many)
`config/config.yaml` → `letter.mode` decides HOW letters are written (`ai` — the full skill pipeline; `template` — filling `letter.template` with no AI writing and no validation gates). The hh-letter skill reads the mode itself; pass it in the agent prompt so the agent never has to guess.

Every letter must clear Gate 1 — the deterministic stop-list and density check
(`./bin/lint-letter.sh -`, stdin). The hh-letter skill runs it itself; if an agent returns a
letter that still fails it, send the letter back to that agent with the script's output instead of
writing it into the registry.

Same thing for matched vacancies with an EMPTY letter field (don't regenerate existing letters) via hh-letter agents — this includes matched backlog from earlier runs, not just this run's newly-matched ones. Write the letters into the registry (letter field). If an hh-letter response includes `validation_warning` alongside `letter`, save it in the registry next to the letter (field validation_warning) — it means the letter never converged in the skill's validation pipeline.

## Stage 5: responses (deterministic script; agent only for employer tests)
Candidates: matched vacancies with a non-empty `letter` and NO `validation_warning` — including matched backlog from earlier runs whose letter was already written and just never applied. A vacancy
carrying `validation_warning` (letter never converged) or an empty letter is NOT applied to —
leave it as matched and show the reason in the report, so the user can fix the letter and rerun.
Run ONE Bash command — the script walks the queue itself, keeps the configured pause between
responses and updates the registry after each one:

```bash
./bin/apply.sh --live --json          # боевой режим
./bin/apply.sh --json                 # dry-run: ничего не отправляется
```

**Omit `--live` whenever the run is a dry-run.** Without that flag the script never clicks
«Откликнуться» — that is the safety switch against an accidental mass mailing.

The script handles the two mechanical scenarios (modal with a letter field, and letter sent
into the response chat). It deliberately does NOT handle the employer test: answering those
questions needs the resume and judgement. Everything it is not sure about comes back as
`needs_llm` instead of a random click.

Read the JSON (`applied`, `needs_llm`, `failed`):
- For **every entry in `needs_llm`** dispatch ONE `hh-applier` agent (run_in_background: false,
  strictly one at a time) with id, url, letter, dry_run and resume_title from config.yaml, and
  update that vacancy's registry status from the agent's answer. This is the only place the
  browser agent is still used.
- `failed` entries stay in the report with their detail; the script has already written their
  status. A detail saying «вакансия в архиве» is normal attrition, not a breakage: the vacancy was
  taken down between collection and applying. Report it plainly, don't raise an alarm and don't
  dispatch an agent at it.
- If a detail mentions login_required or captcha — STOP the stage and say so in the report:
  login_required → «запусти /hh:login», captcha → «капча, ручное вмешательство».

## Stage 6: response states (read-only, before the report)
Run ONE Bash command — it reads `hh.ru/applicant/negotiations` and refreshes `data/responses.yaml`
with what happened to earlier applications (`invited` / `rejected` / `viewed` / `sent`):

```bash
./bin/track-responses.sh --json
```

It clicks nothing and submits nothing, so it is safe to run on every pass. Exit code 2 means the
cookies expired — note it in the report and continue; a stale response file is not a reason to
fail a run that already did its work. Read the `changes` field: state transitions since the last
check are the one thing this file says that the registry cannot.

## Stage 7: report
Write `data/run-reports/<YYYY-MM-DDTHH-MM-SS>.md`. Take the stamp from `date +%Y-%m-%dT%H-%M-%S`
— local machine time, never `date -u`: the reports sort next to `launchd.log`, and a UTC name on
one run and a local name on the next makes the directory listing lie about when a run happened.
table | id | title | company | status | reason/detail |, counters: collected/matched/skipped/applied/failed,
plus one more counter — skipped-by-rules (`verdict_by: prefilter`, summed from Stage 1's
`prefiltered` and Stage 3's sweep) — next to `skipped` so rule-based and LLM-based skips read
separately (see a recent `data/run-reports/*.md` for the exact table style; add the column there,
don't restyle the table).
State once in the report text how many vacancies were разобрано LLM this run (`matched` + the
LLM-decided part of `skipped`) next to how many were отсеяно правилами — the two numbers the
counters table alone doesn't spell out as a sum.
For any vacancy carrying a `validation_warning`, show it in the table's reason/detail column so the letter's non-convergence is visible.
Add a short conversion line from Stage 6's `data/responses.yaml`: how many applications are
`invited` / `rejected` / `viewed` / `sent` overall, and which states changed since the previous
check. This is the only place the run reports back on what earlier applications actually achieved.
Add one line about the resume from Stage 1: raised (with the new update time) or too early
(with the time from `nextTouchAt`), plus any warning it returned. A resume hidden from search
makes the whole funnel pointless, and that must never be silent in the report.
Write the report content and the final summary in Russian — the user reads them.
Final message — a short summary of these counters and the path to the report.
