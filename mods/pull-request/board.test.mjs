import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBoard, canStartTicket, columnOf, createLinksStore, linkBranch, loadBoard, markMoved, pendingWritebacks, updateLinkedTicket, writeBacks } from "./board.mjs";
import { createHosts } from "./hosts.mjs";
import { normalize, repoKeyOf } from "./integrations.mjs";
import { createSources } from "./sources.mjs";

const conn = { id: "t", kind: "command", name: "Tracker" };
const pattern = "^[A-Z]+-\\d+$";
const entry = (key, status, extra = {}) => ({ conn, ticket: { key, title: `Ticket ${key}`, status }, pattern, ...extra });
const ids = (list) => list.map(item => item.ticket?.key ?? item.branch);

test("branch names link to a known ticket key, whole words only", () => {
  const matchedKey = (branch, keys, keyPattern = pattern) => buildBoard({
    tickets: keys.map(key => entry(key, "Todo", { pattern: keyPattern })), branches: [branch], prs: [],
  }).todo.find(item => item.branch === branch)?.ticket.key ?? null;
  assert.equal(matchedKey("ENG-12-fix-login", ["ENG-12", "ENG-1"]), "ENG-12");
  assert.equal(matchedKey("eng-12/fix", ["ENG-12"]), "ENG-12");
  assert.equal(matchedKey("XENG-12", ["ENG-12"]), null);
  assert.equal(matchedKey("fix-things", ["ENG-12"]), null);
  assert.equal(matchedKey("12-fix", ["12"], "^\\d{1,9}$"), "12");
  assert.equal(matchedKey("v2024-x", ["12"], "^\\d{1,9}$"), null);
});

test("branches claim the first available ticket in tracker order", () => {
  const board = buildBoard({
    tickets: [entry("12", "Todo", { pattern: "^\\d+$" }), entry("ENG-1", "Todo"),
      entry("ENG-1", "Todo", { conn: { id: "other" } })],
    branches: ["ENG-1/12-mixed", "ENG-1-first", "eng-1-second"], prs: [],
  });
  assert.deepEqual(board.todo.map(item => [item.conn, item.ticket.key, item.branch]), [
    ["t", "12", "ENG-1/12-mixed"], ["t", "ENG-1", "ENG-1-first"], ["other", "ENG-1", "eng-1-second"],
  ]);
});

test("the board groups by tracker status and only shows tickets", () => {
  const map = { t: { review: "In Review", done: "Shipped", progress: "Doing" } };
  const board = buildBoard({
    tickets: [entry("ENG-1", "Todo"), entry("ENG-2", "Todo"), entry("ENG-3", "In Review"), entry("ENG-4", "Shipped"), entry("ENG-5", "Doing"), entry("ENG-6", "Todo")],
    branches: ["ENG-2-work", "ENG-3-feature", "scratch", "ENG-6-old"],
    prs: [{ number: 9, branch: "ENG-3-feature", state: "OPEN" }, { number: 10, branch: "stray", state: "OPEN" }, { number: 11, branch: "ENG-6-old", state: "MERGED" }],
    links: {}, statusMap: map,
  });
  assert.deepEqual(Object.keys(board), ["todo", "progress", "review", "done"]);
  assert.deepEqual(ids(board.todo), ["ENG-1", "ENG-2", "ENG-6"]);
  assert.deepEqual(ids(board.progress), ["ENG-5"]);
  assert.deepEqual(ids(board.review), ["ENG-3"]);
  assert.deepEqual(ids(board.done), ["ENG-4"]);
  assert.equal(board.todo[1].branch, "ENG-2-work");
  assert.equal(board.todo[2].pr.state, "MERGED");
  assert.equal(board.review[0].pr.number, 9);
});

