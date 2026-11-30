import assert from "node:assert/strict";
import { test } from "node:test";
import { HISTORY, LOG_LINES, createAutomationStore, dueBetween, nextFire, nextRuns, normalizeAutomation, normalizeAutomations, overlapDecision, parseCron, runCommand, runPrompt } from "./automations.mjs";

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const next = (expression, from) => nextFire(parseCron(expression), from);
const fmt = (ms) => { const d = new Date(ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };

test("cron: stars, lists, ranges, steps and the day-of-week 0 and 7", () => {
  assert.deepEqual(fmt(next("* * * * *", at(2026, 3, 4, 10, 15))), [2026, 3, 4, 10, 16]);
  assert.deepEqual(fmt(next("*/15 * * * *", at(2026, 3, 4, 10, 15))), [2026, 3, 4, 10, 30]);
  assert.deepEqual(fmt(next("0 9 * * *", at(2026, 3, 4, 10, 15))), [2026, 3, 5, 9, 0]);
  assert.deepEqual(fmt(next("0,30 8-10 * * *", at(2026, 3, 4, 8, 30))), [2026, 3, 4, 9, 0]);
  assert.deepEqual(fmt(next("0 9 * * 1-5", at(2026, 3, 6, 9, 0))), [2026, 3, 9, 9, 0]);
  const sunday = fmt(next("0 12 * * 0", at(2026, 3, 4)))[2];
  assert.equal(new Date(2026, 2, sunday).getDay(), 0);
  assert.deepEqual(next("0 12 * * 7", at(2026, 3, 4)), next("0 12 * * 0", at(2026, 3, 4)));
  assert.deepEqual(fmt(next("5/20 * * * *", at(2026, 3, 4, 10, 6))), [2026, 3, 4, 10, 25]);
  assert.deepEqual(fmt(next("0 0 1 1 *", at(2026, 3, 4))), [2027, 1, 1, 0, 0]);
  assert.deepEqual(fmt(next("0 9 13 * 5", at(2026, 3, 1))), [2026, 3, 6, 9, 0]);
  assert.equal(next("0 0 31 2 *", at(2026, 1, 1)), null);
  for (const bad of ["", "* * * *", "61 * * * *", "*/0 * * * *", "a * * * *", "5-1 * * * *", "* 24 * * *"]) assert.throws(() => parseCron(bad), /schedule|outside|step/i);
});

function inZone(zone, work) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try { work(); } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
}

test("cron stays correct when the clocks go back or forward (never earlier than asked, never a burst)", () => {
  inZone("America/New_York", () => {
    // Clocks go back at 06:00Z on 2026-11-01: 01:00-02:00 happens twice.
    const every5 = parseCron("*/5 * * * *");
    assert.equal(nextFire(every5, Date.UTC(2026, 10, 1, 6, 10)), Date.UTC(2026, 10, 1, 6, 15));
    let t = Date.UTC(2026, 10, 1, 5, 50), count = 0;
    for (;;) {
      const n = nextFire(every5, t);
      assert.ok(n > t, "always later than the time asked from");
      if (n > Date.UTC(2026, 10, 1, 8, 0)) break;
      assert.equal(n - t, 300000, "one fire every five minutes through the repeated hour");
      count++;
      t = n;
    }
    assert.equal(count, 26);
    const automations = normalizeAutomations([{ id: "a", kind: "command", command: "x", trigger: { cron: "*/5 * * * *" } }]);
    let fired = 0;
    for (let from = Date.UTC(2026, 10, 1, 6, 0); from < Date.UTC(2026, 10, 1, 7, 0); from += 30000) fired += dueBetween(automations, from, from + 30000).length;
    assert.equal(fired, 12, "twelve fires in the repeated hour, not one per 30 s tick");
    // a job pinned to the hour runs once, not in both passes
    const daily = parseCron("30 1 * * *");
    const first = nextFire(daily, Date.UTC(2026, 10, 1, 4, 0));
    assert.equal(first, Date.UTC(2026, 10, 1, 5, 30));
    assert.equal(nextFire(daily, first), Date.UTC(2026, 10, 2, 6, 30));
    // Clocks go forward at 07:00Z on 2026-03-08: 02:00-03:00 does not exist.
    const skipped = nextFire(parseCron("30 2 * * *"), Date.UTC(2026, 2, 8, 0, 0));
    assert.ok(skipped > Date.UTC(2026, 2, 8, 0, 0));
    assert.ok(nextFire(parseCron("*/30 * * * *"), Date.UTC(2026, 2, 8, 6, 45)) === Date.UTC(2026, 2, 8, 7, 0));
  });
  inZone("Asia/Kolkata", () => assert.equal(nextFire(parseCron("0 * * * *"), Date.UTC(2026, 0, 1, 0, 10)), Date.UTC(2026, 0, 1, 0, 30)));
});

