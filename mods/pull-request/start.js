// The Start dialog (F2): draws the form and the steps, and calls PullRequest methods. It never runs a program.
import { div } from "gpui-kit";
import { Editor, h_flex, Input, v_flex } from "gpui-base";
import { agentLogo, button, copy, label } from "./ui.js";

const row = (t, name, control) => h_flex().gap(8).items_center().min_w(0).child(copy(name, t, 11).w(80).flex_none()).child(control);
const box = (t, child) => div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).bg(t.background).child(child);
const toggle = (t, id, text, on, action) => button(t, id, `${on ? "☑" : "☐"} ${text}`, action);
const MARK = { true: ["✓", "ansi2"], false: ["⊗", "blocked"] };

export function drawStart(view, t) {
  const s = view.startState, ticket = view.startProps.ticket;
  const steps = s.steps;
  return v_flex().id("start-ticket").size_full().min_h(0).p(14).gap(9).bg(t.popover).text_color(t.foreground)
    .child(h_flex().gap(6).items_center().child(copy(`Start ${ticket.key}`, t, 13, "foreground").font_semibold()).child(copy(ticket.title, t, 11).flex_1().truncate()))
    .when(!s.ready, el => el.child(copy("Loading…", t, 12)))
    .when(s.ready, el => el
      .child(row(t, "Branch", box(t, Input.new(view.startBranch))))
      .child(row(t, "From", box(t, Input.new(view.startBase))))
      .child(row(t, "Hand to", h_flex().gap(6).flex_wrap().min_w(0)
        .children(s.harnesses.map(program => button(t, `start-agent-${program.key}`, program.name, (_e, cx) => view.pickStartAgent(program.key, cx),
          { primary: s.agentKey === program.key, icon: agentLogo(t, program, 14) })))
        .child(button(t, "start-agent-none", "None", (_e, cx) => view.pickStartAgent(null, cx), { primary: s.agentKey === null }))))
      .child(label(t, "First message"))
      .child(div().h(120).flex_none().rounded(5).border_1().border_color(t.border).child(Editor.new(view.startEditor).size_full()))
      .child(h_flex().gap(6).flex_wrap()
        .when(s.canMove, r => r.child(toggle(t, "start-move", `Move to "${s.moveTo}"`, s.move, (_e, cx) => view.toggleStart("move", cx))))
        .when(s.canAssign, r => r.child(toggle(t, "start-assign", "Assign to me", s.assign, (_e, cx) => view.toggleStart("assign", cx)))))
      .children(steps.map(step => h_flex().gap(6).items_start().min_w(0)
        .child(copy(MARK[step.ok][0], t, 12, MARK[step.ok][1]).flex_none())
        .child(copy(step.ok ? step.label : `${step.label}: ${step.error}`, t, 11, step.ok ? "foreground" : "blocked").whitespace_normal())))
      .when(s.running, el2 => el2.child(copy("Working…", t, 11, "working")))
      .when(Boolean(s.error), el2 => el2.child(copy(s.error, t, 11, "blocked").whitespace_normal()))
      .child(div().flex_1())
      .child(h_flex().gap(6).justify_end()
        .child(button(t, "start-cancel", s.finished ? "Close" : "Cancel", () => view.closeStart()))
        .when(!s.finished, r => r.child(button(t, "start-go", "Create & start", (_e, cx) => view.beginStart(cx), { primary: true, enabled: !s.running })))));
}
