// The Automations panel: a list of cards, a detail with run history, and an inline editor. Draws and calls methods only.
import { div } from "gpui-kit";
import { Editor, Input, h_flex, v_flex } from "gpui-base";
import { button, card, copy, label, pill, relativeTime } from "./ui.js";

const RUN_TONE = { ok: "done", sent: "done", started: "done", failed: "blocked", lost: "blocked", timeout: "blocked", skipped: "muted" };
const field = (t, view, id, value, apply, placeholder) => {
  const state = view.autoField(id, value, apply, placeholder);
  return div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).bg(t.background).h(30).child(state ? Input.new(state).h(24).w_full().text_size(12) : div());
};
const row = (t, name, control) => h_flex().gap(8).items_center().min_w(0).child(copy(name, t, 11).w(86).flex_none()).child(control);
const toggle = (t, id, text, on, action) => button(t, id, `${on ? "☑" : "☐"} ${text}`, action);
const when = (automation) => automation.trigger?.cron ? `cron ${automation.trigger.cron}` : "manual";
const duration = (ms) => ms < 1000 ? "<1s" : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;

function missed(view, t, status) {
  const items = (status?.missed ?? []).map(id => view.autoList.find(item => item.id === id)).filter(Boolean);
  return items.map(item => card(t).child(copy(`${item.name} was due while Herdr was closed`, t, 11, "working").whitespace_normal())
    .child(h_flex().gap(6)
      .child(button(t, `missed-run-${item.id}`, "Run now", (_e, cx) => view.queueRun(item.id, "missed", cx), { primary: true }))
      .child(button(t, `missed-skip-${item.id}`, "Skip", (_e, cx) => view.queueRun(item.id, "skip", cx)))));
}

function listItem(view, t, automation, status) {
  const running = status?.running?.some(item => item.id === automation.id);
  const last = (view.autoRuns[automation.id] ?? []).at(-1);
  return card(t).id(`auto-${automation.id}`).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => view.selectAuto(automation.id, cx))
    .child(h_flex().gap(6).items_center().min_w(0).child(copy(automation.name, t, 12, "foreground").font_semibold().flex_1().truncate())
      .when(automation.paused, el => el.child(pill(t, "paused", "muted")))
      .when(running, el => el.child(pill(t, "running", "working")))
      .when(Boolean(last) && !running, el => el.child(pill(t, last.status, RUN_TONE[last.status] ?? "muted"))))
    .child(copy(`${automation.kind === "command" ? "Command" : "Prompt"} · ${when(automation)}${status?.next?.[automation.id] ? ` · next ${new Date(status.next[automation.id]).toLocaleString()}` : ""}`, t, 10, "dim").truncate());
}

function detail(view, t, automation) {
  const runs = [...(view.autoRuns[automation.id] ?? [])].reverse().slice(0, 10);
  return v_flex().gap(8)
    .child(h_flex().gap(6).items_center().child(button(t, "auto-back", "‹ All", (_e, cx) => view.selectAuto(null, cx)))
      .child(copy(automation.name, t, 13, "foreground").font_semibold().flex_1().truncate()))
    .child(copy(automation.kind === "command" ? automation.command : automation.prompt, t, 11).whitespace_normal().max_h(120).overflow_y_scroll())
    .child(copy(`${when(automation)} · ${automation.where} · overlap ${automation.overlap}`, t, 10, "dim"))
    .when(Boolean(automation.note), el => el.child(copy(automation.note, t, 11, "working").whitespace_normal()))
    .child(h_flex().gap(6).flex_wrap()
      .child(button(t, "auto-run", "Run now", (_e, cx) => view.queueRun(automation.id, "manual", cx), { primary: true }))
      .child(button(t, "auto-edit", "Edit", (_e, cx) => view.editAuto(automation, cx)))
      .child(button(t, "auto-pause", automation.paused ? "Resume" : "Pause", (_e, cx) => view.pauseAuto(automation, cx)))
      .child(button(t, "auto-delete", "Delete", (_e, cx) => view.deleteAuto(automation.id, cx))))
    .child(label(t, "History"))
    .when(!runs.length, el => el.child(copy("No runs yet", t, 11, "dim")))
    .children(runs.map(run => card(t).child(h_flex().gap(6).items_center()
      .child(copy(`#${run.n}`, t, 11, "dim").flex_none()).child(pill(t, run.status, RUN_TONE[run.status] ?? "muted"))
      .child(copy(`${run.trigger} · ${relativeTime(run.at)} · ${duration(run.ms)}`, t, 10, "dim").flex_1().truncate())
      .when(Boolean(run.log), el => el.child(button(t, `auto-log-${run.n}`, "Log", (_e, cx) => view.viewRunLog(run, cx))))
      .when(run.status === "failed" || run.status === "lost", el => el.child(button(t, `auto-retry-${run.n}`, "Retry", (_e, cx) => view.queueRun(automation.id, "manual", cx)))))
      .when(Boolean(run.note), el => el.child(copy(run.note, t, 10, run.status === "failed" ? "blocked" : "muted").whitespace_normal()))));
}

