import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

const native = {};
function element() {
  const nodes = [];
  const data = { nodes };
  const methods = {
    id: value => { data.id = value; },
    child: value => { nodes.push(value); },
    children: values => { nodes.push(...values); },
    on_click: click => { data.click = click; },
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

// Load the real tab view with a stand-in for Herdr's native imports.
const mocks = {
  "gpui-kit": { View: class {}, div: element, svg: element, image: element },
  "gpui-base": { h_flex: element, ScrollHandle: { new: () => ({ scroll_to_item() {} }) } },
  herdr: {
    appHome: () => "/app",
    checking: () => false,
    readTextFile: path => native.read(path),
    layout: () => native.layout,
    shared: key => native.shared[key],
    spaces: () => [{ id: native.space, active: true }],
    panes: () => [],
    run: (cmd, args) => native.calls.push([cmd, args]),
    openOverlay: () => {},
    settings: () => ({}),
    theme: () => ({}),
    window: () => null,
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
  native.shared = {};
  native.calls = [];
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

test("the custom header keeps Files and toggles Pull Requests in the panel stack", () => {
  const { tabs } = setup("{}");
  native.shared["workspace.panels"] = ["files", "changes"];
  assert.equal(find(native.layout, "tabs").content.mod, "tabs-pr");
  assert.deepEqual(find(native.layout, "panel-body").children.map(child => child.id), ["files", "pull-request"]);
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

test("existing Changes selections restore Pull Requests and Files still restores per space", () => {
  const { tabs } = setup(JSON.stringify({ worktree: "changes", other: "files" }));
  tabs.render();
  assert.deepEqual(native.calls, [select("pull-request"), show]);
  native.space = "other";
  tabs.render();
  assert.deepEqual(native.calls.slice(2), [select("files"), show]);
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
  assert.deepEqual(stored(), { worktree: "pull-request", other: "files", never: null });
  tabs.render();
  assert.deepEqual(native.calls, [select("pull-request"), show]);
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
