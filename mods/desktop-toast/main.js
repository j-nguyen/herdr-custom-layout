// How notifications look. Anything can post one with notify({ title, body,
// level, icon, action }); replace this mod to restyle them all. Click to
// run its action (e.g. go to the agent) and dismiss it.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, panes, spaces, exec, window, checking } from "herdr";
import { linuxLauncher, linuxScript, shq } from "./linux.mjs";

export { shq };

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

// What a click runs: when the action names a terminal that has a pane, select its space and tab
// first, so the click lands there even if the action alone doesn't switch (D3). Then the action.
export function goSteps(action) {
  if (!action?.name) return [];
  const steps = [];
  const terminal = action.args?.terminal;
  const pane = terminal ? panes().find((p) => p.terminal === terminal) : null;
  const space = pane ? spaces().find((s) => s.tabs.some((tab) => tab.id === pane.tab)) : null;
  if (space) steps.push({ name: "space.select", args: { id: space.id } }, { name: "tab.select", args: { id: pane.tab } });
  steps.push({ name: action.name, args: action.args ?? {} });
  return steps;
}

// Runs the steps in order. A failed select doesn't stop the action; a failed action throws, as before.
function runSteps(steps) {
  for (const step of steps) {
    try {
      run(step.name, step.args);
    } catch (e) {
      if (step === steps[steps.length - 1]) throw e;
    }
  }
}

// The shell script terminal-notifier runs on a click (D4): the steps through herdr-app, then front the window.
// A step that fails doesn't stop the next one, so the window still comes to the front.
export function clickScript(herdr, steps) {
  const run = steps.map((s) => `${shq(herdr)} do ${shq(s.name)} ${shq(JSON.stringify(s.args ?? {}))}`);
  return [...run, "/usr/bin/open -b dev.herdr.app"].join("; ");
}

// One lookup for both binaries (D5), in the findEditor style. `-execute` has a small PATH,
// so herdr-app is found as an absolute path. Prints the notifier, then herdr-app; an empty line for a miss.
const FIND = [
  'n=; for c in "$(command -v terminal-notifier 2>/dev/null)" /opt/homebrew/bin/terminal-notifier /usr/local/bin/terminal-notifier; do [ -x "$c" ] && { n=$c; break; }; done',
  'h=; for c in "$(command -v herdr-app 2>/dev/null)" /Applications/Herdr.app/Contents/MacOS/Herdr "$HOME/Applications/Herdr.app/Contents/MacOS/Herdr"; do [ -x "$c" ] && { h=$c; break; }; done',
  'printf "%s\\n%s\\n" "$n" "$h"',
].join("\n");

export async function findBins(platform = window()?.platform) {
  const script = platform === "linux" ? "command -v notify-send; command -v herdr-app" : FIND;
  const r = await exec("sh", ["-c", script], { timeout: 5000 });
  if (r.code !== 0) return null;
  const [notifier, herdr] = r.stdout.split("\n");
  return notifier && herdr ? { notifier, herdr } : null;
}

// Desktop when Herdr isn't what the person is looking at (D2).
function away() {
  const w = window();
  return (w?.platform === "macos" || w?.platform === "linux") && !(w.active && w.visible);
}

// Match the two alerts Herdr posts with an agent.focus action.
function isAgentAlert(p) {
  if (p.action?.name !== "agent.focus" || !p.action.args?.terminal) return false;
  return (p.level === "info" && p.title?.endsWith(" finished"))
    || (p.level === "error" && p.title?.endsWith(" needs you"));
}

// False when the desktop launcher is unavailable, so the in-app toast can show.
async function sendDesktop(p) {
  const platform = window()?.platform;
  const bins = await findBins(platform);
  if (!bins) return false;
  const steps = goSteps(p.action);
  if (platform === "linux") {
    const script = linuxLauncher(linuxScript(bins, p, steps));
    const result = await exec("sh", ["-c", script], { timeout: 10000 });
    return result.code === 0;
  }
  const message = p.body || p.title || "Herdr";
  const terminal = p.action?.args?.terminal;
  const argv = ["-title", p.title || "Herdr", "-message", message];
  if (terminal) argv.push("-group", `herdr.${terminal}`);
  argv.push("-execute", clickScript(bins.herdr, steps));
  const r = await exec(bins.notifier, argv, { timeout: 10000 });
  return r.code === 0;
}

export default class Toast extends View {
  init(_props, cx) {
    // While the desktop notice is on its way the toast draws nothing; it closes when exec returns.
    this.sending = false;
    if (checking()) return;
    const p = props() ?? {};
    if (!isAgentAlert(p) || !away()) return;
    this.sending = true;
    cx.spawn(async (cx) => {
      const sent = await sendDesktop(p).catch(() => false);
      if (sent) {
        closeOverlay(p.overlay);
        return;
      }
      this.sending = false;
      cx.notify();
    });
  }

  render(cx) {
    if (this.sending) return div();
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        runSteps(goSteps(p.action));
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
