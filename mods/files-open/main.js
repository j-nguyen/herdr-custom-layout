// A lazy file browser for the focused pane's repo, with find, bounded read-only previews and one-step open in an editor.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, openOverlay, shared, setShared, run, notify, home, layout } from "herdr";
import { matchSegments, rankPaths } from "./search.mjs";

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, RESULTS = 500, INDEX_LIMIT = 200000;
const base = p => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

// The editors Files knows. `cli` names are looked up on PATH on every platform; `apps` are macOS bundles whose
// `inner` program works without the CLI on PATH. JetBrains IDEs are listed only when found.
const EDITORS = [
  { id: "zed", name: "Zed", cli: ["zed", "zeditor"], apps: ["Zed", "Zed Preview"], inner: "Contents/MacOS/cli" },
  { id: "code", name: "VS Code", cli: ["code"], apps: ["Visual Studio Code"], inner: "Contents/Resources/app/bin/code" },
  { id: "cursor", name: "Cursor", cli: ["cursor"], apps: ["Cursor"], inner: "Contents/Resources/app/bin/cursor" },
  { id: "subl", name: "Sublime Text", cli: ["subl"], apps: ["Sublime Text"], inner: "Contents/SharedSupport/bin/subl" },
  { id: "idea", name: "IntelliJ IDEA", cli: ["idea"], apps: ["IntelliJ IDEA*"], inner: "Contents/MacOS/idea", hide: true },
  { id: "webstorm", name: "WebStorm", cli: ["webstorm"], apps: ["WebStorm"], inner: "Contents/MacOS/webstorm", hide: true },
  { id: "pycharm", name: "PyCharm", cli: ["pycharm"], apps: ["PyCharm*"], inner: "Contents/MacOS/pycharm", hide: true },
  { id: "nvim", name: "Neovim", cli: ["nvim"], apps: [] },
];
// One `sh -c` finds them all. Args: id, candidates…, "--", per editor. An absolute candidate is tested with [ -x ]
// (macOS sh answers `command -v` for any absolute path); IFS= keeps spaces in app names while globs still expand.
const DETECT = 'new=1; found=0; for a; do if [ "$a" = -- ]; then new=1; continue; fi; if [ $new = 1 ]; then id=$a; new=0; found=0; continue; fi; [ $found = 1 ] && continue; case $a in /*) p=; IFS=; for f in $a; do [ -x "$f" ] && { p=$f; break; }; done; unset IFS; [ -n "$p" ] || continue;; *) p=$(command -v "$a") || continue;; esac; printf "%s\\t%s\\n" "$id" "$p"; found=1; done; true';

