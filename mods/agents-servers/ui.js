import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

// Shared by the tree's rows: the lines in front of a row and the 20px icon tiles.

// A row's place in the tree, one mark per level: "├" and "└" are a child (more follow, or the last),
// "│" a level whose branch goes on below and " " one that is over. The lines meet the row's middle.
// `h`: the row's height; the elbows meet its middle.
export function guides(marks, t, h = 28) {
  const mid = h / 2;
  return marks.map((m) => {
    if (m === "└") return div().self_start().w(9).h(mid).mr(4).flex_none().border_l(1.5).border_b(1.5).border_color(t.input).rounded_bl(6);
    if (m === "├") {
      return div().relative().w(9).h_full().mr(4).flex_none().border_l(1.5).border_color(t.input)
        .child(div().absolute().left(0).top(mid - 1.5).w(9).h(1.5).bg(t.input));
    }
    if (m === "│") return div().w(9).h_full().mr(4).flex_none().border_l(1.5).border_color(t.input);
    return div().w(9).mr(4).flex_none();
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