test("tracker workflow types classify custom statuses and explicit maps take precedence", () => {
  assert.equal(columnOf({ status: "Implementation", statusType: "started" }), "progress");
  assert.equal(columnOf({ status: "Ready for review", statusType: "started" }), "review");
  assert.equal(columnOf({ status: "Released", statusType: "completed" }), "done");
  assert.equal(columnOf({ status: "Duplicate", statusType: "canceled" }), "done");
  assert.equal(columnOf({ status: "QA", statusType: "started" }, { review: "QA" }), "review");
  assert.equal(columnOf({ status: "Paused", statusType: "started" }, { todo: "Paused" }), "todo");
});

test("tracker PR links associate work for this repo and suppress Start", () => {
  const pr = (number, repository, branch) => ({ number, repository, branch, state: "OPEN", fromTracker: true });
  const ticket = (key, pullRequests) => entry(key, "Doing", { ticket: { key, status: "Doing", pullRequests } });
  const board = buildBoard({
    tickets: [ticket("ENG-1", [pr(6, "github.com/elsewhere/repo", "foreign"), pr(4, "github.com/o/r", "feature")]),
      ticket("ENG-2", [pr(7, "github.com/elsewhere/repo", "foreign")]), ticket("ENG-3", [pr(5, "github.com/o/r", null)])],
    branches: [], prs: [], repositories: new Set(["github.com/o/r"]),
  });
  assert.deepEqual(board.progress.map(row => [row.ticket.key, row.branch, row.pr?.number, canStartTicket(row)]), [
    ["ENG-1", "feature", 4, false], ["ENG-2", null, undefined, true], ["ENG-3", null, 5, false],
  ]);
  assert.deepEqual(writeBacks(board, { t: { writeBack: true, onPr: "Review" } }), []);
});

test("an explicit link wins over the branch name and an unknown link is ignored", () => {
  const board = buildBoard({ tickets: [entry("ENG-1", "Todo"), entry("ENG-2", "Todo")], branches: ["ENG-2-misnamed", "other"], prs: [],
    links: { other: { conn: "t", key: "ENG-1" }, "ENG-2-misnamed": { conn: "t", key: "ENG-404" } }, statusMap: {} });
  assert.deepEqual(ids(board.todo), ["ENG-1", "ENG-2"]);
  assert.deepEqual(board.todo.map(item => item.branch), ["other", "ENG-2-misnamed"]);
  assert.equal(columnOf({ status: "closed" }), "done");
  assert.equal(columnOf({ status: "closed" }, { done: "Shipped" }), "todo");
  assert.throws(() => linkBranch({}, "--evil", "t", "ENG-1"), /Invalid branch/);
});

test("write-back happens once per ticket, only when mapped, and never for onlyOnStart", () => {
  const statusMap = { t: { writeBack: true, onPr: "In Review, Reviewing", onlyOnStart: false } };
  const columns = buildBoard({ tickets: [entry("ENG-3", "Doing")], branches: ["ENG-3-x"], prs: [{ number: 1, branch: "ENG-3-x", state: "OPEN" }], links: {}, statusMap });
  const plan = writeBacks(columns, statusMap, {});
  assert.deepEqual(plan, [{ conn: "t", key: "ENG-3", branch: "ENG-3-x", status: "In Review", column: "review" }]);
  const links = markMoved({}, plan[0]);
  assert.deepEqual(writeBacks(columns, statusMap, links), []);
  assert.deepEqual(writeBacks(columns, { t: { ...statusMap.t, writeBack: false } }, {}), []);
  assert.deepEqual(writeBacks(columns, { t: { ...statusMap.t, onlyOnStart: true } }, {}), []);
  assert.deepEqual(writeBacks(columns, { t: { ...statusMap.t, onPr: "" } }, {}), []);
  const noPr = buildBoard({ tickets: [entry("ENG-3", "Doing")], branches: ["ENG-3-x"], prs: [], links: {}, statusMap });
  assert.deepEqual(writeBacks(noPr, statusMap, {}), []);
  const matching = buildBoard({ tickets: [entry("ENG-3", "In Review")], branches: ["ENG-3-x"],
    prs: [{ number: 1, branch: "ENG-3-x", state: "OPEN" }], links: {}, statusMap });
  assert.deepEqual(writeBacks(matching, statusMap, {}), []);
});

