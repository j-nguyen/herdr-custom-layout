import assert from "node:assert/strict";
import { test } from "node:test";
import { addConnection, normalize, removeConnection, setBranch, setConnection, setRepo, setStatus, toggleRepoTracker } from "./integrations.mjs";

// Herdr 0.1.18's native `herdr-app check` reports "structuredClone is not
// defined" when addConnection runs. Match that runtime capability here.
function withoutStructuredClone(run) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "structuredClone");
  delete globalThis.structuredClone;
  try { return run(); }
  finally { if (descriptor) Object.defineProperty(globalThis, "structuredClone", descriptor); }
}

const fixture = () => normalize({
  connections: [{ id: "github-1", kind: "github", name: "GitHub", role: "both" }],
  repos: { repo: { tickets: ["github-1"], scope: { "github-1": "team" }, host: "github-1" } },
  statusMap: { "github-1": { todo: "Open" } },
});

for (const [name, edit, verify] of [
  ["add GitHub", data => addConnection(data, "github"), next => assert.equal(next.connections[1].id, "github-2")],
  ["change connection role", data => setConnection(data, "github-1", { role: "tracker" }), next => assert.equal(next.connections[0].role, "tracker")],
  ["choose repo host", data => setRepo(data, "repo", { host: "none" }), next => assert.equal(next.repos.repo.host, "none")],
  ["toggle repo tracker", data => toggleRepoTracker(data, "repo", "github-1"), next => assert.deepEqual(next.repos.repo.tickets, [])],
  ["toggle write-back", data => setStatus(data, "github-1", { writeBack: true }), next => assert.equal(next.statusMap["github-1"].writeBack, true)],
  ["edit branch settings", data => setBranch(data, { name: "{key}" }), next => assert.equal(next.branch.name, "{key}")],
  ["remove connection", data => removeConnection(data, "github-1"), next => { assert.deepEqual(next.connections, []); assert.deepEqual(next.repos.repo.tickets, []); }],
]) {
  test(`${name} works without the unsupported native structuredClone global`, () => {
    const original = fixture();
    const before = JSON.stringify(original);
    const next = withoutStructuredClone(() => edit(original));
    verify(next);
    assert.equal(JSON.stringify(original), before, "editing must preserve the prior snapshot");
    next.repos.repo.scope["github-1"] = "mine";
    assert.equal(original.repos.repo.scope["github-1"], "team", "nested objects must be independent");
  });
}
