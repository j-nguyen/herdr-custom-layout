# Plan: Tickets, Automations, Integrations settings and prompt templates

**Status:** Accepted
**Checked:** Passed 2026-11-30 (d1ac1efde02a)
**Date:** 2026-11-30
**Scope:** Large. Phases: (1) adapters + templates, (2) Integrations tab, (3) board + ticket panel (F1–F8), (4) Automations.
Design: `tickets-design.md`, `automations-design.md` (agent-plans folder).

## Goal
A Tickets board and panel following tickets through worktree, PR/MR and merge; prompt/command automations (manual or cron);
a personal Integrations tab for trackers, code hosts and prompts, all behind adapters.

## Requirements
- R1: Automations run a prompt (agent) or a CLI command, on a cron schedule or by hand (user msg 1).
- R2: A Tickets tab of what to do, working with PRs (user msg 1).
- R3: Generic trackers; PRs on GitHub or GitLab (user msg 1).
- R4: Settings for ticketing and git, beyond Linear/GitHub (user msg 2).
- R5: Ticket buttons behave as flows F1–F8 (user msg 3, design).
- R6: Every agent hand-off shows its prompt, editable per send; wording from templates in settings; the sent prompt is kept
  for "View sent prompt" (msg 4, design P1 step 3, P3).
- R7: Settings save themselves (user msg 5).
- R8: Personal only, under `<appHome>/data/` (one folder, D15); nothing in repos; no trust step; tokens never in files (constraints).
- R9: Untrusted tracker/host text stays quoted and capped in prompts, as `taskFor` does (constraints).
- R10: No regression of the Pull Requests panel (constraints).
- R11: Repo conventions, `*.test.mjs`, README (constraints).

**Non-goals:** other tracker/host adapters (Custom command covers them; Jira via `acli` is next, Q3);
token storage; event triggers; "Reply on GitHub when sent" (Q4: never post); GitLab sidebar badges; runs while Herdr is closed; non-local time zones.
**Assumptions:**
- A1: Mods can't import each other's files (`docs/plans/worktree-removal.md` D1; `~/.config/herdr-app/AGENTS.md:41`).
- A2: A block's copy lives while in the layout (`~/.config/herdr-app/AGENTS.md:946-948`), so a status-bar copy lives all session.
- A3: `hc wait --json <terminal>` output (or `terminals()`) shows when the terminal exited and its exit status. `--help` says
  `--timeout` defaults to 180 s and names no exit code: confirm in step 9.
- A4 (unverified): `glab mr view --output json`, `mr list`, `issue list`, `api`, `mr merge`, `auth status --hostname`;
  confirm with `glab <cmd> --help` in steps 1 and 4.
- A5: A board tab shows the active space's repo.
- A6: Local markdown tracker = a picked folder, one `<KEY>.md` with front matter per ticket.

## Current state
- `createReader` (`data.mjs:157-265`) stops non-GitHub remotes at `kind:"remote"` (`:172-173`).
- Prompts are hard-coded: `createTask` (`actions.mjs:42-51`), `taskFor` with caps 250/500/700/6000/30000 and `> ` quotes (`:32,59-77`).
- Hand-off: `splitSend`/`drawPicker` (`ui.js:52-86`) → `send` (`main.js:271-342`). Preview is a read-only dialog (`main.js:45-50,250-255`, `ui.js:88-96`).
- Merge/create are GitHub-only (`actions.mjs:81-102`, `main.js:407-439`). `panel-body` holds files + pull-request
  (`layouts/main-custom.json`); tabs-pr draws a button per enabled panel (`tabs-pr/main.js:95-120,163-186`).
- Herdr Settings sections are fixed (`~/.config/herdr-app/AGENTS.md:705-706`), `frame/` is app-owned (`:89`). Mods can be tabs:
  `tab.new {mod, props}` (`herdr.d.ts:64-65`); palette entries come from `mod.json` (`:929-934`).