const automatic = { conn: "t", key: "ENG-3", branch: "ENG-3-x", status: "In Review", column: "review" };
function writeBackFixture() {
  let file = null, moves = 0, reads = 0;
  let status = "Doing", moveResult = () => { status = automatic.status; }, readError, failSave = () => false;
  const disk = {
    read: async () => file,
    write: async (_, text, expected) => {
      if (file !== expected || failSave(JSON.parse(text).r?.[automatic.branch])) throw new Error("write failed");
      file = text;
    },
  };
  const makeStore = () => createLinksStore({ dir: "/fixture", ...disk });
  const source = { async get() { reads++; if (readError) throw readError; return { status }; }, async move() { moves++; moveResult(); } };
  let attempt = 0;
  const run = (store, mode, item = automatic) => updateLinkedTicket({ store, repoKey: "r", item, source, mode, attempt: `claim-${++attempt}` });
  const pending = async store => pendingWritebacks((await store.load()).r ?? {});
  return {
    makeStore, run, pending, moves: () => moves, reads: () => reads, setStatus: value => { status = value; },
    moveAs: value => { moveResult = value; }, refuseReads: value => { readError = value; }, failSaveAs: value => { failSave = value; },
  };
}

test("a remotely applied timeout survives restart and reconciles only from a fresh get", async () => {
  const f = writeBackFixture(), store = f.makeStore();
  f.moveAs(() => { f.setStatus(automatic.status); throw new Error("timeout"); });
  await assert.rejects(f.run(store, "automatic"), /timeout/);
  const restarted = f.makeStore();
  const [claim] = await f.pending(restarted);
  assert.deepEqual(claim, { ...automatic, attempt: "claim-1" });
  const links = (await restarted.load()).r;
  const changedMap = { t: { writeBack: true, onPr: "Another status" } };
  const columns = buildBoard({ tickets: [entry("ENG-3", "Doing")], branches: [automatic.branch], prs: [{ branch: automatic.branch, state: "OPEN" }], links });
  assert.deepEqual(writeBacks(columns, changedMap, links), []);
  assert.equal(linkBranch(links, automatic.branch, "t", "ENG-3"), links);
  assert.throws(() => linkBranch(links, automatic.branch, "t", "ENG-4"), /Resolve the pending/);
  assert.equal(await f.run(restarted, "automatic"), "unchanged");
  assert.equal(await f.run(restarted, "check", claim), "reconciled");
  assert.deepEqual(await f.pending(restarted), []);
  assert.deepEqual((await restarted.load()).r[automatic.branch], { conn: "t", key: "ENG-3", column: "review" });
  assert.deepEqual([f.moves(), f.reads()], [1, 1]);
});

test("nonmatching and failed reads retain the claim until an explicit retry validates a fresh status", async () => {
  const f = writeBackFixture(), store = f.makeStore();
  f.moveAs(() => { throw new Error("timeout"); });
  await assert.rejects(f.run(store, "automatic"), /timeout/);
  const [claim] = await f.pending(store);
  f.refuseReads(new Error("offline"));
  await assert.rejects(f.run(store, "retry", claim), /offline/);
  assert.equal(f.moves(), 1);
  f.refuseReads(null);
  assert.equal(await f.run(store, "check", claim), "needs-review");
  assert.deepEqual(await f.pending(store), [claim]);
  f.moveAs(() => f.setStatus(automatic.status));
  assert.deepEqual((await Promise.all([f.run(store, "retry", claim), f.run(f.makeStore(), "retry", claim)])).sort(), ["moved", "unchanged"]);
  assert.equal(f.moves(), 2);
  assert.deepEqual(await f.pending(store), []);
});

