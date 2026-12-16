import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

// Load the mod unchanged with a stub for the host module.
const host = Symbol.for("autotitle.test.host");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "herdr") return next(specifier, context);
    const source = ["agents", "panes", "spaces", "terminals", "run", "shared"]
      .map(name => `export const ${name} = (...args) => globalThis[Symbol.for("autotitle.test.host")].${name}(...args);`)
      .join("\n");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { AutoTitle, AUTOTITLE_KEY } = await import("./autotitle.js");
hooks.deregister();
after(() => {
  delete globalThis[host];
  delete globalThis.localStorage;
});

function fixture(options = {}) {
  const state = {
    tabs: [{ id: "tab", named: false, name: "1" }],
    agents: [{ tab: "tab", address: "t1", title: "✳ Terminal topic" }],
    panes: [], programs: new Map(),
    terminals: [{ address: "t1", labels: { "task.title": "Fix login redirect" } }],
    attempts: [], writes: [], ...options,
  };
  globalThis.localStorage = {
    getItem(key) {
      assert.equal(key, "autotitles");
      if (state.readFails) throw new Error("storage unavailable");
      return state.saved ?? null;
    },
    setItem(key, value) {
      assert.equal(key, "autotitles");
      if (state.writeFails) throw new Error("storage unavailable");
      state.saved = value;
      state.writes.push(JSON.parse(value));
    },
  };
  globalThis[host] = {
    agents: () => state.agents,
    panes: () => state.panes,
    spaces: () => state.tabs.length ? [{ tabs: state.tabs }] : [],
    terminals: () => state.terminals,
    shared: key => { assert.equal(key, AUTOTITLE_KEY); return state.enabled; },
    run(command, args) {
      assert.equal(command, "tab.rename");
      state.attempts.push(args);
      if (state.renameFails) throw new Error("rename failed");
      Object.assign(state.tabs.find(tab => tab.id === args.id), { named: true, name: args.name });
      return null;
    },
  };
  state.start = () => new AutoTitle(state.programs).start({ timer: {
    every(ms, callback) { assert.equal(ms, 3000); state.check = callback; },
  } });
  state.start();
  return state;
}

test("known harnesses follow the live pane title without a status report", () => {
  for (const [key, name] of [["cursor", "Cursor"], ["antigravity", "Antigravity"], ["pi", "Pi"], ["custom", "My Agent"]]) {
    const program = { key, name, agent: false };
    const pane = { tab: "tab", terminal: "t1", program, title: "Draft email docs" };
    const state = fixture({ agents: [], panes: [pane], terminals: [] });
    assert.deepEqual(state.attempts, []);
    state.programs.set(key, program);
    state.check();
    assert.equal(state.tabs[0].name, "Draft email docs");
    pane.title = "Review the email docs";
    state.check();
    assert.equal(state.tabs[0].name, "Review the email docs");
    state.tabs[0].name = "My manual name";
    pane.title = "Another topic";
    state.check();
    assert.equal(state.tabs[0].name, "My manual name");
  }
});

test("an unreported first agent keeps precedence over a reporting agent in another split", () => {
  const state = fixture({
    panes: [
      { tab: "tab", terminal: "shell", program: { shell: true }, title: "Unrelated shell" },
      { tab: "tab", terminal: "remote/t1", program: { name: "Cursor" }, title: "Cursor topic" },
      { tab: "tab", terminal: "t2" },
    ],
    programs: new Map([["Cursor", { key: "cursor", name: "Cursor" }]]),
    agents: [{ tab: "tab", address: "t2", title: "Second topic" }],
    terminals: [
      { address: "t1", labels: { "task.title": "Local task" } },
      { address: "remote/t1", labels: { "task.title": "Remote task" } },
    ],
  });
  assert.deepEqual(state.writes, [{ tab: "Remote task" }]);
  state.terminals.pop();
  state.check();
  assert.equal(state.tabs[0].name, "Cursor topic");
});

test("only a current agent can claim a tab and generic names do not become titles", () => {
  const pane = { tab: "tab", terminal: "t1", program: { name: "Tool", agent: true }, title: "Tool" };
  const state = fixture({ agents: [], panes: [pane], terminals: [] });
  assert.deepEqual(state.attempts, []);
  pane.title = "Build the dashboard";
  state.check();
  assert.equal(state.tabs[0].name, "Build the dashboard");
  pane.program = { shell: true, name: "zsh" };
  pane.app = "cursor";
  state.programs.set("cursor", { key: "cursor", name: "Cursor" });
  state.terminals.push({ address: "t1", labels: { "task.title": "Stale task" } });
  state.check();
  assert.equal(state.attempts.length, 1);
});

test("retains ownership when the app starts before spaces load and when tabs later disappear", () => {
  const state = fixture({ saved: '{"tab":"Old task"}', tabs: [] });
  assert.deepEqual(state.writes, []);
  state.tabs = [{ id: "tab", named: true, name: "Old task" }];
  state.check();
  assert.deepEqual(state.writes, [{ tab: "Fix login redirect" }]);
  const tabs = state.tabs;
  state.tabs = [];
  state.check();
  assert.equal(state.writes.length, 1);
  state.tabs = tabs;
  state.terminals[0].labels["task.title"] = "New task";
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: "New task" });
});

