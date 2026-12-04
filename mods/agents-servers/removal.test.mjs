import assert from "node:assert/strict";
import { test } from "node:test";
import { changedSince, riskText, lockOf, makeRunner, makeSerial, newJob, readRisk, repoOf, gitOver, resumePhase, runRemoval, unionConsent, REMOVING_KEY } from "./removal.mjs";
import { buildTree, filterTree } from "./tree.js";

const MAIN = "/r/main", TOP = "/w/feat", REPO = JSON.stringify([null, `${MAIN}/.git`]);
const list = (...paths) => paths.map((p) => `worktree ${p}\nHEAD abc\nbranch refs/heads/x`).join("\n\n");

// A fake machine: files that exist, and what each program answers.
function world(o = {}) {
  const fs = new Set(o.gone ? [] : [o.top ?? TOP]);
  if (o.trashed) fs.add(o.trashed);
  const calls = [];
  const w = { fs, calls, pruning: 0, maxPruning: 0, lock: o.lock ?? "", dirty: o.dirty ?? "", mods: o.mods ?? false, saves: [], store: {}, sleeps: 0, closed: 0 };
  const registered = () => [MAIN, ...(fs.has(o.top ?? TOP) || w.registered ? [o.top ?? TOP] : [])];
  w.registered = !o.gone;
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const bad = (stderr) => ({ code: 1, stdout: "", stderr });
  w.exec = async (cmd, args, options = {}) => {
    calls.push({ cmd, args, options });
    const key = args.join(" ");
    if (cmd === "mv") {
      if (o.mvRejects) throw new Error("spawn mv ENOENT");
      if (o.mvFails) return bad("mv: Permission denied");
      fs.delete(args[1]);
      fs.add(args[2]);
      return ok();
    }
    if (cmd === "rm") {
      if (o.rmRejects) throw new Error("spawn rm ENOENT");
      const timeouts = o.rmTimeouts ?? 0;
      if (w.rmRuns < timeouts) { w.rmRuns++; return { code: -1, stdout: "", stderr: "command timed out" }; }
      if (o.rmFails && !w.rmFixed) return bad("rm: cannot remove: Permission denied");
      fs.delete(args[2]);
      return ok();
    }
    if (cmd !== "git") throw new Error(`unexpected ${cmd}`);
    const cwd = options.cwd;
    if (key === "rev-parse --show-toplevel") return ok(o.main ? MAIN : (o.top ?? TOP));
    if (key === "rev-parse --path-format=absolute --git-common-dir") return ok(`${MAIN}/.git`);
    if (key.endsWith("worktree list --porcelain")) {
      if (o.listFails) return bad("fatal: list");
      const entries = registered();
      return ok(entries.map((p) => `worktree ${p}\nHEAD abc\nbranch refs/heads/x${p === (o.top ?? TOP) && w.lock ? `\n${w.lock}` : ""}`).join("\n\n") + "\n");
    }
    if (args.includes("symbolic-ref")) return ok("feat-branch");
    if (args.includes("status")) return ok(w.dirty);
    if (key === "rev-parse --absolute-git-dir") return ok(`${MAIN}/.git/worktrees/feat`);
    if (args.includes("--get-regexp")) return w.mods ? ok("submodule.lib.path\nlib\0") : bad("");
    if (args[0] === "--git-dir" && args.includes("rev-parse") && args.includes("--git-dir") && args.length === 4) return ok(".");
    if (args.includes("HEAD:lib")) return ok("deadbeef");
    if (args.includes("cat-file")) return bad("");
    if (args.includes("rev-list")) return ok(o.unpushed ? "cafe" : "");
    if (key === "worktree prune") {
      w.pruning++;
      w.maxPruning = Math.max(w.maxPruning, w.pruning);
      await new Promise((r) => setTimeout(r, 5));
      if (!fs.has(o.top ?? TOP)) w.registered = false;
      w.pruning--;
      return o.pruneFails ? bad("fatal: prune") : ok();
    }
    if (args[0] === "worktree" && args[1] === "remove") {
      fs.delete(args.at(-1));
      w.registered = false;
      return ok();
    }
    throw new Error(`unexpected git ${key} in ${cwd}`);
  };
  w.rmRuns = 0;
  w.spaceIsOpen = o.spaceOpen ?? true;
  w.liveFor = o.liveFor ?? 0; // sleeps until the terminals have stopped
  w.ops = {
    exec: w.exec,
    exists: async (path) => fs.has(path),
    spaceOpen: () => w.spaceIsOpen,
    closeSpace: async () => { w.closed++; w.spaceIsOpen = false; calls.push({ cmd: "closeSpace" }); return ["t1"]; },
    live: () => w.sleeps < w.liveFor,
    sleep: async () => { w.sleeps++; },
    serial: makeSerial(),
  };
  w.save = async (job, flag) => {
    w.saves.push({ phase: job.phase, remove: Boolean(flag?.remove), job });
    if (flag?.remove) delete w.store[job.id]; else w.store[job.id] = job;
  };
  return w;
}

