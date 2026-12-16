import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

// Keep the rendered rows, sizing rules and event handlers.
function element(icon = null) {
  const data = { nodes: [], icon, style: {} };
  const actions = {
    id: id => { data.key = id; },
    text_size: size => { data.style.textSize = size; },
    w: width => { data.style.width = width; },
    min_w: width => { data.style.minWidth = width; },
    overflow_x_hidden: () => { data.style.clipX = true; },
    overflow_hidden: () => { data.style.clipX = true; },
    truncate: () => { data.style.truncated = true; },
    tooltip: tip => { data.tip = tip; },
    child: child => data.nodes.push(child),
    children: children => data.nodes.push(...children),
    on_click: click => { data.click = click; },
    on_size_change: resize => { data.resize = resize; },
    when: (enabled, apply) => { if (enabled) apply(node); },
  };
  const node = new Proxy(data, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { actions[key]?.(...args); return node; };
    },
  });
  return node;
}

const spaces = [
  { id: "repo", name: "Repo", active: true, tabs: [{ id: "a", name: "Build", named: true, index: 1, panes: 3 }] },
  { id: "branch", name: "Branch", tabs: [{ id: "b", name: "Shell", named: true, index: 1, panes: 1 }] },
  { id: "other", name: "Other", tabs: [{ id: "c", name: "1", index: 1, panes: 2 }] },
];
const panes = [
  { tab: "a", terminal: "t1", pane: "p1", status: "idle" },
  { tab: "a", terminal: "t2", pane: "p2", program: { name: "zsh" } },
  { tab: "a", terminal: "t3", pane: "p3", name: "Tests" },
  { tab: "b", terminal: "t4", pane: "p4", program: { name: "fish" } },
  { tab: "c", terminal: null, pane: "p5", mod: "files" },
  { tab: "c", terminal: "t6", pane: "p6" },
];
const calls = [];
let state;
const mocks = {
  "gpui-kit": { View: class {}, div: element, svg: path => element(["svg", path]), image: path => element(["image", path]) },
  "gpui-base": { h_flex: element, v_flex: element, ScrollHandle: { new: () => ({ scroll_to_item() {} }) }, InputState: {}, Input: {} },
  herdr: {
    checking: () => true, spaces: () => spaces, panes: () => state.panes, machines: () => [], knownAgents: async () => [],
    agents: () => state.agents, setAgentOrder: order => { state.order = order; },
    terminals: () => [{ address: "t6", labels: { "herdr.ports.logs": "container:db" } }, { address: "hidden" }, ...state.helpers],
    run: (...args) => calls.push(args), theme: () => ({}), layout: () => ({ id: "sidebar", size: { px: state.width } }),
    props() {}, shared() {}, setShared() {}, focused() {}, window() {}, home() {}, appHome() {},
    openOverlay() {}, closeOverlay() {}, nextCommand() {}, exec() {}, notify() {}, hc() {}, watchFolder() {},
  },
};
const key = Symbol.for("agents-servers.test");
globalThis[key] = mocks;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (!(specifier in mocks)) return next(specifier, context);
    const source = Object.keys(mocks[specifier]).map(name =>
      `export const ${name} = globalThis[Symbol.for("agents-servers.test")]["${specifier}"].${name};`).join("\n");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { default: Sidebar } = await import("./main.js");
hooks.deregister();
delete globalThis[key];
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
after(() => { delete globalThis.localStorage; });

function flatten(node) {
  return typeof node === "string" ? [node] : [node, ...node.nodes.flatMap(flatten)];
}

function setup() {
  calls.length = 0;
  state = {
    width: 268,
    helpers: [],
    panes: panes.map(p => ({ ...p })),
    agents: [{ address: "t1", space: "repo", tab: "a", pane: "p1", status: "idle", pinned: true }],
  };
  const cx = { spawn() {}, timer: { every() {} }, notify() {} };
  const sidebar = new Sidebar();
  sidebar.init({}, cx);
  const git = { repo: "repo", branch: "main" };
  sidebar.sp.ordered = () => [
    { w: spaces[0], g: git }, { w: spaces[1], g: { ...git, branch: "feat", linked: true }, tree: true }, { w: spaces[2] },
  ];
  const port = (terminal, port) => ({ terminal, port, pid: port, comm: "node", argv: ["node"], log_files: [], hosts: [] });
  sidebar.servers.data = {
    ports: [port("t2", 3000), port("t2", 4000), port("t4", 5000)],
    compose: [{ project: "api", project_terminal: "t2", service: "db", container: "api-db", ports: [] }],
  };
  let rows;
  const render = () => {
    const root = sidebar.render(cx);
    rows = flatten(root).filter(node => typeof node.key === "string");
    return root;
  };
  render();
  const row = key => rows.find(node => node.key === key);
  const text = key => flatten(row(key)).filter(value => typeof value === "string");
  const icon = key => flatten(row(key)).find(node => node.icon)?.icon;
  const click = key => { row(key).click({}, cx); render(); };
  const ids = pattern => rows.map(node => node.key).filter(id => pattern.test(id));
  return { sidebar, render, row, text, icon, click, ids };
}

