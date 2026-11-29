# Plan: A better file viewer and one-step open in an editor

**Status:** Accepted
**Checked:** Passed 2026-11-29 (01672c611af3)
**Date** 2026-11-29
**Scope** Small to medium. `mods/files-open/` and `mods/open-with/`. `mods/changes-open/` is unchanged.

## Goal

Make Files the place to find, read and open a repo's files: find any file quickly, preview it without losing your place, and open it in the editor of your choice at the line you are reading.

## Requirements

- R1. Find a file quickly without scrolling a long tree.
- R2. Know where you are: the repo, the branch, and the path of the open file.
- R3. Preview a file without losing your place in the tree.
- R4. Open a file in a chosen editor in one step, at the line you clicked in the preview.
- R5. Support more editors than Zed and VS Code, and hide or dim the ones that aren't installed.

## Current state

- Files is rooted at the pane's `cwd`, not the git top, so a pane in a subfolder shows only part of the repo. `mods/files-open/main.js:77`.
- Opening a file replaces the tree with the preview. `←` restores the tree, but not its scroll position. `mods/files-open/main.js:179`.
- There is no search and no keyboard navigation.
- Opening a file needs a right-click and the `open-with` menu. That menu knows only Zed and VS Code, opens at the top of the file, and doesn't remember your choice. `mods/open-with/main.js`.
- A mod can't import another mod's code (`RECIPE.md:50`), and `open-with` only runs while its popup is open, so nothing knows the installed editors ahead of time.
- The preview's `EditorState` can't report a scroll position; it can report the cursor (`selected_range()`). `gpui-kit.d.ts:21573`.

## Decisions

- **D1. Root at the git top.** Root Files at `git rev-parse --show-toplevel` (keep `cwd` outside git), and open the tree down to the pane's `cwd` on first load. The header shows `repo · branch`. A chip under the search field says which folder the pane is in. Keep the existing `A`/`M` letters on files, and add nothing more for git.
- **D2. Find field.** The field sits under the header; press `/` while the panel has focus. It matches file names in folders already loaded, then searches `git ls-files --cached --others --exclude-standard` (with `find` outside git, except on local Windows, where it searches only loaded folders), up to 500 results. Results are a flat list: the folder dimmed, then the name with the match highlighted. ↑/↓ move, Enter previews, `Ctrl/Cmd+Enter` opens in the editor, and Esc clears the field.
- **D3. Preview keeps your place.** While a preview shows, the tree stays rendered under the same `id("files-tree")` and is only hidden with `.hidden()`, so its scroll position and selected row are kept as they are; `←` or Esc shows it again. The header shows the path from the root, the line count and the language, then an **Open in <editor>** split button (D4).
- **D4. Split button and remembered editor.** In the preview header, clicking the main part opens the file in the last editor used. The ▾ part opens the menu. The menu lists the installed editors, then Neovim in a new tab, the default app, the containing folder, and Copy path (relative to the root). Store the last-used editor in `setShared("openWith.editor", id)`, starting with the first installed one.
- **D4a. One editor table, published.** The editor table and detection move into `files-open`, which is always in the layout: at init (and every 10 min) it runs one `sh -c` detection and publishes `setShared("openWith.editors", {at, editors: [{id, name, installed, bin}]})`. `files-open` builds the argv itself from `bin` and the table (D5). `open-with` stops detecting: it draws its menu from `shared("openWith.editors")` and builds the argv from the same `bin`. It keeps its current Zed/VS Code detection only as a fallback when the shared list is missing or older than 20 minutes (`shared` persists, so a layout without `files-open` would otherwise read a stale list). The argv rules for each editor live in one function, copied into both mods, with a comment in each pointing at the other.
- **D5. Open at the line.** Editors open the file at the cursor line of the preview: count the newlines in `value()` before `selected_range().start`, plus 1. With no click in the preview, and from the tree or search, line 1. The window is the file's root.

  | Editor | Found by | Command |
  | --- | --- | --- |
  | Zed | `zed`, `zeditor`, `Zed.app` | `zed <root> <path>:<line>` |
  | VS Code | `code`, `Visual Studio Code.app` | `code <root> -g <path>:<line>` |
  | Cursor | `cursor`, `Cursor.app` | `cursor <root> -g <path>:<line>` |
  | Sublime Text | `subl`, `Sublime Text.app` | `subl <root> <path>:<line>` |
  | JetBrains (IDEA, WebStorm, PyCharm) | `idea`, `webstorm`, `pycharm`; on macOS also `IntelliJ IDEA*.app`, `WebStorm.app`, `PyCharm*.app` `Contents/MacOS/<name>` | `<cli> <root> --line <line> <path>` |
  | Neovim | `nvim` | `run("terminal.open", {argv: ["nvim", "+<line>", path], folder: root, place: "tab"})` |

  Detection checks the CLI names on every platform, and the app bundles too on macOS.

  An editor that isn't installed is shown dimmed with `not installed`. JetBrains shows only the IDEs that are found.
