// The Ticket panel (A4): one ticket, its pull request and the buttons for it. Draws and calls PullRequest methods only.
import { div } from "gpui-kit";
import { h_flex, Scrollbar, TextView, v_flex } from "gpui-base";
import { mergeAction, reviewFeedback } from "./actions.mjs";
import { STATE, button, card, checkResult, copy, label, mergeBanner, mergeControls, pill, relativeTime, words } from "./ui.js";
import { summary } from "./data.mjs";

const toggle = (t, id, text, on, action) => button(t, id, `${on ? "☑" : "☐"} ${text}`, action);

function markdown(view, t, id, body) {
  return TextView.markdown(id, body).w_full().min_w(0).text_size(12).text_color(t.foreground)
    .raw_html(false).selectable(true).scrollable(false).on_link_click((url, cx) => view.openUrl(url, cx));
}

function ticketDetails(view, t) {
  const details = view.ticketDetails;
  const ticket = details?.ticket;
  const comments = details?.comments;
  return v_flex().gap(8)
    .when(Boolean(ticket), el => el.child(card(t).child(label(t, "Description"))
      .child(ticket.body ? markdown(view, t, `ticket-body-${ticket.key}`, ticket.body) : copy("No description", t, 11))))
    .when(Array.isArray(comments), el => el.child(v_flex().gap(6).child(label(t, "Ticket comments"))
      .when(!comments.length, r => r.child(copy("No comments", t, 11)))
      .children(comments.map(comment => card(t)
        .child(h_flex().gap(6).items_center()
          .child(copy(comment.author || "Unknown author", t, 11, "foreground").font_semibold())
          .when(Boolean(comment.createdAt), r => r.child(copy(relativeTime(comment.createdAt), t, 10, "dim"))))
        .child(markdown(view, t, `ticket-comment-${comment.id}`, comment.body))))
      .when(Boolean(details.next) && !details.loading && !details.error, r => r.child(button(t, "ticket-more-comments", "Load more comments", (_e, cx) => view.loadTicketDetails(cx, true))))))
    .when(Boolean(details?.loading), el => el.child(copy(ticket ? "Loading comments…" : "Loading ticket details…", t, 11)))
    .when(Boolean(details?.error), el => el.child(v_flex().gap(5)
      .child(copy(details.error, t, 11, "blocked").whitespace_normal())
      .child(button(t, "ticket-details-retry", "Retry", (_e, cx) => view.loadTicketDetails(cx, Boolean(ticket))))));
}

function pullRequest(view, t, data) {
  const w = words(data), pr = data.pr, [state, tone] = pr.isDraft ? ["Draft", "muted"] : STATE[pr.state] ?? [];
  const failing = data.checks.filter(check => check.status === "failed");
  const comments = (data.comments ?? []).filter(comment => reviewFeedback(pr, comment));
  const footer = pr.state === "OPEN" ? { checks: failing, comments } : null;
  const action = pr.state === "OPEN" ? mergeAction(data) : null;
  const banner = mergeBanner(t, pr, w);
  const status = summary(pr, data.checks);
  const options = view.mergeOptions;
  return v_flex().gap(8)
    .child(card(t)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(copy(`${w.Noun} ${w.ref}${pr.number}`, t, 12, "foreground").font_semibold().flex_none())
        .when(Boolean(state), el => el.child(pill(t, state, tone)))
        .child(div().flex_1())
        .when(Boolean(pr.url), el => el.child(button(t, "ticket-open-pr", `${w.host} ↗`, (_e, cx) => view.openUrl(pr.url, cx)))))
      .child(copy(pr.title ?? "", t, 12, "foreground").whitespace_normal())
      .when(status.total > 0, el => el.child(h_flex().gap(6).items_center().child(label(t, "Checks")).child(checkResult(t, status))))
      .when(failing.length > 0, el => el.children(failing.slice(0, 5).map(check => copy(`⊗ ${check.name}`, t, 11, "blocked").truncate())))
      .when(comments.length > 0, el => el.child(copy(`${comments.length} open review ${comments.length === 1 ? "comment" : "comments"}`, t, 11))))
    .when(Boolean(banner), el => el.child(banner))
    .when(Boolean(footer && (footer.checks.length || footer.comments.length)), el => el.child(view.sendButton(t, data, "ticket-all", footer, { primary: true, full: true })))
    .when(Boolean(view.menu), el => el.child(view.picker(t, data)))
    .when(Boolean(action), el => el.child(card(t)
      .child(h_flex().gap(6).flex_wrap()
        .child(toggle(t, "merge-delete", "Delete branch", options.deleteBranch, (_e, cx) => view.toggleMerge("deleteBranch", cx)))
        .child(toggle(t, "merge-done", "Move the ticket to Done", options.moveDone, (_e, cx) => view.toggleMerge("moveDone", cx)))
        .child(toggle(t, "merge-remove", "Remove worktree after merge", options.removeWorktree, (_e, cx) => view.toggleMerge("removeWorktree", cx))))
      .child(mergeControls(view, t, data, Boolean(view.current?.error)))));
}