const job = (extra = {}) => ({ ...newJob({ on: null, top: TOP, main: MAIN, repo: REPO, branch: "x", space: "s1", name: "feat", consent: { dirty: false, unpushed: [] } }, "j1"), ...extra });
const phases = (w) => w.saves.map((s) => s.phase);
const gitIn = (w, cwd) => w.calls.filter((c) => c.cmd === "git" && c.options?.cwd === cwd);

test("newJob puts the trash beside the worktree and starts queued", () => {
  const j = job();
  assert.equal(j.trash, "/w/.feat.herdr-trash-j1");
  assert.equal(j.phase, "queued");
  assert.equal(newJob({ top: "/w/feat/", main: MAIN, repo: REPO, space: "s" }, "z").trash, "/w/.feat.herdr-trash-z");
  assert.equal(REMOVING_KEY, "worktrees.removing");
});

test("a removal goes through every phase, moves with mv and deletes with rm, and deletes the job", async () => {
  const w = world();
  const done = await runRemoval(job(), w.ops, w.save);
  assert.equal(done.phase, "done");
  assert.deepEqual([...new Set(phases(w))], ["checking", "closing", "trashing", "pruning", "deleting"]);
  assert.equal(w.saves.at(-1).remove, true);
  assert.deepEqual(w.store, {});
  const mv = w.calls.find((c) => c.cmd === "mv"), rm = w.calls.find((c) => c.cmd === "rm");
  assert.deepEqual(mv.args, ["--", TOP, "/w/.feat.herdr-trash-j1"]);
  assert.deepEqual(rm.args, ["-rf", "--", "/w/.feat.herdr-trash-j1"]);
  assert.equal(mv.options.on, null);
  assert.equal(rm.options.on, null);
  assert.equal(rm.options.timeout, 600000);
  const order = w.calls.map((c) => c.cmd + (c.args?.[0] === "worktree" ? ":" + c.args[1] : ""));
  assert.ok(order.indexOf("closeSpace") < order.indexOf("mv"));
  assert.ok(order.indexOf("mv") < order.indexOf("rm"));
  assert.equal(w.fs.size, 0);
  assert.equal(w.registered, false);
});

test("each phase is saved before its work", async () => {
  const w = world();
  const seen = [];
  const exec = w.ops.exec;
  w.ops.exec = async (cmd, args, o) => { if (cmd === "mv" || cmd === "rm") seen.push([cmd, w.saves.at(-1).phase]); return exec(cmd, args, o); };
  await runRemoval(job(), w.ops, w.save);
  assert.deepEqual(seen, [["mv", "trashing"], ["rm", "deleting"]]);
});

test("the job's machine reaches every exec", async () => {
  const w = world();
  await runRemoval(job({ on: "vps" }), w.ops, w.save);
  assert.ok(w.calls.filter((c) => c.cmd).every((c) => c.cmd === "closeSpace" || c.options.on === "vps"));
});

test("top gone, with or without trash, jumps to pruning and runs no git in it", async () => {
  for (const trashed of [undefined, "/w/.feat.herdr-trash-j1"]) {
    const w = world({ gone: true, trashed });
    const done = await runRemoval(job(), w.ops, w.save);
    assert.equal(done.phase, "done");
    assert.deepEqual([...new Set(phases(w))], ["checking", "pruning", "deleting"]);
    assert.equal(gitIn(w, TOP).length, 0);
    assert.equal(w.closed, 0);
    assert.equal(w.calls.some((c) => c.cmd === "mv"), false);
    assert.equal(w.fs.size, 0);
  }
});