test("ignores malformed, null, array and primitive storage and keeps only string object entries", () => {
  for (const saved of ["{", "null", '["0"]', '"0"', "false", "42"]) {
    const state = fixture({ saved });
    assert.deepEqual(state.writes, [{ tab: "Fix login redirect" }], saved);
  }
  const state = fixture({ saved: '{"keep":"Absent title","number":2,"array":[],"object":{},"nil":null}' });
  assert.deepEqual(state.writes, [{ keep: "Absent title", tab: "Fix login redirect" }]);
});

test("revokes ownership for manual names even when the name equals the current candidate", () => {
  const state = fixture({ saved: '{"tab":"Old task"}', tabs: [{ id: "tab", named: true, name: "Fix login redirect" }] });
  assert.deepEqual(state.writes, [{}]);
  state.terminals[0].labels["task.title"] = "Another task";
  state.start();
  assert.deepEqual(state.attempts, []);
  assert.equal(state.tabs[0].name, "Fix login redirect");
  Object.assign(state.tabs[0], { named: false, name: "1" });
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: "Another task" });
});

test("preserves a manual name when there is no matching ownership record", () => {
  const state = fixture({ tabs: [{ id: "tab", named: true, name: "Manual name" }] });
  assert.deepEqual(state.attempts, []);
  assert.deepEqual(state.writes, []);
});

test("disabled naming preserves state until reenabled", () => {
  const state = fixture({ enabled: false });
  assert.deepEqual(state.attempts, []);
  assert.deepEqual(state.writes, []);
  state.enabled = true;
  state.check();
  assert.deepEqual(state.writes, [{ tab: "Fix login redirect" }]);
});

test("uses the first agent and looks up its exact remote terminal address", () => {
  const state = fixture({
    agents: [{ tab: "tab", address: "remote/t1", title: "First topic" }, { tab: "tab", address: "t2", title: "Second topic" }],
    terminals: [
      { address: "t2", labels: { "task.title": "Second label" } },
      { address: "t1", labels: { "task.title": "Local label" } },
      { address: "other/t1", labels: { "task.title": "Other remote label" } },
      { address: "remote/t1", labels: { "task.title": "First remote label" } },
    ],
  });
  assert.deepEqual(state.writes, [{ tab: "First remote label" }]);
  state.terminals.pop();
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: "First topic" });
});

test("prefers the literal normalized label, follows label updates and falls back on removal", () => {
  const state = fixture();
  const labels = state.terminals[0].labels;
  labels["task.title"] = "   @reviewer\n  Fix\t~/paths   ";
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: "@reviewer Fix ~/paths" });
  for (const value of ["  \t ", 42]) {
    labels["task.title"] = value;
    state.check();
    assert.equal(state.tabs[0].name, "Terminal topic");
  }
  labels["task.title"] = "Fix login redirect";
  state.check();
  delete labels["task.title"];
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: "Terminal topic" });
});

test("filters generic terminal topics when no explicit label exists", () => {
  for (const title of ["", "~/work", "/repo", "C:\\repo", "user@host", "codex", "Custom Agent"]) {
    const state = fixture({ terminals: [], agents: [{ tab: "tab", address: "t1", title, program: { name: "Custom Agent" } }] });
    assert.deepEqual(state.attempts, [], title);
  }
});

test("caps a title at 40 Unicode code points including the ellipsis", () => {
  const exact = "🧪".repeat(40);
  const state = fixture({ terminals: [{ address: "t1", labels: { "task.title": exact } }] });
  assert.deepEqual(state.writes, [{ tab: exact }]);
  state.terminals[0].labels["task.title"] += "a";
  state.check();
  assert.deepEqual(state.writes.at(-1), { tab: `${"🧪".repeat(39)}…` });
});

test("tolerates storage failures without reclaiming unknown names", () => {
  const state = fixture({ readFails: true, writeFails: true, tabs: [{ id: "tab", named: true, name: "Manual" }] });
  assert.deepEqual(state.attempts, []);
  state.tabs[0].named = false;
  state.check();
  assert.equal(state.tabs[0].name, "Fix login redirect");
  state.terminals[0].labels["task.title"] = "Another task";
  state.check();
  assert.equal(state.tabs[0].name, "Another task");
  assert.deepEqual(state.writes, []);
});

test("retains the prior record when a rename throws and retries later", () => {
  const state = fixture({ saved: '{"tab":"Old task"}', renameFails: true, tabs: [{ id: "tab", named: true, name: "Old task" }] });
  assert.deepEqual(state.attempts, [{ id: "tab", name: "Fix login redirect" }]);
  assert.deepEqual(state.writes, []);
  assert.equal(state.tabs[0].name, "Old task");
  state.renameFails = false;
  state.check();
  assert.deepEqual(state.writes, [{ tab: "Fix login redirect" }]);
});
