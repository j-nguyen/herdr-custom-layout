import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { badgeTone } from "./pr.mjs";

// Shared by the tree's rows: the lines in front of a row and the 20px icon tiles.

// A row's place in the tree, one mark per level: "├" and "└" are a child (more follow, or the last),
// "│" a level whose branch goes on below and " " one that is over. The lines meet the row's middle.
// `h`: the row's height; the elbows meet its middle. Each level costs GUIDE_W + GUIDE_GAP px.
const GUIDE_W = 8;
const GUIDE_GAP = 3;
export const GUIDE_STEP = GUIDE_W + GUIDE_GAP;
export function guides(marks, t, h = 28) {
  const mid = h / 2;
  return marks.map((m) => {
    if (m === "└") return div().self_start().w(GUIDE_W).h(mid).mr(GUIDE_GAP).flex_none().border_l(1).border_b(1).border_color(t.input).rounded_bl(5);
    if (m === "├") {
      return div().relative().w(GUIDE_W).h_full().mr(GUIDE_GAP).flex_none().border_l(1).border_color(t.input)
        .child(div().absolute().left(0).top(mid - 0.5).w(GUIDE_W).h(1).bg(t.input));
    }
    if (m === "│") return div().w(GUIDE_W).h_full().mr(GUIDE_GAP).flex_none().border_l(1).border_color(t.input);
    return div().w(GUIDE_W).mr(GUIDE_GAP).flex_none();
  });
}

// The box of a tree row that takes the hover and selected background: the guides stay outside it,
// so the highlight starts just before the tile, at the same distance from the lines on every level.
export function slot(marks, h) {
  return h_flex().h(h).flex_1().min_w(0).pl(marks.length ? 4 : 8).pr(8).rounded(8).items_center();
}

// The row: its guides, then the highlighted `box` (from slot()).
export function treeRow(t, marks, h, box) {
  return h_flex().h(h).flex_none().items_center()
    .when(marks.length > 0, (el) => el.pl(19))
    .children(guides(marks, t, h))
    .child(box);
}

// The marks of the `i`th of `n` children whose parent's own marks are `prefix`.
export const branch = (prefix, i, n) => [...prefix, i === n - 1 ? "└" : "├"];
// What a child's own children take as their prefix.
export const carry = (prefix, i, n) => [...prefix, i === n - 1 ? " " : "│"];

// A 20px tile with a stroke icon from this mod's folder.
export function tile(t, name, color) {
  return h_flex().size(20).flex_none().rounded(5).bg(t.raised).items_center().justify_center()
    .child(svg(`mods/agents-servers/${name}.svg`).size(12).flex_none().text_color(color ?? t.muted));
}

export const KIND_ICON = { web: "globe", dev: "zap", api: "braces", db: "database", docker: "box", process: "terminal" };

// Keep the program's recognizable logo in a consistent, legible badge.
export function agentIcon(p, size, color) {
  const path = p?.icon ?? "icons/agent.svg";
  return !p?.icon || p.tint ? svg(path).size(size).flex_none().text_color(color)
    : image(path).w(size).h(size).flex_none();
}

export function agentLogo(p, t, size = 20) {
  return h_flex().size(size).flex_none().rounded(5).bg(t.raised).items_center().justify_center()
    .child(agentIcon(p, size - 6, t.foreground));
}

// Jump keeps the corner dot for the agent's state.
export function agentTile(p, t, status, size = 20) {
  if (!status) return agentLogo(p, t, size);
  const color = status === "blocked" ? t.blocked : status === "working" ? t.working : status === "done" ? t.done : t.idle ?? t.dim;
  return div().relative().size(size).flex_none()
    .child(agentLogo(p, t, size))
    // No ring around the dot: a ring in one color looks wrong on a hovered or selected row.
    .child(div().absolute().right(-2).bottom(-2).size(9).rounded(5).bg(color));
}

export function pullRequestPill(t, id, pr, open) {
  const color = t[badgeTone(pr)];
  return h_flex().id(`pr-pill-${id}`).h(18).px(6).gap(4).flex_none().items_center().rounded(5)
    .bg(color + "26").text_color(color).text_size(10.5).font_semibold().cursor_pointer()
    .when(Boolean(pr.stale), el => el.opacity(0.55))
    .tooltip(`Open pull request #${pr.number}`).hover(s => s.bg(color + "42"))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); open(cx); })
    .child(div().size(5).rounded(3).bg(color)).child(`#${pr.number}`);
}
