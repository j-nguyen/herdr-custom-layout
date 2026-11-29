# Herdr Custom Layout

This custom Herdr layout lets you switch between agents and servers in the sidebar. It shows plan usage in the status bar. Click a server to see its logs.

![Herdr Custom Layout](preview.png)

## What you see

Left to right, top to bottom, as Herdr's `main`, except:

- **Space icons**: `spaces-icons` preserves the spaces list behavior and replaces initials with 22px colored glyph badges selected from the space name. Compact rows show 20px badges with name tooltips. Agent logos sit in 24px badges (20px for sub-agents and the collapsed sidebar), with a generic agent glyph when a program has no icon.
- **Agents and Servers selector.** It stays above the scrolling list. The view starts on **Agents** and resets the scroll to the top on each switch. **Servers** shows a count in `dim` when the count is above zero. When **Servers** is open, a `blocked` dot on **Agents** marks **Needs you**. The sort button appears on **Agents** and ↻ appears on **Servers**.
- **A port row** uses Herdr's terminal glyph. The first line shows the port and process. The second line shows the log file or terminal tab, followed by `local` or `network`.
- **Group headers** match the agents' space headers. Port rows follow the space order. Ports without a matching space appear in **Unassigned** after the named spaces. **Unassigned** starts folded and keeps its fold state when you switch lists. Each Compose project gets its own header with a layers icon and a tooltip that shows the project folder. Click a header to fold or unfold its group. Folded groups show their count and a right chevron. A folded group shows a `blocked` dot if a service is unhealthy. Hover a project header to see its **logs** button.
- **A container row** shows a status dot, the service or container name, and its published TCP ports. The second line shows state and health. Standalone containers with published TCP ports share the **Docker** group. The tooltip shows the container name and status.
- Hovering a row shows `:port ↗` on its right (11px `muted`, `raised` on hover).
- The empty state explains which servers appear. A failed scan or a stopped Docker daemon shows its error in the list.
- **Right-click menu** on a Files row (file or folder) and a Changes row, at the pointer, 240px wide, styled as Herdr's own right-click menu (`popover` background, 31px rows, 14px icons from `mods/workspace-chrome/` in `muted`): `Open in Zed`, `Open in VS Code` (`square-pen`); a divider; for a file `Open with default app` (`file-text`) and `Reveal in Finder` (`folder`), for a folder `Open in Finder` (on Linux: `Open containing folder`, `Open folder`). An editor that isn't installed is `dim` with `not installed` on the right. The picked row shows `opening…` until the command returns.
- **Collapsed sidebar.** Agent icons still scroll. A fixed **Servers** icon has a tooltip and expands the sidebar directly to **Servers**. The expand control sits below it.
- **Tabs named after their agents**: an unnamed tab with an agent shows that agent's terminal title (its leading status glyph removed, at most 40 characters, `…` after), e.g. `Herdr-app AGENTS.md`.
- The sort button on **Agents** opens a 220×186 popup. The popup includes **Name tabs after agents** and shows a check when it is on.
- **Usage in the status bar**, right-aligned before the palette hint: one chip (`raised`, 4px corners, 20px tall, 8px horizontal padding, `hover` on hover) with a dim “Left” label, then per agent its 13px icon, its name, and the percentage left on its tightest limit (`ansi2`, `ansi3` under 50% left, `ansi1` under 20%; `!` in `blocked` on an error). The tooltip lists each agent's tightest limit. Below 1000px the names go and the icons stay.
- **Usage panel**: clicking the chip opens `status-usage` itself as a 340px popup (`props: {usagePanel: true}`) just above the chip, right edges aligned, sized to its rows. Header: “Plan usage”, `checked Nm ago`, ↻. Per agent: 15px icon, name, plan badge, then each limit as a 40px row: name, `N% left` in its color, `resets 2h 5m` in `dim`, and a 4px bar on `surface`. Esc, a click outside, or a second click on the chip closes it: the panel's `on_mouse_down_out` sets `shared("statusUsage.panelClosedAt")`, and the chip ignores a press within 500 ms of it. A rate-limited agent shows its last numbers in `dim` on the chip and `Rate limited · retrying in 12m · from 3m ago` in `ansi3` in the panel.

## How it behaves

