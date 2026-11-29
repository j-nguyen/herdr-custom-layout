# Plan: Pull request panel for the current worktree

**Status:** Accepted
**Checked:** Passed 2026-11-29 (1901ce8525e3)
**Date** 2026-11-29
**Scope** Medium. A new `mods/pull-request/` block in the right panel, a badge in `mods/agents-servers/`, notices through `desktop-toast`, and a Linux desktop path in `desktop-toast`.
**Depends on** `docs/plans/files-viewer.md` steps 4–5 (open-at-line, the editor table, and the split button the send buttons copy). Build that plan first.
**Design** https://claude.ai/artifact/9YjnBaT9Ca9rjjcgWeQC41 (the Pull request row, and the send menu).

## Goal

Show how the current worktree's pull request is doing (CI checks, approvals and comments) without opening GitHub, and hand failures and review comments to the agent working in that worktree.

## Requirements

- R1. For the focused pane's branch, show the pull request's state, checks, review decision and open comments.
- R2. Show every worktree's pull request status at a glance in the sidebar.
- R3. Tell me when a check fails, a review arrives, or a new comment is posted, even when Herdr isn't focused.
- R4. Send a failing check's log, or a comment, to the worktree's agent in one click.
- R5. Use only `gh`, logged in the way it already is. No tokens are stored by the mod.

## Current state

- The right panel is a `stack` of `files-open` and `changes-open`. `layouts/main-custom.json:118`.
- `agents-servers` already knows each worktree's branch and folder (`SpaceGit`), and its agents' terminals. `mods/agents-servers/spaces.js`.
- `desktop-toast` sends every `notify()` to the desktop when Herdr isn't focused, and runs its action on click, but only on macOS: `away()` checks `platform === "macos"` and the click script uses `terminal-notifier` and `open -b`. On Linux every notice stays in the app. `mods/desktop-toast/main.js:63`.
- `notify()` has no grouping field; `desktop-toast` groups only by `action.args.terminal`.
- `hc send <terminal> <text>` pastes text into a terminal and presses Enter, so a mod can hand an agent a task. `hc --help`.

## Decisions