export function drawTicket(view, t) {
  const item = view.ticketItem, entry = item?.entry, selected = item?.selected;
  const data = view.current?.data;
  const trackerTicket = view.ticketDetails?.ticket;
  const lookup = view.ticketPrLookup;
  const linkedPr = entry?.pr ?? lookup?.pr;
  const title = trackerTicket?.title ?? entry?.title ?? selected?.key;
  const url = trackerTicket?.url ?? entry?.url;
  const scrollId = selected ? `ticket-scroll-${selected.conn}-${selected.key}` : "ticket-scroll";
  return v_flex().id("ticket").size_full().min_h(0).min_w(0).rounded(9).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(38).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(copy("Ticket", t, 13, "foreground").font_semibold())
      .when(Boolean(selected), el => el.child(copy(selected.key, t, 11, "dim")))
      .when(Boolean(entry?.status), el => el.child(pill(t, entry.status, "muted")))
      .child(div().flex_1())
      .when(Boolean(url), el => el.child(button(t, "ticket-open-tracker", "Open ↗", (_e, cx) => view.openUrl(url, cx), { hint: "Open the ticket in its tracker" }))))
    .when(Boolean(view.actionNote), el => el.child(copy(view.actionNote, t, 11, "working").px(12).py(5).flex_none()))
    .child(div().flex_1().min_h(0).min_w(0).relative()
      .child(v_flex().id(scrollId).absolute().inset_0().overflow_scroll()
        .child(v_flex().w_full().min_w(0).flex_none().overflow_x_hidden().p(12).pr(17).gap(8)
          .when(!selected, el => el.child(copy("Select a ticket on the Tickets board.", t, 12)))
          .when(Boolean(selected), el => el.child(copy(title, t, 14, "foreground").font_semibold().whitespace_normal())
            .child(h_flex().gap(6).flex_wrap()
              .when(Boolean(view.ticketSpace), r => r.child(button(t, "ticket-go", "Go", (_e, cx) => view.goToWorktree(cx), { hint: "Jump to the worktree" })))
              .when(Boolean(linkedPr?.url) && data?.kind !== "pr", r => r.child(button(t, "ticket-linked-pr", `${linkedPr.ref === "!" ? "MR !" : "PR #"}${linkedPr.number} ↗`, (_e, cx) => view.openUrl(linkedPr.url, cx))))
              .when(Boolean(view.ticketSpace), r => r.child(button(t, "ticket-pr-panel", "Open PR panel", (_e, cx) => view.openPrPanel(cx)))))
            .when(!entry?.branch && !entry?.pr, r => r.child(copy("Use Start on the board to begin work.", t, 11)))
            .when(Boolean(entry?.branch), r => r.child(copy(entry.branch, t, 11, "dim").whitespace_normal()))
            .when(!linkedPr && Boolean(lookup?.loading), r => r.child(copy("Checking for a pull request…", t, 11)))
            .when(!linkedPr && Boolean(lookup?.error), r => r.child(copy(lookup.error, t, 11, "blocked").whitespace_normal()))
            .child(ticketDetails(view, t))
            .when(Boolean(view.ticketNote), r => r.child(copy(view.ticketNote, t, 11, "blocked")))
            .when(data?.kind === "pr", r => r.child(pullRequest(view, t, data)))
            .when(data?.kind === "empty", r => r.child(copy(`No ${words(data).noun} for ${data.branch} yet.`, t, 11))))))
      .child(Scrollbar.vertical(scrollId).mode("always").absolute().inset_0()));
}