test("a failed reservation sends nothing and failed acknowledgment prevents replay", async () => {
  const f = writeBackFixture(), store = f.makeStore();
  f.failSaveAs(link => Boolean(link?.writeback));
  await assert.rejects(f.run(store, "automatic"), /write failed/);
  assert.equal(f.moves(), 0);
  f.failSaveAs(link => Boolean(link && !link.writeback));
  await assert.rejects(f.run(store, "automatic"), /write failed/);
  const [claim] = await f.pending(store);
  assert.ok(claim);
  assert.equal(await f.run(f.makeStore(), "automatic"), "unchanged");
  await assert.rejects(f.run(store, "retry", claim), /write failed/);
  assert.equal(f.moves(), 1);
  f.failSaveAs(() => false);
  assert.equal(await f.run(store, "check", claim), "reconciled");
  assert.equal(f.moves(), 1);
});

test("competing board copies only let the persisted claim owner send a move", async () => {
  const f = writeBackFixture();
  assert.deepEqual((await Promise.all([f.run(f.makeStore(), "automatic"), f.run(f.makeStore(), "automatic")])).sort(), ["moved", "unchanged"]);
  assert.equal(f.moves(), 1);
});

test("a merged PR can move an active ticket once when write-back is enabled", () => {
  const statusMap = { t: { writeBack: true, onMerge: "Shipped", done: "Done" } };
  const build = (status, prs) => buildBoard({ tickets: [entry("ENG-5", status)], branches: ["ENG-5-x"], prs, links: {}, statusMap });
  const merged = [{ number: 2, branch: "ENG-5-x", state: "MERGED" }];
  const columns = build("Doing", merged);
  assert.deepEqual(ids(columns.progress), ["ENG-5"]);
  const plan = writeBacks(columns, statusMap, {});
  assert.deepEqual(plan, [{ conn: "t", key: "ENG-5", branch: "ENG-5-x", status: "Shipped", column: "done" }]);
  assert.deepEqual(writeBacks(columns, statusMap, markMoved({}, plan[0])), []);
  assert.deepEqual(writeBacks(build("Done", merged), statusMap, {}), []);
  assert.deepEqual(writeBacks(columns, { t: { ...statusMap.t, writeBack: false } }, {}), []);
  assert.deepEqual(writeBacks(columns, { t: { ...statusMap.t, onMerge: "" } }, {}), []);
  assert.deepEqual(writeBacks(build("Doing", [{ number: 3, branch: "ENG-5-x", state: "OPEN" }]), statusMap, {}).map(p => p.column), []);
});

test("a branch with several PRs uses the open one, then the merged one, then the newest", () => {
  const statusMap = {};
  const place = (prs) => {
    const board = buildBoard({ tickets: [entry("ENG-9", "Todo")], branches: ["ENG-9-x"], prs, links: {}, statusMap });
    return Object.entries(board).filter(([, list]) => list.length).map(([name, list]) => [name, list[0].pr?.number]);
  };
  assert.deepEqual(place([{ number: 12, branch: "ENG-9-x", state: "OPEN" }, { number: 10, branch: "ENG-9-x", state: "CLOSED" }]), [["todo", 12]]);
  assert.deepEqual(place([{ number: 10, branch: "ENG-9-x", state: "CLOSED" }, { number: 12, branch: "ENG-9-x", state: "OPEN" }]), [["todo", 12]]);
  assert.deepEqual(place([{ number: 10, branch: "ENG-9-x", state: "CLOSED" }, { number: 11, branch: "ENG-9-x", state: "MERGED" }, { number: 9, branch: "ENG-9-x", state: "CLOSED" }]), [["todo", 11]]);
  assert.deepEqual(place([{ number: 9, branch: "ENG-9-x", state: "CLOSED" }, { number: 10, branch: "ENG-9-x", state: "CLOSED" }]), [["todo", 10]]);
});

