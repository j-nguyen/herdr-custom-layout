# Plan: Background worktree removal with status

**Status:** Accepted
**Checked:** Passed 2026-11-30 (a891093eaa81)
**Date:** 2026-11-30
**Scope:** Typical. Confirm dialog and background jobs in `agents-servers`, a `menu` clone routing to them, status on tree rows.

## Goal
One confirm, the dialog closes at once, and the sidebar removes the worktree in the background, several in parallel, with
the phase (or an error with Retry) on its row.

## Requirements
- R1: Show removal status on the sidebar worktree row ("No status of what's going on").
- R2: Don't block in the modal; removals run in parallel ("Stuck in the modal, without any parallelization").
- R3: Trash then delete: rename to a hidden sibling, prune git's entry, delete in the background; the next start cleans leftovers.
- R4: Keep dirty, unpushed-submodule, locked, "changed since" re-confirm and main-checkout checks.
- R5: Remote machines (`exec` `on`) work; Windows only as far as the shipped mod goes.
- R6: Jobs persist in `shared()` and resume when the sidebar copy closes mid-job; job logic tested with `node --test`.
- R7: No git commit steps; changes stay uncommitted.
**Non-goals:** New/Open worktree; the shipped `menu`/`worktree` in other layouts; a toast or status chip.
**Assumptions:**
- A `shared()` read and `setShared()` in one synchronous block isn't interleaved with another copy's. Check in step 3.
- `render(cx)`'s `cx` can `spawn` (D2). If not, render schedules the start with `cx.timer.after(0, …)`. Check in step 3.

## Current state
- Shipped `remove()` re-reads risk, checks the lock, closes the space, waits ≤10 s for terminals, runs `git worktree remove [--force]`
  (600 s) inside the dialog's spawn; `work()` closes only when done (`~/.config/herdr-app/mods/worktree/main.js:191-202,231-265`).
  Closing a copy cancels its unfinished tasks, but an `exec` already started keeps running (`AGENTS.md:1079-1085`).
- `render` runs again on shared-state changes; don't poll them (`AGENTS.md:1061-1064`).
- Reusable reads: `repoOf` (`:115-123`), `submodules`/`modules` (`:80-111`), dirty (`:161`), warnings (`:375-376`), spinner (`:398`).
- Shipped `menu` opens that dialog (`mods/menu/main.js:68,116`); changing it needs a clone (`AGENTS.md:12-13,216-217`).
  Our sidebar opens the menu at `spaces.js:322-324`; worktree rows right-click into it (`main.js:602`).
- Rows come from spaces: `SpaceGit.ordered()` (`spaces.js:332-376`) → `buildTree` (`tree.js:12-39`) → `worktreeRow` (`main.js:594`)
  or `spaceRow` for a single checkout (`main.js:621`). A closed space's row vanishes. Repo key: `JSON.stringify([on, commonDir])` (`spaces.js:265-289`).
- The sidebar starts long-lived work under `!checking()` (`main.js:115-141`) and hosts its own overlays by props (`main.js:96-99,440-441`).
  `pr.mjs` injects `exec` and is tested by `pr.test.mjs`. Symlinked mods need a Herdr restart (`README.md:55`).