- **D6. Hover to open in the tree.** Hovering a file row shows a small `<editor> ↗` button that opens the file in the last-used editor. Right-click still opens the full menu.

## Implementation steps

1. `files-open`: root at the git top, open down to `cwd`, and the header and folder chip (D1). Done when C1 passes.
2. `files-open`: the find field, the repo-wide search and its keys (D2). Done when C2 passes.
3. `files-open`: a preview that keeps the tree's place, and the preview header (D3). Done when C3 passes.
4. `files-open`: the editor table, detection and `openWith.editors` (D4a, D5). `open-with`: the menu drawn from the shared list, the line argument, Neovim through `tab.new`, Copy path (`cx.write_to_clipboard`) and the remembered editor (D4, D5). Done when C4 and C5 pass.
5. `files-open`: the split button in the preview, the hover button in the tree, and `Ctrl/Cmd+Enter`, each running the editor itself from `openWith.editors` (D4, D4a, D6). Update `README.md` and `RECIPE.md`. Done when C6 passes.

## Risks

- **Big repos.** `git ls-files` can be slow in a huge repo. Run it once per root, cache the result, and refresh it on the folder watch.
- **Cursor, not scroll.** The preview can't report what's scrolled into view, only the cursor. The menu's header says `Open at line N in`, so you can see which line it will use.
- **Editor CLIs.** Each needs its CLI installed or found in its app bundle. Detect them with one `sh -c`, as `open-with` does now.
- **Remote spaces and Windows.** Files on another machine, or on local Windows, still can't open in local programs (`mods/files-open/main.js:133`). The split button, the hover button and `Ctrl/Cmd+Enter` are hidden there, as the menu is now.
- **Cursor in a read-only editor.** D5 assumes a click in the `readonly` preview moves the cursor. If it doesn't, use line 1 and note it as a deviation.

## Test plan

- Run `herdr-app check` on `files-open` and `open-with`, then switch to `main-custom`.
- Use a pane in a subfolder of a repo, a large repo, and a non-git folder.
- Open from the tree, the search results and the preview in each installed editor, and check the line number.

## Conformance checklist

- [ ] C1. Files starts at the git top, opened down to `cwd`, with `repo · branch` and the folder chip. (D1, step 1)
- [ ] C2. `/` focuses the find field. A file in an unopened folder is found. ↑/↓, Enter, `Ctrl/Cmd+Enter` and Esc work. (D2, step 2)
- [ ] C3. Returning from a preview restores the scroll position and the selected row. (D3, step 3)
- [ ] C4. Each installed editor opens the file at the preview's cursor line (line 1 from the tree) in the project's window, and missing ones are dimmed. (D5, step 4)
- [ ] C5. Neovim opens in a new tab of the space, and Copy path copies the relative path. (D4, step 4)
- [ ] C6. The split button and the hover button use the last-used editor, and the choice survives a restart. The check passes and both docs match. (D4, D6, step 5)
