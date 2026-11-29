# Plan: Unified sidebar (spaces, worktrees, agents and servers)

**Status:** Accepted
**Date:** 2026-11-29
**Scope:** Typical. One tree in `mods/agents-servers` replaces the two sidebar blocks of `main-custom`, with its own icon set.

## Goal
Show one tree: space → worktrees → "Agents N" / "Servers N" branches (mockup variant A). Chips filter it and one icon set
draws it. Every existing action keeps working.

## Requirements
- R1: One list replaces the `spaces` and `agents` blocks (`layouts/main-custom.json:29-52`).
- R2: Space row: glyph badge, name, git tail. Folded, it shows needs-you, agent and server counts.
- R3: Worktree rows: dot-on-line icon for the main checkout, git-branch for linked ones, plus ahead/behind.
- R4: "Agents N" / "Servers N" branches under each worktree. Empty groups are hidden. An idle worktree is one row.
- R5: Unassigned ports and standalone Docker containers go at the bottom, folded.
- R6: Chips All / Needs you / Agents / Servers replace the Agents|Servers selector.
- R7: Rail: space badges with a blocked/working pip and a server count. The tooltip gives the name and counts.
- R8: Lucide-style stroke `.svg` icons in 20px tiles, in the mod folder. They cover server kinds (web, dev, API, db/cache,
  docker, other, unassigned), worktree and main checkout, and an agent status dot. Agent tiles keep `p.icon`.
- R9: Keep agent click/right-click, `setAgentOrder` in tree order, autotitle, log follow, `:port ↗`, compose logs, scan refresh,
  space drag-reorder and menu, machine grouping, git refresh, width-based rail detection.
- R10: README and RECIPE match the result.
**Non-goals:** variant B (tabs per worktree); changes to `scan.py` output; servers on remote machines.
**Assumptions:** Pins and sub-agent trees stay (D6). The rail drops per-agent icons and the Servers shortcut, as in the mockup (D8).

## Current state
- spaces-icons keeps git per space place, its first terminal's cwd (`mods/spaces-icons/main.js:25-28`), refreshed on demand (`:128-306`).
- `ordered()` nests linked-worktree spaces under their main checkout's space with `tree` marks, and writes `space.move` (`:319-356`).
- `grouped()` adds machine headers, fold, reconnect and login. It tracks `activeAt` for scroll-to-active (`:359-439`).
- Space rows select, drag-reorder and open the menu (`:464-516`). The rail cell is at `:518-533`. Narrow means width < 160 (`:21`).
- agents-servers draws agents, sub-agents and pins, and calls `setAgentOrder` (`mods/agents-servers/main.js:313-338`). Selector `:160-192`, popup `:216-258`.
- Servers group ports by `placeOf(terminal)` and containers by Compose project (`servers.js:96-102`, `:284-316`).
  Unassigned starts folded (`:49`).
- A mod can't use another mod's code (`~/.config/herdr-app/AGENTS.md:41`). Its own modules are fine (`:920`).
  Badge colors are shared through `shared("space.colors")` (`spaces-icons/main.js:69`).

## Decisions
- **D1:** The sidebar lives in `mods/agents-servers`. Spaces logic moves in as `spaces.js`. `spaces-icons` stays as is, unused by `main-custom`.
  *Why:* servers, scan.py, autotitle, the popup and agent rows are there, so the scan path (`servers.js:63`) and symlinks hold.
  *Rejected:* a new `mods/sidebar/` (moves every file and breaks the symlinks and scan path). Growing `spaces-icons` (moves the bigger half).
- **D2:** Each tree node is a Herdr space:
  - A top-level space from `ordered()` is a Space node.
  - If it is a repo, its worktree rows are itself (main or linked) plus the spaces `ordered()` nests under it.
  - A non-repo space has no worktree row. Its groups hang off the space row.
  - Placement: an agent by `a.space`, a port by `placeOf(terminal).id`, and Compose by `project_terminal`'s space, else the space whose place is `workdir`.
  *Why:* this reuses the git cache, ordering and `space.select` as they are.
  *Rejected:* placing by each terminal's cwd worktree (one more git place per cwd in the `AT_ONCE` queue, and no click target without a space). See Q1.
- **D3:** A new `tree.js` holds the pure data logic. main.js (already 522 lines) only draws.
- **D4:** The chip is view-instance state, default All. Each filter drops spaces and worktrees left empty.
  - Needs you: worktrees with a blocked agent or sub-agent, only those agent rows; no servers, no bottom groups.
  - Agents: no server groups, no bottom groups. Servers: no agent groups.
  - Chips show counts. Needs you shows a dot when it is above zero.
- **D5:** `setAgentOrder` gets pinned agents first, then tree order. Filters and folds don't change it, so next/prev skips no agent.
- **D6:** Keep the Pinned group above the tree (`main.js:477`), sub-agent rows (`:265-300`), hover pin, duration and the "Needs you" pill.
  The status glyph becomes a dot on the agent tile. Drop the Priority/Grouped sort (Q2). The `⋯` popup keeps only "Name tabs after agents".
- **D7:** Space, Unassigned and Docker folds persist in `localStorage` `sidebar.folded`; the last two start folded. Group folds are instance state.
  Space row: chevron folds, click selects, drag reorders (`spaces-icons:483-505`). Worktree rows select and open the menu, but don't drag.
