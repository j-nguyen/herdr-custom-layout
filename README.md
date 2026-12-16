# Herdr Custom Layout

![Herdr Custom Layout showing the sidebar and status bar](preview.png)

This custom layout for the Herdr desktop app shows your pull requests, the servers your terminals are running, and how much of each agent's plan you have left. [Herdr](https://herdr.dev)

- **One sidebar tree.** Branches stay grouped under their repo. The selected branch is highlighted. Each branch lists terminal panes first, agents next and **Server logs** last. Pinned agents appear above the tree. Click ↻ to scan servers and git again.
- **Terminals.** Click a terminal to focus its pane, even in a split tab. Use the **Terminals** filter to see just terminal panes. The other filters are **All**, **Needs you**, **Agents**, **Servers** and **PRs**.
- **Jump to anything.** Run **Jump to a space, agent or server** from the command palette, or bind a key to it (see Install). Type to filter spaces, worktrees, agents, ports and containers, then press Enter to go there. Agents that need you are listed first.
- **Icons.** Cursor, Antigravity, Pi and other agents Herdr recognizes show their logos even before they report a status. A shell gets its terminal icon back when the agent exits. Spaces use colored icons based on their names. Worktrees show a checkout or branch icon. Server icons show the kind of service. The collapsed sidebar shows a badge, an agent status dot and a server count for each space. Hover to see the name and counts.
- **Server ports and logs.** Each worktree with ports or Compose services has a **Server logs** row with a count. It starts collapsed. Click the row to show or hide that worktree's ports and services. Unmatched ports and containers appear in **Unassigned** and **Docker** at the bottom. Both start collapsed. Click a server to go to its terminal or open its logs. Hover for **logs** to follow its log files. Click `:port ↗` to open the server in your browser. Use **keep** in a peek to open it as a tab.
- **Docker containers.** Compose services show under their project. Standalone containers with published TCP ports show under **Docker**. Click a container to go to its `docker compose up` terminal, or to follow its logs when there is none. Hover a service for **logs** to follow just that container. Hover a Compose project header and click **logs** to see all services together. Clicking again reuses the live logs terminal.
- **Plan usage in the status bar.** One short chip shows each agent's icon and how much of its tightest limit is left (e.g. `Left  Claude 97%  Codex 100%`). Green means at least 50% left, yellow below 50%, and red below 20%. Click the chip for a panel above the status bar with every limit (5h, Week, per-model weekly) as a bar with its reset time, each agent's plan, and ↻ to check now; click the chip again to close it. Usage is checked every 5 minutes while the window is visible, and a restart or layout switch reuses numbers younger than that. When a service says it's rate limited, the last numbers stay (dimmed) and the next check waits as long as it asks, at least 5 minutes, doubling up to an hour while it keeps refusing. Narrow windows drop the agent names and keep the icons. An agent you haven't logged into is left out.
- **Tabs named after their agents.** The first agent in a tab can publish a task title such as `Fix login redirect`. The tab follows that label or falls back to the agent's terminal topic. A tab you name yourself keeps your name. See [Automatic task titles](#automatic-task-titles) for publishing and recovery.
- **A better file viewer.** Files browses from the git root, with search above the tree and a read-only preview that keeps your place when you return. The preview opens files in your preferred editor at the selected line. See [Files panel](#files-panel) for the layout and shortcuts.
- **Open files in your editor.** In a preview, **Open in <editor>** opens the file at the line you clicked in the last editor you used. ▾ opens the same menu as right-clicking a file or folder. Review comments in Pull Requests use that menu to open the commented line. The editor opens the file in its project's window. Local editor actions are available on macOS and Linux.
- **Worktree removal in the background.** Right-click a worktree and choose **Remove worktree**. One confirm, the dialog closes at once, and the worktree's row shows what is happening (`checking`, `closing terminals`, `removing`, `cleaning up`) while it goes. Several can run at once. A failure shows a short warning on the row; click it for a popup (not a modal, so the sidebar stays usable) with the full error, the leftover folder, and **Retry** / **Dismiss**. Retry closes it and runs again in the background with the others. The dialog warns about uncommitted changes and unpushed submodule commits. Ones that appear after you confirm stop the removal before anything closes and show a warning on its row; click it for **Remove anyway** / **Cancel**. Needs the `menu-worktree` mod (see Install).
- **Pull Requests.** Open a worktree's pull request from the top bar or its sidebar badge. See checks, latest reviews, and open comments, then send a failing log or a review comment to an agent in that worktree. See [Pull Requests panel](#pull-requests-panel).
- **Tickets.** The **Tickets** tab groups your tickets into To do, In progress, In review and Done using tracker statuses. **Start** makes a worktree and a space for a ticket and hands it to an agent. A card opens the **Ticket** panel. See [Tickets and Integrations](#tickets-and-integrations).
- **GitLab merge requests.** The Pull Requests panel also works for GitLab (through `glab`), and every prompt it builds can be edited in **Integrations**.
- **Automations.** Run a prompt for an agent, or a command, on a cron schedule or by hand, with a run history. See [Automations](#automations).
- **Desktop notifications for agents.** When Herdr loses focus, macOS and Linux can show a desktop notification when an agent finishes or needs your input. Click it to go to the agent. macOS also brings Herdr to the front. PR updates, stopped dev servers, and other notices appear in Herdr. Agent alerts also appear in Herdr when it is focused or a desktop notifier is unavailable.
- **Server stopped notices.** A server or Compose service that disappears from two scans in a row (about 8 seconds) posts a notification, unless you are looking at its terminal. A restart that brings it back within that time is not reported.
- **Based on Herdr's main layout.** The spaces and agents lists become one tree with icon badges. The status bar adds plan usage. The right panel has Files and Pull Requests.

## Install

Ask your Herdr agent to "add the layout at github.com/j-nguyen/herdr-custom-layout".

Or by hand: clone this repository and link the mods into Herdr's home:

```sh
git clone https://github.com/j-nguyen/herdr-custom-layout.git ~/herdr-custom-layout
ln -s ~/herdr-custom-layout/mods/agents-servers ~/.config/herdr-app/mods/agents-servers
ln -s ~/herdr-custom-layout/mods/status-usage ~/.config/herdr-app/mods/status-usage
ln -s ~/herdr-custom-layout/mods/files-open ~/.config/herdr-app/mods/files-open
ln -s ~/herdr-custom-layout/mods/pull-request ~/.config/herdr-app/mods/pull-request
ln -s ~/herdr-custom-layout/mods/tabs-pr ~/.config/herdr-app/mods/tabs-pr
ln -s ~/herdr-custom-layout/mods/open-with ~/.config/herdr-app/mods/open-with
ln -s ~/herdr-custom-layout/mods/desktop-toast ~/.config/herdr-app/mods/desktop-toast
ln -s ~/herdr-custom-layout/mods/menu-worktree ~/.config/herdr-app/mods/menu-worktree
cp ~/herdr-custom-layout/layouts/main-custom.json ~/.config/herdr-app/layouts/
herdr-app check ~/.config/herdr-app/mods/agents-servers
herdr-app check ~/.config/herdr-app/mods/status-usage
herdr-app check ~/.config/herdr-app/mods/files-open
herdr-app check ~/.config/herdr-app/mods/pull-request
herdr-app check ~/.config/herdr-app/mods/menu-worktree
herdr-app check ~/.config/herdr-app/mods/tabs-pr
herdr-app check ~/.config/herdr-app/mods/open-with
herdr-app check ~/.config/herdr-app/mods/desktop-toast
herdr-app do layout.switch --name main-custom
```

Install GitHub CLI (`gh`) and run `gh auth login` on each machine whose GitHub worktrees you want to monitor. The mods use the CLI's existing login and store no token. For GitLab, install `glab` and run `glab auth login` (add `--hostname` for a self-hosted server). Only the tools for the hosts you use are needed.

For desktop notices on macOS, install `terminal-notifier` with `brew install terminal-notifier` and allow its notifications in System Settings. On Linux, install `notify-send` from libnotify 0.7.9 or newer. The desktop's notification server must support actions for **Open** to work, and Herdr must remain open to navigate when you click.

`main-custom` is Herdr's own `main` layout (0.1.15) with one `agents-servers` block in the sidebar, Files, Pull Requests, Ticket and Automations in the right panel, `tabs-pr` in the top bar, `status-usage` and the automations scheduler chip in the status bar, and `"toast": "desktop-toast"` on the root. The optional `spaces-icons` and `changes-open` mods are available for your own layouts. `ctrl-shift-l` switches back to any other layout.

To open Jump with a key, add it to `global` in `~/.config/herdr-app/keys.json`, for example `"ctrl-shift-j": "agents-servers.jump"`.

Herdr doesn't notice changes inside a symlinked mod folder, so after a `git pull` restart Herdr (or make the links again) to load the new version.

### Dark themes

Install the dark theme collection, then choose a theme in Herdr's theme picker:

```sh
mkdir -p ~/.config/herdr-app/themes
cp themes/*.json ~/.config/herdr-app/themes/
herdr-app do app.theme --name ayu-dark-command
```

The theme choice stays with the current layout. Switch back with Herdr's theme picker.

These are Herdr adaptations with custom panel colors, not official ports.

| Theme name | Background | Character |
| --- | --- | --- |
| `ayu-dark-command` | `#0b0e14` | Near-black blue with amber accents |
| `ayu-midnight-command` | `#06080c` | Even darker Ayu-inspired variant |
| `tokyo-midnight-command` | `#0b0c12` | Near-black navy with blue and lavender |
| `github-dark-command` | `#0d1117` | Cool charcoal with clear blue accents |
| `kanagawa-black-command` | `#0d0c0c` | Warm black with muted earthy colors |
| `carbon-black-command` | `#090909` | Neutral black with soft ice-blue accents |
| `tokyo-night-command` | `#1a1b26` | Original, lighter navy variant |

Palette references: [Ayu](https://github.com/ayu-theme/ayu-colors),
[Tokyo Night](https://github.com/folke/tokyonight.nvim),
[GitHub Dark](https://github.com/projekt0n/github-nvim-theme), and
[Kanagawa](https://github.com/rebelot/kanagawa.nvim). Carbon Black is a custom palette.

### Your own layout

In a layout of your own, replace the spaces and agents blocks with one `agents-servers` block, and point the status bar at these mods:

```json
{ "id": "agents", "type": "block", "size": { "weight": 1 }, "min": 90, "content": { "mod": "agents-servers" } }
{ "id": "status", "type": "block", "size": { "px": 28 }, "content": { "mod": "status-usage" } }
{ "id": "files", "type": "block", "content": { "mod": "files-open" } }
{ "id": "pull-request", "type": "block", "content": { "mod": "pull-request" } }
```

The editor menu needs `open-with`. For the Pull Requests button, use `tabs-pr` for the tab bar and put the `pull-request` block in a `panel-body` stack under `panel`. The Ticket and Automations panels are two more children of that stack, and schedules run from one extra block in the status bar:

```json
{ "id": "ticket", "type": "block", "content": { "mod": "pull-request", "props": { "view": "ticket" } } }
{ "id": "automations", "type": "block", "content": { "mod": "pull-request", "props": { "view": "automations" } } }
{ "id": "scheduler", "type": "block", "size": { "px": 130 }, "content": { "mod": "pull-request", "props": { "view": "scheduler" } } }
```

Without the `scheduler` block schedules never fire (the Automations panel warns about it); runs by hand also need it, because the scheduler is the only copy that starts runs. Use one `scheduler` block per layout. For desktop notifications, link `desktop-toast` and set `"toast": "desktop-toast"` on the layout's root.

Each works without the others.

## Files panel

Files shares the right-hand panel with Pull Requests. The panel starts hidden. The supplied layout sets its width to 368px, with a minimum of 280px and maximum of 900px.

- **Browse:** the top row shows **Files** and `repo · branch`. Below it is **Find files**, then an `in <folder>` chip when the focused pane is in a subfolder of the repo. The tree starts at the git root and expands down to that folder. Outside git, it starts at the pane's folder.
- **Search:** type characters in order, such as `fov` for `file-open-viewer.js`. Search matches filenames and paths without regard to case, and highlights matched characters in both. Exact filenames rank first, followed by contiguous filename matches, contiguous path matches, fuzzy filename matches and fuzzy path matches.
- **Preview:** the top row gains a back arrow. Search and the tree are hidden, and a second row shows the file's relative path, line count, language and **Open in <editor> ▾**. The read-only text fills the remaining space. Long paths are shortened to fit. Returning restores the tree, or the search results if the query is still set.

With the Files panel focused:

| Key | Action |
| --- | --- |
| `/` | Focus search; leave the preview if one is open. |
| ↑ / ↓ | Move through search results. |
| Enter in search | Preview the selected result. |
| Ctrl/Cmd+Enter | Open the search result or selected file in the preferred editor; from a preview, use the cursor line. |
| Esc | Clear focused search, or return from a preview. |

Click a line in the preview before opening it in an editor; scrolling alone does not select a line. The ▾ menu changes the preferred editor and offers the default app, containing folder and **Copy path**. If no editor is found, the main button says **No editor found** and the menu remains available. Local editor actions are available on macOS and Linux only, for files on this computer.

The tree lists up to 500 entries per folder and 5,000 total. Search shows up to 500 matches from loaded folders and an index of up to 200,000 paths. On local Windows it searches loaded folders only. Text previews display up to 400,000 characters and mark truncation; the line count describes the full text. Binary or unreadable files show a message instead of a text preview.

## Tickets and Integrations

Herdr saves your integration settings in `<Herdr app home>/data/pull-request-integrations/`. Settings contain connection metadata and the path to any tracker credential file. GitHub and GitLab sign in through their command-line tools.

**Integrations** (the ⚙ on the board, **Integrations** in the command palette, or **Edit template ›** in a prompt preview) opens as a tab. Changes save themselves.

- **Connections** supports GitHub, GitLab (including self-hosted), Linear, Jira Cloud, Jira Data Center, a local folder of `KEY.md` files, and custom commands. GitHub and GitLab can serve as code hosts or ticket trackers. Linear and Jira are ticket trackers. A custom command runs without a shell and answers `list --scope mine|team` with a JSON array of `{ key, title, status, url, assignee }`, `get KEY`, `move KEY STATUS`, and optionally `create --title T --body B`. Exit code 0 means success.
- **Repos:** the code host is detected from the remote, and you can pick which trackers a repo uses. **Off** turns pull request features off for a repo.
- **Status mapping:** which tracker statuses count as To do, In progress, In review and Done, which status to move a ticket to when you start it, when its PR opens, and when it merges, and whether Herdr writes those moves back (once per ticket).
- **Branch & PR:** the branch name template (`{key}-{slug}`), the base branch, the default agent and the PR footer. When a branch is linked to a ticket, the prompt that asks an agent to open the PR also asks it to end the description with the footer (`{key}` filled in). Herdr itself never posts to GitHub or GitLab.
- **Prompts:** the wording for fixing checks and review feedback, opening a pull request, and starting a ticket. Use `{{name}}` to place a value. Text that comes from a tracker or host is always quoted and length-limited. Edit it for all repos or one repo, reset it to the built-in wording, and add a prefix per agent. **Preview prompt** in the agent menu now opens an editor: the change applies to that send only, **Reset** restores the generated text, and **View sent prompt** shows the last prompts sent for a pull request.

The **Tickets** tab shows a board for the focused repo. It refreshes every two minutes and backs off after a rate limit. The tracker status and **Status mapping** rules determine each ticket's column. Each card previews the description and shows its linked branch and PR when available. Herdr uses local Git refs, saved links and PRs attached in Linear to find linked work. The board fetches a PR list when you enable automatic tracker updates for PR events. **Start** opens a prompt for a ticket without linked work. It can create a worktree, open a space with the chosen agent and move or assign the ticket. **＋ New** is available when a tracker supports ticket creation.

A card click opens the **Ticket** panel with the description and comments from Linear. When Herdr knows a branch but has no PR link, opening the ticket checks that branch for a PR. If a linked worktree is open, the panel can show its PR or MR, ask an agent to fix checks and comments, and merge with options to delete the branch, move the ticket and remove the worktree.

### Connect Linear or Jira

Install Python 3.9 or later on the computer running Herdr. Create a plaintext JSON credential file there, outside your repository, with user-only permissions (for example, mode `0600`). Write the appropriate JSON below with your values. In **Integrations → Connections**, choose **+ Linear** or **+ Jira**, choose the Jira edition if applicable, and enter the absolute path to the file. **Check sign-in** shows the account and discovers teams or projects. Herdr reads the file for each request, so you can rotate the token in place.

| Provider | Credential JSON |
| --- | --- |
| Linear personal API key | `{"kind":"linear","apiBase":"https://api.linear.app","token":"YOUR_KEY"}` |
| Jira Cloud classic API token | `{"kind":"jira","edition":"cloud","siteUrl":"https://your-site.atlassian.net","authMode":"classic","email":"you@example.com","token":"YOUR_TOKEN"}` |
| Jira Cloud scoped API token | `{"kind":"jira","edition":"cloud","siteUrl":"https://your-site.atlassian.net","authMode":"scoped","email":"you@example.com","token":"YOUR_TOKEN","cloudId":"YOUR_CLOUD_ID"}` |
| Jira Data Center personal access token | `{"kind":"jira","edition":"data-center","siteUrl":"https://jira.example.com/jira","token":"YOUR_PAT"}` |

For Linear, select a team and optionally a project. For Jira, select a project and choose an issue type before creating tickets. Use **Use ID** to check a selection beyond the discovery results. For Jira Data Center, include your server's context path such as `/jira` when present. HTTPS must have a certificate trusted by the local machine. The credential file is read by the local helper, including when you open a remote worktree.

Enable the tracker under **Repos**. **Mine** lists tickets assigned to your account and **Team** lists tickets in the selected team or project. Check the available status names in **Status mapping**. If Jira requires extra fields for creating a ticket or moving it, complete the operation in Jira itself.

If an automatic status update has an uncertain outcome, the board shows **Update needs review**. **Check update** reads the ticket's status. **Retry update** reads it first and sends one update if the target status has yet to be reached. Use destination status names in status mappings so Herdr can compare them to the ticket's current status.

The native and automated checks exercise dummy connections. Run the QuickJS fixture with `node mods/pull-request/test-native/check.mjs`. Live sign-in requires your own provider credentials.

## Automations

The Automations panel (top bar) lists automations. Each one runs a **prompt** for an agent or a **command**, by hand or on a five-field cron schedule in local time (`*`, lists, ranges, steps, weekday 0 or 7 for Sunday). Where it runs: the repo, a worktree by branch, or a fresh worktree from a base branch. A prompt goes to the idle agent already in that worktree, or starts one in a new tab. A command runs in a tab of its own named after the automation, however long it takes. Herdr closes that tab when the command ends, so the output is kept as the run's log (the last 200 lines, shown by **Log** in the history of the last 50 runs). If a run is still going when the next is due, it is skipped or queued, as you chose. Schedules only fire while Herdr is open. Runs that fell due while it was closed are offered once, as **Run now** or **Skip**, and never run on their own. The status-bar chip shows how many are scheduled, running or missed.

## Pull Requests panel

Pull Requests starts closed when you enter a worktree. Open it from the top bar, the worktree's PR badge, or **Show Pull Requests** in the command palette. The panel follows the focused pane's worktree. The check summary shows one overall CI result. Expand the finished checks to see the rest. The panel shows the latest review from each reviewer and renders comment bodies as Markdown. Click **Log** for the failed workflow output, **Re-run failed** to request failed jobs again, or **Reply** to open a comment on GitHub.

When the PR is approved, all reported checks pass, and GitHub marks it ready, you can confirm a merge from the panel. It uses your GitHub merge method where the repository allows it. For a branch that requires a merge queue, use **Add to merge queue**. For an approved PR that is still waiting, use **Enable auto-merge** when GitHub offers it. The panel checks the PR again at confirmation and submits the request for the commit you reviewed.

Agent prompts can include failed checks, open threads from submitted reviews, and submitted change requests from reviewers. The panel keeps general conversation visible. Choose **Preview prompt** from the agent dropdown to see the exact text and copy it.

**Send to** uses the first agent running in the worktree. A busy agent receives the task once it goes idle. Use ▾ to select another agent, start a new one in the same worktree, or copy the task as a prompt. For a branch with no pull request, the panel shows its push status and can push it and open the GitHub form. On the default branch it lists your open pull requests in the repo.

The sidebar **PRs** filter shows worktrees with a pull request. Click a numbered badge to open its panel. Red means a failing check, yellow means a running check or changes requested, green means approved with passing checks, and grey means awaiting review.

The visible panel checks every minute, or every 15 seconds during a running check. The sidebar checks tracked branches about every five minutes, starting at most one refresh every 30 seconds. Each background refresh looks up the PR and, when one exists, reads its comment threads. The first refresh sets a baseline. Later ones post a notice for a newly failed check, review, new comment or reply, or merge. A rate limit delays the next refresh by at least five minutes.

## Automatic task titles

The first agent in pane order names the tab. This works for Cursor and other agents Herdr recognizes even if they never report a status. The agent's `task.title` label takes priority over its terminal title. Tabs you name yourself keep your name.

The primary agent can publish a title from its Herdr terminal when `HC_TERMINAL_ID` is set. Update the label when work changes and leave it in place when the task finishes.

```sh
hc label "$HC_TERMINAL_ID" 'task.title=Fix login redirect'
```

Use `hc label "$HC_TERMINAL_ID" 'task.title='` to let the agent's terminal topic supply the title again. Automatic names keep following the agent across restarts. If a tab is stuck on an old title because its ownership record was lost, clear the tab name once to resume automatic naming. Turn off **Name tabs after agents** in the sidebar header's `⋯` menu to pause automatic renaming.

## Requirements

- **Servers**: Linux or macOS, with `python3`. Linux uses `ss` and `/proc`; macOS uses `lsof` and `ps`. Compose services need the `docker` CLI. Not on Windows yet.
- **Usage**: a Claude Code login (`~/.claude/.credentials.json`, or the macOS Keychain) and/or a Codex ChatGPT login (`~/.codex/auth.json`). OpenCode signed in with ChatGPT shares Codex's limits.

## What it reads and sends

Before installing, know that these mods:

- **Read the agents' saved logins** and send each token only to that agent's own service, at most every 5 minutes (↻ at most once a minute): Claude Code's to `api.anthropic.com/api/oauth/usage`, Codex's to `chatgpt.com/backend-api/wham/usage`. Tokens stay in memory and are never written or logged; only the resulting percentages, plan names and reset times are kept in Herdr's `shared.json` for the usage panel. These are the endpoints the agents use themselves, not documented public APIs, so a service change can break a meter (it then shows an error, never wrong numbers).
- **Scan ports and log sources** every 4 seconds with `python3`, `ss` or `lsof` and `ps`, and `docker ps`. The scan checks the process and its parents for `HC_TERMINAL_ID`. It checks where stdout and stderr go, including when a parent process forwards them. Clicking a row can run `tail -F`, `docker logs --follow`, or `docker compose logs -f` in a Herdr terminal. The browser button runs `xdg-open` on Linux and `open` on macOS.
- **Run an editor when you pick it** from the menu, the preview's split button or the tree's hover button: the editor's command line tool (from inside `/Applications/<app>.app` or `~/Applications` on macOS, or on `PATH`: `zed`, `zeditor`, `code`, `cursor`, `subl`, `idea`, `webstorm`, `pycharm`, `nvim`), `open` (`xdg-open` on Linux). Neovim opens in a new Herdr tab. Files looks for the editors once at start and every 10 minutes with one `sh -c`, and shares the list with the menu. Copy path writes to the clipboard.
- **List repo files for the find field** with `git ls-files --cached --others --exclude-standard` (`find` outside git), once per folder until the folder watch sees a change.
- **Read pull requests** with `gh` in each worktree. The full view gets check, review, and conversation data plus the first 50 inline threads. Background refreshes use a smaller PR query and a compact inline-thread query. The mod uses the logged-in GitHub username to exclude your comments from the new count and notices. It sends tasks or runs GitHub write commands when you choose those actions.
- **Deliver desktop notices** through `terminal-notifier` on macOS or `notify-send` on Linux. A click runs the navigation commands through `herdr-app do`. The system may show notification text on a locked screen, depending on your settings.
- Rename tabs (`tab.rename`) that have an agent in them and nobody else named, with that agent's terminal title.

## Limits

- Host processes need a Herdr terminal ID to appear. Docker containers appear through Docker's own port list.
- Host process ports 32768 and up are left out. Docker can publish a port in that range and still appear.
- This computer only: spaces on other machines don't show their servers yet.
- GitHub Copilot usage isn't supported yet.
- The right-click menu and opening review comments in a local editor work on macOS and Linux, for spaces on this computer only.
- A new tab stays numbered until its agent provides a task label or a meaningful terminal title.

## License

MIT (`LICENSE`). Mods copied from Herdr's spaces, agents, workspace-status, files, changes, menu and tabs keep Herdr's Apache License 2.0 (`LICENSE-APACHE`). [Herdr](https://herdr.dev)
