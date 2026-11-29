# Herdr Custom Layout

![Herdr Custom Layout showing the sidebar and status bar](preview.png)

This custom layout for the Herdr desktop app shows the servers your terminals are running and how much of each agent's plan you have left. [Herdr](https://herdr.dev)

- **One sidebar tree.** Each space shows its worktrees, and each worktree lists its agents, then its servers, right under it. A repo with only its main checkout is one row, with its branch on the space row. A folded space shows how many agents need you and how many agents and servers it holds. Tabs at the top (**All**, **Needs you**, **Agents**, **Servers**, each with its count) filter the tree. Click ↻ to scan servers and git again.
- **Jump to anything.** Run **Jump to a space, agent or server** from the command palette, or bind a key to it (see Install). Type to filter spaces, worktrees, agents, ports and containers, then press Enter to go there. Agents that need you are listed first.
- **Clearer icons.** Spaces use colored project glyphs (folder, code, web, server, database, or terminal), selected from their names. Worktrees show a dot on a line (main checkout) or a branch (linked worktree). Agents keep their recognizable logos in 20px tiles with a dot for their state, and servers get an icon for what they are (web, dev server, API, database, Docker, other). The collapsed sidebar shows one badge per space, with a dot when an agent needs you or works and a server count, and the name and counts on hover.
- **Server ports and logs.** Web and API servers started in Herdr show their ports and log sources under the worktree they run in. Ports and containers with no matching space appear in **Unassigned** and **Docker** at the bottom, which start folded. Click a server to go to the terminal running it. A server with no terminal pane opens its log files, or a peek at its terminal output. Hover for **logs** to follow its log files instead, and a `:port ↗` button that opens the server in your browser. Use **keep** in a peek to open it as a tab.
- **Docker containers.** Compose services show under their project. Standalone containers with published TCP ports show under **Docker**. Click a container to go to its `docker compose up` terminal, or to follow its logs when there is none. Hover a service for **logs** to follow just that container. Hover a Compose project header and click **logs** to see all services together. Clicking again reuses the live logs terminal.
- **Plan usage in the status bar.** One short chip shows each agent's icon and how much of its tightest limit is left (e.g. `Left  Claude 97%  Codex 100%`). Green means at least 50% left, yellow below 50%, and red below 20%. Click the chip for a panel above the status bar with every limit (5h, Week, per-model weekly) as a bar with its reset time, each agent's plan, and ↻ to check now; click the chip again to close it. Usage is checked every 5 minutes while the window is visible, and a restart or layout switch reuses numbers younger than that. When a service says it's rate limited, the last numbers stay (dimmed) and the next check waits as long as it asks, at least 5 minutes, doubling up to an hour while it keeps refusing. Narrow windows drop the agent names and keep the icons. An agent you haven't logged into is left out.
- **Tabs named after their agents.** A tab running an agent takes the title the agent gives its terminal: Claude Code names it after the conversation's topic, so tab `1` becomes `Fix login redirect` and follows the topic as it changes. A tab you name yourself keeps your name (rename it to nothing to hand it back). Turn off **Name tabs after agents** in the `⋯` menu in the sidebar header.
- **Open files in your editor.** Right-click a file or folder in **Files**, or a changed file in **Changes**, to open it in Zed or VS Code, with the default app, or in Finder. The editor opens the file in its project's window. An editor that isn't installed shows as not installed.
- **Desktop notifications that jump to the agent.** When Herdr isn't the focused window (another app has focus, or it is minimized or covered), notifications appear as macOS notifications: an agent that needs you or finished, a dev server that stopped, a mod error. Clicking one brings Herdr to the front on the right space, tab and terminal. When Herdr is focused you get the usual in-app toast. Needs `terminal-notifier` (see Install); without it you always get the in-app toast.
- **Server stopped notices.** A server or Compose service that disappears from two scans in a row (about 8 seconds) posts a notification, unless you are looking at its terminal. A restart that brings it back within that time is not reported.
- **Based on Herdr's main layout.** The spaces and agents lists become one tree with icon badges. The status bar adds plan usage. Files and Changes add a right-click menu.

## Install

Ask your Herdr agent to "add the layout at github.com/j-nguyen/herdr-custom-layout".

Or by hand: clone this repository and link the mods into Herdr's home:

```sh
git clone https://github.com/j-nguyen/herdr-custom-layout.git ~/herdr-custom-layout
ln -s ~/herdr-custom-layout/mods/agents-servers ~/.config/herdr-app/mods/agents-servers
ln -s ~/herdr-custom-layout/mods/status-usage ~/.config/herdr-app/mods/status-usage
ln -s ~/herdr-custom-layout/mods/files-open ~/.config/herdr-app/mods/files-open
ln -s ~/herdr-custom-layout/mods/changes-open ~/.config/herdr-app/mods/changes-open
ln -s ~/herdr-custom-layout/mods/open-with ~/.config/herdr-app/mods/open-with
ln -s ~/herdr-custom-layout/mods/desktop-toast ~/.config/herdr-app/mods/desktop-toast
brew install terminal-notifier
cp ~/herdr-custom-layout/layouts/main-custom.json ~/.config/herdr-app/layouts/
herdr-app check ~/.config/herdr-app/mods/agents-servers
herdr-app check ~/.config/herdr-app/mods/status-usage
herdr-app check ~/.config/herdr-app/mods/files-open
herdr-app check ~/.config/herdr-app/mods/changes-open
herdr-app check ~/.config/herdr-app/mods/open-with
herdr-app check ~/.config/herdr-app/mods/desktop-toast
herdr-app do layout.switch --name main-custom
```