- **D8:** Rail: one cell per top-level space, inside the machine headers. It shows the badge, a blocked > working pip and a server count,
  with the tooltip `name · N agents · M servers`. Only `»` sits below the cells.
- **D9:** Icons come from the mockup's symbols as flat `mods/agents-servers/*.svg` files (24 viewBox, `currentColor`, stroke 2).
  `serverKind(entry)` picks one from comm, argv or service name. Tiles are 20px, `bg(t.raised)`, radius 5.

## Design
### Interfaces
```js
// spaces.js: spaces-icons/main.js:23-74 and 85-462, moved without behavior change
export class SpaceGit { init(cx); ordered(); place(s, ps); sections(nodes, drawNode, t, collapsed) /* was grouped() */ }
export function badge(w, t, size = 22); export function gitTail(g, tree, name, t);
// servers.js
placed(): { bySpace: Map<spaceId, { ports, projects }>, unassigned: ports, docker: services }
serverKind(x): "web" | "dev" | "api" | "db" | "docker" | "process"
// tree.js: data only
buildTree(ordered, agents, placed) -> [{ w, g, worktrees: [{ w, g, main, agents, servers }] | null, agents, servers }]
filterTree(tree, filter); agentOrder(pinned, tree) -> address[]; summary(node) -> { blocked, agents, servers }
```
Read each host list once per render (`main.js:383`, `servers.js:75`). Move the git code verbatim.

## Implementation steps
1. Icons: add `bot zap braces box unlink git-commit git-branch logs external alert check loader` `.svg` files, and copy
   `code database folder globe server terminal.svg` from spaces-icons. Add `serverKind` to `servers.js`. *Done when:* C10.
2. Move the spaces logic into `mods/agents-servers/spaces.js` and start `SpaceGit` from `main.js` `init`. *Done when:* C2 holds and `herdr-app check` passes.
3. `servers.js`: add `placed()` and kind tiles in `portRow`/`serviceRow`. Keep the log, browser and refresh code. *Done when:* C4.
4. `tree.js` plus `main.js`: tree, chips, Pinned, folds, header (`Spaces` · `+` · `↻` · `⋯`), rail. Remove the selector and sort.
   *Done when:* C1, C3, C5-C9.
5. Layout and docs: one `agents` block replaces the `sidebar-lists` column in `main-custom.json`. `README.md:22-50` (spaces-icons
   symlink optional, one-block snippet), `RECIPE.md:11,40,41`, and `sidebar-cleanup.md` D1, D2, D4 marked superseded. *Done when:* C11.

## Test plan
- After each step, run `herdr-app check mods/agents-servers` and `python3 -m pytest mods/agents-servers/test_scan.py`.
- Manual in `main-custom`: two linked worktrees, a non-repo space, an orphan linked worktree, a remote machine; blocked/working/done,
  sub-agent, pin; each chip with next/prev agent; vite, `http.server`, Compose with/without `up`, a lone container, an orphan port;
  drag, menu, rail, autotitle. Regression: a `cd` into another repo re-places rows within one git refresh.

## Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| A layout showing `spaces-icons` too has two `space.move` writers | Low | Same target order; README says pick one |
| `activeAt` off by one with the new rows | Medium | C9 tests scroll-to-active with a filter and pins |

## Open questions
None. Settled 2026-11-29:
- **Q1:** Rows stay under their terminal's space (D2 as written).
- **Q2:** Drop the Priority sort (D6 as written).
- **Q3:** Keep `spaces-icons` in the repo unchanged, for other layouts.

## Conformance checklist
- [ ] C1: `main-custom.json` has one list block (`agents-servers`) and no `spaces-icons` block (R1, step 5)
- [ ] C2: `due`, `check`, `watch`, `ordered` and `reconnect` in `spaces.js` match `spaces-icons/main.js:128-356` (D1, step 2)
- [ ] C3: Worktree rows follow D2: main uses `git-commit.svg`, linked uses `git-branch.svg` with ↑/↓, non-repo has none (D2, step 4)
- [ ] C4: Placement follows D2 for ports and Compose. Orphans and standalone containers go to the bottom groups, folded (D2, D7, step 3)
- [ ] C5: Empty groups aren't drawn. A folded space shows the `summary` counts (R2, R4, step 4)
- [ ] C6: Chips follow D4. `main.js` has no selector and no sort menu left (D4, D6, step 4)
- [ ] C7: `setAgentOrder(agentOrder(pinned, tree))` doesn't depend on the filter or folds (D5, step 4)
- [ ] C8: Focus, peek, pin, sub-agents and the autotitle toggle work. Tiles keep `p.icon` and show a status dot (D6, step 4)
- [ ] C9: Drag-reorder, the menu, machine headers and scroll-to-active work. Under 160px the rail shows pip, count and tooltip (D7, D8, step 4)
- [ ] C10: Each server row and group shows a 20px tile with the `serverKind` icon from `mods/agents-servers/*.svg` (D9, step 1)
- [ ] C11: `herdr-app check mods/agents-servers` passes. README and RECIPE describe the one block and its symlinks (R10, step 5)

## Deviation log

## Noticed along the way
- Servers only scans this computer (`servers.js:63`), so a remote space's ports never show under it.
