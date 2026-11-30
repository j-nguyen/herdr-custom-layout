import assert from "node:assert/strict";
import { test } from "node:test";
import { authStatus, loginCommand } from "./hosts.mjs";
import { addConnection, createIntegrationsStore, defaultIntegrations, detectRepo, normalize, removeConnection, repoKeyOf, setBranch,
  setConnection, setRepo, setStatus, settingsFor, toggleRepoTracker } from "./integrations.mjs";

const dir = "/app/data/pull-request-integrations";
function disk(files = new Map()) {
  return { files, read: async path => files.get(path) ?? null,
    write: async (path, text, expected) => {
      if ((files.get(path) ?? null) !== expected) throw new Error("stale");
      files.set(path, text);
    } };
}

test("a missing or damaged file is today's behaviour: no connections, no repo settings", async () => {
  const d = disk();
  const store = createIntegrationsStore({ dir, ...d });
  assert.deepEqual(await store.load(), defaultIntegrations());
  d.files.set(store.file, "{not json");
  assert.deepEqual(await store.load(), defaultIntegrations());
});

test("a change is saved with the snapshot it read and reports the new state", async () => {
  const d = disk();
  const saved = [];
  const store = createIntegrationsStore({ dir, ...d, onSaved: data => saved.push(data) });
  await store.change(data => addConnection(data, "gitlab"));
  const next = await store.change(data => setConnection(data, "gitlab-1", { host: "git.corp.example", name: "Corp" }));
  assert.equal(saved.length, 2);
  assert.deepEqual(next.connections[0], { id: "gitlab-1", kind: "gitlab", role: "both", name: "Corp", host: "git.corp.example" });
  assert.deepEqual(JSON.parse(d.files.get(store.file)).connections[0].host, "git.corp.example");
  assert.ok([...d.files.keys()].every(path => path.startsWith(`${dir}/`)));
});

test("a stale write re-reads, re-applies the edit and retries once, then gives up", async () => {
  const d = disk();
  const store = createIntegrationsStore({ dir, ...d });
  await store.change(data => addConnection(data, "github"));
  let raced = false;
  const racing = createIntegrationsStore({ dir, read: d.read, write: async (...args) => {
    if (!raced) {
      raced = true;
      await store.change(data => addConnection(data, "local"));
    }
    return d.write(...args);
  } });
  const next = await racing.change(data => setBranch(data, { footer: "Fixes {key}" }));
  assert.deepEqual(next.connections.map(c => c.id), ["github-1", "local-1"]);
  assert.equal(next.branch.footer, "Fixes {key}");
  const never = createIntegrationsStore({ dir, read: d.read, write: async () => { throw new Error("stale"); } });
  await assert.rejects(never.change(data => data), /stale/);
});

test("tokens and unknown fields never reach the file", async () => {
  const d = disk(new Map([[`${dir}/integrations.json`, JSON.stringify({ version: 1, token: "ghp_secret",
    connections: [{ id: "a", kind: "github", token: "ghp_secret", password: "x", name: "GH" }, { id: "../x", kind: "github" }, { id: "b", kind: "unknown" }],
    repos: { k: { tickets: ["a", "gone"], host: "gone", extra: 1 } }, statusMap: { a: { todo: "Open", apiKey: "k" }, gone: {} } })]]));
  const store = createIntegrationsStore({ dir, ...d });
  const data = await store.change(x => x);
  assert.deepEqual(data.connections, [{ id: "a", kind: "github", role: "both", name: "GH" }]);
  assert.deepEqual(data.repos.k, { tickets: ["a"], scope: {}, host: null });
  assert.deepEqual(Object.keys(data.statusMap), ["a"]);
  assert.ok(!d.files.get(store.file).includes("ghp_secret") && !d.files.get(store.file).includes("apiKey"));
});