- `writeTextFile` rejects stale snapshots (`herdr.d.ts:30-32`); reads cap at 1 MiB (`:27`); no keychain API. `data/` is "written by
  Herdr" (`~/.config/herdr-app/AGENTS.md:91`) and today holds per-mod folders Herdr creates (e.g. `data/tabs/store.json`, an empty `data/pull-request/`).
- Removal dialog: agents-servers overlay `{removeWorktree:{space}}`; cross-copy hand-off via a `shared()` key (worktree-removal D1, D2).

## Options considered
| Option | Summary | Pros | Cons |
|---|---|---|---|
| A. Grow `pull-request` | All new views in it, by `props.view` | Shared code once; existing pattern | Big mod |
| B. New `work` mod | PR panel untouched | One mod per idea | Hosts/templates duplicated (A1) |
| C. Replace `pull-request` | New mod takes over the PR panel | One place | Breaks Install links, layouts (R10) |
**Chosen:** A: every view needs the same hosts and templates, and mods can't share files.

## Decisions
- **D1:** `main.js` routes on `props().view` (none = PR panel, `ticket`, `board`, `settings`, `automations`, `scheduler`, `start`,
  `promptPreview`); one file per view. *Why:* A1; pattern at `main.js:45-50`. *Rejected:* B, C.
- **D2:** `ReviewHost` in `hosts.mjs`: `github` wraps today's `data.mjs`/`actions.mjs` functions unchanged; `gitlab` (`host-gitlab.mjs`,
  glab) returns the same data shape with `noun:"merge request"`, `ref:"!"`. `hostFor`: repo setting → connection matching the remote
  host → github.com → gitlab.com → `kind:"remote"`; `none` disables PR features. *Rejected:* `if (gitlab)` branches in `main.js`.
- **D3:** `TicketSource` in `sources.mjs` + `source-{github,gitlab,local,command}.mjs`. Command contract from the design: `list --scope
  mine|team` → JSON array, `get KEY`, `move KEY STATUS`, `create --title T --body B`, exit 0 = ok. Each declares `caps`; no `create` →
  "Open tracker ↗" instead of ＋ New. *Rejected:* Linear/Jira now (need token storage, D12).