- **D1. A third tab in the panel stack.** Add a `pull-request` block to `panel-body`, after Files and Changes. It follows the focused pane's folder, as Files does.
- **D2. Data from `gh`.** Run every call with `cwd` set to the worktree:
  - `gh pr view --json number,title,url,state,isDraft,headRefName,baseRefName,additions,deletions,changedFiles,updatedAt,reviewDecision,mergeStateStatus,latestReviews,reviewRequests,statusCheckRollup` gives the summary, the checks and the reviews.
  - `gh api graphql -f query=... -F owner=... -F name=... -F number=...` with `repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 50) { nodes { isResolved path line first: comments(first: 1) { nodes { author { login } body url } } last: comments(last: 1) { totalCount nodes { author { login } createdAt } } } } } }` gives the inline comments and whether each is resolved. The panel shows and sends `first` (the reviewer's request); `last` and `totalCount` only detect new replies. `owner`/`name` come from `gh repo view --json owner,name` once per repo.
  - `gh pr view --json comments` gives the comments on the conversation itself.
  - `gh api user -q .login` once per machine gives your login, so your own comments are not counted as new or notified.

  No pull request means exit code 1 with `no pull requests found`: show the empty state. `gh auth status` failing means show "Run `gh auth login`". No github.com remote means an in-panel "Not a GitHub repo" state (a stack child can't be hidden per space).
- **D3. Polling.** Two owners, because the right panel (`panel`, `"hidden": true` by default) may not be mounted: **`agents-servers`** (always in the sidebar) runs the background poll for every worktree with a GitHub remote, publishes `pr.status` and posts the notices (D6, D7); **`pull-request`** fetches the full data for the focused worktree only while it is shown. Check every 60 s while the window is visible and the tab is shown, and every 15 s while a check is running. Check every 5 min for worktrees in the background, with only the `gh pr view` fields the badge needs (`number,state,reviewDecision,statusCheckRollup`), spread so at most one background refresh starts per 30 s. A refresh counts as one unit, whatever calls it makes. Fetch a failing check's log only when that check newly fails, and keep it. ↻ checks now. Back off when `gh` fails with stderr matching `rate limit` (`API rate limit exceeded`, `secondary rate limit`): keep the last data dimmed and wait at least 5 min, doubling up to 60. A 401, or `gh auth status` failing, is the logged-out state, not a back-off.
- **D4. Panel layout.** As drawn on the canvas (see **Design**):
  - A header with `#n`, the state, ↻ and **GitHub ↗**.
  - The title, then `head → base · +a −d · n files · updated`.
  - Three tiles: Checks (failing, passed, running), Review (the decision and approvals) and Comments (open, total, new since you last looked).
  - A line that says why it can't merge, built from `mergeStateStatus`.
  - Checks: failing ones first, each with the first failing lines, **Log** and **Send to <agent>**. **Re-run failed** sits in the section header.
  - Reviews: the latest per reviewer.
  - Comments: open threads only by default, each showing `path:line`, with **Open file**, **Send to <agent>** and **Reply**.
  - At the bottom, **Ask <agent> to fix n checks + m comments**.
- **D5. Actions.**
  - **Log** runs `gh run view <run-id> --log-failed` in a peek terminal (`hc run --bg`, then `terminal.peek`), as server logs do.
  - **Re-run failed** runs `gh run rerun <run-id> --failed`.
  - **Open file** uses `open-with` at `path:line` (see `files-viewer.md`).
  - **Reply** opens the thread's URL.
  - **Send to <agent>** runs `hc send <terminal>` with a short task: the check name and the last 40 failing log lines, or the comment, its `path:line` and its link. Every send button is a split button, like **Open in <editor>**:
  - The main part sends to the default agent, shown with its logo tile and name (**Send to Claude Code**, **Send to Codex**, …). The default is the first agent already running in that worktree. With none running, it's the harness last picked in this space, else the first installed one in `knownAgents()` (most picked first).
  - ▾ opens a menu with two groups. **Working in <branch>** lists the agents running there, with their tab title and state; a busy one says `queued until idle`. **Start a new one in this worktree** lists every harness from `knownAgents()`; one that isn't installed is dimmed with `not installed`. Picking one opens `tab.new {space, argv: run, task, focus: false}` in that worktree's space, with the task as its first message. Last comes **Copy as a prompt**, for an agent Herdr doesn't know.
  - Remember the pick per space in `localStorage` (`pr.agent`). The bottom button uses the same default.
- **D6. Sidebar badge.** `agents-servers` draws a pill on each worktree row, and on the space row for a single checkout: `#n` with a dot. It uses the same style as the Needs you pill (`h(18) px(6) rounded(5)`, 10.5px semibold, background color + `26`), after the ↑/↓ counts. Red means a check is failing, yellow means changes were requested or a check is running, green means approved with every check passing, and grey means waiting for review. `agents-servers` alone writes `shared("pr.status")`, keyed by worktree folder, each entry with `updatedAt`, from its background poll (D3). `pull-request` reads it for its first paint and publishes its own fresher data for the focused worktree under a separate key, `shared("pr.focused")` (`{folder, updatedAt, ...}`). The badge uses whichever of the two is newer for that folder, so neither writer overwrites the other. Clicking the pill selects that space and shows the Pull request tab (`layout.select {stack: "panel-body", child: "pull-request"}`). A fifth sidebar tab, **PRs**, filters the tree to worktrees with a pull request.
- **D7. Notices.** `agents-servers` compares each background poll with the last one and calls `notify()` on: a check failing (warning), changes requested, approval, a new comment or reply from someone other than you, and the pull request being merged. Send none on the first poll after start. Collect one poll's changes per `#n` into a single notice (e.g. `#14 · 1 check failed, 2 new comments`). Its action is `{name: "agents-servers.pr-" + encodeURIComponent(spaceId), args: {terminal}}`: the worktree's space id travels in the command name, because `nextCommand()` delivers only the string after the mod name, never args (`gpui-kit.d.ts:22458`, `:22869`). `terminal` is an agent or shell terminal in that worktree that has a pane, when there is one, so `goSteps` also selects its tab. `agents-servers`' existing `nextCommand()` loop (`main.js:122`) handles any `c.startsWith("pr-")` by running `space.select {id: decodeURIComponent(rest)}`, then `layout.show {id: "panel"}` and `layout.select {stack: "panel-body", child: "pull-request"}`. Step 5 first checks that a dotted mod command with a suffix reaches `nextCommand()` whole (e.g. `run("agents-servers.pr-test")` logs `pr-test`, and `run("agents-servers.pr-a.b%2Fc")` logs `pr-a.b%2Fc`, as a remote id like `my.box/abc` encodes to), and whether it needs a `mod.json` entry. If suffixes aren't delivered, the action becomes `{name: "space.select", args: {id: spaceId}}` (no panel) and that is logged as a deviation. Sending to an agent happens in the panel, not from the notice.
- **D9. Desktop notices on Linux.** In `desktop-toast`: `away()` stays synchronous and checks only the platform (`macos` or `linux`) and focus. `findBins()` gets a Linux branch that looks for `notify-send` and `herdr-app` (`command -v`). `sendDesktop()` on Linux starts one detached shell and returns at once: an `exec("sh", ["-c", "setsid sh -c " + shq(inner) + " >/dev/null 2>&1 &"])`, where `inner` is built only from `shq()`'d words joined by spaces, with no double quotes anywhere: `notify-send --app-name=Herdr --urgency=<low|normal|critical from level> --action=default=Open --wait <shq(title)> <shq(body)> | grep -qx default || exit 0; <shq(herdr-app)> do <shq(step)> <shq(json)>; <shq(herdr-app)> do ...`: the same steps as `goSteps(action)`, each a `herdr-app do` joined by `; `, after the `|| exit 0` guard so a dismissed or timed-out notice runs none of them. Don't reuse `clickScript`: it ends with `/usr/bin/open -b`, which is macOS only. Each layer is quoted exactly once, so titles, check names and logins from GitHub can't run as shell code. The exec exits 0 as soon as the background job starts, so the toast closes as on macOS and nothing waits in the overlay. Fall back to the in-app toast only when `findBins()` finds no `notify-send` or `herdr-app`, or that launcher exits non-zero. Herdr has no command to raise its window; the steps select the space and tab.
- **D8. No PR.** Show the branch, commits ahead of base, whether it's pushed, and two buttons: **Push and open a pull request** (`git push -u`, then `gh pr create --fill --web`) and **Ask <agent> to open it** (`hc send`). On the default branch, list your open pull requests in the repo (`gh pr list --author @me`) instead.

## Implementation steps

1. `mods/pull-request/`: a new mod (`mod.json`, `main.js`). Fetching and parsing per D2, polling and back-off per D3, the empty and error states per D8. Done when C1 and C2 pass.
2. Draw the panel per D4. Add the block to `layouts/main-custom.json`. Done when C3 passes.
3. The actions per D5, including finding the agent and `hc send`. Done when C4 passes.
4. `agents-servers`: the background poll (light fields, per D3), `setShared("pr.status")`, the pill, its click, and the PRs tab (`tree.js`, `ui.js`, `main.js`; the `gh` parsing it needs is copied from `pull-request`, since mods can't share code, with a comment in each pointing at the other). Done when C5 passes.
5. `agents-servers`: notices per D7 and the `pr` command in its `nextCommand()` loop. Done when C6 passes.
6. `desktop-toast`: the Linux path per D9. Update `README.md` and `RECIPE.md`. Done when C7 and C8 pass.

## Risks

- **Rate limits.** Background worktrees can add up. D3 spreads them (one start per 30 s) and keeps them to one light call; skip worktrees whose branch has no upstream.
- **Notification click on Linux.** `notify-send --action` needs libnotify 0.7.9+ and a server that supports actions (GNOME and KDE do). Without actions the notice still shows; clicking it does nothing.
- **`statusCheckRollup` comes in two shapes.** It mixes check runs (`name`, `status`, `conclusion`, `detailsUrl`, `workflowName`) and commit statuses (`context`, `state`, `targetUrl`). Normalize both.
- **The run id.** Take it from the check run's `detailsUrl` (`/actions/runs/<id>/job/<id>`). Commit statuses from other CI have none: their **Log** opens the URL instead.
- **`hc send` presses Enter.** A busy agent gets the text queued as its next message. Only send when the agent is `idle` or `done`. Otherwise the button reads **Queue for <agent>**, and the text is sent once the agent goes idle.
- **Remote spaces.** `gh` runs on that machine through `exec({on})`, so it must be installed and logged in there. If it isn't, say so.

## Test plan

- Run `herdr-app check` on `pull-request` and `agents-servers`, then switch to `main-custom`.
- Use a branch with an open pull request and a failing check, one with changes requested, one with no pull request, the default branch, a repo with no GitHub remote, and a shell with `gh` logged out.
- Send a failing check to an idle Claude and to a busy one. Re-run it, and check the notice when it passes.

## Conformance checklist

- [ ] C1. The panel shows the focused worktree's pull request, and updates within 60 s (15 s while a check runs). (D2, D3, step 1)
- [ ] C2. No pull request, the default branch, logged out and no GitHub remote each show their own in-panel state. (D2, D8, step 1)
- [ ] C3. The tiles, the can't-merge line, checks with failing lines first, reviews and open comments match GitHub. (D4, step 2)
- [ ] C4. Log, Re-run failed, Open file and Reply work. Send to <agent> reaches the right terminal, and is queued while the agent is busy. (D5, step 3)
- [ ] C5. Every worktree with a pull request shows a pill in the right color. Clicking it opens the panel, and the PRs tab filters the tree. (D6, step 4)
- [ ] C6. Clicking a notice selects the right space (even with no pane in that worktree) and opens the Pull request tab. A failing check, a review, a new comment (including a reply in an existing thread, and not your own) and a merge post one notice per poll per pull request, and none post on start. (D7, step 5)
- [ ] C7. On Linux, with Herdr unfocused, a notice appears on the desktop, and clicking it opens the right space and tab. Dismissing it, or letting it time out, changes nothing. (D9, step 6)
- [ ] C8. The check passes and both docs match. (steps 1–6)

## Deviation log

- Visual reference supplied by the user: `/tmp/codex-clipboard-AYWkh1.png`, showing the populated panel,
  no-PR state, sidebar badges/notices and grouped send menu.
- D3/D7: background refreshes also read comments, latest reviews and compact thread reply metadata.
  Badge-only fields cannot detect the required comment/review notices. Keep the five-minute worktree interval
  and one refresh start per 30 seconds; document the extra API calls. Use D7's event list (no check-pass notice).
- User update: replace Changes with Pull Requests rather than adding a third panel tab. Keep Files.
  Clone the shipped tabs mod to replace its hardcoded Changes control, preserving all other tab behavior.
- Implemented all six steps plus `tabs-pr`. Node tests (seven files), four Python tests, Linux launcher tests
  and all four changed/new mod checks passed. Native checks covered the real no-PR state, populated fixture,
  agent picker, replacement header and intact `pr-a.b%2Fc` command delivery. Herdr restarted with no errors.
- Live GitHub mutations, actual agent message delivery and desktop-server click/dismiss behavior were not exercised;
  mocks cover those actions. Thread notices use reply counts and the latest author, so mixed-author replies between
  polls cannot all be attributed individually. Temporary preview mod was removed after validation.