The first time `terminal-notifier` posts, macOS asks to allow its notifications: choose Allow. If notices don't appear, run `terminal-notifier -diagnose`, then check System Settings > Notifications > terminal-notifier and that no Focus mode is hiding them. While the permission is denied, Herdr shows the in-app toast instead. Notices stay in Notification Center until you clear them.

`main-custom` is Herdr's own `main` layout (0.1.15) with the spaces and agents blocks replaced by one `agents-servers` block, the Files and Changes blocks and the status bar swapped for these mods, and `"toast": "desktop-toast"` on the root. `spaces-icons` is no longer used by it: link it only for a layout of your own that keeps a separate spaces list, and don't show it next to `agents-servers`, since both set the order of the spaces. `ctrl-shift-l` switches back to any other layout.

To open Jump with a key, add it to `global` in `~/.config/herdr-app/keys.json`, for example `"ctrl-shift-j": "agents-servers.jump"`.

Herdr doesn't notice changes inside a symlinked mod folder, so after a `git pull` restart Herdr (or make the links again) to load the new version.

### Your own layout

In a layout of your own, replace the spaces and agents blocks with one `agents-servers` block, and point the status bar at these mods:

```json
{ "id": "agents", "type": "block", "size": { "weight": 1 }, "min": 90, "content": { "mod": "agents-servers" } }
{ "id": "status", "type": "block", "size": { "px": 28 }, "content": { "mod": "status-usage" } }
{ "id": "files", "type": "block", "content": { "mod": "files-open" } }
{ "id": "changes", "type": "block", "content": { "mod": "changes-open" } }
```

The right-click menu needs the `open-with` mod linked too. For desktop notifications link `desktop-toast` and set `"toast": "desktop-toast"` on the layout's root.

Each works without the others.

## Requirements

- **Servers**: Linux or macOS, with `python3`. Linux uses `ss` and `/proc`; macOS uses `lsof` and `ps`. Compose services need the `docker` CLI. Not on Windows yet.
- **Usage**: a Claude Code login (`~/.claude/.credentials.json`, or the macOS Keychain) and/or a Codex ChatGPT login (`~/.codex/auth.json`). OpenCode signed in with ChatGPT shares Codex's limits.

## What it reads and sends

Before installing, know that these mods:

- **Read the agents' saved logins** and send each token only to that agent's own service, at most every 5 minutes (↻ at most once a minute): Claude Code's to `api.anthropic.com/api/oauth/usage`, Codex's to `chatgpt.com/backend-api/wham/usage`. Tokens stay in memory and are never written or logged; only the resulting percentages, plan names and reset times are kept in Herdr's `shared.json` for the usage panel. These are the endpoints the agents use themselves, not documented public APIs, so a service change can break a meter (it then shows an error, never wrong numbers).
- **Scan ports and log sources** every 4 seconds with `python3`, `ss` or `lsof` and `ps`, and `docker ps`. The scan checks the process and its parents for `HC_TERMINAL_ID`. It checks where stdout and stderr go, including when a parent process forwards them. Clicking a row can run `tail -F`, `docker logs --follow`, or `docker compose logs -f` in a Herdr terminal. The browser button runs `xdg-open` on Linux and `open` on macOS.
- **Run an editor when you pick it** from the right-click menu: Zed's or VS Code's command line tool from inside the app (`/Applications/<app>.app`, or on Linux `zed`/`code` on `PATH`), `open` (`xdg-open` on Linux). When the menu opens, it checks which of those editors exist.
- **Run `terminal-notifier`** to post desktop notifications when Herdr isn't focused. The title and text go as arguments. The click script it stores calls `herdr-app do` and `open -b dev.herdr.app`. Notification text (agent names, tab names, error messages) is shown by macOS, so it can appear on a locked screen per your system settings.
- Rename tabs (`tab.rename`) that have an agent in them and nobody else named, with that agent's terminal title.

## Limits

- Host processes need a Herdr terminal ID to appear. Docker containers appear through Docker's own port list.
- Host process ports 32768 and up are left out. Docker can publish a port in that range and still appear.
- This computer only: spaces on other machines don't show their servers yet.
- GitHub Copilot usage isn't supported yet.
- The right-click menu works on macOS and Linux, for spaces on this computer only. Deleted files in Changes have no menu.
- Tab names come from the terminal title, so an agent that sets none (or only its own name) leaves its tab numbered.

## License

MIT (`LICENSE`). The mods started as copies of the spaces, agents, workspace-status, files, changes and menu mods that ship with [Herdr](https://herdr.dev); that code keeps Herdr's Apache License 2.0 (`LICENSE-APACHE`).