test("resume maps queued..trashing to checking and keeps pruning and deleting", async () => {
  assert.deepEqual(["queued", "checking", "closing", "trashing"].map(resumePhase), ["checking", "checking", "checking", "checking"]);
  assert.equal(resumePhase("pruning"), "pruning");
  assert.equal(resumePhase("deleting"), "deleting");
  assert.equal(resumePhase("confirm"), null);
  assert.equal(resumePhase("error"), null);
  const w = world({ gone: true, trashed: "/w/.feat.herdr-trash-j1" });
  await runRemoval(job({ phase: "deleting" }), w.ops, w.save);
  assert.deepEqual([...new Set(phases(w))], ["deleting"]);
  assert.equal(w.calls.some((c) => c.cmd === "git"), false);
  const waiting = world();
  const stays = await runRemoval(job({ phase: "error", failed: "deleting" }), waiting.ops, waiting.save);
  assert.equal(stays.phase, "error");
  assert.equal(waiting.calls.length, 0);
});

test("dirty files that appeared after the confirm stop at confirm, before the space closes", async () => {
  const w = world({ dirty: " M a.txt" });
  const out = await runRemoval(job(), w.ops, w.save);
  assert.equal(out.phase, "confirm");
  assert.equal(out.risk.dirty, true);
  assert.equal(w.closed, 0);
  assert.equal(w.calls.some((c) => c.cmd === "mv"), false);
  assert.equal(w.store.j1.phase, "confirm");
  // Consented dirty files go on, and force the fallback's removal.
  const again = world({ dirty: " M a.txt" });
  const ok = await runRemoval(job({ consent: { dirty: true, unpushed: [] } }), again.ops, again.save);
  assert.equal(ok.phase, "done");
  // New unpushed submodule commits also ask.
  const sub = world({ mods: true, unpushed: true });
  assert.equal((await runRemoval(job(), sub.ops, sub.save)).phase, "confirm");
  assert.equal(sub.closed, 0);
});

test("terminals still live after 10 s are an error at closing, and Retry resumes at checking", async () => {
  const w = world({ liveFor: 10_000 });
  const out = await runRemoval(job(), w.ops, w.save);
  assert.equal(out.phase, "error");
  assert.equal(out.failed, "closing");
  assert.equal(w.sleeps, 200);
  assert.equal(w.calls.some((c) => c.cmd === "mv"), false);
  assert.equal(resumePhase(out.failed), "checking");
});

test("a locked worktree and the main checkout are errors", async () => {
  const locked = world({ lock: "locked in use" });
  const a = await runRemoval(job(), locked.ops, locked.save);
  assert.equal(a.phase, "error");
  assert.equal(a.failed, "checking");
  assert.match(a.error, /locked: in use/);
  assert.equal(locked.closed, 0);
  const main = world({ main: true, top: MAIN });
  const b = await runRemoval(job({ top: MAIN }), main.ops, main.save);
  assert.equal(b.phase, "error");
  assert.match(b.error, /main checkout/);
  assert.equal(main.closed, 0);
});

test("mv that can't start falls back to git worktree remove, saved first, and deleting is done", async () => {
  for (const [extra, force] of [[{}, false], [{ dirty: " M a" }, true], [{ mods: true }, true]]) {
    const w = world({ mvRejects: true, ...extra });
    const consent = { dirty: Boolean(extra.dirty), unpushed: [] };
    const gitRemove = w.exec;
    let flagBefore = null;
    w.ops.exec = async (cmd, args, o) => {
      if (cmd === "git" && args[0] === "worktree" && args[1] === "remove") flagBefore = w.store.j1.removedByGit;
      return gitRemove(cmd, args, o);
    };
    const done = await runRemoval(job({ consent }), w.ops, w.save);
    assert.equal(done.phase, "done");
    assert.equal(flagBefore, true);
    const remove = w.calls.find((c) => c.cmd === "git" && c.args[1] === "remove");
    assert.deepEqual(remove.args, ["worktree", "remove", ...(force ? ["--force"] : []), TOP]);
    assert.equal(remove.options.cwd, MAIN);
    assert.equal(w.calls.some((c) => c.cmd === "rm"), false);
    assert.equal(w.fs.size, 0);
  }
});