test("a job inside the hour that does not exist when clocks go forward runs once, right after the jump", () => {
  inZone("America/New_York", () => {
    const jump = Date.UTC(2026, 2, 8, 7, 0); // 02:00 EST becomes 03:00 EDT
    const after = Date.UTC(2026, 2, 8, 5, 0);
    for (const expression of ["0 2 * * *", "30 2 * * *", "15 2 * * 0"]) assert.equal(nextFire(parseCron(expression), after), jump, expression);
    assert.equal(nextFire(parseCron("0 2 * * *"), jump), Date.UTC(2026, 2, 9, 6, 0), "the next day it runs at 02:00 as usual");
    assert.equal(nextFire(parseCron("0 3 * * *"), after), jump, "a 03:00 job still runs at 03:00");
    assert.ok(nextFire(parseCron("0 2 * * *"), jump + 60000) > jump + 60000);
    assert.equal(nextFire(parseCron("0 2 8 3 *"), Date.UTC(2026, 0, 1)), jump);
    assert.equal(nextFire(parseCron("0 2 9 3 *"), after), Date.UTC(2026, 2, 9, 6, 0), "a skipped time on another day is not borrowed");
    const automations = normalizeAutomations([{ id: "a", kind: "command", command: "x", trigger: { cron: "0 2 * * *" } }]);
    let fired = 0;
    for (let from = Date.UTC(2026, 2, 8, 4, 0); from < Date.UTC(2026, 2, 8, 12, 0); from += 30000) fired += dueBetween(automations, from, from + 30000).length;
    assert.equal(fired, 1, "once in the whole day");
  });
  inZone("Europe/London", () => {
    const jump = Date.UTC(2026, 2, 29, 1, 0); // 01:00 GMT becomes 02:00 BST
    assert.equal(nextFire(parseCron("30 1 * * *"), Date.UTC(2026, 2, 29, 0, 0)), jump);
    assert.equal(nextFire(parseCron("0 3 * * *"), Date.UTC(2026, 2, 29, 0, 0)), Date.UTC(2026, 2, 29, 2, 0));
    assert.equal(nextFire(parseCron("30 1 * * *"), jump), Date.UTC(2026, 2, 30, 0, 30));
  });
});

test("a cron text is stored exactly as it was checked; one that is too long is refused", () => {
  const long = `${"*/5,".repeat(40)}7 * * * *`;
  assert.ok(long.length > 60 && long.length <= 200);
  assert.equal(normalizeAutomation({ id: "a", kind: "command", command: "x", trigger: { cron: long } }).trigger.cron, long);
  assert.equal(normalizeAutomation({ id: "a", kind: "command", command: "x", trigger: { cron: `${"1,".repeat(120)}1 * * * *` } }).trigger, "manual");
  assert.equal(normalizeAutomation({ id: "a", kind: "command", command: "x", trigger: { cron: "  0 9 * * *  " } }).trigger.cron, "0 9 * * *");
});

test("hc wait errors are waited out, and only the program ending finishes a run", async () => {
  const launch = (replies) => async (argv) => {
    if (argv[0] === "run") return { code: 0, stdout: '{"address":"t5"}', stderr: "" };
    const next = replies.shift();
    return typeof next === "string" ? { code: 0, stdout: next, stderr: "" } : next;
  };
  const sleeps = [];
  const options = { automation: { name: "x", command: "x" }, folder: "/r", n: 1, run() {}, sleep: async ms => { sleeps.push(ms); } };
  // errors other than not_found: wait between tries, then give up as lost after a few
  const flaky = launch([{ code: 1, stdout: '{"error":{"kind":"unavailable","message":"core busy"}}', stderr: "" }, "{\"ended\":true,\"reason\":\"exit\",\"exit_code\":0}"]);
  const recovered = await runCommand({ ...options, hc: flaky });
  assert.equal(recovered.status, "ok");
  assert.deepEqual(sleeps, [5000]);
  sleeps.length = 0;
  const dead = await runCommand({ ...options, hc: async (argv) => argv[0] === "run" ? { code: 0, stdout: '{"address":"t5"}', stderr: "" } : { code: 1, stdout: '{"error":{"kind":"machine_unknown","message":"no machine"}}', stderr: "" } });
  assert.deepEqual([dead.status, dead.note], ["lost", "no machine"]);
  assert.equal(sleeps.length, 4);
  // a status word or other news does not end the run
  sleeps.length = 0;
  const status = await runCommand({ ...options, hc: launch(['{"ended":true,"reason":"status","exit_code":null,"signal":null}', '{"ended":false,"reason":"message"}', '{"ended":true,"reason":"exit","exit_code":4}']) });
  assert.deepEqual([status.status, status.exit, status.note], ["failed", 4, "Exited with 4"]);
  // a signal is named, not "Exited with null"
  const killed = await runCommand({ ...options, hc: launch(['{"ended":true,"reason":"exit","exit_code":null,"signal":"SIGKILL"}']) });
  assert.deepEqual([killed.status, killed.exit, killed.note], ["failed", null, "Ended by signal SIGKILL"]);
});