- **D4:** `prompts.mjs` renders a mustache subset (`{{a.b}}`, `{{#x}}…{{/x}}`, `{{^x}}`, `{{quote x}}`). Tracker/host values are typed
  untrusted: bare use renders JSON-quoted on one line, `{{quote x}}` a `> ` block; both `cleanText` and today's caps; 30000 total.
  Built-ins (the design's five) equal today's text byte-for-byte. Edits: `<D>/prompts/<id>.md`, per repo `<id>@<repoHash>.md`,
  per-agent prefixes in `prompts/agents.json`.
  *Rejected:* a template library (no npm); untyped interpolation (R9).
- **D5:** The preview dialog is editable with Reset, Copy, Send, "Edit template ›"; edits apply to that send. It writes
  `shared("prompt.outbox") = {id, text}`; the opening copy sends it through `send`. *(changed)* Last 20 sent per PR/ticket go to
  `<D>/sent-prompts.json` for the design's "View sent prompt" (R6). *Rejected:* sending from the dialog copy (it lacks the `pending` queue, `main.js:286-290`).
- **D6:** Integrations is a tab (`view:"settings"`) from ⚙, "Edit template ›" and the palette. Sections: Connections, Repos, Status
  mapping, Branch & PR, Prompts. Each change autosaves (300 ms) with `writeTextFile(…, expected)`; a stale write re-reads, re-applies
  and retries once; then bumps `shared("integrations.rev")`. *Rejected:* Herdr's Settings (fixed sections); a `window` overlay
  (closes on layout switch, `herdr.d.ts:424`).
- **D7:** Per-repo settings and links key on `JSON.stringify([on, commonDir])` (as agents-servers). *Why:* space ids change.
- **D8:** Board tab (`view:"board"`, palette, tabs-pr button). Derived columns: To do, In progress (linked branch), In review
  (open PR/MR), Done (merged/done), Untracked. Links: branch matches the key pattern, else `<D>/ticket-links.json`.
  Polls every 2 min while visible, `backoff()` on rate limits (`data.mjs:67`); only the board writes back on PR open (Q2).
  *Rejected:* links in git config (writes the repo, R8).
- **D9:** Ticket panel = stack child `ticket` (`view:"ticket"`), selected through `shared("tickets.selected")[repoKey]`. It reads its PR
  with `host.read({cwd: worktree, on})` and reuses `splitSend`/`drawPicker` (F4).
- **D10:** *(changed)* Start (F2): `start.js` draws the dialog; a `main.js` method calls `start.mjs` (takes `exec`/`run`):
  `git worktree add -b <branch> <worktrees.directory>/<repo>/<branch> <base>` → `space.new {folder, tab,
  argv?, task?}` → tracker move/assign. A failing tracker step keeps worktree and agent, reported alone. *Rejected:* the shipped
  worktree dialog (`~/.config/herdr-app/AGENTS.md:955-958`): no base branch, no completion signal.
- **D11:** Merge (F5): `mergeAction`/`mergeArgs` + `--delete-branch` (GitHub) or `host.merge` (GitLab); Done via `source.move`;
  "Remove worktree" opens agents-servers' removal dialog.
- **D12:** No credential storage: sign-in via `gh`/`glab`/the user's script; Connections show `auth status` and an auth-login button.
- **D13:** Automations in `<D>/automations.json`; history (50 each) in `<D>/automation-runs.json`; logs (200 lines) in
  `<D>/automation-logs/`. The scheduler is a `view:"scheduler"` status-bar copy (A2) drawing the "⟳ 3 scheduled" chip, ticking every
  30 s; panel runs go through `shared("automations.queue")`.
  *Rejected:* the panel copy (starts only when shown); tabs-pr (duplicates code, A1).
- **D14:** A run is a tab named after the automation. Prompt: `sendArgs` to the worktree's agent, else `tab.new {space, folder,
  argv, task}`; `new-worktree:<base>` reuses D10. *(changed)* Command: `hc run --bg --no-parent --json --cwd <folder> -- sh -c
  <cmd>` (as `main.js:382-396`) + `terminal.keep {place:"tab"}` (`herdr.d.ts:76`); the runner loops `hc wait --json` past each
  timeout until the terminal exits, so long runs don't end at 180 s (A3). Overlap `skip` logs a skip, `queue` holds one;
  missed runs are offered once each, never auto-run (Q1).
- **D15:** *(new)* All files live in `<D>` = `appHome()/data/pull-request-integrations/`. *Why:* `data/` is Herdr's, one folder
  per mod; a new name avoids Herdr's `data/pull-request/`. *Rejected:* loose files in `data/`.

## Design
### Boundaries
- `*.mjs` take `exec`/`hc`/file functions as parameters and import nothing from `herdr`, `gpui-kit`, `gpui-base` (as `data.mjs`).
- View files (`settings.js`, `board.js`, `ticket.js`, `start.js`, `automations-ui.js`, `ui.js`) only draw and call `main.js` methods;
  no `exec`/`run`. Side effects are `main.js` methods or `*.mjs` helpers given `exec` (as `main.js:430-439`, `data.mjs:157`).
- Only `host*.mjs` run gh/glab for PRs; only `source-*.mjs` run tracker CLIs or the custom command; only `prompts.mjs` builds prompts.
### Interfaces
```js
ReviewHost = { kind, noun, ref, read({cwd,on}), list({cwd,on}) /* [{number,branch,state,url,title,summary}] */,
  logs(check,data), rerun(data,checks), merge(data,action), create(data) }
