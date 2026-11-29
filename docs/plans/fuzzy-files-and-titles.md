# Plan: Fuzzy files and automatic titles

**Status:** Accepted
**Checked:** Passed 2026-11-29 (799ca8e48c81)
**Date:** 2026-11-29
**Scope:** Small: fuzzy Files search; auto-title assessment only.

## Goal
Find abbreviated filenames/paths; assess title cleanup separately.

## Requirements
- R1: Implement fuzzy Files search (user).
- R2: Assess better automatic titles (user).
**Non-goals:** Content search, typo correction, title implementation.
**Assumption:** Fuzzy means case-insensitive subsequences.

## Current state
- Search caps substrings at 500 and caches paths (`mods/files-open/main.js:212`); index limit is 200,000 (`:14`).
- Highlights cover basename substrings (`mods/files-open/main.js:350`).
- Titles reject all `@`, slice UTF-16 at 39 (`mods/agents-servers/autotitle.js:16`), and preserve manual names (`:37`).

## Decisions
- **D1:** Pure `mods/files-open/search.mjs` matcher/segment helpers, no dependencies (R1).
  Tiers: exact basename > basename substring > path substring > basename fuzzy > path fuzzy.
  Greedy subsequences: prefer consecutive pairs, boundary hits, fewer gaps, earlier starts; tie by shorter path then code-unit order.
  Boundaries: start, `/\\._- `, lower-to-uppercase. Preserve Unicode source offsets; spaces/punctuation are literal.
  Rejected: edit distance adds unrequested typo semantics.
- **D2:** Deduplicate loaded files/index; rank before capping at 500 (R1). Preserve index limits and query/revision cache.
  Return paths from `results()`; cache offsets alongside them. Empty query shows tree. Early capping hides later exact matches.
- **D3:** Highlight adjacent runs in folder/basename with flex/div accent/semibold; retain truncation and interactions (R1).
- **D4:** Assess only (R2): recommend whitespace cleanup, word/grapheme-safe shortening and narrower user/host rejection.
  Preserve manual names, identifiers and casing; better descriptions need better source titles, not invented summaries.

## Implementation steps
1. Add helpers/tests in files-open. Done when ranking tests pass.
2. Integrate `main.js`; update README. Done when fuzzy results preview correct files; retain uncommitted preview-gap fixes.
3. Verify UI and report D4. Done when checks pass and title code remains unchanged.

## Test plan
- `node --test mods/files-open/search.test.mjs`: tiers, boundaries, ties, duplicates, no match, Unicode offsets, punctuation, path matches.
- Test late exact match after 500 weaker matches; record 200,000-path timing.
- `herdr-app check mods/files-open` (`README.md:38`); inspect highlights, arrows/Enter, preview/back, Escape, edits/index refresh.
- Planning ran no tests.

## Conformance checklist
- [ ] C1: Helpers implement D1 ranking/offsets (step 1).
- [ ] C2: Rank/deduplicate before cap; preserve cache/path consumers (D2, step 2).
- [ ] C3: Folder/basename highlight without interaction changes (D3, step 2).
- [ ] C4: Titles unchanged; D4 recommendations reported (step 3).
- [ ] C5: Tests/UI checks pass; timing recorded (D1–D3, step 3).

## Deviation log

Implementation: fuzzy matcher, ranking, highlights and docs completed. Nine focused tests and Herdr mod validation passed;
200,000 paths took approximately 135 ms in Node. Mocked-host navigation passed; native interaction remains unverified.

Title assessment (user clarification: “Don’t describe the task well”):
- Live terminal title describes documentation layout while its tab retains the earlier reinstall task.
- The persisted `autotitles` map is empty; existing named tabs therefore fail the ownership guard and remain unchanged.
- `AutoTitle.check()` prunes remembered IDs immediately against `spaces()`; startup before tabs are populated is a possible cause,
  not yet reproduced. Preserve ownership across initialization and test delayed tab availability before changing this logic.
- `AgentInfo.title` is the terminal title; exposed agent/pane fields have no separate current-task summary.
- Recommend an explicit agent-supplied current-task title, with terminal title as fallback, preserving manual names.
  Source task text is needed for descriptive titles; formatting alone cannot supply it. No title behavior changed here.