function editor(view, t) {
  const d = view.autoDraft;
  const set = (patch) => (_e, cx) => { Object.assign(d, patch); view.materialize(); cx.notify(); };
  return v_flex().gap(8)
    .child(copy(view.autoList.some(item => item.id === d.id) ? "Edit automation" : "New automation", t, 13, "foreground").font_semibold())
    .child(row(t, "Name", field(t, view, "name", d.name, (draft, value) => { draft.name = value; })))
    .child(row(t, "Runs", h_flex().gap(6)
      .child(button(t, "auto-kind-prompt", "A prompt", set({ kind: "prompt" }), { primary: d.kind === "prompt" }))
      .child(button(t, "auto-kind-command", "A command", set({ kind: "command" }), { primary: d.kind === "command" }))))
    .when(d.kind === "prompt", el => el.child(row(t, "Agent", field(t, view, "agent", d.agent, (draft, value) => { draft.agent = value; }, "claude, codex… (first installed if empty)")))
      .child(div().h(130).flex_none().rounded(5).border_1().border_color(t.border).child(Editor.new(view.autoPrompt).size_full())))
    .when(d.kind === "command", el => el.child(row(t, "Command", field(t, view, "command", d.command, (draft, value) => { draft.command = value; }, "npm test"))))
    .child(row(t, "Where", field(t, view, "where", d.where, (draft, value) => { draft.where = value; }, "space, worktree:<branch> or new-worktree:<base>")))
    .child(row(t, "Schedule", field(t, view, "cron", d.trigger?.cron ?? "", (draft, value) => { draft.trigger = value.trim() ? { cron: value.trim() } : "manual"; }, "empty = by hand; e.g. 0 9 * * 1-5")))
    .when(d.kind === "command", el => el.child(copy("A command runs in a tab that closes when the command ends. Its output is kept: open it with View log in the run history.", t, 10, "dim").whitespace_normal()))
    .child(h_flex().gap(6).flex_wrap()
      .child(toggle(t, "auto-overlap", d.overlap === "queue" ? "Queue a run that overlaps" : "Skip a run that overlaps", d.overlap === "queue", set({ overlap: d.overlap === "queue" ? "skip" : "queue" })))
      .child(toggle(t, "auto-close", "Clear the finished run after success", d.closeOnSuccess, set({ closeOnSuccess: !d.closeOnSuccess })))
      .child(toggle(t, "auto-notify", "Notify when done", d.notify, set({ notify: !d.notify }))))
    .child(h_flex().gap(6)
      .child(button(t, "auto-save", "Save", (_e, cx) => view.saveAuto(cx), { primary: true }))
      .child(button(t, "auto-cancel", "Cancel", (_e, cx) => { view.autoDraft = null; cx.notify(); })));
}

export function drawAutomations(view, t) {
  const status = view.sharedStatus();
  const stale = !status?.at || Date.now() - status.at > 120000;
  const selected = view.autoList.find(item => item.id === view.autoSel);
  return v_flex().id("automations").size_full().min_h(0).min_w(0).rounded(9).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(38).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(copy("Automations", t, 13, "foreground").font_semibold()).child(div().flex_1())
      .child(button(t, "auto-new", "＋ New", (_e, cx) => view.newAuto(cx), { primary: true })))
    .when(stale, el => el.child(copy("The scheduler is not running, so schedules will not fire. Add the scheduler block to your layout (see the README).", t, 11, "working").px(12).py(6).whitespace_normal().flex_none()))
    .when(Boolean(view.autoNote), el => el.child(copy(view.autoNote, t, 11, "working").px(12).py(5).whitespace_normal().flex_none()))
    .child(div().flex_1().min_h(0).relative().child(v_flex().id("auto-scroll").absolute().inset_0().overflow_y_scroll().p(12).gap(8)
      .when(Boolean(view.autoDraft), el => el.child(editor(view, t)))
      .when(!view.autoDraft && Boolean(selected), el => el.child(detail(view, t, selected)))
      .when(!view.autoDraft && !selected, el => el.children(missed(view, t, status)).children(view.autoList.map(item => listItem(view, t, item, status)))
        .when(!view.autoList.length, e => e.child(copy("No automations yet. Create one to run a prompt or a command on a schedule or by hand.", t, 12))))));
}