- Clicking a port row follows its stdout and stderr files with `tail -F` when available. It peeks at the terminal when that terminal receives the server output. A port with neither source shows **Logs unavailable**.
- Clicking a container row follows that container's output with `docker logs --follow --tail 200 <container-id>`. The mod starts each file or Docker log follower with `hc run --bg`, waits for Herdr to list it, then peeks at it. The label identifies the live terminal to reuse on the next click.
- Clicking **logs** on a Compose project header peeks at an attached terminal for the whole project when available. Otherwise it runs `docker compose -p <project> logs -f --tail 200`.
- `:port ↗` opens `http://localhost:<port>` with `xdg-open` (`open` on macOS, `start` on Windows) without peeking.
- Servers rescan every 4 s. Click ↻ in **Servers** to rescan now. Usage checks each agent 5 minutes after its last check, while `window().visible`; on start it reuses the saved snapshot's per-agent `at` times. ↻ in the panel checks agents last asked over a minute ago. HTTP 429 keeps the last meters and waits for `Retry-After`, at least 5 minutes, doubling up to 60 while it repeats. Reset countdowns redraw each minute.
- The status bar copy fetches usage and publishes `{state, checkedAt, loading}` as `shared("statusUsage.snapshot")`; the panel copy only reads it. The panel's ↻ sets `shared("statusUsage.refresh")` to the time, and the status bar copy, checking every second, refreshes when it changes.
- Every 3 s, each tab's first agent (pane order) names it with `tab.rename {id, name}` when its title says something about the work: not empty, not a folder (`~`, `/`), not `user@host`, not the program's own name (`Claude Code`, `codex`). A name we gave is remembered (mod `localStorage` `autotitles`, tab id → name) and follows the title; a tab named anything else was named by a person and is never touched; renaming to "" makes it unnamed, so it is named again. The toggle is `shared("agents.autotitle")` (`false` = off).
- Right-click opens `openOverlay({mod: "open-with", kind: "popup", width: 240, props: {path, dir, root}})`. `root` is the git top folder (Files: the pane's folder outside git). ↑/↓ move, Enter runs, Esc closes. An editor runs its CLI with `root` and the file, so it opens the file in that project's window. Default app: `open <path>` (`xdg-open`). Finder: `open -R <path>`, a folder `open <path>`. A failure posts an error notification. No menu for a space on another machine, a deleted file in Changes, or on Windows.
- Agent rows show Herdr's states. The mod publishes the agent order for the next and previous agent commands even while **Servers** is open.
- An agent with no saved login is left out of the bar; an expired login, HTTP error or network failure shows a short message in `blocked` for that agent.

## Built from

- **Layout** `layouts/main-custom.json`: Herdr's `main` 0.1.15 (`layout.clone`) with the `agents` block's mod set to `agents-servers`, the `files` block's to `files-open`, the `changes` block's to `changes-open` and the `status` block's to `status-usage`.
- **Mod** `mods/agents-servers/` extends Herdr's `agents` mod. `main.js` starts `AutoTitle` and `Servers`. `servers.js` calls `python3 -I scan.py` and uses the JSON fields `ports`, `compose`, `containers`, and `docker_error`.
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
- **Agents** opens first. Each list opens at the top and the selector stays visible. The **Servers** shortcut expands the rail straight to **Servers**.
- `python3 -m http.server 3000` in a Herdr terminal shows `:3000 python3 http.server` in **Servers** within 4 seconds. The row shows the terminal's space and tab. Clicking the row peeks at its output. Clicking `:3000 ↗` opens the page. Stopping the server removes the row.
- A Next.js worker appears when its parent carries the terminal ID. A Node server that redirects output to a file opens that file's live logs from its port row.
- Compose and standalone containers open their own logs from their rows. A Compose project header opens all its services' logs. Clicking again reuses the live logs terminal.
- Right-clicking a file in Files or Changes shows the menu at the pointer; `Open in VS Code` opens the file in the window of its git folder; `Reveal in Finder` selects it in Finder; an editor that isn't installed is dimmed and does nothing.
- The status bar shows Claude Code's 5h and Week meters and Codex's meter with the same percentages as `/usage` in Claude Code and `/status` in Codex; an agent without a login isn't there.
- A Claude Code tab named `1` becomes its topic within a few seconds; renaming the tab by hand stops it changing; renaming it to "" brings the topic back; unchecking **Name tabs after agents** stops it.
- Narrowing the window drops provider names while the icons and percentages stay. Clicking the chip opens the panel above it with every limit, its bar and reset time; ↻ there updates both within a few seconds.