## Decisions
- **D1:** Dialog and runner live in `agents-servers`. Clone `mods/menu-worktree` (shipped `menu`) opens `openOverlay({mod: "agents-servers",
  kind: "dialog", width: 440, height: 260, props: {removeWorktree: {space}}})` for Remove worktree; `SpaceGit.menu` opens the clone.
  *Rejected:* also cloning `worktree` (mods can't share code, so checks duplicate across mods); a `window` overlay (layout switch kills it).
- **D2:** One shared key `worktrees.removing` = `{[id]: job}` is both hand-off and persistence. Dialog Enter adds a `queued` job and
  closes in the same handler. *(changed)* Sidebar `render` calls `Removals.ensure(cx)`: it spawns runnable jobs not in its `running`
  set. *Rejected:* a polling timer (`AGENTS.md:1064`); `run("agents-servers.<cmd>")` (no persistence).
- **D3:** Dialog is confirm-only: at open it reads risk, `linked` and lock like shipped; blocks main checkout, locked, already queued; Enter
  stores `consent: {dirty, unpushed}`. The re-check moves into the job: new risk → `confirm` before the space closes; row offers
  **Remove anyway** (consent := union, `queued`) and **Cancel**. *Rejected:* re-checking at Enter (the wait the user complains about).
- **D4:** Phases `queued` → `checking` → `closing` (`space.close {confirmed}`, ≤10 s terminal wait) → `trashing` → `pruning` → `deleting`
  → job deleted. Each phase is saved before its work. On start, `queued`…`trashing` restart at `checking`. *(changed)* `checking` jumps
  to `pruning` whenever `top` is gone, trash or not, running no git in it;
  `pruning`/`deleting` resume as saved; `confirm`/`error` wait. *Rejected:* a cross-copy lease (re-runs are harmless).
- **D5:** Trash = `<dirname(top)>/.<basename(top)>.herdr-trash-<id>`, set in `newJob`, so it is persisted long before the `mv`.
  *(changed)* No shell: `trashing` runs `exec("mv", ["--", top, trash], {on})`; `pruning` runs `git worktree prune` in `main`, then the
  list must not show `top`; `deleting` runs `exec("rm", ["-rf", "--", trash], {on, timeout: 600000})`, repeated while it times out.
  `exec` rejects when it can't start the program (`herdr.d.ts:13-14`): then `trashing` runs shipped `git worktree remove [--force]`
  (force: dirty or submodules) and `deleting` counts as done (no `mv` ran). Verified in /tmp (git 2.56.1): `mv`+`prune` drops the entry and its
  `modules/` and frees the branch; `worktree move`/`remove` refuse submodule worktrees unless forced.
- **D6:** One `cx.spawn` per job, no limit. A per-repo promise chain serializes lock read and `prune`; close, `mv`, `rm` run in parallel.
- **D7:** `buildTree(ordered, agents, placed, jobs)` attaches a job to its live worktree (`wt.removal`) or single node (`node.removal`);
  once the space is gone, as a ghost on the repo's node (`node.removing`), else `tree.removing` above the tree. Shown under every chip.
  Running: dimmed, spinner, label (`checking`, "closing terminals", "removing" for `trashing`/`pruning`, "cleaning up"). `error`: first
  line in `blocked`, tooltip with stderr and trash path, **Retry** (failed phase per D4) and **×**.
- **D8:** `notify({level: "error"})` once per `error`/`confirm` only when its row wasn't drawn last render (collapsed, folded).
  *Why:* an unseen failure leaves hidden trash behind.
- **D9:** Pure logic in `removal.mjs` with injected ops (the `pr.mjs` pattern); Herdr calls in `removal.js`/`main.js`.

## Design
### Interfaces
```js
// mods/agents-servers/removal.mjs: no herdr/gpui imports
export const REMOVING_KEY = "worktrees.removing";
newJob({ on, top, main, repo, branch, space, name, consent }, id) // → { ...those, id, trash, phase: "queued", error, failed }
readRisk(git, top) /* {dirty, mods, unpushed} */; repoOf(git, folder); lockOf(listOut, top); changedSince(consent, risk); resumePhase(phase)
runRemoval(job, ops, save) // ops: { git, exec, exists, spaceOpen, closeSpace, live, sleep, serial }; exec = herdr exec shape
// mods/agents-servers/removal.js: Removals { ensure(cx), retry, confirm, cancel }, RemoveDialog, removalTail(t, job, removals)
```

## Implementation steps
1. `mods/agents-servers/removal.mjs` + `removal.test.mjs` (D3–D6, D9). *Done when:* `node --test mods/agents-servers/removal.test.mjs` passes.
2. `tree.js`: `buildTree` 4th arg; `filterTree` keeps removal rows and copies `tree.removing` as it copies `.stray` (`tree.js:44-72`);
   tests in `removal.test.mjs` (D7). *Done when:* that and `pr.test.mjs` pass.
3. `removal.js` `Removals`/`removalTail`; `main.js` `render` calls `ensure(cx)` when `!checking()`, passes jobs to `buildTree`, draws
   dimmed, ghost and orphan rows, tracks drawn ids (D2, D4, D6–D8). *Done when:* `herdr-app check` passes; a hand-made job removes a scratch worktree.
4. `RemoveDialog` in `removal.js`; `main.js` branches on `props()?.removeWorktree` (D1–D3). *Done when:* Enter closes it at once and the row shows the job.
5. *(changed)* *Manual: the user runs* `herdr-app do mod.clone '{"name":"menu","as":"menu-worktree"}'` (it writes only to
   `~/.config/herdr-app/mods/`, `AGENTS.md:205-217`), moves the folder to `mods/menu-worktree/`, symlinks it back and restarts Herdr.
   Fallback: the implementer copies shipped `menu/main.js` and writes `cloned_from: {name: "menu", version}` from `herdr-app --version`.
   Then change `choose()`; `spaces.js` opens it (D1). *Done when:* `herdr-app check` passes on `menu-worktree`.
6. `README.md` (symlink line, feature) and `RECIPE.md` (clone, rows, Done-when). *Done when:* both describe D1–D8.

## Test plan
- Unit, fake ops: phase order and job deleted; `mv`/`rm` argv exactly `["--", top, trash]`/`["-rf", "--", trash]`; `top` gone with or
  without trash → `pruning`, no git in `top`; new dirty → `confirm` before `closeSpace`; live terminals after 10 s → `error`; locked or main
  → `error`; `mv` rejects → `worktree remove --force`, `deleting` done; `rm` fails → Retry resumes `deleting`; no same-repo `prune` overlap.
- Unit, tree: `wt.removal`, `node.removing`, `tree.removing`; `filterTree("agents")` keeps them, including `tree.removing`.
- Unit, runner: `ensure` called twice spawns each job once.
- Manual: two removals at once; layout switch mid-`deleting`; dirty after confirm; a remote worktree; collapsed failure toasts once.

## Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| `prune` drops other unlocked entries whose folders are missing | Low | As `git gc` does; locked stay; Q1 |
| Read-only files fail `rm -rf` | Low | `error` row, trash path, Retry |
| A layout without `agents-servers` pauses jobs | Medium | Resume when a sidebar copy starts (D4) |

## Open questions
None.
- **Q1 (resolved 2026-11-30):** `git worktree prune` also cleans other stale, unlocked entries in the repo. The user chose to keep
  `prune` (the recommendation) over deleting only `<common>/worktrees/<id>`.

## Conformance checklist
- [ ] C1: `menu-worktree` opens `agents-servers` `{removeWorktree: {space}}`; `spaces.js` opens `menu-worktree` (D1, step 5)
- [ ] C2: Dialog Enter adds one `queued` job and calls `closeOverlay` in the same handler, no `await` (D2, step 4)
- [ ] C3: Dialog blocks main, locked, already-queued; shows dirty and unpushed warnings (D3, step 4)
- [ ] C4: New risk sets `confirm` before `closeSpace`; row has Remove anyway / Cancel (D3, steps 1, 3)
- [ ] C5: Phase saved before work; `resumePhase` maps `queued`…`trashing` to `checking`; `top` gone → `pruning`; tested (D4, step 1)
- [ ] C6: `trash` set in `newJob`; `mv`/`rm` run via `exec` with no shell and the job's `on`; a rejected `mv` → `git worktree remove` (D5, step 1)
- [ ] C7: Lock read and `prune` go through `ops.serial(repo, …)`; one `cx.spawn` per job (D6, steps 1, 3)
- [ ] C8: `buildTree` sets `wt.removal`/`node.removal`/`node.removing`/`tree.removing`; `filterTree` keeps them and `tree.removing` (D7, step 2)
- [ ] C9: Rows show spinner and D7 labels; error rows have Retry, × and a stderr + trash tooltip (D7, step 3)
- [ ] C10: `notify` only for undrawn `error`/`confirm` jobs, once per job and phase (D8, step 3)
- [ ] C11: `removal.mjs` imports no `herdr`/`gpui`; `removal.test.mjs` and `pr.test.mjs` pass (D9, steps 1–2)
- [ ] C12: Jobs start from `render` via `ensure` only when `!checking()`, no timer polls shared state; no step commits (D2, R7, step 3)

## Deviation log
- D5/D4 (plan-critic note a): before the `git worktree remove` fallback runs, the job saves `removedByGit: true`. `deleting` skips `rm` when it
  is set, and an `rm` that can't start counts as done when the trash path doesn't exist (else it is an error). A successful `mv` clears the
  flag. Unit tests cover the copy closing after the fallback, resuming at `pruning`/`deleting` (and at `checking` with `top` gone).
- Assumption in R-section (plan-critic note b): `cx.spawn` is a member of `Context` (`gpui-kit.d.ts:387`, `render(cx: Context)` at `:575`), so
  `render` starts jobs with `Removals.ensure(cx)`; the `cx.timer.after(0, …)` fallback is dropped.

## Noticed along the way
- `spaces-icons` (`main.js:312`) still opens the shipped, blocking dialog.
- **2026-11-30, user request (changes D1, D3, C2, C3, step 4):** "Can we make it so that it's no longer a modal, but it deletes and then there's some progress on that worktree, and if there is an error it'll tell us". The confirm dialog (`RemoveDialog`) is gone. `menu-worktree`'s Remove worktree queues a job with only `{space, name, on, folder}` and empty consent. `checking` resolves `top`, `trash`, `main`, `repo` and `branch` from `folder` (`newJob` without `top`, `trashFor`). A dirty worktree or unpushed submodule commits stop at `confirm` before the space closes, and the row names the risk (`riskText`) with Remove anyway / Cancel. A duplicate for the same space is ignored in the menu. 4 new tests in `removal.test.mjs`.
- **2026-11-30, reverted by the user:** "actually maybe keep the modal because the buttons are hard on the sidebar". The confirm dialog is back as planned (D1, D3). Kept from the no-dialog try: `runRemoval` can resolve a job that has only `folder` (no `top`), and a late `confirm` names the risk on the row (`riskText`). Their tests stay.
- **2026-11-30, user request (changes D7, C9):** the row's Retry / × and Remove anyway / Cancel buttons were hard to hit. A stopped job now shows only `alert` and a short warning on its row; clicking it opens `RemovalPopup` at the pointer (a popup, not a modal, so the sidebar stays usable) with the full error, the leftover folder and big Retry / Dismiss (or Remove anyway / Cancel) buttons. The user: "I want to be able to view other sidebar viewings".