hostFor(remotes, repoSettings, connections) → ReviewHost | null
TicketSource = { kind, caps:{list,get,create,move,assign}, keyPattern, url(key), list({scope}), get(key), create(f), move(key,s), assign(key) }
render(template, vars, untrusted:Set<string>) → string;  loadTemplate(id, {repoHash, agent}) → Promise<string>
```
### Data model (`<D>` = `appHome()/data/pull-request-integrations/`, D15; written with `writeTextFile` + `expected`)
- `integrations.json`: `{version:1, connections:[{id,kind,role,name,host?,folder?,command?,keyPattern?,urlTemplate?}], repos:{[repoKey]:
  {tickets:[id], scope:{[id]:string}, host:id|"none"|null}}, statusMap:{[id]:{todo,progress,review,done,onStart,onPr,onMerge,writeBack,
  onlyOnStart}}, branch:{name:"{key}-{slug}", base, agent, footer:"Closes {key}"}}`. Missing file = today's behaviour.
- `ticket-links.json` `{[repoKey]:{[branch]:{conn,key,column}}}`; `automations.json` `[{id,name,kind,agent?,prompt?,command?,repo,where,
  trigger,overlap,closeOnSuccess,notify,paused?}]`; `automation-runs.json` `{[id]:[{n,at,trigger,status,ms,terminal,note,log}]}`.
- Security: argv only; keys match `keyPattern`, never start with `-`; branches are `[a-z0-9-]{1,60}` slugs passing
  `git check-ref-format`; local-md paths use `safePath` (`actions.mjs:24`).

## Implementation steps
1. Phase 1 hosts: `hosts.mjs`, `host-gitlab.mjs`, `main.js`, `ui.js` (noun/ref). *Done when:* existing tests pass unchanged;
   `hosts.test.mjs` covers `hostFor` and GitLab fixtures.
2. Phase 1 templates: `prompts.mjs`; `taskFor`/`createTask` use built-ins. *Done when:* `actions.test.mjs` passes unchanged;
   `prompts.test.mjs` covers quoting, caps and lookup order.
3. Phase 1 editable preview (D5): `main.js`, `ui.js`. *Done when:* runtime tests show edited text sent, Reset, and the sent log.
4. Phase 1 sources: `sources.mjs`, `source-*.mjs`. *Done when:* `sources.test.mjs` covers argv, caps, key checks.
5. Phase 2 settings (D6, D7, D12): `integrations.mjs`, `settings.js`, `mod.json` palette. *Done when:* `integrations.test.mjs` covers
   autosave, stale retry and repo detection.
6. Phase 3 board (D8, F3, F6–F8): `board.js`, tabs-pr Tickets button. *Done when:* columns and links are unit-tested; F3 write-back
   runs once per ticket.
7. Phase 3 ticket panel (D9, D11, F1, F4, F5): `ticket.js`, layout stack child. *Done when:* F4 sends with ticket vars; merge offers
   only what `mergeAction`/`host.merge` allow.
8. Phase 3 Start (D10, F2): `start.js`, `start.mjs`, `main.js`. *Done when:* `start.test.mjs` (stub `exec`) shows steps in order
   and a tracker failure keeping the worktree.
9. Phase 4 automations (D13, D14, A4–A6): `automations.mjs`, `automations-ui.js`, scheduler chip, layout status row, tabs-pr button.
   *Done when:* `automations.test.mjs` covers cron, next fire, missed, overlap, history caps, and a run outlasting `hc wait`'s timeout.
10. Docs: README features + Install (glab, layout blocks), RECIPE lines. *Done when:* `herdr-app check` passes.

## Test plan
- Unit: `node --test mods/pull-request/*.test.mjs mods/tabs-pr/main.test.mjs`: the steps' tests, plus cron `*`, lists, ranges,
  steps, dow 0/7.
- Regression: C5 (R10).
- Runtime mocks: outbox → send; scheduler queue. Manual: GitLab panel; Start → PR → merge.

## Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| glab differs from A4 | Medium | `--help` checks; real-output fixtures; fall back to "Open in GitLab ↗" |
| No scheduler in other layouts | Medium | README documents the block; panel warns after 2 min without a tick |

## Conformance checklist
- [ ] C1: New code lives in `mods/pull-request`; `main.js` routes on `props().view`; default view is today's panel (D1, step 1)
- [ ] C2: `*.mjs` import no `herdr`/`gpui-*`; view files never call `exec`; only `host*`/`source-*` run gh/glab/trackers (Boundaries)
- [ ] C3: `hostFor` order matches D2 and `none` hides PR actions (D2, step 1)
- [ ] C4: GitLab host returns the `createReader` shape with `noun`/`ref`, tested from fixtures (D2, step 1)
- [ ] C5: `actions`, `data`, `runtime` test assertions are unchanged and pass (R10, steps 1–3)
- [ ] C6: Built-ins match today's prompts byte-for-byte; untrusted vars always quoted, cleaned and capped (D4, step 2)
- [ ] C7: Template lookup is per-repo edit → edit → built-in, plus agent prefix; Reset deletes the edit (D4, step 2)
- [ ] C8: Edited preview text is what `send` delivers via `prompt.outbox`; last 20 sent kept in `<D>/sent-prompts.json` (D5, R6, step 3)
- [ ] C9: Each source declares `caps`, validates keys, and uses argv only (D3, step 4)
- [ ] C10: Settings is a mod tab; fields autosave with `expected`, one retry, `integrations.rev` bump (D6, step 5)
- [ ] C11: No secret in any file; all state is under `<D>` as in Data model; nothing written to a repo (R8, D7, D8, D12, D15)
- [ ] C12: Columns derive as D8; polling is 2 min while visible with `backoff` (D8, step 6)
- [ ] C13: No `create` cap → "Open tracker ↗" instead of ＋ New (D3, step 6)
- [ ] C14: Card click sets `tickets.selected` and shows the `ticket` stack; F4 uses `splitSend`/`drawPicker` (D9, step 7)
- [ ] C15: Merge goes through `mergeAction` or `host.merge`; Remove worktree opens agents-servers' dialog (D11, step 7)
- [ ] C16: Start logic is in `start.mjs` called from `main.js`; worktree → space → tracker in order; failure keeps the worktree (D10, step 8)
- [ ] C17: Only the `scheduler` copy runs schedules: 30 s tick, `automations.queue`, overlap and missed rules (D13, step 9)
- [ ] C18: Runs open as tabs; commands use `hc run` + `terminal.keep` + looped `hc wait` (no 180 s end); 50 runs, 200 log lines (D14, step 9)
- [ ] C19: README lists Tickets, Automations, Integrations with Install notes; `herdr-app check` passes (R11, step 10)

## Deviation log
- 2026-11-30 · C7 · Reset writes an empty template file instead of deleting it; Herdr has no file-delete API and an empty file reads as "no edit" · accepted
- 2026-11-30 · C5 · `runtime.test.mjs` preview assertion changed `readonly` true→false, required by D5's editable preview (sent-prompt viewer stays read-only) · accepted
- 2026-11-30 · F1 · double-click/Enter jump to the worktree replaced by a "Go" button in the ticket panel · accepted
- 2026-11-30 · C12/D8 · ticket links: an explicit `<D>/ticket-links.json` entry wins over a branch-name key match (a hand-made link beats a guess) · accepted
- 2026-11-30 · Data model · extra saved fields: connections `prefix?`, `canCreate?` (custom command create offered); automations `folder`, `on` (repo folder and machine); `automation-runs.json` top-level `_tick` (last scheduler tick, for missed runs) · accepted
- 2026-11-30 · C6/R9 · bot reviewers are ignored (user decision): `isBot` (GitHub `__typename: "Bot"`/`is_bot`, GitLab `bot`, `[bot]` login) makes `reviewFeedback` false, so bot comments are never selected, counted or put in a prompt; panels show them dimmed with a "bot" label · accepted
- 2026-11-30 · C15/F5 · auto-merge and merge-queue requests don't move the ticket or offer worktree removal ("Will move to Done when it merges"); the board's PR list includes merged PRs so the move to `onMerge` happens once when the merge lands · accepted
- 2026-11-30 · D14 · the scheduler waits on a command run for at most 24 h; after that the run is recorded as `timeout` and its terminal stays open · accepted