test("a copy closed after the fallback resumes at pruning or deleting without running rm", async () => {
  const afterRemove = { gone: true, mvRejects: true, rmRejects: true };
  for (const phase of ["pruning", "deleting"]) {
    const w = world(afterRemove);
    const done = await runRemoval(job({ phase, removedByGit: true, force: true }), w.ops, w.save);
    assert.equal(done.phase, "done");
    assert.equal(w.calls.some((c) => c.cmd === "rm" || c.cmd === "mv"), false);
    assert.deepEqual(w.store, {});
  }
  // The copy closed while git was removing: top is gone, the job restarts at checking and still skips rm.
  const w = world(afterRemove);
  const done = await runRemoval(job({ phase: "trashing", removedByGit: true }), w.ops, w.save);
  assert.equal(done.phase, "done");
  assert.deepEqual([...new Set(phases(w))], ["checking", "pruning", "deleting"]);
  assert.equal(w.calls.some((c) => c.cmd === "rm"), false);
});

test("a successful mv clears removedByGit so the trash gets deleted", async () => {
  const w = world();
  await runRemoval(job({ removedByGit: true }), w.ops, w.save);
  assert.equal(w.calls.some((c) => c.cmd === "rm"), true);
  assert.equal(w.fs.size, 0);
});

test("rm that can't start is done only when the trash is gone", async () => {
  const gone = world({ gone: true, rmRejects: true });
  assert.equal((await runRemoval(job({ phase: "deleting" }), gone.ops, gone.save)).phase, "done");
  const there = world({ gone: true, rmRejects: true, trashed: "/w/.feat.herdr-trash-j1" });
  const out = await runRemoval(job({ phase: "deleting" }), there.ops, there.save);
  assert.equal(out.phase, "error");
  assert.equal(out.failed, "deleting");
});

test("rm failing is an error that Retry resumes at deleting; a timeout is repeated", async () => {
  const w = world({ rmFails: true });
  const out = await runRemoval(job(), w.ops, w.save);
  assert.equal(out.phase, "error");
  assert.equal(out.failed, "deleting");
  assert.match(out.error, /Permission denied/);
  assert.equal(w.store.j1.phase, "error");
  assert.equal(resumePhase(out.failed), "deleting");
  w.rmFixed = true;
  w.calls.length = 0;
  const again = await runRemoval({ ...w.store.j1, phase: out.failed, error: null, failed: null }, w.ops, w.save);
  assert.equal(again.phase, "done");
  assert.equal(w.calls.some((c) => c.cmd === "mv"), false);
  assert.equal(w.calls.filter((c) => c.cmd === "rm").length, 1);
  const slow = world({ rmTimeouts: 2 });
  assert.equal((await runRemoval(job(), slow.ops, slow.save)).phase, "done");
  assert.equal(slow.calls.filter((c) => c.cmd === "rm").length, 3);
});

test("a failing mv or prune is an error with the phase", async () => {
  const a = world({ mvFails: true });
  const x = await runRemoval(job(), a.ops, a.save);
  assert.deepEqual([x.phase, x.failed, x.error], ["error", "trashing", "mv: Permission denied"]);
  const b = world({ pruneFails: true });
  const y = await runRemoval(job(), b.ops, b.save);
  assert.deepEqual([y.phase, y.failed], ["error", "pruning"]);
});

test("removals of one repo never prune at the same time", async () => {
  const w = world({ gone: true });
  const a = runRemoval(job({ id: "a", phase: "pruning" }), w.ops, w.save);
  const b = runRemoval(job({ id: "b", phase: "pruning" }), w.ops, w.save);
  await Promise.all([a, b]);
  assert.equal(w.maxPruning, 1);
  const serial = makeSerial();
  const order = [];
  await Promise.all([
    serial("k", async () => { order.push("a1"); await new Promise((r) => setTimeout(r, 5)); order.push("a2"); throw new Error("x"); }).catch(() => {}),
    serial("k", async () => { order.push("b1"); }),
  ]);
  assert.deepEqual(order, ["a1", "a2", "b1"]);
});