// The argv rule for each editor. The same function is in mods/open-with/main.js: change both together.
// `line` is null for a folder. With the project folder as well, the editor opens the file in that
// project's window (a new one if it isn't open) instead of the last window.
function editorArgv(id, bin, root, path, line) {
  const project = root && path.startsWith(`${root}/`) ? [root] : [], at = line ? `${path}:${line}` : path;
  if (id === "zed" || id === "subl") return [bin, ...project, at];
  if (id === "code" || id === "cursor") return [bin, ...project, "-g", at];
  if (id === "idea" || id === "webstorm" || id === "pycharm") return [bin, ...project, ...(line ? ["--line", String(line)] : []), path];
  return null;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.query = ""; this.at = 0; this.rev = 0; this.typing = false; this.hover = null; this.selected = null;
    this.handle = cx.focus_handle(); this.treeScroll = ScrollHandle.new(); this.resultsScroll = ScrollHandle.new();
    this.find = InputState.new({ placeholder: "Find files  ( / )" });
    this.find.on("change", (_e, cx) => { this.query = this.find.value(); this.at = 0; cx.notify(); });
    this.find.on("submit", (e, cx) => this.pickResult(Boolean(e?.secondary), cx));
    this.find.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.find.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.detect(cx);
    cx.timer.every(600000, cx => this.detect(cx));
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  // Finds the installed editors once and publishes them for every mod (open-with draws its menu from this).
  detect(cx) {
    const platform = window()?.platform;
    if (platform === "windows") { setShared("openWith.editors", { at: Date.now(), editors: [] }); return; }
    const mac = platform === "macos", args = [];
    for (const e of EDITORS) {
      const apps = mac ? e.apps.flatMap(app => [`/Applications/${app}.app/${e.inner}`, `${home()}/Applications/${app}.app/${e.inner}`]) : [];
      args.push(e.id, ...e.cli, ...apps, "--");
    }
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", DETECT, "detect", ...args]).catch(() => null);
      if (!r || r.code !== 0) return;
      const found = {};
      for (const line of r.stdout.split("\n")) { const [id, ...p] = line.split("\t"); if (id && p.length) found[id] = p.join("\t"); }
      setShared("openWith.editors", { at: Date.now(), editors: EDITORS.filter(e => found[e.id] || !e.hide).map(e => ({ id: e.id, name: e.name, installed: Boolean(found[e.id]), bin: found[e.id] ?? null })) });
      cx.notify();
    });
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try {
        while (this.context === context) {
          await watchFolder(root);
          if (this.current(context)) { this.indexStale = true; this.refresh(cx); }
        }
      }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const root = this.root, entries = await directory(path ? `${root}/${path}` : root, context.on);
    if (!this.current(context) || this.root !== root || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    this.rev++;
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file, root: this.root });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.cwd = cwd; this.root = saved?.root ?? null; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.opened = Boolean(saved); this.isGit = false; this.branch = null; this.index = null; this.indexStale = false; this.indexing = false; this.rev++;
      this.query = ""; this.find.set_value(""); this.at = 0; this.hover = null; this.selected = null;
      this.pending = new Set(); this.marks = {}; this.show(null); this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file && this.root) this.show(saved.file, cx);
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        // Root at the git top so the whole repo shows; outside git the pane's folder is the root.
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const git = top?.code === 0 ? top.stdout.trim() : null, root = git || cwd;
        if (this.root !== root) { this.root = root; this.entries = new Map(); this.index = null; this.watched = null; this.rev++; }
        this.isGit = Boolean(git);
        // First load: open the tree down to the pane's folder.
        if (!this.opened) {
          this.opened = true;
          const where = cwd.replace(/\\/g, "/"), rel = where.startsWith(`${root}/`) ? where.slice(root.length + 1) : "";
          let path = "";
          for (const part of rel.split("/").filter(Boolean)) { path = path ? `${path}/${part}` : part; this.folders.add(path); }
        }
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const marks = {};
        let branch = null;
        if (git) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${git}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
          const name = await exec("git", ["--no-optional-locks", "branch", "--show-current"], { cwd: root, on }).catch(() => null);
          branch = name?.code === 0 ? name.stdout.trim() : "";
          if (!branch) {
            const sha = await exec("git", ["--no-optional-locks", "rev-parse", "--short", "HEAD"], { cwd: root, on }).catch(() => null);
            branch = sha?.code === 0 ? sha.stdout.trim() : null;
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.branch = branch; this.error = null; this.watch(root, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  // Lists every file once per root (cached; the folder watch marks it stale) for the find field.
  loadIndex(cx) {
    if (this.indexing || !this.root || (this.index && !this.indexStale)) return;
    // Local Windows has no sh: find searches the loaded folders only.
    if (!this.on && window()?.platform === "windows") { this.index = []; return; }
    const context = this.context, root = this.root, on = this.on, git = this.isGit;
    this.indexing = true;
    cx.spawn(async cx => {
      try {
        const r = git
          ? await exec("git", ["--no-optional-locks", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, on, timeout: 120000 })
          : await exec("sh", ["-c", 'cd "$1" && find . -type f ! -path "./.git/*" -print0', "find", root], { on, timeout: 120000 });
        if (this.current(context) && this.root === root) {
          this.index = r.code === 0 ? r.stdout.split("\0").filter(Boolean).slice(0, INDEX_LIMIT).map(p => p.replace(/^\.\//, "")) : [];
          this.indexStale = false; this.rev++;
        }
      } catch { if (this.current(context)) this.index = []; }
      finally { if (this.context === context) this.indexing = false; cx.notify(); }
    });
  }

  // Rank loaded files and the index together, keeping string paths for selection and preview.
  results() {
    const id = `${this.query.toLowerCase()}|${this.rev}`;
    if (this.memo?.id === id) return this.memo.list;
    const loaded = [];
    for (const [prefix, entries] of this.entries) for (const e of entries) if (!e.dir) loaded.push(prefix ? `${prefix}/${e.name}` : e.name);
    const ranked = rankPaths(loaded, this.index ?? [], this.query, RESULTS);
    const list = ranked.map(match => match.path);
    this.memo = { id, list, ranges: ranked.map(match => match.ranges) };
    return list;
  }

  pickResult(secondary, cx) {
    const path = this.results()[this.at];
    if (!path) return;
    if (secondary) this.openEditor(path, 1);
    else { this.show(path, cx); this.handle.focus(); }
    cx.notify();
  }

  toggle(path, cx) {
    this.rev++;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Files on another machine, or on local Windows, can't be opened by this computer's programs.
  canOpen() {
    return !this.on && window()?.platform !== "windows";
  }

  editors() {
    return shared("openWith.editors")?.editors ?? [];
  }

  // The last editor used, else the first installed one.
  lastEditor() {
    const list = this.editors().filter(e => e.installed), id = shared("openWith.editor");
    return list.find(e => e.id === id) ?? list[0] ?? null;
  }

  openWith(path, dir, line) {
    if (!this.canOpen()) return;
    openOverlay({ mod: "open-with", kind: "popup", width: 240, props: { path, dir, root: this.root, line } });
  }

  // The preview's cursor line: newlines before the cursor, plus 1. Line 1 with no preview or no click.
  cursorLine() {
    if (!this.code) return 1;
    try {
      const at = this.code.selected_range().start, text = this.code.value();
      let line = 1;
      for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
      return line;
    } catch { return 1; }
  }

  // Opens a file (path from the root) in the last-used editor.
  openEditor(path, line) {
    const editor = this.lastEditor();
    if (!editor || !this.canOpen() || !this.root) return;
    const root = this.root, abs = `${root}/${path}`;
    // The argv rule is editorArgv; Neovim runs in a new tab of the space instead.
    if (editor.id === "nvim") { run("terminal.open", { argv: [editor.bin, `+${line}`, abs], folder: root, place: "tab" }); return; }
    const argv = editorArgv(editor.id, editor.bin, root, abs, line);
    if (!argv) return;
    exec(argv[0], argv.slice(1)).catch(e => ({ code: 1, stderr: String(e?.message ?? e) }))
      .then(r => { if (r.code !== 0) notify({ title: `Couldn't open in ${editor.name}`, body: r.stderr?.trim() || undefined, level: "error" }); });
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.meta = null;
    if (!path || !cx) return;
    this.selected = path;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.meta = { lines: text ? text.split("\n").length - Number(text.endsWith("\n")) : 0, lang: LANG[ext] ?? ext };
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Tree scroll lives in treeScroll while the tree is absent from the preview layout; selection stays in this.selected.
  back(cx) {
    this.show(null); cx.notify();
  }

  rows(prefix, depth, out, t, editor) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(this.selected === path, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .on_hover((hovered, cx) => { if (hovered) this.hover = path; else if (this.hover === path) this.hover = null; else return; cx.notify(); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openWith(`${this.root}/${path}`, entry.dir); })
        .child(entry.dir ? svg(`mods/files-open/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files-open/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(!entry.dir && Boolean(editor) && this.hover === path, el => el.child(div().id(`open-${path}`).flex_none().h(20).px(6).flex().items_center().rounded(5).border_1().border_color(t.border).text_size(11).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.raised))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.openEditor(path, 1); })
          .child(`${editor.name} ↗`)))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, editor);
    }
    return out;
  }

  resultRow(path, i, t) {
    const split = path.lastIndexOf("/") + 1, ranges = this.memo.ranges[i];
    const label = (start, end) => {
      const segments = matchSegments(path, ranges, start, end);
      if (segments.length <= 1) {
        const segment = segments[0];
        return div().min_w(0).truncate().when(Boolean(segment?.matched), el => el.font_semibold().text_color(t.accent)).child(segment?.text ?? "");
      }
      return h_flex().min_w(0).truncate().children(segments.map(({ text, matched }) => div().flex_none()
        .when(matched, el => el.font_semibold().text_color(t.accent)).child(text)));
    };
    return h_flex().id(`result-${i}`).h(28).flex_none().px(8).gap(0).items_center().rounded(7).cursor_pointer().when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.at = i; this.show(path, cx); this.handle.focus(); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openWith(`${this.root}/${path}`, false); })
      .when(split > 0, el => el.child(div().min_w(0).overflow_hidden().text_color(t.dim).child(label(0, split))))
      .child(label(split, path.length).flex_none().max_w(260));
  }

  // Click the main part to open in the last editor at the cursor line; ▾ for the full menu.
  splitButton(editor, t) {
    const line = () => this.cursorLine(), abs = () => `${this.root}/${this.file}`;
    return h_flex().flex_none().h(24).rounded(6).border_1().border_color(t.border).items_center().overflow_hidden().text_size(11)
      .child(div().id("open-main").h_full().px(8).flex().items_center().text_color(editor ? t.foreground : t.dim)
        .when(Boolean(editor), el => el.cursor_pointer().hover(s => s.bg(t.hover)))
        .on_click(() => { if (editor) this.openEditor(this.file, line()); })
        .child(editor ? `Open in ${editor.name}` : "No editor found"))
      .child(div().id("open-menu").h_full().px(6).flex().items_center().border_l(1).border_color(t.border).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click(() => this.openWith(abs(), false, line()))
        .child("▾"));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    const t = theme(), previewing = Boolean(this.file), searching = !previewing && Boolean(this.query);
    if (searching) this.loadIndex(cx);
    const results = searching ? this.results() : [];
    const editor = this.canOpen() ? this.lastEditor() : null;
    const where = (this.cwd ?? "").replace(/\\/g, "/"), rel = this.isGit && this.root && where.startsWith(`${this.root}/`) ? where.slice(this.root.length + 1) : "";
    const title = this.root ? `${base(this.root)}${this.branch ? ` · ${this.branch}` : ""}` : "";
    const work = layout()?.children?.find(child => child.id === "work");
    const joined = work?.children?.find(child => child.id === "work-body")?.children?.some(child => child.id === "sheet");
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .when(!joined, el => el.rounded(10).border_1().border_color(t.border))
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        const ctrl = e.modifiers.control || e.modifiers.platform;
        if (e.key === "escape") {
          if (this.typing || (this.query && !previewing)) { this.find.set_value(""); this.query = ""; this.at = 0; this.find.blur(); this.handle.focus(); }
          else if (previewing) this.show(null);
          else return;
        } else if (e.key === "/" && !this.typing) { if (previewing) this.show(null); this.find.focus(); }
        else if ((e.key === "down" || e.key === "up") && searching) {
          const n = this.results().length;
          if (n) { this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n; this.resultsScroll.scroll_to_item(this.at); }
        } else if (e.key === "enter" && ctrl && !this.typing) {
          const path = previewing ? this.file : this.selected;
          if (path) this.openEditor(path, previewing ? this.cursorLine() : 1);
        } else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(previewing, el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.back(cx)).child("←")))
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(title)))
      .when(!previewing, el => el.child(v_flex().flex_none().px(8).pt(8).gap(6)
        .child(div().id("files-find").h(30).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.find).h_full().text_size(12).text_color(t.foreground)))
        .when(Boolean(rel), el => el.child(h_flex().child(div().max_w(300).truncate().px(6).py(1).rounded(4).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(`in ${rel}`))))))
      .when(!previewing && !searching, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.treeScroll).p(6).children(this.rows("", 0, [], t, editor))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(searching, el => el.child(v_flex().id("files-results").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.resultsScroll).p(6).children(results.map((path, i) => this.resultRow(path, i, t)))
        .when(!results.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.indexing || !this.index ? "Searching…" : "No matching files")))
        .when(results.length >= RESULTS, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("Showing the top 500 matches")))))
      .when(previewing, el => el.child(h_flex().h(34).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().child(this.file))
        .when(Boolean(this.meta), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${this.meta.lines} lines · ${this.meta.lang}`)))
        .when(this.canOpen(), el => el.child(this.splitButton(editor, t)))))
      .when(previewing, el => el.child(this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
