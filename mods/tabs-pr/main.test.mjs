import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

const native = {};
function element() {
  const nodes = [];
  const data = { nodes };
  const methods = {
    border_b: value => { data.bottomBorder = value; },
    border_t: value => { data.topBorder = value; },
    border_color: value => { data.borderColor = value; },
    id: value => { data.id = value; },
    max_w: value => { data.maxWidth = value; },
    size: value => { data.pixels = value; },
    bg: value => { data.background = value; },
    text_color: value => { data.color = value; },
    hover: apply => { data.hoverStyle = apply(element()); },
    tooltip: value => { data.tip = value; },
    child: value => { nodes.push(value); },
    children: values => { nodes.push(...values); },
    on_mouse_down: (button, handler) => { if (button === "left") data.mouseDown = handler; },
    on_mouse_up: (button, handler) => { if (button === "left") data.mouseUp = handler; },
    on_click: click => { data.click = click; },
    on_size_change: handler => { data.resize = handler; },
    when: (enabled, apply) => { if (enabled) apply(node); },
  };
  const node = new Proxy(data, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { methods[key]?.(...args); return node; };
    },
  });
  return node;
}

const palette = { selected: "#3c4e68", background: "#090909", raised: "raised", chrome: "chrome", hover: "hover", accent: "#a3c7ff", foreground: "#d4d4d4", muted: "#969696" };

// Load the real tab view with a stand-in for Herdr's native imports.
const mocks = {
  "gpui-kit": { View: class {}, div: element, svg: path => Object.assign(element(), { path }), image: element },
  "gpui-base": { h_flex: element, v_flex: element, ScrollHandle: { new: () => ({ scroll_to_item() {} }) } },
  herdr: {
    appHome: () => "/app",
    checking: () => false,
    readTextFile: path => native.read(path),
    layout: () => native.layout,
    shared: key => native.shared[key],
    spaces: () => [{ id: native.space, active: true, ...native.tabs ? { tabs: native.tabs } : {} }],
    panes: () => native.panes,
    run: (cmd, args) => native.calls.push([cmd, args]),
    openOverlay: args => native.overlays.push(args),
    closeOverlay: () => {},
    props: () => native.props ?? {},
    settings: () => ({}),
    theme: () => palette,
    window: () => native.window,
  },
};
const mockKey = Symbol.for("tabs-pr test: native modules");
globalThis[mockKey] = mocks;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!(specifier in mocks)) return nextResolve(specifier, context);
    const source = Object.keys(mocks[specifier])
      .map(key => `export const ${key} = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(mockKey))})][${JSON.stringify(specifier)}].${key};`)
      .join("\n");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { default: Tabs } = await import("./main.js");
hooks.deregister();
delete globalThis[mockKey];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.nodes ?? node?.children ?? []) {
    const result = find(child, id);
    if (result) return result;
  }
}

function setup(saved = null, read = () => null) {
  native.layout = JSON.parse(readFileSync(new URL("../../layouts/main-custom.json", import.meta.url)));
  native.space = "worktree";
  native.tabs = [];
  native.panes = [];
  native.window = null;
  native.shared = {};
  native.calls = [];
  native.overlays = [];
  native.read = read;
  globalThis.localStorage = {
    getItem: () => saved,
    setItem: (_key, value) => { saved = value; },
  };
  const tabs = new Tabs();
  const tasks = [];
  tabs.init({}, { spawn: task => tasks.push(task({ notify() {} })) });
  return { tabs, tasks, stored: () => JSON.parse(saved) };
}

const select = child => ["layout.select", { stack: "panel-body", child }];
const show = ["layout.show", { id: "panel" }];
const hide = ["layout.hide", { id: "panel" }];

function useJoinedLayout() {
  native.layout = JSON.parse(readFileSync(new URL("../../layouts/main-custom-joined.json", import.meta.url)));
}