test("schedules due in a window, next runs and the overlap rules", () => {
  const automations = normalizeAutomations([
    { id: "a", kind: "command", command: "x", trigger: { cron: "0 9 * * *" } }, { id: "b", kind: "command", command: "x", trigger: { cron: "0 9 * * *" }, paused: true },
    { id: "c", kind: "command", command: "x" }, { id: "d", kind: "command", command: "x", trigger: { cron: "*/10 * * * *" } },
  ]);
  assert.deepEqual(dueBetween(automations, at(2026, 3, 4, 8, 59), at(2026, 3, 4, 9, 0)), ["a", "d"]);
  assert.deepEqual(dueBetween(automations, at(2026, 3, 4, 9, 0), at(2026, 3, 4, 9, 5)), []);
  assert.deepEqual(dueBetween(automations, at(2026, 3, 3, 9, 1), at(2026, 3, 5, 8, 0)), ["a", "d"]);
  assert.deepEqual(Object.keys(nextRuns(automations, at(2026, 3, 4))), ["a", "d"]);
  const skip = { overlap: "skip" }, queue = { overlap: "queue" };
  assert.equal(overlapDecision(skip, { running: false, queued: false }), "start");
  assert.equal(overlapDecision(skip, { running: true, queued: false }), "skip");
  assert.equal(overlapDecision(queue, { running: true, queued: false }), "queue");
  assert.equal(overlapDecision(queue, { running: true, queued: true }), "drop");
});

test("automations are cleaned: ids, kinds, places and bad schedules", () => {
  assert.equal(normalizeAutomation({ id: "../x", kind: "command" }), null);
  assert.equal(normalizeAutomation({ id: "a", kind: "shell" }), null);
  const item = normalizeAutomation({ id: "a", name: "N", kind: "prompt", prompt: "do it", agent: "claude", where: "worktree:feat/x", trigger: { cron: "bad" }, overlap: "queue", token: "secret" });
  assert.deepEqual(item, { id: "a", name: "N", kind: "prompt", repo: "", folder: "", on: null, where: "worktree:feat/x", trigger: "manual", overlap: "queue", closeOnSuccess: false, notify: true, agent: "claude", prompt: "do it" });
  assert.equal(normalizeAutomation({ id: "a", kind: "command", where: "; rm -rf" }).where, "space");
  assert.equal(normalizeAutomations([{ id: "a", kind: "command" }, { id: "a", kind: "command" }]).length, 1);
});

function disk() {
  const files = new Map();
  return { files, read: async path => files.get(path) ?? null, write: async (path, body, expected) => {
    if ((files.get(path) ?? null) !== expected) throw new Error("stale");
    files.set(path, body);
  } };
}

