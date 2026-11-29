// Jump: one popup to reach any space, worktree, agent or server. The sidebar builds the items when
// `agents-servers.jump` arrives (a key or the palette) and opens this mod as a dialog with them in its
// props; this copy only filters and goes. Type to filter, ↑/↓ and Enter to go, Esc to leave.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { run, props, closeOverlay } from "herdr";
import { tile, agentTile, KIND_ICON } from "./ui.js";
import { badge } from "./spaces.js";
import { openLogs } from "./servers.js";

// Sections in the order they show. An item: { id, section, label, detail, words, status?, program?,
// kind?, space?: { id, name }, main?, target: { run } | { logs } | { error } }.
const SECTIONS = [
  { id: "needs", label: "Needs you" },
  { id: "agents", label: "Agents" },
  { id: "servers", label: "Servers" },
  { id: "spaces", label: "Spaces and worktrees" },
];
const STATUS_WORD = { working: "working", blocked: "needs you", done: "done", idle: "idle" };

// Every word typed must start a word of the item, or appear inside its label.
function matches(item, words) {
  const label = item.label.toLowerCase();
  const all = item.words.toLowerCase();
  return words.every((w) => label.includes(w) || all.split(/[\s/·:._-]+/).some((x) => x.startsWith(w)));
}

export class Jump {
  constructor(cx) {
    this.items = props()?.jump ?? [];
    this.query = "";
    this.at = 0;
    this.error = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Jump to a space, worktree, agent or port…" });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.shown()[this.at], cx));
    this.input.focus();
    // The dialog takes the keyboard after its first frame; ask again once it has.
    cx.timer.after(300, () => this.input.focus());
  }

  close() {
    this.input.release?.();
    closeOverlay(props().overlay);
  }

  // The items that match, in section order.
  shown() {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = words.length ? this.items.filter((x) => matches(x, words)) : this.items;
    return SECTIONS.flatMap((s) => hit.filter((x) => x.section === s.id));
  }

  go(item, cx) {
    if (!item) return;
    const target = item.target;
    if (target.error) {
      this.error = target.error;
      cx.notify();
      return;
    }
    this.close();
    if (target.run) run(target.run.name, target.run.args);
    else if (target.logs) cx.spawn(async (cx) => { try { await openLogs(target.logs.key, target.logs.command, target.logs.cwd, cx); } catch {} });
  }

  icon(item, t) {
    if (item.program !== undefined) return agentTile(item.program, t, item.status);
    if (item.kind) return tile(t, KIND_ICON[item.kind] ?? "terminal");
    if (item.space && item.main === undefined) return badge(item.space, t, 20);
    return tile(t, item.main ? "git-commit" : "git-branch");
  }

  row(item, on, t, cx) {
    return h_flex().id(`jump-${item.id}`).h(32).flex_none().mx(4).px(10).gap(10).items_center().rounded(7)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.go(item, cx))
      .child(this.icon(item, t))
      .child(div().flex_initial().min_w(0).truncate().text_color(t.foreground).child(item.label))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(item.detail ?? ""))
      .when(Boolean(item.status && item.status !== "idle"), (el) => el.child(div().flex_none().text_size(11)
        .text_color(t[item.status] ?? t.dim).child(STATUS_WORD[item.status] ?? item.status)));
  }

  render(t, cx) {
    const list = this.shown();
    this.at = Math.max(0, Math.min(this.at, list.length - 1));
    const rows = [];
    // Where each item lands among the list's children; the first of a section scrolls to its title.
    const childAt = [];
    let section = null;
    list.forEach((item, i) => {
      if (item.section !== section) {
        section = item.section;
        rows.push(div().px(14).pt(rows.length ? 10 : 4).pb(4).flex_none().text_size(11).font_semibold()
          .text_color(section === "needs" ? t.blocked : t.dim).child(SECTIONS.find((s) => s.id === section).label));
        childAt.push(rows.length - 1);
      } else childAt.push(rows.length);
      rows.push(this.row(item, i === this.at, t, cx));
    });
    if (!list.length) rows.push(div().px(14).py(10).text_size(12.5).text_color(t.dim).child(this.items.length ? "Nothing matches." : "Nothing to jump to yet."));
    return v_flex().id("jump").track_focus(this.handle).size_full().min_h(0).p(14).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") return this.close();
        if (e.key === "down") this.at = Math.min(this.at + 1, list.length - 1);
        else if (e.key === "up") this.at = Math.max(this.at - 1, 0);
        else return;
        this.scroll.scroll_to_item(childAt[this.at] ?? 0);
        this.error = null;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
        .child(div().id("jump-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .when(Boolean(this.error), (el) => el.child(div().px(4).text_size(12).text_color(t.blocked).child(this.error)))
      .child(v_flex().id("jump-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows));
  }
}