test("the custom header keeps Files and toggles Pull Requests in the panel stack", () => {
  const { tabs } = setup("{}");
  native.shared["workspace.panels"] = ["files", "changes"];
  assert.equal(find(native.layout, "tabs").content.mod, "tabs-pr");
  assert.deepEqual(find(native.layout, "panel-body").children.map(child => child.id), ["files", "pull-request", "ticket", "automations"]);
  const header = tabs.render();
  assert.ok(find(header, "panel-files"));
  assert.equal(find(header, "panel-changes"), undefined);
  assert.ok(find(header, "panel-pull-request").nodes.includes("Pull Requests"));
  find(header, "panel-pull-request").click();
  assert.deepEqual(native.calls, [select("pull-request"), show]);
  find(native.layout, "panel").hidden = false;
  find(native.layout, "panel-body").active = "pull-request";
  find(tabs.render(), "panel-pull-request").click();
  assert.deepEqual(native.calls, [select("pull-request"), show, hide]);
});

test("saved Pull Requests and Changes selections stay closed when entering a space", () => {
  const { tabs } = setup(JSON.stringify({ worktree: "pull-request", legacy: "changes", other: "files" }));
  tabs.render();
  native.space = "legacy";
  tabs.render();
  assert.deepEqual(native.calls, []);
  native.space = "other";
  tabs.render();
  assert.deepEqual(native.calls, [select("files"), show]);
});

test("the sheet marker opts into a flush active tab that keeps its visible fill on hover", () => {
  const { tabs } = setup("{}");
  native.tabs = [{ id: "work", active: true, named: true, name: "A long worktree tab name" }];
  native.panes = [{ tab: "work", program_background: "#ffffff" }];
  const original = tabs.render();
  assert.equal(original.bottomBorder, 1);
  assert.equal(find(original, "tab-work").background, palette.selected);
  assert.equal(find(original, "tab-work").borderColor, palette.accent);

  useJoinedLayout();
  const joined = tabs.render();
  assert.equal(Object.hasOwn(joined, "bottomBorder"), false);
  const active = find(joined, "tab-work");
  assert.equal(active.background, "#ffffff");
  assert.equal(active.color, "#000000");
  assert.equal(active.topBorder, 3);
  assert.equal(active.borderColor, "#000000");
  assert.equal(active.hoverStyle.background, "#ffffff");
  assert.deepEqual(find(joined, "tab-slot-work").nodes.slice(1).map(foot => [foot.path, foot.color]), [
    ["mods/sheet-tabs/foot-left.svg", "#ffffff"],
    ["mods/sheet-tabs/foot-right.svg", "#ffffff"],
  ]);

  native.panes.push({ tab: "work", program_background: "#000000" });
  const split = find(tabs.render(), "tab-work");
  assert.equal(split.background, palette.background);
  assert.equal(split.hoverStyle.background, palette.background);
  native.panes[1].zoomed = true;
  const zoomed = find(tabs.render(), "tab-work");
  assert.equal(zoomed.background, "#000000");
  assert.equal(zoomed.color, "#ffffff");
  assert.equal(zoomed.borderColor, palette.accent);
});

test("the joined tab highlight follows the selected tab after a click", () => {
  const { tabs } = setup("{}");
  useJoinedLayout();
  native.tabs = [
    { id: "one", name: "One", named: true, active: true },
    { id: "two", name: "Two", named: true, active: false },
  ];
  const before = tabs.render();
  assert.equal(find(before, "tab-one").borderColor, palette.accent);
  const two = find(before, "tab-two");
  assert.equal(Object.hasOwn(two, "topBorder"), false);
  two.mouseDown({ click_count: 1 }, { stop_propagation() {} });
  two.mouseUp();
  assert.deepEqual(native.calls, [["tab.select", { id: "two" }]]);

  native.tabs[0].active = false;
  native.tabs[1].active = true;
  const after = tabs.render();
  assert.equal(Object.hasOwn(find(after, "tab-one"), "topBorder"), false);
  assert.equal(find(after, "tab-two").borderColor, palette.accent);
  assert.equal(find(after, "tab-two").hoverStyle.background, palette.background);
});

