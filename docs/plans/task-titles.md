# Plan: Reliable current-task titles

**Status:** Accepted
**Checked:** Passed 2026-11-29 (84429ac8625c)
**Date:** 2026-11-29
**Scope:** Small: ownership and task titles.

## Goal
Keep task titles updating across restarts while preserving manual names.

## Requirements
- R1: Fix ownership across restarts (user).
- R2: Agent task title precedes terminal title (user).
- R3: Preserve manual names (user).
**Non-goals:** External summaries, transcripts, global configuration edits.
**Assumption:** Agents publish task labels.

## Current state
- Storage lacks validation and prunes absent tabs (`mods/agents-servers/autotitle.js:28`, `:41`).
- Empty ownership left stale names; startup cause unproven (`docs/plans/fuzzy-files-and-titles.md:57`).
- Local API exposes terminal labels and synchronous `run`: `~/.config/herdr-app/herdr.d.ts:99`, `:254`.

## Decisions
- **D1:** Retain absent IDs without pruning (R1). Validate non-null, non-array storage objects; retain only string entries.
  Storage errors are nonfatal. Drop ownership for mismatching named tabs even if equal to the candidate (R3).
  Empty names opt back in. Rejected: guessing lost ownership risks manual names; clear stuck names once.
- **D2:** Match `terminals()` to the first agent by full `address`, including machine prefix (R2).
  Prefer nonblank string `labels['task.title']`; collapse whitespace; cap at 40 code points. Task text is literal.
  Retain terminal-topic filtering as fallback, toggle and interval.
- **D3:** Record ownership after synchronous `run` returns; catch throws. Silent host failures cannot be acknowledged.
- **D4:** Add AGENTS.md guidance gated by `HC_TERMINAL_ID`; preserve existing instructions.
  Publish `hc label "$HC_TERMINAL_ID" 'task.title=Fix login redirect'`; update on task changes; retain at completion.
  Only primary agents publish. Clear with `'task.title='` for fallback. Document protocol/recovery in README.md/RECIPE.md.

## Implementation steps
1. Update `mods/agents-servers/autotitle.js`. Done when D1-D3 hold.
2. Add `mods/agents-servers/autotitle.test.mjs` with mocked host. Done when tests below pass.
3. Update AGENTS.md, README.md, RECIPE.md. Done when D4 is documented and smoke-tested.

## Test plan
- `node --test mods/agents-servers/autotitle.test.mjs`: restart with empty then populated spaces, absent-tab return,
  malformed/null/array/mixed storage, manual override including candidate equality, clear-to-opt-in, disabled toggle,
  first-agent priority, exact remote addresses, label update/removal/fallback, Unicode cap, storage errors and rename throws.
- `herdr-app check mods/agents-servers`; smoke-test updates, clearing, manual names. Planning ran no tests.

## Conformance checklist
- [ ] C1: Absent tabs, invalid storage and manual names follow D1 (steps 1-2).
- [ ] C2: Sources, matching, toggle and interval follow D2 (steps 1-2).
- [ ] C3: Rename throws preserve ownership (D3, steps 1-2).
- [ ] C4: Producer/recovery docs follow D4 (step 3).
- [ ] C5: Tests and smoke check pass (D1-D4, steps 2-3).

## Deviation log

Implemented steps 1–3. Eleven title tests and nine fuzzy-search tests passed, plus the four existing Python tests.
Herdr mod validation passed; the app restarted into main-custom with no errors. Publishing this session's task.title
label succeeded. Existing names with lost ownership were preserved; live automatic renaming was not exercised on them.
D2 also applies the Unicode-safe 40-code-point cap to terminal fallback titles; existing fallback filters remain.