test("tracker configuration persists only provider metadata and resets dependent selections", async () => {
  const teamId = "00000000-0000-0000-0000-000000000001";
  const projectId = "00000000-0000-0000-0000-000000000002";
  const data = normalize({
    connections: [
      { id: "linear", kind: "linear", role: "both", credentialPath: "/local/linear.json", teamId, projectId, token: "dropped", host: "dropped" },
      { id: "jira", kind: "jira", credentialPath: "/local/jira.json", projectKey: "ABC", issueTypeId: "10004", siteUrl: "dropped", email: "dropped" },
    ],
    repos: { r: { tickets: ["linear", "jira"], host: "jira" } },
  });
  assert.deepEqual(data.connections, [
    { id: "linear", kind: "linear", role: "tracker", name: "Linear", credentialPath: "/local/linear.json", teamId, projectId },
    { id: "jira", kind: "jira", role: "tracker", name: "Jira", edition: "cloud", credentialPath: "/local/jira.json", projectKey: "ABC", issueTypeId: "10004" },
  ]);
  assert.equal(data.repos.r.host, null);
  assert.equal(setConnection(data, "linear", { teamId: projectId }).connections[0].projectId, undefined);
  assert.equal(setConnection(data, "jira", { projectKey: "NEW" }).connections[1].issueTypeId, undefined);
  assert.equal(setConnection(data, "jira", { credentialPath: "relative.json" }).connections[1].credentialPath, undefined);
  assert.deepEqual(setConnection(data, "jira", { edition: "data-center" }).connections[1],
    { id: "jira", kind: "jira", role: "tracker", name: "Jira", edition: "data-center" });
  assert.equal(addConnection(defaultIntegrations(), "jira").connections[0].edition, "cloud");
});

test("edits keep repos, status maps and connections consistent", () => {
  let data = addConnection(addConnection(defaultIntegrations(), "github"), "command");
  const key = repoKeyOf(null, "/r/.git");
  data = toggleRepoTracker(setRepo(data, key, { host: "github-1" }), key, "command-1");
  data = setStatus(data, "command-1", { todo: "Backlog, Ready", writeBack: true });
  assert.deepEqual(data.repos[key], { tickets: ["command-1"], scope: {}, host: "github-1" });
  assert.deepEqual(settingsFor(data, key).repo.tickets, ["command-1"]);
  assert.deepEqual(settingsFor(data, "other").repo, {});
  assert.equal(toggleRepoTracker(data, key, "command-1").repos[key].tickets.length, 0);
  data = removeConnection(data, "command-1");
  assert.deepEqual(data.repos[key].tickets, []);
  assert.equal(data.statusMap["command-1"], undefined);
  data = removeConnection(data, "github-1");
  assert.equal(data.repos[key].host, null);
  assert.equal(normalize({ connections: [{ id: "c", kind: "command", canCreate: true, command: "x y" }] }).connections[0].canCreate, true);
});

test("repo detection reads the remotes and finds the connections for that host", () => {
  const connections = normalize({ connections: [{ id: "gl", kind: "gitlab", host: "git.corp.example" }, { id: "gh", kind: "github" }] }).connections;
  assert.deepEqual(detectRepo("origin\tgit@github.com:o/r.git (fetch)\n", connections), { host: "github", hostname: "github.com", trackers: ["gh"] });
  assert.deepEqual(detectRepo("origin\tgit@git.corp.example:g/p.git (fetch)\n", connections), { host: "gitlab", hostname: "git.corp.example", trackers: ["gl"] });
  assert.deepEqual(detectRepo("origin\thttps://gitlab.com/g/p (fetch)\n", connections), { host: "gitlab", hostname: "gitlab.com", trackers: [] });
  assert.deepEqual(detectRepo("origin\thttps://elsewhere.example/g/p (fetch)\n", connections), { host: null, hostname: null, trackers: [] });
  assert.equal(detectRepo("origin\tgit@github.com:o/r.git (fetch)\n", connections, { host: "none" }).host, null);
});

test("sign-in status comes from the CLI and the login command has no token", async () => {
  const calls = [];
  const make = (result) => async (cmd, argv, options) => { calls.push([cmd, argv, options]); if (result instanceof Error) throw result; return result; };
  assert.deepEqual(await authStatus(make({ code: 0 }), "github", "", {}), { state: "ok", message: "Signed in" });
  assert.deepEqual(calls[0].slice(0, 2), ["gh", ["auth", "status", "--hostname", "github.com"]]);
  assert.equal((await authStatus(make({ code: 1 }), "gitlab", "git.corp.example")).state, "out");
  assert.equal((await authStatus(make(new Error("spawn glab: not found")), "gitlab", "")).state, "missing");
  assert.equal((await authStatus(make({}), "local", "")).state, "none");
  assert.deepEqual(loginCommand("gitlab", "git.corp.example"), ["glab", "auth", "login", "--hostname", "git.corp.example"]);
  assert.equal(loginCommand("command", ""), null);
});
