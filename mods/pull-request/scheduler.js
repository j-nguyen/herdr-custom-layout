// The status-bar copy of the mod that runs schedules (D13): it draws a small chip and nothing else.
import { h_flex } from "gpui-base";
import { copy } from "./ui.js";

export function drawScheduler(view, t) {
  const s = view.status;
  const label = s.running.length ? `⟳ ${s.running.length} running` : s.missed.length ? `⟳ ${s.missed.length} missed` : `⟳ ${s.scheduled} scheduled`;
  const tone = s.missed.length ? "working" : s.running.length ? "done" : "dim";
  return h_flex().id("scheduler-chip").h_full().px(8).items_center().cursor_pointer().hover(e => e.bg(t.hover))
    .tooltip("Automations").on_click(() => view.showAutomations())
    .child(copy(label, t, 11, tone));
}