test("risk, lock and consent helpers", async () => {
  assert.equal(lockOf(list(MAIN, TOP), TOP), null);
  assert.equal(lockOf(`worktree ${TOP}\nlocked\n`, TOP), "This worktree is locked.");
  assert.equal(lockOf(`worktree ${MAIN}\n\nworktree ${TOP}\nlocked why\n`, TOP), "This worktree is locked: why");
  const consent = { dirty: false, unpushed: ["a"] };
  assert.equal(changedSince(consent, { dirty: false, unpushed: ["a"] }), false);
  assert.equal(changedSince(consent, { dirty: true, unpushed: [] }), true);
  assert.equal(changedSince(consent, { dirty: false, unpushed: ["a", "b"] }), true);
  assert.deepEqual(unionConsent(consent, { dirty: true, unpushed: ["b"] }), { dirty: true, unpushed: ["a", "b"] });
  const w = world({ dirty: " M a", mods: true, unpushed: true });
  const git = gitOver(w.exec, null);
  assert.deepEqual(await readRisk(git, TOP), { dirty: true, mods: ["lib"], unpushed: ["lib"] });
  const repo = await repoOf(git, TOP, null);
  assert.deepEqual([repo.main, repo.name, repo.linked, repo.repo], [MAIN, "main", true, REPO]);
});

test("ensure schedules each runnable job once before the callbacks start", async () => {
  const jobs = { a: job({ id: "a" }), b: job({ id: "b", phase: "deleting" }), c: job({ id: "c", phase: "error" }), d: job({ id: "d", phase: "confirm" }) };
  const started = [], pending = [];
  const spawn = (body) => pending.push(body);
  const runner = makeRunner({ jobs: () => jobs, start: async (j) => { started.push(j.id); } });
  runner.ensure(spawn);
  runner.ensure(spawn);
  assert.equal(pending.length, 2);
  await Promise.all(pending.splice(0).map((body) => body()));
  delete jobs.a; // a finished job is deleted from the shared map
  delete jobs.b;
  runner.ensure(spawn);
  assert.equal(pending.length, 0);
  assert.deepEqual(started, ["a", "b"]);
  // Finished jobs may be started again (a Retry sets the phase back).
  jobs.c = { ...jobs.c, phase: "deleting" };
  runner.ensure(spawn);
  await Promise.all(pending.map((body) => body()));
  assert.deepEqual(started, ["a", "b", "c"]);
});

const space = (id, branch, repo, linked, extra = {}) => ({ w: { id, name: branch }, i: 0, g: { repo, branch, linked, ahead: 0, behind: 0 }, tree: linked ? "└─" : null, ...extra });
const REPO_A = JSON.stringify([null, "/a/.git"]);

test("buildTree attaches a job to its worktree, its single node, or a ghost", () => {
  const rows = [space("m", "main", REPO_A, false), space("w1", "feat", REPO_A, true), space("w2", "fix", REPO_A, true), space("solo", "solo", "other", false), { w: { id: "plain", name: "notes" }, i: 9, g: null, tree: null }];
  const jobFor = (id, space, repo = REPO_A) => ({ id, space, repo, phase: "trashing", name: id, branch: id });
  const jobs = { j1: jobFor("j1", "w1"), j2: jobFor("j2", "solo", "other"), j3: jobFor("j3", "plain", "none"), j4: jobFor("j4", "gone", REPO_A), j5: jobFor("j5", "gone2", "unknown") };
  const tree = buildTree(rows, [], null, jobs);
  const repo = tree[0];
  assert.equal(repo.worktrees.find((x) => x.w.id === "w1").removal.id, "j1");
  assert.equal(repo.worktrees.find((x) => x.w.id === "w2").removal, undefined);
  assert.deepEqual(repo.removing.map((x) => x.id), ["j4"]);
  assert.equal(tree[1].removal.id, "j2");
  assert.equal(tree[2].removal.id, "j3");
  assert.deepEqual(tree.removing.map((x) => x.id), ["j5"]);
  assert.equal(buildTree(rows, [], null).removing?.length ?? 0, 0);
});

