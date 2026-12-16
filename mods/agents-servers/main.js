// Modified from the agents and spaces mods that ship with Herdr (Apache License 2.0).
// Each worktree lists its terminals, agents and server logs.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, knownAgents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, nextCommand, checking, exec, notify } from "herdr";
import { Servers, LOG_LABEL, serverKind, processLabel } from "./servers.js";
import { AutoTitle, AUTOTITLE_KEY, autotitleOn } from "./autotitle.js";
import { SpaceGit, badge, gitTail } from "./spaces.js";
import { sidebarAgents, buildTree, filterTree, agentOrder, summary, serverCount, showsAgents, showsServers } from "./tree.js";
import { Jump } from "./jump.js";
import { RUN_REMOVALS, Removals, RemoveDialog, RemovalPopup, removalTail, waiting } from "./removal.js";
import { GUIDE_STEP, slot, treeRow, branch, carry, tile, agentLogo, pullRequestPill } from "./ui.js";
import { commandSpace, createBackgroundReader, noticeFor, PullRequestPoll, statusFor } from "./pr.mjs";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;
const narrow = () => sidebarWidth() < 160;

// Reserve room for "Needs you" and the timer even while the first report loads.
const BADGE_WIDTH = 78;
const ICON_WIDTH = 12;
const LABELED_WIDTH = 260;
const statusFits = (width, marks) => width >= LABELED_WIDTH + GUIDE_STEP * Math.max(0, marks.length - 2);
const agentGuides = (width, marks) => width < LABELED_WIDTH && marks.length > 2 ? [marks[0], marks.at(-1)] : marks;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const STATUS_LABEL = { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// The tabs over the tree: equal segments, each with its count.
const FILTERS = [
  { id: "all", label: "All" },
  { id: "needs", label: "Needs you", icon: "alert" },
  { id: "terminals", label: "Terminals", icon: "terminal" },
  { id: "agents", label: "Agents", icon: "bot" },
  { id: "servers", label: "Servers", icon: "server" },
  { id: "prs", label: "Pull requests", icon: "pull-request" },
];
const EMPTY = {
  needs: "Nothing needs you.",
  agents: "No agents to show. Start an agent in a tab or split.",
  terminals: "No terminals to show. Open a shell in a tab or split.",
  servers: "No servers yet. Servers started in Herdr and running Docker containers show here.",
  prs: "No pull requests in these worktrees.",
};
const SPACE_ROW = 32;
const ROW = 28;
const KEPT_KEY = "sidebar.folded";
// Folded until opened: the groups at the bottom.
const KEPT_DEFAULT = ["unassigned", "docker"];

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

const chevron = (t, open) => svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim);

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.moreMenu) return;
    // The confirm dialog of Remove worktree: it only queues the job, this sidebar's other copy runs it.
    if (props()?.removeWorktree) {
      this.dialog = new RemoveDialog(cx);
      return;
    }
    // A stopped removal's details, from clicking its row's warning.
    if (props()?.removalJob) {
      this.dialog = new RemovalPopup(cx);
      return;
    }
    if (props()?.jump) {
      this.jump = new Jump(cx);
      return;
    }
    this.filter = "all";
    this.agentPrograms = new Map();
    this.scroll = ScrollHandle.new();
    this.folded = new Set();
    this.openServers = new Set();
    // Spaces, Unassigned and Docker folded (the last two start folded), kept across restarts.
    try {
      const raw = localStorage.getItem(KEPT_KEY);
      this.kept = new Set(raw === null ? KEPT_DEFAULT : JSON.parse(raw));
    } catch { this.kept = new Set(KEPT_DEFAULT); }
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    this.sp = new SpaceGit();
    this.sp.init(cx);
    this.removals = new Removals();
    this.servers = new Servers();
    this.servers.start(cx);
    this.autotitle = new AutoTitle();
    this.autotitle.start(cx);
    this.pr = new PullRequestPoll(createBackgroundReader(exec), (key, value) => {
      const status = shared("pr.status") ?? {};
      setShared("pr.status", { ...status, [key]: { ...status[key], ...value } });
    }, (row, previous, current) => this.pullRequestNotice(row, previous, current));
    // "agents-servers.jump" from a key (keys.json) or the palette (mod.json) opens Jump.
    if (!checking()) {
      cx.spawn(async cx => {
        try {
          for (const program of await knownAgents()) {
            this.agentPrograms.set(program.key, program);
            this.agentPrograms.set(program.name, program);
          }
          cx.notify();
        } catch { /* The pane still supplies its own program. */ }
      });
      this.removals.ensure(cx);
      cx.timer.every(2000, (cx) => this.pollPullRequests(cx));
      cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (c === RUN_REMOVALS) {
            this.removals.ensure(cx);
            continue;
          }
          if (c === "jump") this.openJump();
          if (c === "pr") this.openPullRequest(null, cx);
          const id = commandSpace(c);
          if (id) {
            const w = spaces().find(space => space.id === id);
            if (w) this.openPullRequest(this.sp.ordered().find(row => row.w.id === id) ?? { w }, cx);
          }
          cx.notify();
        }
      });
    }
  }

  pollPullRequests(cx) {
    const candidates = this.sp.ordered().filter(({ g }) => g?.folder && g.upstream && g.branch !== "(detached)")
      .map(({ g, w }) => ({ folder: g.folder, branch: g.branch, repo: g.repo, on: w.machine ?? null, space: w.id }));
    cx.spawn(async () => { await this.pr.tick(candidates); });
  }

  pullRequestNotice(row, previous, current) {
    const space = spaces().find(s => s.id === row.space);
    if (!space) return;
    const tabs = new Set(space.tabs.map(tab => tab.id));
    const ps = panes().filter(p => tabs.has(p.tab) && p.terminal && p.branch === row.branch &&
      (p.cwd === row.folder || p.cwd?.startsWith(`${row.folder}/`) || p.cwd?.startsWith(`${row.folder}\\`)));
    const terminal = (ps.find(p => p.status) ?? ps.find(p => p.program?.shell))?.terminal;
    const notice = noticeFor(row, previous, current, terminal);
    if (notice) notify(notice);
  }

  openPullRequest(row, cx) {
    const root = layout();
    if (!find(root, "panel-body")?.children.some(child => child.id === "pull-request")) return;
    const id = row?.w.id;
    if (id) run("space.select", { id });
    const space = id && spaces().find(s => s.id === id);
    if (space && row.g) {
      const tabs = new Set(space.tabs.map(tab => tab.id));
      const matches = (p) => tabs.has(p.tab) && p.terminal && p.branch === row.g.branch &&
        (p.cwd === row.g.folder || p.cwd?.startsWith(`${row.g.folder}/`) || p.cwd?.startsWith(`${row.g.folder}\\`));
      const ps = panes(), current = ps.find(p => p.pane === focused()?.pane);
      if (!current || !matches(current)) {
        const first = ps.find(matches);
        if (first) run("pane.focus", { pane: first.pane });
      }
    }
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: "pull-request" });
    // The tab bar may restore the destination's saved panel as the space switch lands.
    if (id) cx.timer.after(200, () => {
      if (!spaces().some(s => s.id === id && s.active)) return;
      const latest = layout();
      if (find(latest, "panel")?.hidden || find(latest, "panel-body")?.active !== "pull-request") {
        run("layout.show", { id: "panel" });
        run("layout.select", { stack: "panel-body", child: "pull-request" });
      }
    });
  }

  // Everything Jump can go to, from what the last render saw (`this.last`).
  openJump() {
    const last = this.last;
    if (!last) return;
    const items = [];
    const spaceOf = new Map(spaces().map((w) => [w.id, w]));
    for (const e of last.entries) {
      const a = e.a;
      const where = spaceOf.get(a.space)?.name ?? a.space_name ?? "";
      items.push({
        id: `a-${a.address}`, section: e.blocked ? "needs" : "agents", label: last.label(a) || a.program?.name || a.address,
        detail: [where, a.program?.name].filter(Boolean).join(" · "), words: [last.label(a), where, a.program?.name, a.address].join(" "),
        status: a.status, program: a.program ?? null, target: { run: { name: "pane.focus", args: { pane: a.pane } } },
      });
    }
    const serverItem = (id, label, detail, words, kind, target) => ({ id, section: "servers", label, detail, words, kind, target });
    const placeName = (id) => spaceOf.get(id)?.name ?? "";
    const { bySpace, unassigned, docker } = last.placed;
    const ports = [...[...bySpace.entries()].flatMap(([id, x]) => x.ports.map((m) => ({ m, where: placeName(id) }))), ...unassigned.map((m) => ({ m, where: "Unassigned" }))];
    for (const { m, where } of ports) {
      const p = m.p;
      items.push(serverItem(`p-${p.port}-${p.pid}`, `:${p.port}  ${processLabel(p)}`, `${where} · ${m.place.tab}`,
        [`:${p.port}`, String(p.port), processLabel(p), where].join(" "), serverKind(p), this.servers.portTarget(p)));
    }
    const services = [...[...bySpace.entries()].flatMap(([id, x]) => x.projects.flatMap((g) => g.services.map((s) => ({ s, where: placeName(id) })))), ...docker.map((s) => ({ s, where: "Docker" }))];
    for (const { s, where } of services) {
      const portsText = s.ports.map((x) => `:${x.host}`).join(" ");
      items.push(serverItem(`s-${s.container}`, `${s.service}${portsText ? `  ${portsText}` : ""}`, [where, s.project].filter(Boolean).join(" · "),
        [s.service, s.container, s.project, portsText, where].join(" "), serverKind(s), this.servers.serviceTarget(s)));
    }
    for (const node of last.nodes) {
      const w = node.w;
      const space = { id: w.id, name: w.name };
      const select = (id) => ({ run: { name: "space.select", args: { id } } });
      items.push({ id: `w-${w.id}`, section: "spaces", label: w.name, detail: node.g?.branch ?? "", words: [w.name, node.g?.branch].join(" "), space, target: select(w.id) });
      if ((node.worktrees?.length ?? 0) > 1) {
        for (const wt of node.worktrees) {
          if (wt.w.id === w.id) continue;
          items.push({ id: `wt-${wt.w.id}`, section: "spaces", label: wt.g.branch, detail: `${w.name} · ${wt.w.name}`, words: [wt.g.branch, w.name, wt.w.name].join(" "), space, main: wt.main, target: select(wt.w.id) });
        }
      }
    }
    openOverlay({ mod: "agents-servers", kind: "dialog", width: 560, height: 460, props: { jump: items } });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  // Space, Unassigned and Docker folds persist.
  toggleKept(id, cx) {
    this.kept.has(id) ? this.kept.delete(id) : this.kept.add(id);
    localStorage.setItem(KEPT_KEY, JSON.stringify([...this.kept]));
    cx.notify();
  }

  toggleFolded(id, cx) {
    this.folded.has(id) ? this.folded.delete(id) : this.folded.add(id);
    cx.notify();
  }

  setFilter(id, cx) {
    if (this.filter === id) return;
    this.filter = id;
    this.hovered = null;
    this.servers.hovered = null;
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  iconButton(t, id, tip, onClick, child) {
    return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(tip).on_click(onClick).child(child);
  }

  // "Spaces", then new space, scan again (servers and git) and the menu.
  header(t) {
    const compactHeader = Boolean(props()?.compactHeader);
    return h_flex().h(34).pl(16).pr(8).gap(2).flex_none().items_center()
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child("Spaces"))
      .child(this.iconButton(t, "sb-new", "New space", () => run("space.new"), svg("mods/workspace-chrome/plus.svg").size(14)))
      .child(this.iconButton(t, "sb-refresh", "Scan servers and git again", (_e, cx) => {
        this.servers.scan(cx);
        this.sp.refreshNow(cx);
      }, svg("mods/agents-servers/refresh.svg").size(14)))
      .child(this.iconButton(t, "sb-more", `More${autotitleOn() ? " · naming tabs after agents" : ""}`,
        () => openOverlay({ mod: "agents-servers", kind: "popup", width: 220, height: compactHeader ? 112 : 56, props: { moreMenu: true, compactHeader } }),
        svg("mods/agents-servers/overflow.svg").size(14)));
  }

  chips(t, counts, width) {
    const selectedText = /^#[\da-f]{6}$/i.test(t.foreground) ? t.foreground + "e6" : t.foreground;
    return v_flex().px(10).pb(8).flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(26).p(2).gap(2).rounded(7).bg(t.raised).items_center()
        .children(FILTERS.map((f) => {
          const on = this.filter === f.id;
          const n = counts[f.id];
          const alarm = f.id === "needs" && n > 0;
          return h_flex().id(`chip-${f.id}`).flex_1().min_w(0).h_full().items_center().justify_center().rounded(5).cursor_pointer()
            .text_size(11.5).text_color(alarm ? t.blocked : on ? selectedText : t.muted)
            .when(on, (el) => el.bg(t.selected))
            .hover((s) => on ? s.bg(t.selected).text_color(t.foreground) : s.bg(t.hover))
            .tooltip(`${f.label} · ${n}`)
            .on_click((_e, cx) => this.setFilter(f.id, cx))
            .child(h_flex().gap(5).items_center()
              .when(n === 0, (el) => el.opacity(0.55))
              .child(f.icon ? svg(`mods/agents-servers/${f.icon}.svg`).size(12).flex_none() : f.label)
              .when(width >= 250, el => el.child(div().text_size(11).child(String(n)))));
        })));
  }

  railControls(t) {
    return v_flex().flex_none().items_center()
      .child(h_flex().h(28).items_center().justify_center()
        .child(div().id("collapse").text_size(13).text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click(toggleSidebar)
          .child("»")));
  }

  moreMenu(t) {
    const item = (id, icon, label, action) => h_flex().id(id).h(31).px(8).gap(9).rounded(7).items_center()
      .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
      .on_click(() => {
        closeOverlay(props().overlay);
        action();
      })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().child(label));
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(props()?.compactHeader), (el) => el
        .child(item("sidebar-search", "search", "Search", () => run("mod.open", { name: "picker" })))
        .child(item("sidebar-collapse", "sidebar", "Collapse sidebar", toggleSidebar)))
      .child(item("autotitle", "terminal", "Name tabs after agents", () => setShared(AUTOTITLE_KEY, !autotitleOn()))
        .tooltip("Name each tab after what its agent is working on. Tabs you name yourself keep their name.")
        .when(autotitleOn(), (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // `prefix`: the marks of the agent row above it (its own level included, so its lines run past it).
  subRow(t, s, shown, prefix, width) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const on = k.address === shown;
    const name = k.name || k.template || k.program?.name || k.address;
    // One blank level puts the lines under the parent's tile.
    const marks = agentGuides(width, [...prefix, " ", ...s.lines.map((l) => l || " ")]);
    const labeled = statusFits(width, marks);
    return treeRow(t, marks, ROW, slot(marks, ROW)
      .id(`sub-${k.address}`)
      .text_size(12.5)
      .border(1).border_color("#00000000")
      .when(on, (el) => el.bg(t.raised).border_color(t.accent))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .child(h_flex().flex_1().min_w(0).gap(labeled ? 8 : 5).items_center()
        .child(agentLogo(k.program, t))
        .child(div().id(`sub-title-${k.address}`).flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).tooltip(name).child(name))
        .child(this.status(t, k.address, st, labeled))));
  }

  status(t, id, status, labeled) {
    const label = STATUS_LABEL[status];
    const width = labeled ? BADGE_WIDTH : ICON_WIDTH;
    if (!label) return div().w(width).flex_none();
    const color = t[status] ?? t.dim;
    const icon = { working: "loader", blocked: "alert", done: "check" }[status];
    const symbol = icon ? svg(`mods/agents-servers/${icon}.svg`).size(12).flex_none()
      .when(status === "working", (el) => el.spin(900))
      : div().size(7).flex_none().rounded(4).border(1.5).border_color(color);
    return h_flex().id(`agent-status-${id}`).w(width).flex_none().h(18).gap(3).items_center().justify_center().text_color(color)
      .when(labeled, (el) => el.px(5).rounded(5).bg(status === "blocked" ? color + "26" : t.raised)
        .text_size(10.5).font_semibold())
      .tooltip(label)
      .child(symbol)
      .when(labeled, (el) => el.child(div().min_w(0).truncate().child(label)));
  }

  terminalRow(t, { pane: p, name, location, tab }, marks) {
    const tip = [name, tab.named && tab.name !== name && tab.name, location, p.cwd, p.terminal].filter(Boolean).join("\n");
    return treeRow(t, marks, ROW, slot(marks, ROW).id(`term-${p.terminal}`)
      .gap(8).cursor_pointer().border(1).border_color("#00000000")
      .when(p.focused, el => el.bg(t.raised).border_color(t.accent))
      .when(!p.focused, el => el.hover(s => s.bg(t.hover)))
      .tooltip(tip)
      .on_click(() => run("pane.focus", { pane: p.pane }))
      .child(tile(t, "terminal", p.focused ? t.foreground : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(p.focused ? t.foreground : t.muted).child(name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(location)));
  }

  groupRow(t, { id, marks, iconPath, label, count, blocked = 0, open, onToggle }) {
    return treeRow(t, marks, 24, slot(marks, 24).id(`grp-${id}`).rounded(6)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(onToggle)
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().text_size(11).font_medium().text_color(t.dim)
        .child(svg(iconPath).size(12).flex_none().when(marks.length > 0, el => el.mx(5)))
        .child(div().min_w(0).truncate().child(label))
        .child(div().text_size(11).child(String(count)))
        .child(div().flex_1())
        .when(!open && blocked > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child(`●${blocked}`)))
        .child(chevron(t, open))));
  }

  render(cx) {
    const t = theme();
    if (props()?.moreMenu) return this.moreMenu(t);
    if (this.dialog) return this.dialog.render(cx);
    if (this.jump) return this.jump.render(t, cx);
    const width = sidebarWidth();
    const collapsed = width < 160;
    // Pick up jobs when the sidebar becomes visible after missing a wake command.
    if (!checking()) this.removals.ensure(cx);
    const jobs = this.removals.jobs();
    // Jobs whose row is on screen in this render: the others get a notice when they fail (D8).
    const drawn = new Set();
    const running = (job) => Boolean(job) && !waiting(job);
    const tail = (job) => {
      drawn.add(job.id);
      return removalTail(t, job);
    };
    const reported = agents();
    const spaceList = spaces(), paneList = panes();
    let list = sidebarAgents(reported, paneList, spaceList, this.agentPrograms);
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(reported, now);
    const subsOf = new Map(list.map((a) => [a.address, this.tree(all, a.address)]));
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(list.flatMap((a) => subsOf.get(a.address).map((s) => s.t.address)));
    if (!collapsed) list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    // What the tree knows of an agent: where it is, and whether it or a sub-agent needs you or works.
    const entries = list.map((a) => {
      const sts = [a.status, ...subsOf.get(a.address).map((s) => kidStatus(s.t, this.listed))];
      return { a, address: a.address, space: a.space, pinned: Boolean(a.pinned), blocked: sts.includes("blocked"), working: sts.includes("working") };
    });
    const pinned = entries.filter((e) => e.pinned);
    const placed = this.servers.placed(all, spaceList, paneList);
    // Agents and their helpers already have rows. Log followers belong with their servers.
    const logFollowers = new Set(all.filter(t => t.labels?.[LOG_LABEL]).map(t => t.address));
    const terminalPanes = paneList.filter(p => p.terminal && !p.status && !this.listed.has(p.terminal)
      && !nested.has(p.terminal) && !logFollowers.has(p.terminal));
    const background = shared("pr.status") ?? {}, currentPR = shared("pr.focused");
    const ordered = this.sp.ordered().map(row => ({ ...row, pr: statusFor(row, background, currentPR) }));
    const nodes = buildTree(ordered, entries.filter((e) => !e.pinned), placed, jobs, terminalPanes);
    // Native agent navigation only knows terminals with status reports.
    setAgentOrder(agentOrder(pinned, nodes).filter(address => this.listed.get(address)));
    const kept = this.sp.colors(spaceList);
    if (kept) setShared("space.colors", kept);

    const filter = this.filter;
    const view = filterTree(nodes, filter);
    const servers = this.servers.count();
    const counts = {
      all: entries.length + terminalPanes.length + servers,
      needs: entries.filter((e) => e.blocked).length, agents: entries.length,
      terminals: terminalPanes.length, servers,
      prs: ordered.filter(row => row.pr?.number).length,
    };

    // A row reads "space · detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    const leads = leadPanes(paneList);
    const tabs = new Map(spaceList.flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      if (!a.status) return [a.address, a.title];
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    // What Jump lists when it opens.
    this.last = { entries, placed, nodes, label };
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleFolded(a.address, cx);
        })
        .child(chevron(t, open).text_color(open ? t.dim : (t[top] ?? t.dim)))
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // An agent: its row, and under it (unless folded) its sub-agents. `marks`: the row's place in the
    // tree; `inside`: the marks its sub-agents' lines start from. A pinned agent is `full`: it
    // has no space above it, so its row says which.
    const agentRows = (a, guides, inside, full) => {
      const marks = agentGuides(width, guides);
      const labeled = statusFits(width, marks);
      const subs = collapsed ? [] : subsOf.get(a.address);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const when = a.status && this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space the space goes without saying; an automatic tab number says nothing.
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const subtitle = full && more ? `· ${more}` : null;
      const titleTip = subtitle ? `${name} ${subtitle}` : name;
      // The pin replaces the timer on hover. Neither changes the title's width.
      const details = h_flex().id(`agent-details-${a.address}`).flex_none().items_center().justify_end()
        .w(labeled ? BADGE_WIDTH + 30 : ICON_WIDTH + 22).gap(labeled ? 6 : 5)
        .when(Boolean(a.status) && this.hovered === a.address, el => el.child(pin))
        .when(labeled && this.hovered !== a.address && Boolean(when), el => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(duration(now - when))))
        .when(Boolean(a.status), el => el.child(this.status(t, a.address, a.status, labeled)))
        .when(!a.status && labeled, el => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(`Tab ${a.tab_index}`)));
      const row = treeRow(t, marks, ROW, slot(marks, ROW)
        .id(`ag-${a.address}`)
        .border(1).border_color("#00000000")
        .when(a.focused, (el) => el.bg(t.raised).border_color(t.accent))
        .cursor_pointer()
        .when(!a.focused, (el) => el.hover((s) => s.bg(t.hover)))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(h_flex().flex_1().min_w(0).gap(labeled ? 8 : 5).items_center()
          .child(div().id(`agent-fold-${a.address}`).flex_none()
            .when(subs.length > 0, el => el.on_click((_e, cx) => {
              cx.stop_propagation();
              this.toggleFolded(a.address, cx);
            })).child(agentLogo(a.program, t)))
          .child(h_flex().flex_1().min_w(0).gap(5).items_center()
            .child(div().id(`agent-title-${a.address}`).min_w(0).max_w(subtitle ? 120 : 200).truncate()
              .text_color(idle ? t.muted : t.foreground).tooltip(titleTip).child(name))
            .when(labeled && Boolean(subtitle), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(subtitle))))
          .when(labeled && Boolean(machine), el => el.child(div().min_w(0).max_w(60).truncate().tooltip(machine).text_size(10).text_color(t.dim).child(machine)))
          .when(subs.length > 0, el => el.child(fold(a, subs)))
          .child(details)));
      if (this.folded.has(a.address)) return [row];
      return [row, ...subs.map((s) => this.subRow(t, s, shown, inside, width))];
    };

    // The server group takes one place in the tree regardless of the number of ports.
    const groups = (x, prefix, push) => {
      const count = serverCount(x.servers);
      const n = x.agents.length + x.terminals.length + (count ? 1 : 0);
      x.terminals.forEach((entry, i) => {
        push(this.terminalRow(t, entry, branch(prefix, i, n)), false);
      });
      x.agents.forEach((e, i) => {
        const index = x.terminals.length + i;
        for (const el of agentRows(e.a, branch(prefix, index, n), carry(prefix, index, n), false)) push(el, false);
      });
      if (!count) return;
      const id = x.w.id;
      const open = this.openServers.has(id);
      push(this.groupRow(t, {
        id: `servers-${id}`, marks: branch(prefix, n - 1, n), iconPath: "mods/agents-servers/server.svg",
        label: "Server logs", count, open, onToggle: (_e, cx) => {
          open ? this.openServers.delete(id) : this.openServers.add(id);
          cx.notify();
        },
      }), false);
      if (open) {
        for (const el of this.servers.rowsOf(x.servers, t, carry(prefix, n - 1, n))) push(el, false);
      }
    };

    // A worktree: the main checkout (a dot on a line) or a linked one (a branch), its branch and ahead/behind.
    const worktreeRow = (wt, marks) => {
      const on = wt.w.active;
      return treeRow(t, marks, ROW, slot(marks, ROW).id(`wt-${wt.w.id}`)
        .gap(8)
        .cursor_pointer()
        .when(running(wt.removal), (el) => el.opacity(0.55))
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(wt.w.name)
        .on_click(() => run("space.select", { id: wt.w.id }))
        .on_mouse_down("right", () => this.sp.menu(wt.w))
        .child(h_flex().flex_1().min_w(0).gap(8).items_center()
          .child(tile(t, wt.main ? "git-commit" : "git-branch", on ? t.foreground : t.muted))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(wt.g.branch)))
        .when(!wt.removal && (wt.g.ahead > 0 || wt.g.behind > 0 || Boolean(wt.pr?.number)), el => el.child(h_flex().flex_none().gap(6).items_center().text_size(11.5)
          .when(wt.g.ahead > 0, row => row.child(div().text_color(t.ansi2).child(`↑${wt.g.ahead}`)))
          .when(wt.g.behind > 0, row => row.child(div().text_color(t.ansi1).child(`↓${wt.g.behind}`)))
          .when(Boolean(wt.pr?.number), row => row.child(pullRequestPill(t, wt.w.id, wt.pr, cx => this.openPullRequest(wt, cx))))))
        .when(Boolean(wt.removal), (el) => el.child(tail(wt.removal))));
    };

    // A removal whose space is gone (a ghost under its repo), or whose repo isn't on screen (above the tree).
    const ghostRow = (job, marks) => treeRow(t, marks, ROW, slot(marks, ROW).id(`rm-${job.id}`)
      .when(running(job), (el) => el.opacity(0.55))
      .tooltip(job.top)
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(tile(t, "git-branch", t.muted))
        .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(job.branch || job.name)))
      .child(tail(job)));

    // A folded space shows what needs you and the number of items inside.
    const counted = (sum) => h_flex().flex_none().gap(8).items_center().text_size(11).text_color(t.dim)
      .when(sum.blocked > 0, (el) => el.child(div().text_color(t.blocked).child(`●${sum.blocked}`)))
      .when(sum.terminals > 0, (el) => el.child(h_flex().gap(3).items_center().child(svg("mods/agents-servers/terminal.svg").size(11).flex_none()).child(String(sum.terminals))))
      .when(sum.agents > 0, (el) => el.child(h_flex().gap(3).items_center().child(svg("mods/agents-servers/bot.svg").size(11).flex_none()).child(String(sum.agents))))
      .when(sum.servers > 0, (el) => el.child(h_flex().gap(3).items_center().child(svg("mods/agents-servers/server.svg").size(11).flex_none()).child(String(sum.servers))));

    // A space: its badge, name and git tail (folded: the counts), a chevron that folds it. Click selects
    // it, drag moves it, right-click opens its menu (all through SpaceGit.draggable).
    const spaceRow = (node, open, sum, on) => {
      const w = node.w;
      const key = `space:${w.id}`;
      // A single checkout (or a space that isn't a repo) carries its removal on the space row.
      const removal = open ? node.removal : null;
      const row = h_flex().id(`space-${w.id}`).px(8).h(SPACE_ROW).flex_none().gap(8).items_center().rounded(8)
        .when(running(removal), (el) => el.opacity(0.55))
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .child(badge(w, t))
        .child(div().flex_initial().min_w(48).truncate().font_semibold().text_color(t.foreground).child(w.name))
        .child(!open ? h_flex().flex_1().min_w(0).justify_end().child(counted(sum))
          : removal ? h_flex().flex_1().min_w(0).justify_end().child(tail(removal))
          // The checkout rows below say the branch; the space row keeps only ahead/behind.
          : node.worktrees && !single(node) ? h_flex().flex_1().min_w(0).gap(5).justify_end().text_size(11.5)
            .when(node.g.ahead > 0, (el) => el.child(div().text_color(t.ansi2).child(`↑${node.g.ahead}`)))
            .when(node.g.behind > 0, (el) => el.child(div().text_color(t.ansi1).child(`↓${node.g.behind}`)))
          : node.g ? gitTail(node.g, null, w.name, t) : div().flex_1())
        .when(single(node) && !removal && Boolean(node.pr?.number), el => el.child(pullRequestPill(t, w.id, node.pr, cx => this.openPullRequest(node, cx))))
        // Folding is not a click on the row: the press stays off it.
        .child(div().id(`fold-${key}`).flex_none().p(3).rounded(4).hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            this.toggleKept(key, cx);
          })
          .child(chevron(t, open)));
      return this.sp.draggable(row, w, node.i, t);
    };

    // A repo with one checkout uses the space row for its branch.
    // Counted on the whole tree: a chip can leave one worktree of two, which still needs its own row.
    const singles = new Set(nodes.filter((n) => n.worktrees?.length === 1).map((n) => n.w.id));
    const single = (node) => singles.has(node.w.id);

    // One top-level space in the list: its children, and where among them the active space is.
    const drawNode = (node) => {
      const sum = summary(node);
      const anyActive = node.w.active || Boolean(node.worktrees?.some((x) => x.w.active));
      if (collapsed) {
        const pip = sum.blocked > 0 ? t.blocked : sum.working > 0 ? t.working : null;
        const cell = h_flex().id(`space-${node.w.id}`).relative().w(32).h(32).rounded(6).justify_center().items_center()
          .when(anyActive, (el) => el.bg(t.selected))
          .when(!anyActive, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click(() => run("space.select", { id: node.w.id }))
          .tooltip(`${node.w.name} · ${sum.terminals} terminals · ${sum.agents} agents · ${sum.servers} servers`)
          .child(badge(node.w, t, 22))
          .when(Boolean(pip), (el) => el.child(div().absolute().right(2).top(2).size(8).rounded(4).border(2).border_color(t.chrome).bg(pip)))
          .when(sum.servers > 0, (el) => el.child(div().absolute().right(0).bottom(0).px(3).rounded(4).bg(t.raised)
            .text_size(9).text_color(t.muted).child(String(sum.servers))));
        return { items: [h_flex().flex_none().justify_center().child(cell)], active: anyActive ? 0 : -1 };
      }
      const open = !this.kept.has(`space:${node.w.id}`);
      const items = [];
      let active = -1;
      const push = (el, isActive) => {
        if (isActive && active < 0) active = items.length;
        items.push(el);
      };
      // Folded, the space row stands for whatever is active inside; a repo's active row is its worktree's.
      const flat = !node.worktrees || single(node);
      push(spaceRow(node, open, sum, flat || !open ? anyActive : false), (flat || !open) && anyActive);
      if (!open) return { items, active };
      // Removals whose space is gone stay under their repo as rows of their own, after its worktrees.
      const ghosts = node.removing ?? [];
      if (single(node)) {
        groups(node.worktrees[0], [], push);
      } else if (node.worktrees) {
        const n = node.worktrees.length + ghosts.length;
        node.worktrees.forEach((wt, wi) => {
          push(worktreeRow(wt, branch([], wi, n)), wt.w.active);
          groups(wt, carry([], wi, n), push);
        });
        ghosts.forEach((job, gi) => push(ghostRow(job, branch([], node.worktrees.length + gi, n)), false));
        return { items, active };
      } else {
        groups(node, [], push);
      }
      ghosts.forEach((job, gi) => push(ghostRow(job, branch([], gi, ghosts.length)), false));
      return { items, active };
    };

    // Above the tree: a note from the scan, and the pinned agents.
    const lead = [];
    const note = this.servers.note();
    if (note && showsServers(filter)) lead.push(div().px(8).pb(4).flex_none().text_size(11).text_color(t.blocked).truncate().tooltip(note).child(note));
    // Removals with no repo on screen to hang under.
    if (!collapsed) for (const job of view.removing ?? []) lead.push(ghostRow(job, []));
    const shownPins = collapsed || !showsAgents(filter) ? [] : filter === "needs" ? pinned.filter((e) => e.blocked) : pinned;
    if (shownPins.length) {
      const open = !this.folded.has("pinned");
      lead.push(this.groupRow(t, {
        id: "pinned", marks: [], iconPath: "mods/workspace-chrome/pin.svg", label: "Pinned", count: shownPins.length,
        blocked: shownPins.filter((e) => e.blocked).length, open, onToggle: (_e, cx) => this.toggleFolded("pinned", cx),
      }));
      if (open) for (const e of shownPins) lead.push(...agentRows(e.a, [], [], true));
    }

    const body = this.sp.sections(view, drawNode, t, collapsed, filter !== "all");
    const items = [...lead, ...body];
    const activeAt = this.sp.activeAt >= 0 ? lead.length + this.sp.activeAt : -1;

    // Agents that belong to no space the list knows (one still being made), and the servers that
    // belong to none: Unassigned ports and Docker, folded unless opened.
    const bottom = [];
    if (!collapsed) {
      const stray = view.stray ?? [];
      if (stray.length) {
        const open = !this.folded.has("stray");
        bottom.push(this.groupRow(t, {
          id: "stray", marks: [], iconPath: "mods/agents-servers/bot.svg", label: "Agents", count: stray.length,
          blocked: stray.filter((e) => e.blocked).length, open, onToggle: (_e, cx) => this.toggleFolded("stray", cx),
        }));
        if (open) stray.forEach((e, i) => bottom.push(...agentRows(e.a, branch([], i, stray.length), carry([], i, stray.length), false)));
      }
      if (showsServers(filter)) {
        const { projects, loose } = this.servers.split(placed.docker);
        const groupsAtBottom = [
          { id: "unassigned", label: "Unassigned", icon: "unlink", x: { ports: placed.unassigned }, count: placed.unassigned.length },
          { id: "docker", label: "Docker", icon: "box", x: { projects, loose }, count: placed.docker.length },
        ].filter((g) => g.count > 0);
        groupsAtBottom.forEach((g, gi) => {
          const open = !this.kept.has(g.id);
          if (gi === 0) bottom.push(div().flex_none().mx(6).my(6).h(1).bg(t.border));
          bottom.push(h_flex().id(`bottom-${g.id}`).px(8).h(SPACE_ROW).flex_none().gap(8).items_center().rounded(8)
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.toggleKept(g.id, cx))
            .child(h_flex().size(22).flex_none().rounded(6).bg(t.raised).items_center().justify_center()
              .child(svg(`mods/agents-servers/${g.icon}.svg`).size(14).text_color(t.dim)))
            .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.muted).child(g.label))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(String(g.count)))
            .child(chevron(t, open)));
          if (open) bottom.push(...this.servers.rowsOf(g.x, t, []));
        });
      }
    }
    items.push(...bottom);
    if (!items.length && EMPTY[filter]) {
      items.push(div().px(8).py(4).flex_none().text_size(12).text_color(t.dim).child(EMPTY[filter]));
    }

    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    this.activeTotal = activeAt;
    const active = spaceList.find(p => p.active)?.id;
    if (active !== this.revealed || activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = activeAt;
      if (activeAt >= 0) this.scroll.scroll_to_item(activeAt);
    }

    if (!checking()) this.removals.notices(jobs, drawn, cx);

    const root = v_flex().size_full().min_w(0).min_h(0).overflow_hidden().bg(t.chrome).border_t(1).border_color(t.border).text_size(13);
    if (!collapsed) root.child(this.header(t)).child(this.chips(t, counts, width));
    return root.child(v_flex().id("ag-list").flex_1().w_full().min_w(0).min_h(0).px(collapsed ? 0 : 8).pb(collapsed ? 0 : 14)
      .overflow_x_hidden().overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
      .on_size_change(({ height }, cx) => {
        if (height === this.listHeight) return;
        this.listHeight = height;
        if (this.activeTotal >= 0) { this.scroll.scroll_to_item(this.activeTotal); cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => { this.sp.pressed = null; cx.notify(); })
      .children(items))
      .when(collapsed, (el) => el.child(this.railControls(t)));
  }
}
