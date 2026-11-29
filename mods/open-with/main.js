// "Open with" menu for a file or folder, opened as a popup by files-open and
// changes-open with props { path, dir, root, line? }. ↑/↓ move, Enter runs, Esc closes.
// The editors come from files-open, which finds them and publishes shared("openWith.editors").

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, exec, home, notify, run, setShared, shared, theme, window } from "herdr";

// A list older than this is stale: shared persists, and a layout without files-open never refreshes it.
const FRESH = 20 * 60 * 1000;

// Fallback when files-open's list is missing or stale: Zed and VS Code only.
// macOS: the CLI inside the app bundle, so it works without the CLI on PATH.
// Linux: the CLI on PATH.
const FALLBACK = [
  { id: "zed", name: "Zed", apps: ["Zed", "Zed Preview"], bin: "Contents/MacOS/cli", cli: ["zed", "zeditor"] },
  { id: "code", name: "VS Code", apps: ["Visual Studio Code"], bin: "Contents/Resources/app/bin/code", cli: ["code"] },
];

async function findEditor(editor, mac) {
  const candidates = mac
    ? editor.apps.flatMap((app) => [`/Applications/${app}.app/${editor.bin}`, `${home()}/Applications/${app}.app/${editor.bin}`])
    : editor.cli;
  // macOS sh prints any absolute path for `command -v`, even a missing one.
  const script = 'for c; do case $c in /*) [ -x "$c" ] && echo "$c" && exit 0;; *) command -v "$c" && exit 0;; esac; done; exit 1';
  const r = await exec("sh", ["-c", script, "find", ...candidates]).catch(() => null);
  return r?.code === 0 ? r.stdout.trim().split("\n")[0] : null;
}

// The argv rule for each editor. The same function is in mods/files-open/main.js: change both together.
// `line` is null for a folder. With the project folder as well, the editor opens the file in that
// project's window (a new one if it isn't open) instead of the last window.
function editorArgv(id, bin, root, path, line) {
  const project = root && path.startsWith(`${root}/`) ? [root] : [], at = line ? `${path}:${line}` : path;
  if (id === "zed" || id === "subl") return [bin, ...project, at];
  if (id === "code" || id === "cursor") return [bin, ...project, "-g", at];
  if (id === "idea" || id === "webstorm" || id === "pycharm") return [bin, ...project, ...(line ? ["--line", String(line)] : []), path];
  return null;
}

// installed: true, false (not installed) or undefined (still looking).
function items(p, mac, editors) {
  if (!p?.path) return [];
  const parent = p.path.slice(0, p.path.lastIndexOf("/")) || "/";
  const line = p.dir ? null : p.line || 1;
  const list = [];
  for (const e of editors) {
    if (e.id === "nvim") continue;
    const argv = e.installed ? editorArgv(e.id, e.bin, p.root, p.path, line) : null;
    list.push({ label: `Open in ${e.name}`, icon: "square-pen", argv, editor: e.id, missing: e.installed === false });
  }
  const nvim = editors.find((e) => e.id === "nvim");
  // Neovim runs in a new tab of the space.
  if (nvim && !p.dir) list.push({ label: "Open in Neovim (new tab)", icon: "square-pen", run: nvim.installed ? ["terminal.open", { argv: [nvim.bin, `+${line}`, p.path], folder: p.root || parent, place: "tab" }] : null, editor: "nvim", missing: nvim.installed === false, gap: true });
  if (mac) {
    if (!p.dir) list.push({ label: "Open with default app", icon: "file-text", argv: ["open", p.path], gap: !nvim });
    list.push({ label: p.dir ? "Open in Finder" : "Reveal in Finder", icon: "folder", argv: p.dir ? ["open", p.path] : ["open", "-R", p.path], gap: p.dir });
  } else {
    if (!p.dir) list.push({ label: "Open with default app", icon: "file-text", argv: ["xdg-open", p.path], gap: !nvim });
    list.push({ label: p.dir ? "Open folder" : "Open containing folder", icon: "folder", argv: ["xdg-open", p.dir ? p.path : parent], gap: p.dir });
  }
  const relative = p.root && p.path.startsWith(`${p.root}/`) ? p.path.slice(p.root.length + 1) : p.path;
  list.push({ label: "Copy path", icon: "file-text", copy: relative });
  return list;
}

export default class OpenWith extends View {
  init(_props, cx) {
    this.at = 0;
    this.mac = window()?.platform === "macos";
    this.handle = cx.focus_handle();
    this.handle.focus();
    // Only looks for itself when files-open's list is missing or stale.
    this.fallback = null;
    if (!this.shared()) {
      this.fallback = FALLBACK.map((e) => ({ id: e.id, name: e.name, installed: undefined, bin: null }));
      cx.spawn(async (cx) => {
        for (const [i, e] of FALLBACK.entries()) {
          const bin = await findEditor(e, this.mac);
          this.fallback[i] = { id: e.id, name: e.name, installed: Boolean(bin), bin };
        }
        cx.notify();
      });
    }
  }

  shared() {
    const s = shared("openWith.editors");
    return s && Array.isArray(s.editors) && Date.now() - s.at < FRESH ? s.editors : null;
  }

  editors() {
    return this.shared() ?? this.fallback ?? [];
  }

  choose(i, cx) {
    const it = items(props(), this.mac, this.editors())[i];
    if (!it || this.opening !== undefined) return;
    const overlay = props().overlay;
    if (it.copy !== undefined) { cx.write_to_clipboard(it.copy); closeOverlay(overlay); return; }
    if (!it.argv && !it.run) return;
    // The next click on a split button opens in the editor chosen here.
    if (it.editor) setShared("openWith.editor", it.editor);
    if (it.run) { run(it.run[0], it.run[1]); closeOverlay(overlay); return; }
    this.opening = i;
    cx.notify();
    // The menu stays open until the command returns, so a failure can be shown.
    cx.spawn(async () => {
      const r = await exec(it.argv[0], it.argv.slice(1)).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code !== 0) notify({ title: `Couldn't ${it.label.toLowerCase()}`, body: r.stderr?.trim() || undefined, level: "error" });
      closeOverlay(overlay);
    });
  }

  render(cx) {
    const t = theme();
    const p = props(), list = items(p, this.mac, this.editors());
    return v_flex()
      .id("open-with")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      // From a preview, the editors open the file at its cursor line.
      .when(Boolean(p?.line) && !p.dir, (el) => el.child(div().px(8).h(24).flex().items_center().text_size(11).text_color(t.dim).child(`Open at line ${p.line} in`)))
      .children(
        list.map((it, i) => {
          const enabled = Boolean(it.argv || it.run || it.copy !== undefined);
          return v_flex()
            .when(Boolean(it.gap), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
              .id(`ow-${i}`)
              .h(31)
              .px(8)
              .gap(9)
              .rounded(7)
              .items_center()
              .text_color(enabled ? t.foreground : t.dim)
              .when(i === this.at, (el) => el.bg(t.selected))
              .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
              .on_click((_e, cx) => this.choose(i, cx))
              .child(svg(`mods/workspace-chrome/${it.icon}.svg`).size(14).flex_none().text_color(t.muted))
              .child(div().flex_1().truncate().child(it.label))
              .when(it.missing, (el) => el.child(div().text_size(11).text_color(t.dim).child("not installed")))
              .when(this.opening === i, (el) => el.child(div().text_size(11).text_color(t.dim).child("opening…"))));
        }),
      );
  }
}
