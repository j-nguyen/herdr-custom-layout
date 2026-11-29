import assert from "node:assert/strict";
import { test } from "node:test";
import { badgeTone, commandSpace, createBackgroundReader, noticeFor, prKey, PullRequestPoll, statusFor } from "./pr.mjs";
import { buildTree, filterTree } from "./tree.js";

const row = (id, folder, on = null) => ({ w: { id, machine: on }, g: { folder, branch: "feat", repo: "repo" } });
const local = row("local", "/checkout"), remote = row("host/remote", "/checkout", "host");
const entry = (on, values = {}) => ({ on, folder: "/checkout", branch: "feat", updatedAt: 1, number: 14, failed: 1, running: 0, passed: 1, total: 2, ...values });

test("sidebar compares fresh data by worktree, branch and machine", () => {
  const background = { [prKey(null, "/checkout")]: entry(null), [prKey("host", "/checkout")]: entry("host", { number: 15 }) };
  const focused = entry("host", { key: prKey("host", "/checkout"), updatedAt: 2, number: null });
  assert.equal(statusFor(local, background, focused).number, 14);
  assert.equal(statusFor(remote, background, focused).number, null);
  assert.equal(statusFor({ ...remote, g: { ...remote.g, branch: "new" } }, background, focused), null);
  assert.deepEqual([badgeTone(entry(null)), badgeTone({ running: 1 }), badgeTone({ reviewDecision: "CHANGES_REQUESTED" }),
    badgeTone({ reviewDecision: "APPROVED", passed: 2, total: 2 }), badgeTone({})], ["ansi1", "ansi3", "ansi3", "ansi2", "muted"]);
  const tree = buildTree([{ ...local, pr: entry(null) }, { ...remote, tree: true, pr: null }], [], null);
  assert.deepEqual(filterTree(tree, "prs").flatMap(n => n.worktrees).map(r => r.w.id), ["local"]);
});

test("background refreshes eligible worktrees at staggered five-minute intervals without a startup notice", async () => {
  const rows = ["/a", "/b"].map(folder => ({ on: null, folder, branch: "feat" }));
  const started = [], published = [], notices = [];
  const poll = new PullRequestPoll(async row => { started.push(row.folder); return { number: 14 }; },
    (key, data) => published.push([key, data]), (...args) => notices.push(args));
  for (const time of [0, 29999, 30000, 299999]) await poll.tick(rows, time);
  assert.deepEqual(started, ["/a", "/b"]);
  assert.equal(notices.length, 0);
  await poll.tick(rows, 300000);
  assert.deepEqual(started, ["/a", "/b", "/a"]);
  assert.equal(published[2][1].number, 14);
  assert.equal(notices.length, 1);
});

test("poll consults lighter GitHub metadata on the right remote machine and caches the login", async () => {
  const requests = [];
  const read = createBackgroundReader(async (cmd, args, options) => {
    requests.push([cmd, args, options]);
    const out = stdout => ({ code: 0, stdout, stderr: "" });
    if (cmd === "git") return out("origin\tgit@github.com:owner/repo.git (fetch)");
    if (args[1] === "view") return out(JSON.stringify({ number: 14, url: "https://github.com/owner/repo/pull/14", state: "OPEN", statusCheckRollup: [{ context: "lint", state: "SUCCESS" }] }));
    if (args[1] === "user") return out("viewer");
    return out(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } } }));
  });
  const repo = { on: "host", folder: "/checkout", repo: "repo" };
  assert.equal((await read(repo)).passed, 1);
  assert.equal((await read(repo)).number, 14);
  assert.equal(requests.filter(([, args]) => args[1] === "user").length, 1);
  assert.ok(requests.every(([, , options]) => options.on === "host" && options.cwd === "/checkout"));
  assert.ok(requests.some(([, args]) => args.includes("owner=owner") && args.includes("number=14")));
});

test("groups a check failure, review decision and another author's reply in one notice", () => {
  const place = { branch: "feat", space: "machine.box/a" };
  const before = { identity: "repo/14", number: 14, state: "OPEN", reviewDecision: "REVIEW_REQUIRED", checks: [{ key: "test", status: "pending" }],
    reviews: [], comments: [{ id: "thread", count: 1, author: "reviewer" }], login: "viewer" };
  const after = { ...before, reviewDecision: "CHANGES_REQUESTED", checks: [{ key: "test", status: "failed" }],
    comments: [{ id: "thread", count: 2, author: "reviewer" }, { id: "mine", count: 1, author: "Viewer" }, { id: "new", count: 1, author: "another" }] };
  assert.equal(noticeFor(place, null, after), null);
  assert.equal(noticeFor(place, after, after), null);
  assert.deepEqual(noticeFor(place, before, after, "machine.box/t1"), { title: "#14 · 1 check failed, changes requested, 2 new comments", body: "feat", level: "warning",
    action: { name: "agents-servers.pr-machine.box%2Fa", args: { terminal: "machine.box/t1" } } });
  const merged = noticeFor(place, after, { ...after, state: "MERGED" });
  assert.equal(merged.title, "#14 · merged");
  assert.deepEqual(merged.action.args, {});
  assert.equal(commandSpace(merged.action.name.slice("agents-servers.".length)), "machine.box/a");
  assert.equal(commandSpace("pr-a.b%ZZ"), null);
  assert.equal(noticeFor(place, before, { ...before, reviews: [{ id: "review", state: "COMMENTED" }] }).title, "#14 · 1 new review");
  assert.equal(noticeFor(place, before, { ...before, reviewDecision: "APPROVED" }).title, "#14 · approved");
});
