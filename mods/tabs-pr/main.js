import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { appHome, checking, readTextFile, spaces, panes, run, openOverlay, theme, window, shared, layout, settings } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

const panelId = (id) => id === "changes" ? "pull-request" : id;
const restorablePanel = (id) => panelId(id) === "pull-request" ? null : id;
const isTickets = (tab) => tab?.name === "Tickets";

function savedPanels(raw) {
  try {
    const panels = JSON.parse(raw ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) {
      return Object.fromEntries(Object.entries(panels).map(([space, panel]) => [space, restorablePanel(panel)]));
    }
  } catch {
    // The store can be absent or malformed.
  }
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    const saved = localStorage.getItem("panels");
    this.panels = savedPanels(saved);
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };

    // The shipped tabs and this clone have separate localStorage.
    if (saved !== null || checking()) return;
    this.migratingPanels = true;
    cx.spawn(async (cx) => {
      let legacy;
      try {
        legacy = JSON.parse(await readTextFile(`${appHome()}/data/tabs/store.json`) ?? "{}");
      } catch {
        // No usable store from the shipped tabs.
      }
      const current = localStorage.getItem("panels");
      this.panels = savedPanels(current ?? legacy?.panels);
      if (current === null) localStorage.setItem("panels", JSON.stringify(this.panels));
      this.migratingPanels = false;
      cx.notify();
    });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // Restore the saved panel for each space. Pull Requests opens on request.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel || this.migratingPanels) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!first || space.id in this.panels || now === "pull-request") {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    const remembered = restorablePanel(now);
    if (this.panels[space.id] === remembered) return;
    this.panels[space.id] = remembered;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const activeTab = shown[active];
    const selected = activeTab?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const stopClose = (e, cx) => { stop(e, cx); this.pressed = null; };
    const selectedText = /^#[\da-f]{6}$/i.test(t.foreground) ? t.foreground + "e6" : t.foreground;
    const hoverFill = (on, fill) => s => s.bg(on ? fill : t.hover).text_color(t.foreground);
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? selectedText : t.muted)
        .hover(hoverFill(c.active, t.raised))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().id(`tab-title-${c.id}`).max_w(170).truncate().tooltip(name).child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active || c.name === "Integrations", el => el.child(h_flex().id(`close-${c.id}`).size(26).flex_none().items_center().justify_center().rounded(6)
          .text_color(t.muted).cursor_pointer().tooltip(`Close ${name}`).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stopClose).on_mouse_up("left", stopClose)
          .on_click((e, cx) => { stopClose(e, cx); run("tab.close", { id: c.id }); })
          .child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const configured = shared("workspace.panels");
    const enabled = Array.isArray(configured) ? configured.map(panelId) : ["files", "pull-request"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? selectedText : t.muted)
        .hover(hoverFill(on, t.selected)).on_mouse_down("left", stop)
        .on_click(() => {
          if (this.migratingPanels) this.space = space?.id;
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    // Tickets is a board in a tab of its own: open it, or go to the one that is already open.
    const ticketsActive = isTickets(activeTab);
    const ticketsButton = () => h_flex().id("open-tickets").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).bg(ticketsActive ? t.selected : t.chrome).text_color(ticketsActive ? selectedText : t.muted)
      .hover(hoverFill(ticketsActive, t.selected)).on_mouse_down("left", stop)
      .on_click(() => {
        const open = shown.find(isTickets);
        if (open) run("tab.select", { id: open.id });
        else run("tab.new", { name: "Tickets", mod: "pull-request", props: { view: "board" } });
      }).child(svg("mods/tabs-pr/tickets.svg").size(14)).child("Tickets");
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("pull-request"), el => el.child(panelButton("pull-request", "Pull Requests", "mods/tabs-pr/pull-request.svg")))
      .child(ticketsButton())
      // Only a layout that has the Automations panel gets its button.
      .when(Boolean(body?.children?.some(child => child.id === "automations")), el => el.child(panelButton("automations", "Automations", "mods/tabs-pr/automations.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-pr/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-pr/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-pr/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