test("a narrow joined row shrinks the active tab and keeps every tool reachable", () => {
  const { tabs } = setup("{}");
  useJoinedLayout();
  native.tabs = [{ id: "work", active: true, named: true, name: "A long worktree tab name" }];
  native.window = { platform: "windows", buttons: true };
  const normal = tabs.render();
  assert.ok(find(normal, "panel-files").nodes.includes("Files"));
  normal.resize({ width: 325 }, { notify() {} });
  find(normal, "tab-scroll").resize({ width: 70 }, { notify() {} });
  const compact = tabs.render();
  assert.equal(find(compact, "tab-work").maxWidth, 70);
  assert.equal(find(compact, "tab-work").tip, "A long worktree tab name");
  for (const [id, label] of [
    ["panel-files", "Files"], ["panel-pull-request", "Pull Requests"], ["open-tickets", "Tickets"], ["panel-automations", "Automations"],
  ]) {
    const button = find(compact, id);
    assert.equal(button.tip, label);
    assert.equal(button.nodes.length, 1);
    assert.match(button.nodes[0].path, /\.svg$/);
    button.click();
  }
  for (const id of ["tab-new", "minimize", "maximize", "close-window"]) {
    const button = find(compact, id);
    assert.ok(button.tip);
    button.click();
  }
  assert.deepEqual(native.calls, [
    select("files"), show,
    select("pull-request"), show,
    ["tab.new", { name: "Tickets", mod: "pull-request", props: { view: "board" } }],
    select("automations"), show,
    ["window.minimize", undefined], ["window.maximize", undefined], ["window.close", undefined],
  ]);
  assert.equal(native.overlays[0].mod, "new-menu");
});

test("Files choices carry across layouts and spaces while Pull Requests stays on request", () => {
  const { tabs, stored } = setup(JSON.stringify({ worktree: "files", other: null }));
  tabs.render();
  assert.deepEqual(native.calls, [select("files"), show]);

  const restored = setup(JSON.stringify(stored())).tabs;
  useJoinedLayout();
  restored.render();
  assert.deepEqual(native.calls, [select("files"), show]);
  find(native.layout, "panel").hidden = false;
  restored.render();
  native.space = "other";
  restored.render();
  assert.deepEqual(native.calls.at(-1), hide);
  find(native.layout, "panel").hidden = true;
  find(restored.render(), "panel-pull-request").click();
  find(native.layout, "panel-body").active = "pull-request";
  find(native.layout, "panel").hidden = false;
  restored.render();
  native.space = "worktree";
  restored.render();
  assert.deepEqual(native.calls.slice(-2), [select("files"), show]);
  find(native.layout, "panel-body").active = "files";
  restored.render();
  native.space = "other";
  restored.render();
  assert.deepEqual(native.calls.at(-1), hide);
});

test("Pull Requests closes on a space switch and opens again on request", () => {
  const { tabs, stored } = setup("{}");
  const panel = find(native.layout, "panel");
  const body = find(native.layout, "panel-body");
  find(tabs.render(), "panel-pull-request").click();
  assert.deepEqual(native.calls, [select("pull-request"), show]);
  panel.hidden = false;
  body.active = "pull-request";
  tabs.render();
  assert.equal(stored().worktree, null);

  native.space = "other";
  tabs.render();
  assert.deepEqual(native.calls.slice(2), [hide]);
  panel.hidden = true;
  tabs.render();

  native.space = "worktree";
  const header = tabs.render();
  assert.deepEqual(native.calls.slice(3), []);
  find(header, "panel-pull-request").click();
  assert.deepEqual(native.calls.slice(3), [select("pull-request"), show]);
});

test("a visible Pull Requests panel closes when the tab bar starts", () => {
  const { tabs } = setup("{}");
  find(native.layout, "panel").hidden = false;
  find(native.layout, "panel-body").active = "pull-request";
  tabs.render();
  assert.deepEqual(native.calls, [hide]);
});

