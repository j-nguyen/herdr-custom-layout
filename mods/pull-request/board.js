// The Tickets board tab (D8): draws the columns and calls PullRequest methods. It never runs a program.
import { div } from "gpui-kit";
import { Input, Scrollbar, h_flex, v_flex } from "gpui-base";
import { COLUMNS, canStartTicket } from "./board.mjs";
import { API_TRACKERS } from "./integrations.mjs";
import { button, card, copy, pill, relativeTime } from "./ui.js";

const COLUMN_MIN_WIDTH = 188;
const COLUMN_GAP = 8;
const BOARD_PADDING = 12;
const BOARD_MIN_WIDTH = COLUMNS.length * COLUMN_MIN_WIDTH + (COLUMNS.length - 1) * COLUMN_GAP + 2 * BOARD_PADDING;

function ticketCard(view, t, entry) {
  const ticket = entry.ticket;
  const body = ticket.body?.trim().replace(/\s+/g, " ") ?? "";
  const preview = body.length > 150 ? `${body.slice(0, 147).trimEnd()}…` : body;
  const selected = view.selectedKey === `${entry.conn}:${ticket.key}`;
  const el = card(t).id(`ticket-${entry.conn}-${ticket.key}`).cursor_pointer().hover(s => s.bg(t.hover))
    .when(selected, e => e.border_color(t.accent));
  const stop = (action) => (e, cx) => { cx.stop_propagation?.(); action(e, cx); };
  return el.on_click((_e, cx) => view.selectTicket(entry, cx))
    .child(h_flex().gap(6).items_center().min_w(0).child(copy(ticket.key, t, 10, "dim").flex_none())
      .child(copy(ticket.title, t, 12, "foreground").flex_1().truncate()))
    .when(Boolean(preview), r => r.child(copy(preview, t, 11).whitespace_normal()))
    .child(h_flex().gap(5).items_center().flex_wrap().min_w(0)
      .when(Boolean(ticket.status), r => r.child(pill(t, ticket.status, "muted")))
      .when(Boolean(entry.pr?.url), r => r.child(button(t, `pr-${entry.conn}-${ticket.key}`, `${entry.pr.ref === "!" ? "MR !" : "PR #"}${entry.pr.number} ↗`,
        stop((_e, cx) => view.openUrl(entry.pr.url, cx))))))
    .when(Boolean(entry.branch), r => r.child(copy(entry.branch, t, 10, "dim").truncate()))
    .when(canStartTicket(entry), r => r.child(button(t, `start-${entry.conn}-${ticket.key}`, "▶ Start", stop((_e, cx) => view.startDialog(entry, cx)), { primary: true })));
}

function column(view, t, [id, title], entries) {
  const scrollId = `board-scroll-${id}`;
  return v_flex().id(`board-${id}`).flex_1().min_w(COLUMN_MIN_WIDTH).h_full().min_h(0).gap(6).p(8).rounded(8).bg(t.chrome)
    .child(h_flex().flex_none().gap(6).items_center().child(copy(title, t, 12, "foreground").font_semibold()).child(copy(String(entries.length), t, 11, "dim")))
    .child(div().flex_1().min_h(0).relative()
      .child(v_flex().id(scrollId).absolute().inset_0().overflow_scroll()
        .child(v_flex().w_full().min_w(0).flex_none().overflow_x_hidden().pr(8).gap(6)
          .children(entries.map(entry => ticketCard(view, t, entry)))
          .when(!entries.length, el => el.child(copy("Nothing here", t, 11, "dim")))))
      .child(Scrollbar.vertical(scrollId).mode("always").absolute().inset_0()));
}

function boardColumns(view, t, columns) {
  const scrollId = "board-columns";
  // GPUI can redirect wheel deltas on a single-axis scroller. Constrain the row's height instead.
  return div().flex_1().min_w(0).min_h(0).relative()
    .child(div().id(scrollId).absolute().inset_0().overflow_scroll()
      .child(h_flex().size_full().min_w(BOARD_MIN_WIDTH).overflow_y_hidden()
        .gap(COLUMN_GAP).p(BOARD_PADDING).pb(18).items_stretch()
        .children(COLUMNS.map(spec => column(view, t, spec, columns[spec[0]])))))
    .child(Scrollbar.horizontal(scrollId).mode("always").absolute().inset_0());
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
    .when(!board && view.boardLoading, el => el.child(copy("Loading tickets…", t, 12).p(12)))
    .when(board?.kind === "ok" && board.trackers.length > 0, el => el.child(boardColumns(view, t, board.columns)));
}