test("links are stored per repo with a stale-write retry", async () => {
  const files = new Map();
  let raced = false;
  const read = async path => files.get(path) ?? null;
  const write = async (path, text, expected) => {
    if (!raced) { raced = true; files.set(path, JSON.stringify({ other: { b: { conn: "x", key: "1" } } })); }
    if ((files.get(path) ?? null) !== expected) throw new Error("stale");
    files.set(path, text);
  };
  const store = createLinksStore({ dir: "/d", read, write });
  const next = await store.change(all => ({ ...all, k: linkBranch(all.k ?? {}, "feat", "t", "ENG-1") }));
  assert.deepEqual(Object.keys(next).sort(), ["k", "other"]);
  assert.equal(JSON.parse(files.get("/d/ticket-links.json")).k.feat.key, "ENG-1");
  assert.ok([...files.keys()].every(path => path.startsWith("/d/")));
});

test("loadBoard reads PRs for write-back and keeps tickets from working trackers", async () => {
  const key = repoKeyOf(null, "/r/.git");
  const config = normalize({ connections: [{ id: "t", kind: "command", command: "/opt/t", keyPattern: pattern }, { id: "bad", kind: "command", command: "/opt/bad" }],
    repos: { [key]: { tickets: ["t", "bad"], host: null } }, statusMap: { t: { writeBack: true, onPr: "In Review", done: "Shipped" } } });
  const calls = [];
  const exec = async (cmd, argv) => {
    calls.push([cmd, argv]);
    if (cmd === "git" && argv.includes("--show-toplevel")) return { code: 0, stdout: "/r\n/r/.git\n", stderr: "" };
    if (cmd === "git" && argv[0] === "remote") return { code: 0, stdout: "origin\tgit@github.com:o/r.git (fetch)\n", stderr: "" };
    if (cmd === "git") return { code: 0, stdout: "refs/heads/main\nrefs/remotes/origin/ENG-1-start\nrefs/remotes/origin/HEAD\n", stderr: "" };
    if (cmd === "gh") return { code: 0, stdout: JSON.stringify([{ number: 4, headRefName: "ENG-1-start", state: "OPEN", url: "https://github.com/o/r/pull/4", title: "x" }]), stderr: "" };
    if (cmd === "/opt/bad") return { code: 1, stdout: "", stderr: "tracker down" };
    return { code: 0, stdout: JSON.stringify([{ key: "ENG-1", title: "One", status: "Todo" }]), stderr: "" };
  };
  const board = await loadBoard({ exec, sourceFor: createSources({ exec }), hosts: createHosts(exec), config, links: {}, ctx: { cwd: "/r/src", on: null } });
  assert.equal(board.kind, "ok");
  assert.deepEqual(ids(board.columns.todo), ["ENG-1"]);
  assert.equal(board.columns.todo[0].pr.number, 4);
  assert.deepEqual(board.errors, [{ name: "Custom command", message: "tracker down" }]);
  assert.equal(board.repoKey, key);
  assert.equal(board.canCreate, false);
  assert.equal(board.host, "github");
  assert.ok(calls.some(([cmd, argv]) => cmd === "/opt/t" && argv.join(" ") === "list --scope mine"));
  for (const override of [{ writeBack: false }, { onlyOnStart: true }, { onPr: "" }]) {
    calls.length = 0;
    const withoutPrs = await loadBoard({ exec, sourceFor: createSources({ exec }), hosts: createHosts(exec),
      config: { ...config, statusMap: { t: { ...config.statusMap.t, ...override } } }, links: {}, ctx: { cwd: "/r/src", on: null } });
    assert.equal(withoutPrs.columns.todo[0].branch, "ENG-1-start");
    assert.equal(withoutPrs.columns.todo[0].pr, null);
    assert.equal(calls.some(([cmd]) => cmd === "gh"), false);
  }
  const none = await loadBoard({ exec: async () => ({ code: 128, stdout: "", stderr: "" }), sourceFor: () => null, hosts: {}, config, links: {}, ctx: { cwd: "/x", on: null } });
  assert.equal(none.kind, "remote");
});