test("the clone imports only the shipped mod's panel choices on first load", async () => {
  const { tabs, tasks, stored } = setup(null, path => {
    assert.equal(path, "/app/data/tabs/store.json");
    return JSON.stringify({
      panels: JSON.stringify({ worktree: "changes", other: "files", never: null }),
      unrelated: "unused",
    });
  });
  assert.equal(tasks.length, 1);
  await tasks[0];
  assert.deepEqual(stored(), { worktree: null, other: "files", never: null });
  tabs.render();
  assert.deepEqual(native.calls, []);
});

test("a panel click during migration takes precedence over the shipped choice", async () => {
  let finishRead;
  const legacy = new Promise(resolve => { finishRead = resolve; });
  const { tabs, tasks, stored } = setup(null, () => legacy);
  find(tabs.render(), "panel-files").click();
  assert.deepEqual(native.calls, [select("files"), show]);
  find(native.layout, "panel").hidden = false;
  finishRead(JSON.stringify({ panels: JSON.stringify({ worktree: "changes", other: "files" }) }));
  await tasks[0];
  tabs.render();
  assert.deepEqual(native.calls, [select("files"), show]);
  assert.deepEqual(stored(), { worktree: "files", other: "files" });
});

test("the importer keeps clone state written by another view while it was reading", async () => {
  let finishRead;
  const legacy = new Promise(resolve => { finishRead = resolve; });
  const { tabs, tasks, stored } = setup(null, () => legacy);
  localStorage.setItem("panels", JSON.stringify({ worktree: "files" }));
  finishRead(JSON.stringify({ panels: JSON.stringify({ worktree: "changes" }) }));
  await tasks[0];
  tabs.render();
  assert.deepEqual(stored(), { worktree: "files" });
  assert.deepEqual(native.calls, [select("files"), show]);
});

test("the Automations button shows its panel in the right stack", () => {
  const { tabs } = setup("{}");
  assert.deepEqual(find(native.layout, "panel-body").children.map(child => child.id), ["files", "pull-request", "ticket", "automations"]);
  find(tabs.render(), "panel-automations").click();
  assert.deepEqual(native.calls, [select("automations"), show]);
  assert.equal(find(native.layout, "status").children.find(child => child.id === "scheduler").content.props.view, "scheduler");
});

test("a layout without the Automations panel gets no Automations button", () => {
  const { tabs } = setup("{}");
  const body = find(native.layout, "panel-body");
  body.children = body.children.filter(child => child.id !== "automations");
  assert.equal(find(tabs.render(), "panel-automations"), undefined);
  assert.ok(find(tabs.render(), "panel-files"));
});

test("the Tickets button opens the board in its own tab, or goes to the one already open", () => {
  const { tabs } = setup("{}");
  find(tabs.render(), "open-tickets").click();
  assert.deepEqual(native.calls, [["tab.new", { name: "Tickets", mod: "pull-request", props: { view: "board" } }]]);
  native.tabs = [{ id: "t1", name: "shell" }, { id: "t7", name: "Tickets" }];
  native.calls = [];
  try {
    find(tabs.render(), "open-tickets").click();
    assert.deepEqual(native.calls, [["tab.select", { id: "t7" }]]);
  } finally { delete native.tabs; }
});

test("the Tickets button keeps its selected fill on hover when the second Tickets tab is active", () => {
  const { tabs } = setup("{}");
  native.tabs = [
    { id: "shell", name: "shell" },
    { id: "first", name: "Tickets", named: true },
    { id: "second", name: "Tickets", named: true, active: true },
  ];
  try {
    const header = tabs.render();
    const tickets = find(header, "open-tickets");
    assert.equal(tickets.background, palette.selected);
    assert.equal(tickets.color, "#d4d4d4e6");
    assert.equal(tickets.hoverStyle.background, palette.selected);
    assert.equal(tickets.hoverStyle.color, palette.foreground);
    assert.equal(find(header, "tab-second").hoverStyle.background, palette.selected);
    assert.equal(find(header, "tab-second").color, palette.foreground);
    assert.equal(find(header, "tab-title-second").tip, "Tickets");
    tickets.click();
    assert.deepEqual(native.calls, [["tab.select", { id: "first" }]]);

    native.tabs[2].active = false;
    native.tabs[0].active = true;
    const inactive = find(tabs.render(), "open-tickets");
    assert.equal(inactive.background, palette.chrome);
    assert.equal(inactive.color, palette.muted);
    assert.equal(find(tabs.render(), "tab-second").color, palette.foreground + "c7");
    assert.equal(inactive.hoverStyle.background, palette.hover);
  } finally { delete native.tabs; }
});