test("history keeps 50 runs, logs 200 lines, and a stale write is retried", async () => {
  const d = disk();
  const store = createAutomationStore({ dir: "/d", read: d.read, write: d.write });
  assert.deepEqual(await store.load(), []);
  await store.save(() => [{ id: "a", kind: "command", command: "echo", trigger: { cron: "* * * * *" } }]);
  for (let n = 1; n <= 55; n++) await store.addRun("a", { n, status: "ok" });
  const runs = await store.loadRuns();
  assert.equal(runs.a.length, HISTORY);
  assert.deepEqual([runs.a[0].n, runs.a.at(-1).n], [6, 55]);
  await store.setTick(123);
  assert.equal((await store.loadRuns())._tick, 123);
  const path = await store.writeLog("a", 7, Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n"));
  assert.equal((await store.readLog(path)).trim().split("\n").length, LOG_LINES);
  assert.ok(path.startsWith("/d/automation-logs/"));
  let raced = false;
  const racing = createAutomationStore({ dir: "/d", read: d.read, write: async (...args) => {
    if (!raced) { raced = true; d.files.set("/d/automations.json", JSON.stringify([{ id: "z", kind: "command", command: "y" }])); }
    return d.write(...args);
  } });
  const list = await racing.save(items => [...items, { id: "b", kind: "command", command: "x" }]);
  assert.deepEqual(list.map(item => item.id), ["z", "b"]);
  assert.ok([...d.files.keys()].every(file => file.startsWith("/d/")));
});

test("a command run is kept as a tab and waited on past hc wait's timeout until the terminal ends", async () => {
  const calls = [], actions = [];
  const answers = [{ ended: false, reason: "timeout" }, { ended: false, reason: "timeout" }, { ended: false, reason: "timeout" }, { ended: true, exit_code: 0, reason: "exit" }];
  const hc = async (argv) => {
    calls.push(argv);
    if (argv[0] === "run") return { code: 0, stdout: JSON.stringify({ address: "t7" }), stderr: "" };
    return { code: 0, stdout: JSON.stringify(answers.shift()), stderr: "" };
  };
  let clock = 0;
  const result = await runCommand({ automation: { name: "Nightly Tests", command: "npm test; echo $HOME", on: null }, folder: "/r", n: 4, hc, run: (...a) => actions.push(a),
    sleep: async () => {}, now: () => (clock += 70000) });
  assert.deepEqual(calls[0], ["run", "--bg", "--no-parent", "--json", "--name", "nightly-tests-4", "--cwd", "/r", "--", "sh", "-c", "npm test; echo $HOME"]);
  assert.deepEqual(actions, [["terminal.keep", { terminal: "t7", place: "tab" }]]);
  assert.equal(calls.filter(c => c[0] === "wait").length, 4);
  assert.deepEqual(calls[1], ["wait", "--json", "--timeout", "20", "t7"]);
  assert.deepEqual([result.status, result.terminal], ["ok", "t7"]);
  const failing = await runCommand({ automation: { name: "x", command: "false" }, folder: "/r", n: 1, sleep: async () => {}, run() {},
    hc: async (argv) => argv[0] === "run" ? { code: 0, stdout: '{"address":"t8"}', stderr: "" } : { code: 0, stdout: '{"ended":true,"exit_code":3}', stderr: "" } });
  assert.deepEqual([failing.status, failing.exit, failing.note], ["failed", 3, "Exited with 3"]);
  const lost = await runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, sleep: async () => {}, run() {},
    hc: async (argv) => argv[0] === "run" ? { code: 0, stdout: '{"address":"t9"}', stderr: "" } : { code: 1, stdout: '{"error":{"kind":"not_found"}}', stderr: "" } });
  assert.equal(lost.status, "lost");
  await assert.rejects(runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, sleep: async () => {}, run() {}, hc: async () => ({ code: 1, stdout: "", stderr: "no core" }) }), /no core/);
});

test("a wait that the host kills after 30 s does not fail the run: it is retried, and the run keeps its terminal", async () => {
  const waits = [], sleeps = [];
  let clock = 0;
  // A run of several wait windows; the host rejects the second wait the way herdr.hc does when it stops a slow call.
  const hc = async (argv) => {
    if (argv[0] === "run") return { code: 0, stdout: '{"address":"t29"}', stderr: "" };
    waits.push(argv);
    if (waits.length === 2) throw new Error("`herdr.hc`: hc took longer than 30 s and was stopped");
    return { code: 0, stdout: JSON.stringify(waits.length < 5 ? { ended: false, reason: "timeout" } : { ended: true, reason: "exit", exit_code: 0 }), stderr: "" };
  };
  const result = await runCommand({ automation: { name: "Slow", command: "sleep 90" }, folder: "/r", n: 2, hc, run() {}, sleep: async ms => { sleeps.push(ms); }, now: () => (clock += 25000) });
  assert.deepEqual([result.status, result.terminal], ["ok", "t29"]);
  assert.equal(waits.length, 5);
  assert.ok(waits.every(argv => Number(argv[3]) <= 20), "every wait asks for well under the host's 30 s limit");
  assert.deepEqual(sleeps, [5000]);
  // a call that keeps being killed ends as lost, with its terminal, not as a failed start
  const dead = await runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, run() {}, sleep: async () => {},
    hc: async (argv) => { if (argv[0] === "run") return { code: 0, stdout: '{"address":"t30"}', stderr: "" }; throw new Error("hc took longer than 30 s"); } });
  assert.deepEqual([dead.status, dead.terminal], ["lost", "t30"]);
  assert.match(dead.note, /30 s/);
  // a failure right after launch still reports the terminal
  const broken = await runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, sleep: async () => {},
    run() { throw new Error("no such command"); }, hc: async () => ({ code: 0, stdout: '{"address":"t31"}', stderr: "" }) });
  assert.deepEqual([broken.status, broken.terminal], ["lost", "t31"]);
  await assert.rejects(runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, sleep: async () => {}, run() {}, hc: async () => { throw new Error("core down"); } }), /core down/);
});

