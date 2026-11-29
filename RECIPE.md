# Herdr Custom Layout

This custom Herdr layout lets you switch between agents and servers in the sidebar. It shows plan usage in the status bar. Click a server to see its logs.

![Herdr Custom Layout](preview.png)

## What you see

Left to right, top to bottom, as Herdr's `main`, except:

- **One sidebar tree** (`agents-servers`, the only sidebar block): space, then its worktrees, then **Agents N** and **Servers N** branches under each worktree. Empty branches are hidden, and a worktree with nothing running is one row. A space that isn't a git repo has no worktree rows; its branches hang off the space row. Each agent or server sits under the worktree whose space its terminal is in. Compose goes under the space of its `docker compose up` terminal, else the space whose folder is the project's working folder.
- **Space row**: a 22px colored glyph badge chosen from the space name, the name, and the git tail (repo, branch, ↑/↓). The chevron folds it; folded, the row shows the counts instead: `●n` needs you, then agents and servers. Click selects the space, drag reorders it, right-click opens its menu. Worktree spaces are listed under their main checkout, and machines get a header once more than this computer is known.
- **Worktree row**: a 20px tile with `git-commit` (main checkout) or `git-branch` (linked worktree), the branch, and ↑/↓. Click selects, right-click opens the menu; it doesn't drag.
- **Chips** All, Needs you, Agents and Servers filter the tree and show counts; Needs you has a `blocked` dot while above zero. Needs you keeps only the worktrees with a blocked agent or sub-agent and those agent rows. Agents hides servers and the bottom groups, Servers hides agents. Filters drop spaces and worktrees left empty. They don't change the agent order.
- **Pinned** agents stay in a group above the tree. The header holds `Spaces`, `+` (new space), ↻ (scan servers and git again) and `⋯` (the **Name tabs after agents** popup). The Priority/Grouped sort is gone.
- **Agent rows** keep Herdr's logo in a 20px tile with a dot for the state in its corner, the tab name, the duration, and the state on the right. Sub-agents hang under their parent, with the fold chevron and hover pin as before.
- **A port row** is one line: a 20px tile for what the process is (`globe` web, `zap` dev server, `braces` API, `database` db or cache, `terminal` other), the port and the process. The tooltip carries the command, folder, log source, `local` or `network` and whether logs are available.
- **A Compose project** is a row with a `box` tile, its name and service count, and a tooltip with its folder. Click folds it; hover shows its **logs** button. **A container row** has a tile (`database` or `box`), the service name, its published TCP ports, a health dot, and state and health in `dim`. The tooltip shows the container name and status.
- **Unassigned** (ports with no space) and **Docker** (standalone containers, and Compose projects with no space) sit at the bottom under a divider. Both start folded, and their fold, like each space's, is kept in `localStorage` `sidebar.folded`. The icons are Lucide-style strokes in `mods/agents-servers/*.svg`.
- Hovering a row shows `:port ↗` on its right (11px `muted`, `raised` on hover).
- The empty state of each chip explains what shows there. A failed scan or a stopped Docker daemon shows its error above the tree.
- **Right-click menu** on a Files row (file or folder) and a Changes row, at the pointer, 240px wide, styled as Herdr's own right-click menu (`popover` background, 31px rows, 14px icons from `mods/workspace-chrome/` in `muted`): `Open in Zed`, `Open in VS Code` (`square-pen`); a divider; for a file `Open with default app` (`file-text`) and `Reveal in Finder` (`folder`), for a folder `Open in Finder` (on Linux: `Open containing folder`, `Open folder`). An editor that isn't installed is `dim` with `not installed` on the right. The picked row shows `opening…` until the command returns.
- **Collapsed sidebar** (narrower than 160px, however it got there): one cell per top-level space, under the machine headers. Each shows the space's badge, a pip (`blocked` over `working`) when an agent needs you or works, and a server count. The tooltip reads `name · N agents · M servers`; click selects the space. Only the expand `»` sits below the cells.
- **Tabs named after their agents**: an unnamed tab with an agent shows that agent's terminal title (its leading status glyph removed, at most 40 characters, `…` after), e.g. `Herdr-app AGENTS.md`.
- The `⋯` button in the header opens a 220×56 popup with **Name tabs after agents**; it shows a check when it is on.
- **Usage in the status bar**, right-aligned before the palette hint: one chip (`raised`, 4px corners, 20px tall, 8px horizontal padding, `hover` on hover) with a dim “Left” label, then per agent its 13px icon, its name, and the percentage left on its tightest limit (`ansi2`, `ansi3` under 50% left, `ansi1` under 20%; `!` in `blocked` on an error). The tooltip lists each agent's tightest limit. Below 1000px the names go and the icons stay.
- **Usage panel**: clicking the chip opens `status-usage` itself as a 340px popup (`props: {usagePanel: true}`) just above the chip, right edges aligned, sized to its rows. Header: “Plan usage”, `checked Nm ago`, ↻. Per agent: 15px icon, name, plan badge, then each limit as a 40px row: name, `N% left` in its color, `resets 2h 5m` in `dim`, and a 4px bar on `surface`. Esc, a click outside, or a second click on the chip closes it: the panel's `on_mouse_down_out` sets `shared("statusUsage.panelClosedAt")`, and the chip ignores a press within 500 ms of it. A rate-limited agent shows its last numbers in `dim` on the chip and `Rate limited · retrying in 12m · from 3m ago` in `ansi3` in the panel.

