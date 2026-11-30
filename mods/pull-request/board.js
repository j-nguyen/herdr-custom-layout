// The Tickets board tab (D8): draws the columns and calls PullRequest methods. It never runs a program.
import { div } from "gpui-kit";
import { Input, h_flex, v_flex } from "gpui-base";
import { COLUMNS } from "./board.mjs";
import { API_TRACKERS } from "./integrations.mjs";
import { button, card, copy, pill, relativeTime } from "./ui.js";

function ticketCard(view, t, entry) {
  const ticket = entry.ticket;
  const selected = view.selectedKey === `${entry.conn}:${ticket?.key}`;
  const el = card(t).id(`ticket-${entry.conn ?? "x"}-${ticket?.key ?? entry.branch}`).cursor_pointer().hover(s => s.bg(t.hover))
    .when(selected, e => e.border_color(t.accent));
  const stop = (action) => (e, cx) => { cx.stop_propagation?.(); action(e, cx); };
  if (!ticket) {
    // F7: untracked work can be linked to a ticket, or turned into one.
    return el.child(copy(entry.pr ? `#${entry.pr.number} · ${entry.pr.title ?? entry.branch}` : entry.branch, t, 12, "foreground").truncate())
      .child(copy(entry.pr ? entry.branch : "branch without a ticket", t, 10, "dim").truncate())
      .child(h_flex().gap(5).flex_wrap()
        .child(button(t, `link-${entry.branch}`, "Link ticket…", stop((_e, cx) => view.startLink(entry.branch, cx))))
        .when(Boolean(entry.pr) && view.canCreateFromPr(), r => r.child(button(t, `from-pr-${entry.branch}`, "Create from PR", stop((_e, cx) => view.createFromPr(entry, cx)), { enabled: !view.creatingFrom?.has(entry.branch) }))))
      .on_click((_e, cx) => entry.pr && view.openUrl(entry.pr.url, cx));
  }
  return el.on_click((_e, cx) => view.selectTicket(entry, cx))
    .when(entry.column === "todo", r => r.child(button(t, `start-${entry.conn}-${ticket.key}`, "▶ Start", stop((_e, cx) => view.startDialog(entry, cx)), { primary: true })))
    .child(h_flex().gap(6).items_center().min_w(0).child(copy(ticket.key, t, 10, "dim").flex_none())
      .child(copy(ticket.title, t, 12, "foreground").flex_1().truncate()))
    .child(h_flex().gap(5).items_center().flex_wrap().min_w(0)
      .when(Boolean(ticket.status), r => r.child(pill(t, ticket.status, "muted")))
      .when(Boolean(entry.pr), r => r.child(pill(t, `#${entry.pr.number}`, "done")))
      .when(Boolean(entry.branch) && !entry.pr, r => r.child(copy(entry.branch, t, 10, "dim").truncate())));
}

function column(view, t, [id, title], entries) {
  // h_full: the card list scrolls in an absolute box, so the column must take the row's height, not its content's.
  return v_flex().id(`board-${id}`).w(250).h_full().flex_none().min_h(0).gap(6).p(8).rounded(8).bg(t.chrome)
    .child(h_flex().gap(6).items_center().child(copy(title, t, 12, "foreground").font_semibold()).child(copy(String(entries.length), t, 11, "dim")))
    .child(div().flex_1().min_h(0).relative().child(v_flex().id(`board-scroll-${id}`).absolute().inset_0().overflow_y_scroll().gap(6)
      .children(entries.map(entry => ticketCard(view, t, entry)))
      .when(!entries.length, el => el.child(copy("Nothing here", t, 11, "dim")))));
}

function toolbar(view, t, board) {
  const open = board?.trackers?.filter(c => !board.canCreate || API_TRACKERS.includes(c.kind)).map(c => view.trackerUrl(c)).find(Boolean);
  return h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
    .child(copy("Tickets", t, 13, "foreground").font_semibold())
    .child(div().flex_1())
    .when(Boolean(view.boardCheckedAt), el => el.child(copy(`checked ${relativeTime(view.boardCheckedAt)}`, t, 10, "dim")))
    .when(board?.kind === "ok" && board.canCreate, el => el.child(button(t, "ticket-new", view.creating ? "Cancel" : "＋ New", (_e, cx) => view.toggleCreate(cx))))
    .when(board?.kind === "ok" && Boolean(open), el => el.child(button(t, "ticket-open", "Open tracker ↗", (_e, cx) => view.openUrl(open, cx))))
    .child(button(t, "board-refresh", view.boardLoading ? "…" : "↻", (_e, cx) => view.loadBoardNow(cx, true), { enabled: !view.boardLoading, hint: "Refresh tickets" }))
    .child(button(t, "board-settings", "⚙", (_e, cx) => view.openSettings({ section: "connections" }, cx), { hint: "Integrations" }));
}

