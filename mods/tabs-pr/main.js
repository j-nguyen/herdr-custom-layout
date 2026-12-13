import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { appHome, checking, readTextFile, spaces, panes, run, openOverlay, closeOverlay, props, theme, window, shared, layout, settings } from "herdr";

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

function luminance(hex) {
  const linear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function programInk(hex) {
  const light = luminance(hex);
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

const isHex = value => /^#[\da-f]{6}$/i.test(value ?? "");

function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function mix(base, ink, weight) {
  return "#" + [1, 3, 5].map(i => {
    const from = parseInt(base.slice(i, i + 2), 16), to = parseInt(ink.slice(i, i + 2), 16);
    return Math.round(from + (to - from) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function selectionColor(fill, accent) {
  const surface = luminance(fill);
  const highlight = luminance(accent);
  const contrast = (Math.max(surface, highlight) + 0.05) / (Math.min(surface, highlight) + 0.05);
  return contrast < 3 ? programInk(fill) : accent;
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
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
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

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring || !cx?.timer) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w + 3; // the strip's gap
    }
    return { left, right };
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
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

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const activeTab = shown[active];
    const selected = activeTab?.id;
    const allPanes = panes();
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    const joined = find(root, "work-body")?.children?.some(child => child.id === "sheet");
    const zoom = settings().zoom || 1;
    const activePanes = joined ? allPanes.filter(p => p.tab === selected) : [];
    const visiblePane = activePanes.length === 1 ? activePanes[0] : activePanes.find(p => p.zoomed);
    const sheetColor = visiblePane?.program_background;
    const sheetInk = sheetColor ? programInk(sheetColor) : t.foreground;
    const activeFill = sheetColor ?? t.background;
    const highlight = selectionColor(joined ? activeFill : t.selected, t.accent);
    // When the program's background is about the tab row's color (dark themes), the active tab
    // has no edge: frame it, and give the other tabs a fill of their own.
    const faint = joined && isHex(activeFill) && isHex(t.chrome) && contrast(activeFill, t.chrome) < 1.3;
    const restFill = faint && isHex(t.hover) ? mix(t.chrome, t.hover, 0.45) : t.chrome;
    // Reserve space for window controls if the sidebar is narrow or hidden.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const configured = shared("workspace.panels");
    const enabled = Array.isArray(configured) ? configured.map(panelId) : ["files", "pull-request"];
    const hasAutomations = Boolean(body?.children?.some(child => child.id === "automations"));
    // Allow room for the labelled tools and a readable active tab.
    const toolsWidth = 29 + 73 + (w?.buttons ? 87 : 0)
      + (enabled.includes("files") ? 61 : 0) + (enabled.includes("pull-request") ? 118 : 0) + (hasAutomations ? 112 : 0);
    const compact = joined && (this.rowWidth ?? Infinity) / zoom < lightsPadding + 10 + toolsWidth + 150;
    const tabWidth = (this.tabViewport ?? Infinity) / zoom;
    const flares = tabWidth >= 90 && !faint;
    this.syncPanel(space, panel, body, enabled);
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const stopClose = (e, cx) => { stop(e, cx); this.pressed = null; };
    const selectedText = /^#[\da-f]{6}$/i.test(t.foreground) ? t.foreground + "e6" : t.foreground;
    // Other tabs stay readable: the theme's muted gray is too faint to scan titles at a glance.
    const inactiveInk = /^#[\da-f]{6}$/i.test(t.foreground) ? t.foreground + "c7" : t.foreground;
    const hoverFill = (on, fill) => s => s.bg(on ? fill : t.hover).text_color(t.foreground);
    const button = (id, icon, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .when(joined, el => el.tooltip(label).accessibility_label(label))
      .on_mouse_down("left", stop).on_click(action).child(icon);
    const foot = side => svg(`mods/sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(activeFill);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const tabInk = c.active ? (joined ? sheetInk : t.foreground) : inactiveInk;
      const detailInk = joined && c.active && sheetColor ? sheetInk : c.active ? t.muted : inactiveInk;
      const squeeze = joined && c.active && tabWidth < 145;
      const tab = h_flex().id(`tab-${c.id}`).h(joined ? 35 : 29).px(squeeze ? 4 : 10).gap(squeeze ? 4 : 7)
        .items_center().flex_none().text_size(12.8).text_color(tabInk)
        .when(!joined, el => el.rounded(7).border(1).border_color(c.active ? highlight : t.chrome)
          .bg(c.active ? t.selected : t.chrome).hover(hoverFill(c.active, t.selected)))
        .when(joined, el => el.rounded_t(9).bg(c.active ? activeFill : restFill)
          .hover(s => s.bg(c.active ? activeFill : t.hover).text_color(c.active ? tabInk : t.foreground))
          .when(c.active, el => el.border_t(3).border_color(highlight).font_semibold().tooltip(name)
            .when(Number.isFinite(tabWidth), el => el.max_w(Math.max(0, tabWidth - (flares ? 18 : 0))))))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(detailInk) : image(program.icon).size(14)))
        .child(div().id(`tab-title-${c.id}`).when(joined, el => el.min_w(0)).max_w(170).truncate().tooltip(name).child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active || c.name === "Integrations", el => el.child(h_flex().id(`close-${c.id}`).size(26).flex_none().items_center().justify_center().rounded(6)
          .text_color(detailInk).cursor_pointer().tooltip(`Close ${name}`)
          .hover(s => joined && c.active && sheetColor ? s.text_color(sheetInk) : s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stopClose).on_mouse_up("left", stopClose)
          .on_click((e, cx) => { stopClose(e, cx); run("tab.close", { id: c.id }); })
          .child(svg("mods/pane/close.svg").size(12))));
      const slot = joined ? h_flex().id(`tab-slot-${c.id}`).relative().h(35).flex_none()
        .when(c.active && flares, el => el.px(9))
        .child(c.active && faint ? div().id(`tab-frame-${c.id}`).h(35).flex_none().rounded_t(10).bg(t.border).px(1).child(tab) : tab)
        .when(c.active && flares, el => el.child(foot("left").left(0)).child(foot("right").right(0))) : tab;
      // A rename or status dot on this or an earlier tab can push the active one out.
      return slot.on_size_change((size, cx) => {
        this.widths.set(c.id, size.width / zoom);
        if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
        this.measure(cx);
      });
    };
    const toolLabel = (el, label) => el.when(joined, el => el.tooltip(label).accessibility_label(label))
      .when(compact, el => el.w(26).px(0).justify_center())
      .when(!compact, el => el.child(label));
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return toolLabel(h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? selectedText : t.muted)
        .hover(hoverFill(on, t.selected)).on_mouse_down("left", stop)
        .on_click(() => {
          if (this.migratingPanels) this.space = space?.id;
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)), label);
    };
    // Tickets is a board in a tab of its own: open it, or go to the one that is already open.
    const ticketsActive = isTickets(activeTab);
    const ticketsButton = () => toolLabel(h_flex().id("open-tickets").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).bg(ticketsActive ? t.selected : t.chrome).text_color(ticketsActive ? selectedText : t.muted)
      .hover(hoverFill(ticketsActive, t.selected)).on_mouse_down("left", stop)
      .on_click(() => {
        const open = shown.find(isTickets);
        if (open) run("tab.select", { id: open.id });
        else run("tab.new", { name: "Tickets", mod: "pull-request", props: { view: "board" } });
      }).child(svg("mods/tabs-pr/tickets.svg").size(14)), "Tickets");
    // No scrollbar over the tabs: a count on each side says how many are out of view, and a click lists them.
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) { this.measuring?.cancel?.(); this.measuring = null; this.edges = { left: [], right: [] }; }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    const more = (side, hidden) => div().h_full().flex_none().flex().items_center().when(joined, el => el.items_end().pb(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.foreground).hover(s => s.bg(t.hover))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "tabs-pr", kind: "popup", width: 240,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const scroll = h_flex().id("tab-scroll").flex_1().min_w(0).h_full().gap(3).track_scroll(this.scroll).overflow_x_scroll()
      .when(!joined, el => el.items_center())
      .when(joined, el => el.items_end())
      .on_size_change(({ width }, cx) => {
        if (joined) this.tabViewport = width;
        if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); }
        this.measure(cx);
      })
      .children(shown.map(item));
    const tabStrip = h_flex().flex_1().min_w(0).h_full().gap(3)
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(scroll)
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)));
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome)
      .when(!joined, el => el.border_b(1).border_color(t.border))
      .when(joined, el => el.id("joined-tab-row").on_size_change(({ width }, cx) => {
        if (this.rowWidth === width) return;
        this.rowWidth = width;
        cx.notify();
      }))
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .child(tabStrip)
      .child(button("tab-new", "+", "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("pull-request"), el => el.child(panelButton("pull-request", "Pull Requests", "mods/tabs-pr/pull-request.svg")))
      .child(ticketsButton())
      // Only a layout that has the Automations panel gets its button.
      .when(hasAutomations, el => el.child(panelButton("automations", "Automations", "mods/tabs-pr/automations.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-pr/win-min.svg").size(16) : "−", "Minimize", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-pr/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-pr/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), "Close window", () => run("window.close"))));
  }
}
