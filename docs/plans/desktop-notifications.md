# Plan: Desktop notifications that jump to the agent

**Status:** Accepted
**Date:** 2026-11-29
**Scope:** Typical. A new toast mod `mods/desktop-toast` routes every notification; `agents-servers` posts server-stopped notices.

## Goal
When Herdr is not the focused window, notifications appear as macOS desktop notifications. Clicking one brings Herdr to the
front on the right space, tab and agent or terminal. When Herdr is focused, the in-app toast stays.

## Requirements
- R1: Notify via the desktop with terminal-notifier (Homebrew), only when Herdr is unfocused. Otherwise show the in-app toast.
- R2: A click goes to the right space, tab and agent/terminal and brings Herdr to the front.
- R3: Events: agent blocked / needs you; agent finished; dev server crashed or exited; mod errors (`notify` level error).
**Non-goals:** Linux/Windows desktop notifications; notification buttons (`-action`, unverified); custom sounds or icons.
**Assumptions:**
- `window().active` is false when another app has focus. To check in step 2.
- Herdr still posts its agent toast while its window is in the background (see Risks).
- `herdr-app do <cmd> '<json>'` accepts one JSON object (CLI help: "or one JSON object"). To check in step 2.

## Current state
- Layout root `"toast": "<mod>"` picks the mod that shows Herdr's toasts and every `notify()`. It gets `{title, body, level, icon,
  action, timeout, overlay}`. A mod that sends them to the system closes itself (`~/.config/herdr-app/AGENTS.md:293-299`).
- Herdr plays a sound and posts its own toast for a blocked or finished agent (`AGENTS.md:756-759`): no new agent detection needed.
- The shipped toast runs one `run(action.name, action.args)` on click (`~/.config/herdr-app/mods/toast/main.js:29-32`).
- `window()` has `active` and `visible` (`herdr.d.ts:309-317`). `panes()` + `spaces()` map a terminal to tab and space
  (`servers.js:94-102`). `focused().terminal` (`herdr.d.ts:282`). `agent.focus`, `pane.focus`, `terminal.peek` (`herdr.d.ts:73-86`).
- Mod errors already use `notify` (`open-with/main.js:65`). `findEditor`'s `sh -c` lookup finds binaries (`open-with/main.js:15-22`).
- Servers rescan every 4 s into `this.data = {ports, compose, containers}` (`servers.js:8,68-84`). Ports carry `terminal`, `port`,
  `comm`, `argv` (`scan.py:276`). Docker lists only running containers (`scan.py:368`). `main-custom.json` sets no `toast`.
- A mod can't use another mod's code (`AGENTS.md:41`).

## Decisions
- **D1:** Routing lives in a new toast mod `mods/desktop-toast`, made by `mod.clone {name: "toast", as: "desktop-toast"}`
  (records `cloned_from`). `main-custom.json` root sets `"toast": "desktop-toast"`. *Why:* it sees Herdr's agent toasts and every
  `notify()`, so agent and error events need no new code. *Rejected:* an agent-status watcher in `agents-servers` (duplicates Herdr).
- **D2:** Desktop when `platform === "macos"` and `!(window().active && window().visible)`, for every notification; otherwise the
  shipped toast renders. *Why:* one predictable rule. *Rejected:* a level/action allow-list (leaves Herdr's own errors in-window).
- **D3:** `goSteps(action)` builds the click path for both routes: if `action.args.terminal` is in `panes()`, prepend
  `space.select {id}` and `tab.select {id}`. The in-app click runs the steps with `run`. *Why:* R2 holds even if `agent.focus` or
  `pane.focus` doesn't switch space (unverified); extra selects are harmless. *Rejected:* trusting the action alone.
- **D4:** Desktop: `terminal-notifier -title T -message (body or title) -execute S`, plus `-group herdr.<terminal>` when there is a
  terminal (a newer notice replaces the older). `S`: `<herdr-app> do <name> '<json>'` per step joined by `;`, then
  `/usr/bin/open -b dev.herdr.app`, every value quoted by `shq()`. No `-sound` (Herdr plays one).
  *Rejected:* `-activate` (combining it with `-execute` is unverified; `open -b` is testable in a shell).
- **D5:** Both binaries are found per notification with one `sh -c` lookup in the `findEditor` style. terminal-notifier: `command -v`,
  `/opt/homebrew/bin`, `/usr/local/bin`. herdr-app: `command -v herdr-app`, then `Herdr.app/Contents/MacOS/Herdr` in `/Applications`
  and `~/Applications` (absolute, as `-execute` has a small PATH). Missing or non-zero terminal-notifier: show the in-app toast.
  While sending it renders an empty div and calls `closeOverlay` after `exec` returns, as open-with does (`open-with/main.js:62-67`).
- **D6:** `Servers` posts `notify` when a seen server is missing from 2 successful scans in a row (~8 s; pid-changing reloads pass).
  Keys: `port:<terminal>:<port>`, `svc:<project>/<service>`. Failed scans don't count. No notice after the first scan, when its
  terminal (or Compose `project_terminal`) is `focused().terminal`, when the terminal is gone from `terminals()`, or with no
  terminal and no project. *Why:* the scan can't tell a crash from a stop, so this cuts noise.
  *Rejected:* exit codes from `docker ps -a` (only covers Docker, and changes `scan.py` output, a non-goal in the sidebar plan).
- **D7:** Server notice: `level: "warning"`, title `Server stopped · :5173` or `Compose service stopped · api`, body
  `processLabel · space / tab`. Action: `pane.focus {terminal}` if the terminal has a pane, else `terminal.peek {terminal}` (as in
  `showPort`). For Compose: the live `project_terminal`, else `space.select {id}` of its D2-placed space (sidebar plan), else none.

## Design
### Interfaces
```js
// mods/desktop-toast/main.js
goSteps(action) -> [{ name, args }]; shq(s) -> string; clickScript(herdr, steps) -> string   // D3, D4
async findBins() -> { notifier, herdr }   // D5, null when not found
// mods/agents-servers/servers.js: called in scan() after a successful parse (D6)
watchExits(prevData, nextData)
```
### Boundaries
- `desktop-toast` imports only `herdr`, `gpui-kit` and `gpui-base`. `agents-servers` only calls `notify()` and never runs terminal-notifier.
- Only `shq`-quoted values reach the `-execute` string. Title and body go as separate `exec` args, never through a shell.

## Implementation steps
1. Clone the toast into the repo: `mods/desktop-toast/` (`main.js`, `mod.json` with `cloned_from`, `jsconfig.json`, `gpui-kit.d.ts`),
   then add `goSteps` to the click handler and set the `main-custom.json` root `"toast": "desktop-toast"`. *Done when:* `herdr-app check`
   passes, and clicking an in-app agent toast from another space lands on that agent's space and tab.
2. Desktop route: D2, D4, D5 in `mods/desktop-toast/main.js`. *Done when:* with Herdr in the background, a blocked agent posts a
   desktop notice. Clicking it fronts Herdr on that agent. Without terminal-notifier, the in-app toast shows. Assumptions checked.
3. Server exits: `watchExits` in `mods/agents-servers/servers.js` (D6, D7). *Done when:* killing a vite server in an unfocused
   terminal posts one notice after about 8 s, and Ctrl-C in the focused terminal posts none.
4. Docs: add the `desktop-toast` symlink and check line, `brew install terminal-notifier` and the first-run permission prompt to
   `README.md`. Add a feature bullet, and a `desktop-toast` section to `RECIPE.md`. *Done when:* C10.

## Test plan
- Each step: `herdr-app check mods/desktop-toast` and `herdr-app check mods/agents-servers`; `python3 -m pytest mods/agents-servers/test_scan.py`.
- Manual, Herdr focused: blocked/done agent and an open-with failure show in-app; a click goes to the right space and tab.
- Manual, Herdr in the background or minimized: the same events go to the desktop; a click fronts Herdr on the target.
- Quoting: `clickScript` with a terminal id holding `'` and `;` still passes it as one argument.
- Servers: vite restart (no notice), kill in background terminal (notice), `docker compose stop api` from another terminal (notice),
  tab closed (none), scan error (none), first launch with servers running (none).

## Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| Herdr posts no agent toast if the agent is focused but Herdr is in the background | Medium | Check in step 2; else a follow-up adds a watcher |
| Focus mode or denied permission hides desktop notices with no error | Medium | README covers `terminal-notifier -diagnose` and System Settings |
| The empty overlay flashes while terminal-notifier runs | Low | Render nothing; `exec` takes tens of ms |
| `compose down` from a different terminal posts notices | Low | Accepted (D6); grouping limits it to one per service |

## Open questions
None. Resolved:
- **Q1 (resolved 2026-11-29):** Desktop notices stay in Notification Center after you go back to Herdr. *Answer:* leave them.
  Herdr does not run `terminal-notifier -remove` on focus.

## Conformance checklist
- [ ] C1: `layouts/main-custom.json` root has `"toast": "desktop-toast"`, and `mods/desktop-toast/mod.json` records `cloned_from` toast (D1, step 1)
- [ ] C2: In-app and desktop clicks both use `goSteps`: `space.select` and `tab.select` come before the action when the terminal has a pane (D3, step 1-2)
- [ ] C3: Desktop only on macOS when `!(active && visible)`. Otherwise the shipped toast renders unchanged (D2, step 2)
- [ ] C4: The terminal-notifier argv has `-title`, `-message`, `-execute`, and `-group herdr.<terminal>` only with a terminal, with no `-sound` (D4, step 2)
- [ ] C5: The `-execute` script uses absolute herdr-app and `/usr/bin/open -b dev.herdr.app`, and all values go through `shq` (D4, D5, step 2)
- [ ] C6: A missing or failing terminal-notifier falls back to the in-app toast. `closeOverlay` comes only after `exec` returns (D5, step 2)
- [ ] C7: `watchExits` runs only after a successful scan, never on the first one, and needs 2 missed scans (D6, step 3)
- [ ] C8: No server notice when its terminal is focused, gone from `terminals()`, or absent with no Compose project (D6, step 3)
- [ ] C9: Server notices use `level: "warning"` and the D7 action, with `terminal.peek` for a terminal without a pane (D7, step 3)
- [ ] C10: README has the symlink, check line, `brew install terminal-notifier` and the permission note. RECIPE describes `desktop-toast` (step 4)
- [ ] C11: `desktop-toast` imports no other mod's files, and `agents-servers` doesn't call terminal-notifier (Boundaries, step 1-3)

## Deviation log

## Noticed along the way
- `servers.js` currently has uncommitted unified-sidebar changes. Step 3 goes on top of them and keeps `placed()` (sidebar D2).