// F7: a search over the tickets that have no branch yet; picking one links the branch to it.
function linkPicker(view, t) {
  const results = view.linkResults();
  return v_flex().gap(6).px(12).py(8).flex_none().border_b(1).border_color(t.border)
    .child(h_flex().gap(6).items_center()
      .child(copy(`Link ${view.linking.branch} to`, t, 11).flex_none())
      .child(div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).h(30).child(view.linkField() ? Input.new(view.linkField()).h(24).w_full().text_size(12) : div()))
      .child(button(t, "link-cancel", "Cancel", (_e, cx) => view.cancelLink(cx))))
    .when(!results.length, el => el.child(copy("No ticket without a branch matches", t, 11, "dim")))
    .children(results.map(entry => h_flex().id(`link-pick-${entry.conn}-${entry.ticket.key}`).gap(6).px(6).py(3).rounded(4).min_w(0).items_center()
      .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => view.linkTo(entry, cx))
      .child(copy(entry.ticket.key, t, 11, "dim").flex_none()).child(copy(entry.ticket.title, t, 12, "foreground").flex_1().truncate())));
}

export function drawBoard(view, t) {
  const board = view.board;
  const updates = board?.updates ?? [];
  const empty = board?.kind === "remote" ? "This space is not in a git repository."
    : board?.kind === "ok" && !board.trackers.length ? "No tracker is chosen for this repo yet." : null;
  return v_flex().id("tickets").size_full().min_h(0).bg(t.background).text_color(t.foreground)
    .child(toolbar(view, t, board))
    .when(view.creating, el => el.child(h_flex().gap(6).items_center().px(12).py(8).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).h(30).child(view.newTicketField() ? Input.new(view.newTicketField()).h(24).w_full().text_size(12) : div()))
      .child(button(t, "ticket-create", "Create", (_e, cx) => view.createTicket(cx), { primary: true, enabled: !view.creatingTicket }))))
    .when(Boolean(view.linking), el => el.child(linkPicker(view, t)))
    .when(Boolean(view.boardNote), el => el.child(copy(view.boardNote, t, 11, "working").px(12).py(5).flex_none()))
    .when(updates.length > 0, el => el.child(v_flex().id("ticket-updates").max_h(160).overflow_y_scroll().gap(4).px(12).py(5)
      .child(copy("Update needs review", t, 11, "working").font_semibold())
      .children(updates.map(item => {
        const enabled = !view.boardLoading && !view.updatePending?.has(item.branch);
        return h_flex().gap(6).items_center().flex_wrap()
          .child(copy(`${item.key} · ${item.status}`, t, 11, "foreground"))
          .child(button(t, `check-update-${item.branch}`, "Check update", (_e, cx) => view.reviewWriteback(item, false, cx), { enabled }))
          .child(button(t, `retry-update-${item.branch}`, "Retry update", (_e, cx) => view.reviewWriteback(item, true, cx), { enabled }));
      }))))
    .when(Boolean(board?.errors?.length), el => el.child(v_flex().px(12).py(5).gap(2).flex_none()
      .children(board.errors.map(error => copy(`${error.name}: ${error.message}`, t, 11, "blocked").whitespace_normal()))))
    .when(Boolean(empty), el => el.child(v_flex().p(12).gap(8).child(copy(empty, t, 12))
      .when(board?.kind === "ok", r => r.child(button(t, "board-choose", "Choose trackers", (_e, cx) => view.openSettings({ section: "repos" }, cx), { primary: true })))))
    .when(!board, el => el.child(copy("Loading tickets…", t, 12).p(12)))
    .when(board?.kind === "ok" && board.trackers.length > 0, el => el.child(h_flex().id("board-columns").flex_1().min_h(0).gap(8).p(12).items_stretch().overflow_x_scroll()
      .children(COLUMNS.map(spec => column(view, t, spec, board.columns[spec[0]])))));
}
