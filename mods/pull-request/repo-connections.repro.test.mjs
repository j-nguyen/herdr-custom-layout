import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { addConnection, createIntegrationsStore, defaultIntegrations } from "./integrations.mjs";

// Record the real settings element tree and invoke its real event handlers.
// No desktop calls, credentials, or user settings are used.
const symbol = Symbol.for("repo-connections.repro.widget");
function element(kind = "div") {
  const node = { kind, nodes: [], styles: new Map(), click: null, identifier: null };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    if (key === "child") return value => { node.nodes.push(value); return proxy; };
    if (key === "children") return values => { node.nodes.push(...values); return proxy; };
    if (key === "when") return (on, render) => { if (on) render(proxy); return proxy; };
    if (key === "id") return id => { node.identifier = id; return proxy; };
    if (key === "on_click") return handler => { node.click = handler; return proxy; };
    return (...args) => { node.styles.set(key, args); return proxy; };
  } });
  return proxy;
}
globalThis[symbol] = element;
const hooks = registerHooks({ resolve(specifier, context, next) {
  const names = { "gpui-kit": ["div", "image", "svg"], "gpui-base": ["h_flex", "v_flex", "Input", "Editor", "TextView"] }[specifier];
  if (!names) return next(specifier, context);
  const factory = 'globalThis[Symbol.for("repo-connections.repro.widget")]';
  const source = names.map(name => ["Input", "Editor", "TextView"].includes(name)
    ? `export const ${name} = { new: () => ${factory}("${name}") };`
    : `export const ${name} = () => ${factory}("${name}");`).join("\n");
  return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
} });
const { drawSettings } = await import("./settings.js");
hooks.deregister();
after(() => { delete globalThis[symbol]; });

function fixture(section, kind = "github") {
  let saved = JSON.stringify(addConnection(defaultIntegrations(), kind));
  const pending = [];
  const store = createIntegrationsStore({ dir: "/fixture", read: async () => saved,
    write: async (_path, text) => { saved = text; } });
  const view = { section, config: JSON.parse(saved), auth: new Map(),
    repoNow: { key: "repo", folder: "/fixture/repo", detect: { host: "github", hostname: "github.com" } },
    field: () => ({}), edit(_cx, change) { this.config = change(this.config); pending.push(change); } };
  const theme = new Proxy({}, { get: () => "#333333" });
  const find = (node, id) => node?.identifier === id ? node : (node?.nodes ?? []).map(child => find(child, id)).find(Boolean);
  const control = id => {
    const found = find(drawSettings(view, theme), id);
    assert.ok(found, `control ${id} exists`);
    return found;
  };
  return { view, control, click(id) { const button = control(id); assert.equal(typeof button.click, "function"); button.click({}, {}); },
    async save() { await store.change(data => pending.splice(0).reduce((value, edit) => edit(value), data)); return store.load(); } };
}

test("repo tracker can be selected, saved, and deselected through rendered callbacks", async () => {
  const f = fixture("repos");
  f.click("repo-tracker-github-1");
  assert.deepEqual((await f.save()).repos.repo.tickets, ["github-1"]);
  f.click("repo-tracker-github-1");
  assert.deepEqual((await f.save()).repos.repo.tickets, []);
});

test("repo host selection changes and persists for Automatic, GitHub, and Off", async () => {
  const f = fixture("repos");
  for (const [id, expected] of [["github-1", "github-1"], ["none", "none"], ["auto", null]]) {
    f.click(`repo-host-${id}`);
    assert.equal((await f.save()).repos.repo.host, expected);
  }
});

test("status and custom-command checkboxes toggle both ways and persist", async () => {
  for (const [section, kind, id, read] of [
    ["status", "github", "github-1-writeback", data => data.statusMap["github-1"].writeBack],
    ["status", "github", "github-1-onlystart", data => data.statusMap["github-1"].onlyOnStart],
    ["connections", "command", "command-1-create", data => data.connections[0].canCreate === true],
  ]) {
    const f = fixture(section, kind);
    f.click(id); assert.equal(read(await f.save()), true);
    f.click(id); assert.equal(read(await f.save()), false);
  }
});

for (const [first, last, remaining] of [["host", "tracker", "tracker"], ["tracker", "host", "host"]]) {
  test(`last enabled ${last} role is disabled or explains why it cannot be unchecked`, () => {
    const f = fixture("connections");
    f.click(`github-1-${first}`);
    assert.equal(f.view.config.connections[0].role, remaining);
    const button = f.control(`github-1-${last}`);
    const before = f.view.config.connections[0].role;
    if (button.click) button.click({}, {});
    const changed = f.view.config.connections[0].role !== before;
    const disabled = !button.click || button.styles.get("disabled")?.[0] === true;
    const reason = button.styles.get("tooltip")?.[0];
    assert.ok(changed || disabled || reason,
      `Clicking the remaining ${last} checkbox leaves role=${before}, with an active handler and no explanation`);
  });
}