test("sidebar labels share one size and details stay smaller", () => {
  const { render, click } = setup();
  state.agents[0].space_name = "Repo";
  state.helpers.push({ address: "child", parent: "t1", name: "Helper", state: "live" });
  click("grp-servers-repo");

  const sizes = new Map();
  function collect(node, size) {
    if (typeof node === "string") {
      sizes.set(node, [...(sizes.get(node) ?? []), size]);
      return;
    }
    for (const child of node.nodes) collect(child, node.style.textSize ?? size);
  }
  collect(render());
  for (const label of ["Repo", "· Build", "Helper", "main", "feat", "zsh", "Server logs", ":3000"]) {
    assert.ok(sizes.has(label), label);
    for (const size of sizes.get(label)) assert.equal(size, 12, label);
  }
  assert.deepEqual(sizes.get("Tab 1 · 1"), [11]);
  assert.deepEqual(sizes.get("Idle"), [10.5]);
});

test("agent titles keep the same space through loading, status changes and hover", () => {
  const { sidebar, render, row, text } = setup();
  const title = "Loading " + "long-name-".repeat(40);
  state.panes[1].program = { agent: true, name: title };
  state.helpers.push({ address: "child", parent: "t2", name: title, state: "live" });
  render();
  const width = row("agent-details-t2").style.width;
  assert.ok(width > 0);
  assert.deepEqual(text("ag-t2"), [title, "Tab 1"]);
  const agent = { address: "t2", space: "repo", tab: "a", pane: "p2", title };
  state.agents.push(agent);
  for (const [sidebarWidth, labeled] of [[327, true], [268, true], [180, false]]) {
    state.width = sidebarWidth;
    let initialWidths;
    for (const status of ["working", "blocked", "done", "idle"]) {
      agent.status = state.helpers[0].status = status;
      for (const hovered of [null, "t2"]) {
        sidebar.hovered = hovered;
        render();
        const details = row("agent-details-t2").style.width;
        const badge = row("agent-status-t2").style.width;
        const helperBadge = row("agent-status-child").style.width;
        assert.ok(details > badge && badge > 0 && helperBadge > 0);
        assert.equal(text("agent-status-t2").length, labeled ? 1 : 0);
        if (sidebarWidth === 268) assert.equal(details, width);
        initialWidths ??= { details, badge, helperBadge };
        assert.deepEqual({ details, badge, helperBadge }, initialWidths);
        assert.equal(row("agent-title-t2").style.truncated, true);
        assert.equal(row("agent-title-t2").tip, title);
      }
    }
  }
  assert.deepEqual(calls, []);
});

test("the sidebar clips horizontal overflow and width changes leave scrolling alone", () => {
  const { sidebar, render, row } = setup();
  const root = render();
  const list = row("ag-list");
  for (const el of [root, list]) {
    assert.equal(el.style.minWidth, 0);
    assert.equal(el.style.clipX, true);
  }
  const scrolls = [];
  sidebar.scroll.scroll_to_item = index => scrolls.push(index);
  const cx = { notify() {} };
  list.resize({ width: 268, height: 500 }, cx);
  scrolls.length = 0;
  list.resize({ width: 327, height: 500 }, cx);
  assert.deepEqual(scrolls, []);
  list.resize({ width: 327, height: 350 }, cx);
  assert.deepEqual(scrolls, [sidebar.activeTotal]);
});

test("terminal rows follow their worktree and focus the exact split", () => {
  const { text, click, ids } = setup();
  assert.deepEqual(ids(/^(wt-|term-|grp-servers-)/), [
    "wt-repo", "term-t2", "term-t3", "grp-servers-repo", "wt-branch", "term-t4", "grp-servers-branch",
  ]);
  assert.deepEqual(text("term-t2"), ["zsh", "Tab 1 · 1"]);
  assert.deepEqual(text("term-t3"), ["Tests", "Tab 1 · 2"]);
  assert.deepEqual(text("term-t4"), ["Shell", "Tab 1"]);
  assert.deepEqual(text("chip-terminals"), ["3"]);
  assert.deepEqual(text("chip-all"), ["All", "8"]);
  click("term-t3");
  assert.deepEqual(calls, [["pane.focus", { pane: "p3" }]]);
  click("chip-terminals");
  assert.deepEqual(ids(/^(ag-t|term-|grp-|space-)/), ["space-repo", "term-t2", "term-t3", "term-t4"]);
  click("chip-agents");
  assert.deepEqual(ids(/^(ag-t|term-|grp-servers-)/), ["ag-t1"]);
});

