// The Ticket panel (A4): one ticket, its pull request and the buttons for it. Draws and calls PullRequest methods only.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { mergeAction, reviewFeedback } from "./actions.mjs";
import { STATE, button, card, checkResult, copy, label, mergeBanner, mergeControls, pill, words } from "./ui.js";
import { summary } from "./data.mjs";

const toggle = (t, id, text, on, action) => button(t, id, `${on ? "☑" : "☐"} ${text}`, action);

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
  const title = entry?.title ?? selected?.key;
  const url = entry?.url;
  return v_flex().id("ticket").size_full().min_h(0).min_w(0).rounded(9).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(38).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(copy("Ticket", t, 13, "foreground").font_semibold())
      .when(Boolean(selected), el => el.child(copy(selected.key, t, 11, "dim")))
      .when(Boolean(entry?.status), el => el.child(pill(t, entry.status, "muted")))
      .child(div().flex_1())
      .when(Boolean(url), el => el.child(button(t, "ticket-open-tracker", "Open ↗", (_e, cx) => view.openUrl(url, cx), { hint: "Open the ticket in its tracker" }))))
    .when(Boolean(view.actionNote), el => el.child(copy(view.actionNote, t, 11, "working").px(12).py(5).flex_none()))
    .child(div().flex_1().min_h(0).min_w(0).relative().child(v_flex().id("ticket-scroll").absolute().inset_0().overflow_y_scroll().p(12).gap(8)
      .when(!selected, el => el.child(copy("Select a ticket on the Tickets board.", t, 12)))
      .when(Boolean(selected), el => el.child(copy(title, t, 14, "foreground").font_semibold().whitespace_normal())
        .child(h_flex().gap(6).flex_wrap()
          .when(Boolean(view.ticketSpace), r => r.child(button(t, "ticket-go", "Go", (_e, cx) => view.goToWorktree(cx), { hint: "Jump to the worktree" })))
          .child(button(t, "ticket-pr-panel", "Open PR panel", (_e, cx) => view.openPrPanel(cx), { enabled: Boolean(entry?.branch) })))
        .when(!entry?.branch, r => r.child(copy("No branch yet. Use Start on the board to begin.", t, 11)))
        .when(Boolean(entry?.branch) && !view.ticketSpace, r => r.child(copy(`No open worktree is on ${entry.branch}.`, t, 11)))
        .when(Boolean(entry?.pr) && !data, r => r.child(copy(`${words(null).Noun} #${entry.pr.number}`, t, 12, "foreground")))
        .when(Boolean(view.ticketNote), r => r.child(copy(view.ticketNote, t, 11, "blocked")))
        .when(data?.kind === "pr", r => r.child(pullRequest(view, t, data)))
        .when(data?.kind === "empty", r => r.child(copy(`No ${words(data).noun} for ${data.branch} yet.`, t, 11))))));
}