## How it behaves

- Clicking a port row follows its stdout and stderr files with `tail -F` when available. It peeks at the terminal when that terminal receives the server output. A port with neither source shows **Logs unavailable**.
- Clicking a container row follows that container's output with `docker logs --follow --tail 200 <container-id>`. The mod starts each file or Docker log follower with `hc run --bg`, waits for Herdr to list it, then peeks at it. The label identifies the live terminal to reuse on the next click.
- Clicking **logs** on a Compose project row peeks at an attached terminal for the whole project when available. Otherwise it runs `docker compose -p <project> logs -f --tail 200`.
- `:port ↗` opens `http://localhost:<port>` with `xdg-open` (`open` on macOS, `start` on Windows) without peeking.
- Servers rescan every 4 s. Click ↻ in the header to rescan now; it also asks git again about every space. Usage checks each agent 5 minutes after its last check, while `window().visible`; on start it reuses the saved snapshot's per-agent `at` times. ↻ in the panel checks agents last asked over a minute ago. HTTP 429 keeps the last meters and waits for `Retry-After`, at least 5 minutes, doubling up to 60 while it repeats. Reset countdowns redraw each minute.
- The status bar copy fetches usage and publishes `{state, checkedAt, loading}` as `shared("statusUsage.snapshot")`; the panel copy only reads it. The panel's ↻ sets `shared("statusUsage.refresh")` to the time, and the status bar copy, checking every second, refreshes when it changes.
- Every 3 s, each tab's first agent (pane order) names it with `tab.rename {id, name}` when its title says something about the work: not empty, not a folder (`~`, `/`), not `user@host`, not the program's own name (`Claude Code`, `codex`). A name we gave is remembered (mod `localStorage` `autotitles`, tab id → name) and follows the title; a tab named anything else was named by a person and is never touched; renaming to "" makes it unnamed, so it is named again. The toggle is `shared("agents.autotitle")` (`false` = off).
- Right-click opens `openOverlay({mod: "open-with", kind: "popup", width: 240, props: {path, dir, root}})`. `root` is the git top folder (Files: the pane's folder outside git). ↑/↓ move, Enter runs, Esc closes. An editor runs its CLI with `root` and the file, so it opens the file in that project's window. Default app: `open <path>` (`xdg-open`). Finder: `open -R <path>`, a folder `open <path>`. A failure posts an error notification. No menu for a space on another machine, a deleted file in Changes, or on Windows.
- Agent rows show Herdr's states. The mod publishes the agent order for the next and previous agent commands: pinned agents first, then the tree from top to bottom. The chip and the folds don't change it.
- An agent with no saved login is left out of the bar; an expired login, HTTP error or network failure shows a short message in `blocked` for that agent.

## Built from

- **Layout** `layouts/main-custom.json`: Herdr's `main` 0.1.15 (`layout.clone`) with its `spaces` and `agents` blocks replaced by one `agents` block whose mod is `agents-servers`, the `files` block's mod set to `files-open`, the `changes` block's to `changes-open` and the `status` block's to `status-usage`.
- **Mod** `mods/agents-servers/` extends Herdr's `agents` and `spaces` mods. `main.js` draws the tree and starts `SpaceGit`, `AutoTitle` and `Servers`. `spaces.js` holds the space logic moved from `spaces-icons` (git places, worktree order, machines, drag); `tree.js` builds and filters the tree as data; `ui.js` has the tree lines and tiles. `servers.js` calls `python3 -I scan.py` and uses the JSON fields `ports`, `compose`, `containers`, and `docker_error`. `mods/spaces-icons/` stays for layouts that still use it; don't show both in one layout, since each writes the space order.
  - `ports` contains TCP listeners below port 32768 from `ss` or `lsof`. The scan checks the process and its parents for `HC_TERMINAL_ID`. It follows stdout and stderr to a file or terminal. It can follow an output channel through a parent process that holds the receiving end. Linux uses `/proc` and macOS uses `ps` and `lsof`.
  - `compose` contains running Compose services. Each service carries its project label, working directory, and the attached project terminal when available. `containers` contains standalone containers with published TCP ports.
- **Mods** `mods/files-open/` and `mods/changes-open/`: `mod.clone` of Herdr's `files` and `changes` (0.1.15), each row with `on_mouse_down("right")` opening the menu. `files-open` keeps the git top folder from its refresh as `top`.
- **Mod** `mods/open-with/`: the menu, a copy of Herdr's `menu` mod's look. Finds editors with `sh -c` (`[ -x ]` for an absolute path, since macOS `sh` answers `command -v` for any absolute path; `command -v` for a name): macOS `/Applications/` and `~/Applications/` `Zed.app` or `Zed Preview.app` `Contents/MacOS/cli`, `Visual Studio Code.app` `Contents/Resources/app/bin/code`; Linux `zed`, `zeditor`, `code`. A mod can't import a file from another mod's folder, so the menu is its own mod.
- **Mod** `mods/status-usage/`: `mod.clone` of Herdr's `workspace-status` (0.1.15). `main.js` makes a `Usage` (`usage.js`), tracks its width with `on_size_change`, and adds `usage.render(t, mode)` and a divider before the palette hint. `usage.js` `fetch`es:
  - Claude Code: `GET https://api.anthropic.com/api/oauth/usage` with `Authorization: Bearer <claudeAiOauth.accessToken>` and `anthropic-beta: oauth-2025-04-20`, the token from `~/.claude/.credentials.json`, else on macOS `security find-generic-password -s "Claude Code-credentials" -w`. Meters from `limits[]` (`session` → 5h, `weekly_all` → Week, `weekly_scoped` → `<model> wk`, `percent`, `resets_at`), else `five_hour`/`seven_day` `utilization`.
  - Codex: `GET https://chatgpt.com/backend-api/wham/usage` with `Authorization: Bearer <tokens.access_token>` and `ChatGPT-Account-Id: <tokens.account_id>` from `~/.codex/auth.json`. Meters from `rate_limit.primary_window`/`secondary_window` (`used_percent`, `limit_window_seconds` 18000 → 5h, 604800 → Week, `reset_at` seconds).
- **herdr**: `agents`, `terminals` (`where`, `labels`, `state`), `spaces`, `run` (`terminal.peek`), `exec`, `hc`, `readTextFile`, `knownAgents` (icons), `home`, `appHome`, `theme`, `window` (`platform`). Icons are Herdr's own from `mods/workspace-chrome/` and the program table.

## Watch out

- Herdr's shipped mods are read-only: clone them (`mod.clone`) and point a cloned layout at the clones; never edit `agents` or `workspace-status` in place.
- `ss` shows the owning process only for your own processes, and `docker-proxy` runs as root: Compose ports come from `docker ps`, never from `ss`.
- An agent listens on a loopback port of its own (Claude Code does): skip agent processes by name or every agent shows up as a server.
- `hc run` from a mod has no parent terminal; from an agent's shell it does, and the terminal shows under that agent as a sub-agent.
- The usage endpoints are what the agents' own clients call, not documented APIs. Send a `User-Agent`; treat 401/403 as an expired login. Never log or store tokens.
- The usage endpoints rate limit (429), and Claude Code calls the same one with the same login: never fetch on every load or keep asking through a 429.
- Status bar room runs out fast: measure the bar's own width (`on_size_change`) and drop provider names, keeping limit labels and percentages.
- `tab.named` is true for a name a mod gave too: remember the names you set, or every auto name looks like a person's and stops following.
- Herdr doesn't reload symlinked mod folders on change; restart after `git pull`.

## Done when

- `herdr-app check` passes for every mod and `herdr-app do layout.switch --name main-custom` shows the layout with no errors in `herdr-app status`.
- The sidebar is one tree; the chips filter it. The rail shows one cell per space with its pip and server count.
- `python3 -m http.server 3000` in a Herdr terminal shows `:3000 python3 http.server` under **Servers** of its worktree within 4 seconds. The tooltip shows the terminal's tab. Clicking the row peeks at its output. Clicking `:3000 ↗` opens the page. Stopping the server removes the row.
- A Next.js worker appears when its parent carries the terminal ID. A Node server that redirects output to a file opens that file's live logs from its port row.
- Compose and standalone containers open their own logs from their rows. A Compose project header opens all its services' logs. Clicking again reuses the live logs terminal.
- Right-clicking a file in Files or Changes shows the menu at the pointer; `Open in VS Code` opens the file in the window of its git folder; `Reveal in Finder` selects it in Finder; an editor that isn't installed is dimmed and does nothing.
- The status bar shows Claude Code's 5h and Week meters and Codex's meter with the same percentages as `/usage` in Claude Code and `/status` in Codex; an agent without a login isn't there.
- A Claude Code tab named `1` becomes its topic within a few seconds; renaming the tab by hand stops it changing; renaming it to "" brings the topic back; unchecking **Name tabs after agents** stops it.
- Narrowing the window drops provider names while the icons and percentages stay. Clicking the chip opens the panel above it with every limit, its bar and reset time; ↻ there updates both within a few seconds.