test("the active tab close target isolates mouse events from selection and reorder", () => {
  const { tabs } = setup("{}");
  native.tabs = [
    { id: "one", name: "One", named: true, active: true },
    { id: "two", name: "Two", named: true },
    { id: "integrations", name: "Integrations", named: true },
  ];
  try {
    const header = tabs.render();
    const active = find(header, "tab-one");
    const other = find(header, "tab-two");
    const close = find(active, "close-one");
    assert.equal(close.pixels, 26);
    assert.equal(close.nodes[0].pixels, 12);
    assert.equal(find(other, "close-two"), undefined);
    const event = { click_count: 1 };
    function closeEvent(method) {
      let stopped = false;
      close[method](event, { stop_propagation() { stopped = true; } });
      assert.equal(stopped, true, method);
    }

    closeEvent("mouseDown");
    closeEvent("mouseUp");
    assert.deepEqual(native.calls, []);
    closeEvent("click");
    assert.deepEqual(native.calls, [["tab.close", { id: "one" }]]);

    other.mouseDown(event, { stop_propagation() {} });
    closeEvent("mouseUp");
    assert.equal(tabs.pressed, null);
    assert.equal(native.calls.length, 1);
    other.mouseDown(event, { stop_propagation() {} });
    active.mouseUp(event);
    assert.deepEqual(native.calls.slice(1), [["tab.move", { id: "two", index: 1 }]]);

    const closeIntegrations = find(header, "close-integrations");
    assert.equal(closeIntegrations.tip, "Close Integrations");
    closeIntegrations.click(event, { stop_propagation() {} });
    assert.deepEqual(native.calls.slice(2), [["tab.close", { id: "integrations" }]]);
  } finally { delete native.tabs; }
});

test("tabs scrolled out of view show a count on each side that lists them", () => {
  const { tabs } = setup("{}");
  useJoinedLayout();
  native.tabs = ["a", "b", "c", "d", "e"].map(id => ({ id, active: id === "c", named: true, name: id.toUpperCase() }));
  tabs.scroll = { scroll_to_item() {}, offset: () => ({ x: 110 }), viewport_size: () => ({ width: 200 }) };
  let timer;
  const cx = { notify() {}, timer: { after: (_ms, run) => { timer = run; return { cancel() {} }; } } };
  const first = tabs.render(cx);
  for (const id of ["a", "b", "c", "d", "e"]) find(first, `tab-slot-${id}`).resize({ width: 97 }, cx);
  timer(cx);
  const row = tabs.render(cx);
  assert.equal(find(row, "more-left").nodes[0], "‹ 2");
  assert.equal(find(row, "more-right").nodes[0], "2 ›");
  find(row, "more-left").click();
  assert.deepEqual(native.overlays.at(-1).props, { hidden: ["b", "a"] });
  assert.equal(find(row, "tab-scroll-bar"), undefined);
});

test("a joined tab row on a dark theme frames the active tab and fills the others", () => {
  const { tabs } = setup("{}");
  useJoinedLayout();
  const dark = { chrome: "#030407", background: "#06080c", hover: "#333e4e", border: "#303947" };
  const saved = { ...palette };
  Object.assign(palette, dark);
  try {
    native.tabs = [{ id: "one", active: false, named: true, name: "One" }, { id: "two", active: true, named: true, name: "Two" }];
    const row = tabs.render();
    const frame = find(row, "tab-frame-two");
    assert.equal(frame.background, dark.border);
    assert.equal(find(frame, "tab-two").background, dark.background);
    assert.equal(find(row, "tab-one").background, "#191e27");
    assert.equal(find(row, "tab-frame-one"), undefined);
  } finally { Object.assign(palette, saved); }
});