test("filterTree keeps removal rows, ghosts and tree.removing", () => {
  const rows = [space("m", "main", REPO_A, false), space("w1", "feat", REPO_A, true), space("solo", "solo", "other", false)];
  const jobFor = (id, space, repo) => ({ id, space, repo, phase: "deleting" });
  const tree = buildTree(rows, [], null, { j1: jobFor("j1", "w1", REPO_A), j2: jobFor("j2", "solo", "other"), j3: jobFor("j3", "gone", "unknown") });
  for (const filter of ["agents", "needs", "servers"]) {
    const view = filterTree(tree, filter);
    assert.deepEqual(view.removing.map((x) => x.id), ["j3"], filter);
    assert.equal(view[0].worktrees.find((x) => x.w.id === "w1").removal.id, "j1", filter);
    assert.equal(view.find((n) => n.w.id === "solo").removal.id, "j2", filter);
    assert.equal(view.find((n) => n.w.id === "m")?.worktrees.some((x) => x.w.id === "m"), false, filter);
  }
  const ghost = buildTree(rows, [], null, { j4: jobFor("j4", "gone", REPO_A) });
  assert.deepEqual(filterTree(ghost, "agents")[0].removing.map((x) => x.id), ["j4"]);
  assert.equal(filterTree(ghost, "agents").length, 1);
  assert.deepEqual(filterTree(tree, "prs").removing.map((x) => x.id), ["j3"]);
  assert.equal(filterTree(tree, "all"), tree);
});

// The menu's Remove worktree queues a job with only its space and folder (no dialog, no consent).
const fromMenu = (extra = {}) => ({ ...newJob({ on: null, space: "s1", name: "feat", folder: `${TOP}/src` }, "m1"), ...extra });

test("a job from the menu finds its checkout, repo and trash, then removes it", async () => {
  const j = fromMenu();
  assert.equal(j.top, null);
  assert.equal(j.trash, null);
  const w = world();
  const out = await runRemoval(j, w.ops, w.save);
  assert.equal(out.phase, "done");
  assert.deepEqual([...new Set(phases(w))], ["checking", "closing", "trashing", "pruning", "deleting"]);
  const resolved = w.saves.find((x) => x.job.top)?.job;
  assert.equal(resolved.top, TOP);
  assert.equal(resolved.trash, "/w/.feat.herdr-trash-m1");
  assert.equal(resolved.main, MAIN);
  assert.equal(resolved.repo, REPO);
  assert.equal(resolved.branch, "feat-branch");
  assert.ok(w.calls.some((c) => c.cmd === "mv" && c.args[1] === TOP && c.args[2] === "/w/.feat.herdr-trash-m1"));
  assert.equal(w.store.m1, undefined);
});

test("a job from the menu on dirty files asks on the row before closing anything", async () => {
  const w = world({ dirty: " M a.txt" });
  const out = await runRemoval(fromMenu(), w.ops, w.save);
  assert.equal(out.phase, "confirm");
  assert.equal(out.top, TOP); // resolved and saved, so Remove anyway resumes with it
  assert.match(out.error, /^Uncommitted changes:/);
  assert.equal(w.closed, 0);
  assert.equal(w.calls.some((c) => c.cmd === "mv"), false);
});

test("a job from the menu on the main checkout is an error, not a removal", async () => {
  const w = world({ main: true });
  const out = await runRemoval(fromMenu({ folder: MAIN }), w.ops, w.save);
  assert.equal(out.phase, "error");
  assert.match(out.error, /main checkout/);
  assert.equal(w.closed, 0);
});

test("riskText names what would be lost", () => {
  assert.equal(riskText({ dirty: true, unpushed: [] }), "Uncommitted changes");
  assert.equal(riskText({ dirty: false, unpushed: ["lib"] }), "Unpushed commits in lib");
  assert.equal(riskText({ dirty: true, unpushed: ["a", "b"] }), "Uncommitted changes · Unpushed commits in a, b");
});