test("the terminal is kept only once the window lists it", async () => {
  const order = [];
  let polls = 0;
  const hc = async (argv) => {
    order.push(argv[0]);
    return argv[0] === "run" ? { code: 0, stdout: '{"address":"t2b"}', stderr: "" } : { code: 0, stdout: '{"ended":true,"reason":"exit","exit_code":0}', stderr: "" };
  };
  await runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, hc, known: (address) => { polls++; order.push(`known:${address}`); return polls > 3; },
    sleep: async ms => { order.push(`sleep:${ms}`); }, run: (name, args) => order.push(`${name}:${args.terminal}:${args.place}`) });
  assert.deepEqual(order, ["run", "known:t2b", "sleep:250", "known:t2b", "sleep:250", "known:t2b", "sleep:250", "known:t2b", "terminal.keep:t2b:tab", "wait"]);
  // it never waits forever for a window that does not answer
  const slept = [];
  await runCommand({ automation: { name: "x", command: "x" }, folder: "/r", n: 1, hc, known: () => false, sleep: async ms => { slept.push(ms); }, run() {} });
  assert.equal(slept.length, 20);
});

test("a prompt goes to an idle agent in the worktree, else starts one in a tab or a new space", async () => {
  const program = { key: "claude", name: "Claude", run: ["claude"] };
  const automation = { name: "Review", prompt: "Check it", agent: "claude", where: "worktree:feat", folder: "/r", on: null };
  const exec = async (cmd, argv) => ({ code: 0, stdout: argv[0] === "worktree" ? "worktree /r\nbranch refs/heads/main\n\nworktree /w/feat\nbranch refs/heads/feat\n" : "", stderr: "" });
  const space = { id: "s1", folder: "/w/feat", machine: null, branch: "feat" };
  const agent = { address: "t1", pane: "p1", space: "s1", program, status: "idle" };
  const pane = { pane: "p1", terminal: "t1", cwd: "/w/feat", branch: "feat" };
  const base = { automation, n: 1, exec, harnesses: [program], directory: "/w", repoName: "r", spaces: [space], panes: [pane], run() {} };
  const sent = [];
  const done = await runPrompt({ ...base, agents: [agent], hc: async (argv) => { sent.push(argv); return { code: 0, stdout: "{}", stderr: "" }; } });
  assert.deepEqual([done.status, done.terminal], ["sent", "t1"]);
  assert.deepEqual(sent[0], ["send", "--json", "--if", "idle", "--", "t1", "Check it"]);
  const actions = [];
  const tab = await runPrompt({ ...base, agents: [], run: (...a) => actions.push(a), hc: async () => assert.fail("no send") });
  assert.equal(tab.status, "started");
  assert.deepEqual(actions[0], ["tab.new", { space: "s1", name: "Review", folder: "/w/feat", argv: ["claude"], task: "Check it", focus: false }]);
  const opened = [];
  await runPrompt({ ...base, agents: [], spaces: [], run: (...a) => opened.push(a), hc: async () => assert.fail("no send") });
  assert.equal(opened[0][0], "space.new");
  await assert.rejects(runPrompt({ ...base, agents: [{ ...agent, status: "working" }], hc: async () => assert.fail("busy") }), /busy/);
  await assert.rejects(runPrompt({ ...base, automation: { ...automation, where: "worktree:gone" }, agents: [], hc: async () => ({}) }), /No worktree on branch gone/);
  await assert.rejects(runPrompt({ ...base, harnesses: [], agents: [], hc: async () => ({}) }), /No agent is installed/);
  const calls = [];
  const fresh = await runPrompt({ ...base, automation: { ...automation, where: "new-worktree:main" }, agents: [], spaces: [], run: (...a) => calls.push(a),
    exec: async (cmd, argv) => { calls.push([cmd, argv]); return { code: argv[0] === "rev-parse" && argv[3]?.startsWith("refs/heads/") ? 1 : 0, stdout: "", stderr: "" }; }, hc: async () => ({}) });
  assert.equal(fresh.status, "started");
  assert.deepEqual(calls.find(c => c[1]?.[0] === "worktree")[1], ["worktree", "add", "--no-track", "-b", "auto-review-1", "/w/r/auto-review-1", "main"]);
  assert.equal(calls.find(c => c[0] === "space.new")[1].folder, "/w/r/auto-review-1");
});