test("terminals come before agents and the collapsed server group stays last", () => {
  const { render, ids, click } = setup();
  state.agents[0].pinned = false;
  render();
  const rows = () => ids(/^(wt-|term-|ag-t|grp-servers-)/);
  assert.deepEqual(rows().slice(0, 5), ["wt-repo", "term-t2", "term-t3", "ag-t1", "grp-servers-repo"]);
  click("chip-agents");
  assert.deepEqual(rows(), ["wt-repo", "ag-t1"]);
});

test("known programs use their own icons before a status arrives", () => {
  for (const [key, name, tint] of [
    ["cursor", "Cursor", true], ["antigravity", "Antigravity", false], ["pi", "Pi", true], ["custom", "Custom", false],
  ]) {
    const { sidebar, render, icon, text, ids, click } = setup();
    const path = `icons/${key}.svg`;
    sidebar.agentPrograms.set(key, { key, name, icon: path, tint });
    state.panes[1].program = { key, name, agent: false };
    render();
    assert.deepEqual(ids(/^(term-t[23]|ag-t2|grp-servers-repo)$/), ["term-t3", "ag-t2", "grp-servers-repo"]);
    assert.deepEqual(icon("ag-t2"), [tint ? "svg" : "image", path]);
    assert.deepEqual(text("ag-t2"), [name, "Tab 1"]);
    assert.deepEqual(text("chip-agents"), ["2"]);
    assert.deepEqual(text("chip-terminals"), ["2"]);
    assert.deepEqual(state.order, ["t1"]);
    click("chip-agents");
    click("ag-t2");
    assert.deepEqual(calls, [["pane.focus", { pane: "p2" }]]);
    click("chip-terminals");
    assert.deepEqual(ids(/^term-/), ["term-t3", "term-t4"]);
  }
});

test("Cursor shows its topic in the sidebar and Jump without reporting a status", () => {
  const { sidebar, render, text } = setup();
  const program = { key: "cursor", name: "Cursor", agent: false };
  sidebar.agentPrograms.set(program.key, program);
  state.panes[1].program = program;
  state.panes[1].title = "Draft email docs";
  render();
  assert.deepEqual(text("ag-t2"), ["Draft email docs", "Tab 1"]);
  assert.equal(sidebar.last.label({ address: "t2" }), "Draft email docs");
  state.panes[1].name = "My split";
  render();
  assert.deepEqual(text("ag-t2"), ["My split", "Tab 1"]);
});

test("the first report updates one row and returning to a shell clears the agent icon", () => {
  const { sidebar, render, ids, icon, text } = setup();
  const pi = { key: "pi", name: "Pi", icon: "icons/pi.svg", tint: true, agent: true };
  state.panes[1].program = pi;
  render();
  assert.deepEqual(icon("ag-t2"), ["svg", pi.icon]);
  assert.deepEqual(ids(/^agent-status-t2$/), []);
  sidebar.agentPrograms.set("pi", pi);
  state.agents.push({ address: "t2", space: "repo", pane: "p2", tab: "a", app: "pi", status: "working",
    program: { key: "agent", icon: "icons/agent.svg" } });
  render();
  assert.deepEqual(ids(/^(ag|term)-t2$/), ["ag-t2"]);
  assert.deepEqual(text("agent-status-t2"), ["Working"]);
  assert.deepEqual(icon("ag-t2"), ["svg", pi.icon]);
  assert.deepEqual(state.order, ["t1", "t2"]);
  state.agents.pop();
  state.panes[1].app = "pi";
  state.panes[1].program = { key: "shell", name: "zsh", shell: true };
  render();
  assert.deepEqual(ids(/^(ag|term)-t2$/), ["term-t2"]);
  assert.deepEqual(icon("term-t2"), ["svg", "mods/agents-servers/terminal.svg"]);
  assert.deepEqual(state.order, ["t1"]);
});

test("server logs start closed and expand independently across scans and filters", () => {
  const { sidebar, render, text, click, ids } = setup();
  assert.deepEqual(ids(/^srv-/), []);
  assert.deepEqual(text("grp-servers-repo"), ["Server logs", "3"]);
  click("grp-servers-repo");
  assert.deepEqual(ids(/^srv-/), ["srv-port-3000-3000", "srv-port-4000-4000", "srv-docker-api", "srv-svc-api-db"]);
  click("srv-port-3000-3000");
  assert.deepEqual(calls, [["pane.focus", { terminal: "t2" }]]);
  sidebar.servers.data.ports.shift();
  render();
  assert.deepEqual(text("grp-servers-repo"), ["Server logs", "2"]);
  click("chip-servers");
  assert.deepEqual(ids(/^(term-|ag-t|srv-port-)/), ["srv-port-4000-4000"]);
  click("grp-servers-branch");
  click("grp-servers-repo");
  click("chip-all");
  assert.deepEqual(ids(/^srv-/), ["srv-port-5000-5000"]);
  sidebar.servers.data.ports.pop();
  render();
  assert.deepEqual(ids(/^grp-servers-/), ["grp-servers-repo"]);
});
