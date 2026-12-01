import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

const symbol = "pull-request.test.host";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const modules = {
      herdr: "agents appHome checking closeOverlay exec focused hc home knownAgents layout notify openOverlay panes pickFolder props readTextFile run setShared settings shared spaces terminals theme window writeTextFile",
      "gpui-kit": "View div image svg",
      "gpui-base": "Editor EditorState Input InputState Scrollbar TextareaState h_flex TextView v_flex",
    };
    if (!modules[specifier]) return next(specifier, context);
    const host = `globalThis[Symbol.for(${JSON.stringify(symbol)})]`;
    const source = modules[specifier].split(" ").map(name => {
      if (name === "View") return "export class View {}";
      if (name === "TextView") return `export const TextView = { markdown: (...args) => ${host}.markdown(...args) };`;
      if (name === "Scrollbar") return `export const Scrollbar = {
        horizontal: id => ${host}.scrollbar?.("horizontal", id) ?? ${host}.div(),
        vertical: id => ${host}.scrollbar?.("vertical", id) ?? ${host}.div(),
      };`;
      if (["Editor", "EditorState", "Input", "InputState", "TextareaState"].includes(name)) return `export const ${name} = { new: (...args) => ${host}.${name}(...args) };`;
      return `export const ${name} = (...args) => ${host}.${name}(...args);`;
    }).join("\n");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { default: PullRequest, location } = await import("./main.js");
// Herdr's rule: text-box and editor state cannot be created while render() runs. The mocked creators below throw then.
let rendering = false;
const realRender = PullRequest.prototype.render;
PullRequest.prototype.render = function render(cx) {
  rendering = true;
  try { return realRender.call(this, cx); } finally { rendering = false; }
};
const noRender = (name) => { if (rendering) throw new Error(`${name}.new(...) cannot run during render; create state in init() or in an event handler and keep it on the view`); };
const { draw } = await import("./ui.js");
const { mergeAction } = await import("./actions.mjs");
const { checksOf } = await import("./data.mjs");
const { setConnection } = await import("./integrations.mjs");
hooks.deregister();
after(() => { delete globalThis[Symbol.for(symbol)]; delete globalThis.localStorage; });

const ok = (stdout) => ({ code: 0, stdout, stderr: "" });

function fixture({ on = "machine.box" } = {}) {
  const address = id => on ? `${on}/${id}` : id;
  const space = { id: address("space"), machine: on, active: true, folder: "/checkout" };
  const program = { key: "claude", name: "Claude Code" };
  const agent = { address: address("t1"), pane: "pane-agent", space: space.id, program, status: "working", seq: 1 };
  const shell = { pane: "pane-shell", terminal: address("t2"), cwd: "/checkout", branch: "pr-branch" };
  const worker = { pane: agent.pane, terminal: agent.address, cwd: "/checkout/src", branch: "pr-branch" };
  const outputs = { calls: [], commands: [], actions: [], overlays: [], closed: [], shared: [], notices: [], tasks: [], clipboard: [] };
  const saved = new Map();
  const files = new Map(), sharedValues = new Map();
  const state = { agent, shell, worker, space, outputs, files, sharedValues, harnessList: [{ key: "claude", name: "Claude Code", run: ["claude"], installed: true }], active: "pull-request", visible: true, platform: "linux", terminalList: [],
    git: async () => ok("/checkout\n"), gh: async () => ok(""), send: async () => ok('{"sent":true}') };
  globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem(key, value) { saved.set(key, value); } };
  globalThis[Symbol.for(symbol)] = {
    agents: () => state.agent ? [state.agent] : [], checking: () => false,
    exec: (cmd, argv, opts) => {
      outputs.calls.push([cmd, argv, opts]);
      if (cmd === "git") return state.git(argv);
      if (cmd === "gh") return state.gh(argv);
      return Promise.resolve(ok(""));
    },
    focused: () => ({ space: state.space.id, pane: shell.pane, cwd: shell.cwd, terminal: shell.terminal }),
    hc: (argv) => { outputs.commands.push(argv); return state.send(); },
    layout: () => ({ id: "panel", children: [{ id: "panel-body", active: state.active }] }),
    notify: (n) => outputs.notices.push(n), panes: () => [shell, worker], openOverlay: spec => outputs.overlays.push(spec),
    props: () => state.props,
    TextareaState: () => { noRender("TextareaState"); return {}; },
    EditorState: options => (noRender("EditorState"), { options, text: options.value, value() { return this.text; }, set_value(text) { this.text = text; }, release() {} }),
    closeOverlay: id => outputs.closed.push(id),
    InputState: options => { noRender("InputState"); const listeners = []; return { options, text: options.value ?? "", listeners, value() { return this.text; }, set_value(text) { this.text = text; },
      on(event, handler) { listeners.push([event, handler]); return true; }, type(text, cx) { this.text = text; for (const [, handler] of listeners) handler({}, cx); }, release() {} }; },
    home: () => "/home/u", settings: () => ({}), knownAgents: async () => state.harnessList,
    appHome: () => "/app", readTextFile: async path => files.get(path) ?? null,
    writeTextFile: async (path, text, expected) => {
      if ((files.get(path) ?? null) !== expected) throw new Error("stale");
      files.set(path, text);
      return null;
    },
    shared: key => sharedValues.get(key), run: (...args) => outputs.actions.push(args),
    setShared: (...args) => { outputs.shared.push(args); sharedValues.set(...args); },
    spaces: () => [space, ...state.extraSpaces ?? []], terminals: () => state.terminalList, window: () => ({ visible: state.visible, platform: state.platform }),
  };
  const timers = [], ticks = [];
  const cx = { notify() {}, timer: { every(ms, handler) { ticks.push(handler); }, after(ms, handler) { const timer = { ms, handler, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(timer); return timer; } }, spawn(task) { outputs.tasks.push(task(cx)); }, write_to_clipboard(text) { outputs.clipboard.push(text); },
    async sleep() { assert.fail("Unexpected wait for a terminal in the mocked host"); } };
  const flush = async () => { while (outputs.tasks.length) await outputs.tasks.shift(); };
  const fire = async () => { for (const timer of timers.splice(0)) if (!timer.cancelled) await timer.handler(cx); await flush(); };
  const view = new PullRequest();
  view.init(null, cx);
  const data = { kind: "empty", folder: "/checkout", on: space.machine, branch: "pr-branch" };
  view.current = { loc: location(), data, failed: new Set(), logs: new Map() };
  return { ...state, state, cx, flush, fire, ticks, view, data, saved, pick: { agent, program } };
}

function pullRequest(f) {
  const check = { key: "unit", name: "Unit tests", status: "failed", runId: "781", jobId: "92" };
  const data = { ...f.data, kind: "pr", pr: { number: 14, url: "https://github.com/owner/repo/pull/14" }, repo: "owner/repo", checks: [check] };
  f.view.current.data = data;
  return { data, check };
}

function readyPullRequest(f, { queue = false, auto = false } = {}) {
  const { data } = pullRequest(f);
  Object.assign(data.pr, {
    state: "OPEN", isDraft: false, reviewDecision: "APPROVED", mergeable: "MERGEABLE", baseRefName: "main",
    headRefOid: "a".repeat(40), mergeStateStatus: auto ? "BLOCKED" : "CLEAN",
    statusCheckRollup: auto ? [{ state: "PENDING" }] : [{ state: "SUCCESS" }],
  });
  data.merge = { method: "SQUASH", canMerge: true, canAuto: auto, queue, queued: false };
  data.checks = checksOf(data.pr.statusCheckRollup);
  data.comments = [];
  return data;
}

const mergeSettings = (data, pr) => ({ data: { repository: {
  viewerPermission: "WRITE", viewerDefaultMergeMethod: "SQUASH", squashMergeAllowed: true,
  pullRequest: { headRefOid: pr.headRefOid, baseRefName: pr.baseRefName, isMergeQueueEnabled: data.merge.queue,
    isInMergeQueue: data.merge.queued, viewerCanEnableAutoMerge: data.merge.canAuto },
} } });

test("offers a merge only for an approved PR with passing checks and a clean merge state", () => {
  const data = readyPullRequest(fixture());
  assert.equal(mergeAction(data).kind, "merge");
  for (const update of [{ state: "CLOSED" }, { isDraft: true }, { reviewDecision: "REVIEW_REQUIRED" },
    { mergeable: "CONFLICTING" }, { mergeStateStatus: "BLOCKED" }, { mergeStateStatus: "UNKNOWN" }, { autoMergeRequest: {} }]) {
    assert.equal(mergeAction({ ...data, pr: { ...data.pr, ...update } }), null);
  }
  for (const status of ["failed", "running", "other"]) {
    assert.equal(mergeAction({ ...data, checks: [{ status }] }), null);
  }
  for (const update of [{ queued: true }, { canMerge: false }, { method: undefined }]) {
    assert.equal(mergeAction({ ...data, merge: { ...data.merge, ...update } }), null);
  }
});

for (const [kind, options, flags] of [
  ["merge", {}, ["--squash"]],
  ["queue", { queue: true }, []],
  ["auto", { auto: true }, ["--squash", "--auto"]],
]) {
  test(`confirms and submits ${kind} for the reviewed commit from the correct worktree`, async () => {
    const f = fixture();
    const data = readyPullRequest(f, options);
    const action = mergeAction(data);
    assert.equal(action.kind, kind);
    let refreshed;
    f.view.sync = (_cx, force) => { refreshed = force; };
    f.state.gh = async argv => ok(argv[0] === "api" ? JSON.stringify(mergeSettings(data, data.pr))
      : argv[1] === "view" ? JSON.stringify(data.pr) : "GitHub accepted the request\n");

    f.view.merge(data, action, f.cx);
    assert.deepEqual(f.outputs.calls, []);

    f.view.mergeConfirmation = action.key;
    f.view.merge(data, action, f.cx);
    f.view.merge(data, action, f.cx);
    await f.flush();
    assert.equal(f.outputs.calls.length, 3);
    const [command, argv, opts] = f.outputs.calls.at(-1);
    assert.equal(command, "gh");
    assert.deepEqual(argv, ["pr", "merge", "14", "--repo", "github.com/owner/repo", "--match-head-commit", data.pr.headRefOid, ...flags]);
    assert.deepEqual(opts, { cwd: data.folder, on: data.on, timeout: 20000 });
    assert.equal(f.view.actionNote, "GitHub accepted the request");
    assert.equal(refreshed, true);
  });
}

test("confirmation cannot merge after a head, base or readiness change", async () => {
  for (const update of [{ headRefOid: "b".repeat(40) }, { baseRefName: "release" }, { reviewDecision: "CHANGES_REQUESTED" },
    { statusCheckRollup: [{ state: "FAILURE" }] }]) {
    const f = fixture();
    const data = readyPullRequest(f);
    const action = mergeAction(data);
    const changed = { ...data.pr, ...update };
    f.view.sync = () => {};
    f.view.mergeConfirmation = action.key;
    f.state.gh = async argv => ok(JSON.stringify(argv[0] === "api" ? mergeSettings(data, changed) : changed));
    f.view.merge(data, action, f.cx);
    await f.flush();
    assert.equal(f.outputs.calls.length, 2);
    assert.match(f.view.actionNote, /pull request changed/);
  }
});

test("busy worktree agent receives exactly one queued prompt when idle", async () => {
  const f = fixture();
  f.view.send(f.data, { create: true }, f.pick, f.cx);
  await f.flush();
  assert.match(f.view.actionNote, /Queued for Claude Code/);
  assert.deepEqual(f.outputs.commands, []);
  f.agent.status = "idle";
  f.agent.seq++;
  f.view.drain(f.cx);
  await f.flush();
  f.view.drain(f.cx);
  await f.flush();
  assert.deepEqual(f.outputs.calls, [["git", ["rev-parse", "--show-toplevel"], { cwd: "/checkout/src", on: "machine.box" }]]);
  assert.equal(f.outputs.commands.length, 1);
  assert.deepEqual(f.outputs.commands[0].slice(0, -1), ["send", "--json", "--if", "idle", "--", "machine.box/t1"]);
  assert.match(f.outputs.commands[0].at(-1), /pr-branch/);
  assert.equal(f.view.pending.size, 0);
});

test("a queued prompt is cancelled when its agent moves during root verification or exits", async () => {
  for (const leave of [f => { f.worker.cwd = "/other"; }, f => { f.state.agent = null; }]) {
    const f = fixture();
    f.view.send(f.data, { create: true }, f.pick, f.cx);
    await f.flush();
    f.agent.status = "idle";
    let resolve;
    f.state.git = () => new Promise(done => { resolve = done; });
    f.view.drain(f.cx);
    assert.equal(typeof resolve, "function");
    leave(f);
    resolve(ok("/checkout\n"));
    await f.flush();
    assert.deepEqual(f.outputs.commands, []);
    assert.match(f.view.actionNote, /left this worktree/);
    assert.equal(f.view.pending.size, 0);
  }
});

test("a late response from another pane does not publish focused PR data", async () => {
  const f = fixture();
  let finish;
  f.view.read = () => new Promise(resolve => { finish = resolve; });
  f.view.sync(f.cx);
  f.shell.cwd = "/another-worktree";
  finish({ ...f.data, kind: "pr", pr: { number: 14 }, repo: "owner/repo", checks: [], comments: [], login: "viewer" });
  await f.flush();
  assert.deepEqual(f.outputs.shared, []);
  assert.equal(f.view.seen.size, 0);
});

test("shows the PR and checks while comments are still loading", async () => {
  const f = fixture();
  const { data } = pullRequest(f);
  let finishComments;
  f.view.read = async () => ({ ...data, loadComments: () => new Promise(resolve => { finishComments = resolve; }) });
  f.view.sync(f.cx);
  await Promise.resolve();
  assert.equal(f.view.current.data.pr.number, 14);
  assert.equal(f.view.current.data.commentsLoading, true);
  assert.equal(f.view.current.data.checks[0].status, "failed");
  finishComments({ comments: [], commentsError: true });
  await f.flush();
  assert.equal(f.view.current.data.pr.number, 14);
  assert.equal(f.view.current.data.commentsError, true);
  assert.equal(f.view.current.loading, false);
});

test("shows the rate limit in an uncached worktree during cooldown", async () => {
  const f = fixture();
  f.view.rate.set(f.space.machine, { until: Date.now() + 300000 });
  f.view.sync(f.cx);
  assert.equal(f.view.current.error.kind, "rate");
  assert.equal(f.view.current.loading, false);
  assert.deepEqual(f.outputs.calls, []);
});

test("previews the exact copyable prompt without queuing an agent", () => {
  const f = fixture();
  const { data } = pullRequest(f);
  data.pr.author = { login: "owner" };
  const feedback = { id: "thread", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: "Fix the guard" };
  const discussion = { id: "discussion", source: "conversation", author: "reviewer", body: "General update" };
  data.comments = [feedback, discussion];
  f.view.previewPrompt(data, { comments: data.comments }, f.cx);
  const [overlay] = f.outputs.overlays;
  assert.equal(overlay.kind, "dialog");
  assert.equal(f.outputs.clipboard.length, 0);
  assert.match(overlay.props.promptPreview, /> Fix the guard/);
  assert.doesNotMatch(overlay.props.promptPreview, /General update/);
  f.view.send(data, { comments: data.comments }, null, f.cx);
  assert.equal(f.outputs.clipboard[0], overlay.props.promptPreview);
  f.state.props = overlay.props;
  const preview = new PullRequest();
  preview.init(null, f.cx);
  assert.equal(preview.promptEditor.options.value, overlay.props.promptPreview);
  assert.equal(preview.promptEditor.options.readonly, false);
  preview.copyPreview(f.cx);
  assert.equal(f.outputs.clipboard[1], overlay.props.promptPreview);
  assert.deepEqual(f.outputs.commands, []);
  assert.equal(f.view.pending.size, 0);
});

test("renders clean, merged and rate-limited pull requests without empty children", () => {
  const f = fixture();
  const { view } = f;
  const rendered = [];
  const markdown = [];
  const ids = [];
  const widget = new Proxy({
    id(value) {
      ids.push(value);
      return widget;
    },
    child(value) {
      assert.ok(value === widget || typeof value === "string", "Expected a valid Herdr child");
      if (typeof value === "string") rendered.push(value);
      return widget;
    },
    children(values) {
      values.forEach(value => widget.child(value));
      return widget;
    },
    when(condition, render) {
      if (condition) render(widget);
      return widget;
    },
  }, { get: (target, key) => target[key] ?? (() => widget) });
  const host = globalThis[Symbol.for(symbol)];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex"]) host[name] = () => widget;
  host.markdown = (id, body) => {
    markdown.push([id, body]);
    return widget;
  };
  const theme = new Proxy({}, { get: () => "#333333" });
  const pr = { number: 14, title: "A pull request", mergeStateStatus: "CLEAN", additions: 12345, deletions: 6789, changedFiles: 1234, author: { login: "owner" } };
  const body = "<!-- review metadata -->\n\n**Check this**\n\n- Use `git status`.";
  const comments = [
    { id: "thread", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body },
    { id: "conversation", source: "conversation", author: "reviewer", body: "General update" },
  ];
  const data = { kind: "pr", comments, checks: [{ name: "Passing unit tests", status: "passed" }] };
  draw(view, theme, { data: { ...data, pr: { ...pr, state: "OPEN" } } });
  assert.ok(rendered.includes(pr.title));
  assert.ok(rendered.includes("+12,345") && rendered.includes("−6,789"));
  assert.ok(rendered.some(text => text.includes("1,234 files")));
  assert.equal(rendered.filter(text => text === "1 passed").length, 1);
  assert.ok(rendered.includes("Show 1 finished check"));
  assert.ok(!rendered.includes("Passing unit tests"));
  assert.deepEqual(markdown, [["pr-comment-body-thread", body], ["pr-comment-body-conversation", "General update"]]);
  assert.ok(ids.includes("pr-pick-comment-0"));
  assert.ok(!ids.includes("pr-pick-comment-1"));
  view.menu = { id: "all", selection: { comments: [comments[0]] } };
  draw(view, theme, { data: { ...data, pr: { ...pr, state: "OPEN" } } });
  assert.ok(rendered.includes("Preview prompt"));
  view.menu = null;
  const checks = [...data.checks, { name: "Failing unit tests", status: "failed" }];
  draw(view, theme, { data: { ...data, checks, pr: { ...pr, state: "MERGED" } } });
  assert.equal(rendered.filter(text => text === "1 of 2 failed").length, 1);
  draw(view, theme, { error: { kind: "rate" } });
  assert.ok(rendered.some(text => text.includes("rate limited")));

  const ready = readyPullRequest(f, { queue: true });
  draw(view, theme, { data: ready });
  assert.ok(rendered.includes("Add to merge queue"));
  view.mergeConfirmation = mergeAction(ready).key;
  draw(view, theme, { data: ready });
  assert.ok(rendered.includes("GitHub will queue #14 into main."));
  assert.ok(ids.includes("pr-merge-confirm"));
  assert.ok(ids.includes("pr-merge-cancel"));
  const oldButtons = ids.length;
  draw(view, theme, { data: ready, error: { kind: "rate" } });
  assert.ok(!ids.slice(oldButtons).some(id => id.startsWith("pr-merge")));

  const waiting = readyPullRequest(f, { auto: true });
  draw(view, theme, { data: waiting });
  assert.ok(rendered.includes("Enable auto-merge"));
  waiting.pr.autoMergeRequest = {};
  draw(view, theme, { data: waiting });
  assert.ok(rendered.includes("Auto-merge enabled"));
});

for (const status of ["idle", "working"]) {
  test(`a failing check delivers only the last 40 log lines when the target worktree agent starts ${status}`, async () => {
    const f = fixture(), { data, check } = pullRequest(f);
    const lines = Array.from({ length: 45 }, (_, i) => `step-${String(i + 1).padStart(2, "0")} failed`);
    f.state.gh = async () => ok(lines.map(line => `test\tstep\t2026-11-29T00:00:00Z ${line}`).join("\n"));
    await f.view.logs(f.view.current, data, f.cx);
    f.agent.status = status;

    f.view.send(data, { checks: [check] }, f.pick, f.cx);
    await f.flush();
    if (status === "working") {
      assert.match(f.view.actionNote, /Queued for Claude Code/);
      assert.deepEqual(f.outputs.commands, []);
      f.agent.status = "idle";
      f.agent.seq++;
      f.view.drain(f.cx);
      await f.flush();
    }
    f.view.drain(f.cx);
    await f.flush();
    assert.deepEqual(f.outputs.calls, [
      ["gh", ["run", "view", "781", "--repo", "owner/repo", "--log-failed", "--job", "92"], { cwd: "/checkout", on: "machine.box", timeout: 20000 }],
      ["git", ["rev-parse", "--show-toplevel"], { cwd: "/checkout/src", on: "machine.box" }],
    ]);
    assert.equal(f.outputs.commands.length, 1);
    const argv = f.outputs.commands[0];
    assert.deepEqual(argv.slice(0, -1), ["send", "--json", "--if", "idle", "--", "machine.box/t1"]);
    assert.match(argv.at(-1), /Unit tests/);
    assert.deepEqual(argv.at(-1).split("\n").filter(line => line.startsWith("> step-")).map(line => line.slice(2)), lines.slice(-40));
    assert.equal(f.view.actionNote, "Sent to Claude Code");
    assert.equal(f.view.pending.size, 0);
  });
}

test("reruns failed jobs once per GitHub workflow in the current remote checkout and refreshes", async () => {
  const f = fixture(), { data, check } = pullRequest(f);
  const refresh = [];
  f.view.sync = (...args) => refresh.push(args);
  f.view.rerun(data, [check, { ...check, jobId: "93" }, { ...check, runId: "782" }, { name: "external", status: "failed" }], f.cx);
  await f.flush();
  assert.deepEqual(f.outputs.calls, [
    ["gh", ["run", "rerun", "781", "--repo", "owner/repo", "--failed"], { cwd: "/checkout", on: "machine.box" }],
    ["gh", ["run", "rerun", "782", "--repo", "owner/repo", "--failed"], { cwd: "/checkout", on: "machine.box" }],
  ]);
  assert.deepEqual(refresh, [[f.cx, true]]);
  assert.equal(f.view.actionNote, "Requested reruns of 2 workflows");
});

test("Log peeks at the started remote terminal and external CI opens in the local browser", async () => {
  const f = fixture(), { data, check } = pullRequest(f);
  const address = "machine.box/t3";
  f.state.send = async () => ok(JSON.stringify({ address }));
  const waits = [];
  f.cx.sleep = async ms => { waits.push(ms); f.state.terminalList.push({ address }); };
  f.view.openLog(data, check, f.cx);
  await f.flush();
  assert.deepEqual(f.outputs.commands, [["run", "--bg", "--no-parent", "--json", "--cwd", "/checkout", "--on", "machine.box", "--",
    "gh", "run", "view", "781", "--repo", "owner/repo", "--log-failed", "--job", "92"]]);
  assert.deepEqual(waits, [100]);
  assert.deepEqual(f.outputs.actions, [["terminal.peek", { terminal: address }]]);

  const url = "https://ci.example/jobs/12?build=fail&details=true";
  f.view.openLog(data, { url }, f.cx);
  await f.flush();
  assert.deepEqual(f.outputs.calls, [["xdg-open", [url], { timeout: 10000 }]]);
});

test("opens the local review file at its line and opens the reply URL as a browser argument", async () => {
  const f = fixture({ on: null }), { data } = pullRequest(f);
  const comment = { path: "src/test's file.js", line: 19, url: "https://github.com/owner/repo/pull/14#discussion_r92" };
  f.view.openFile(data, comment);
  f.view.openFile(data, { ...comment, path: "../outside.js" });
  f.view.openUrl(comment.url, f.cx);
  await f.flush();
  assert.deepEqual(f.outputs.overlays, [{ mod: "open-with", kind: "popup", width: 240,
    props: { path: "/checkout/src/test's file.js", root: "/checkout", dir: false, line: 19 } }]);
  assert.deepEqual(f.outputs.calls, [["xdg-open", [comment.url], { timeout: 10000 }]]);
});

test("starts a chosen installed harness in the current worktree with the review prompt", async () => {
  const f = fixture(), { data } = pullRequest(f);
  const program = { key: "codex", name: "Codex", run: ["codex", "--no-daemon"], installed: true };
  const comment = { id: "thread", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", path: "src/test.js", line: 19,
    url: "https://github.com/owner/repo/pull/14#discussion_r92", body: "Keep the input when Esc closes the picker." };
  data.pr.author = { login: "owner" };
  data.comments = [comment];
  f.view.send(data, { comments: [comment] }, { program }, f.cx);
  await f.flush();
  assert.equal(f.outputs.actions.length, 1);
  const [command, { task, ...options }] = f.outputs.actions[0];
  assert.equal(command, "tab.new");
  assert.deepEqual(options, { space: "machine.box/space", folder: "/checkout", argv: program.run, focus: false });
  assert.match(task, /src\/test\.js:19/);
  assert.ok(task.includes(comment.url));
  assert.ok(task.includes(comment.body));
  assert.deepEqual(JSON.parse(f.saved.get("pr.agent")), [["machine.box/space", "codex"]]);
  assert.deepEqual(f.outputs.commands, []);
});

test("the board polls only while the Tickets tab is the shown one, and catches up when it is shown again", async () => {
  const f = fixture();
  const board = opened(f, { view: "board" });
  await f.flush();
  const tick = f.ticks.at(-1);
  let loads = 0;
  board.loadBoardNow = () => { loads++; };
  f.space.tabs = [{ id: "t1", name: "shell", active: true }, { id: "t2", name: "Tickets", active: false }];
  board.boardDue = 0;
  tick(f.cx);
  assert.equal(loads, 0);
  f.space.tabs[0].active = false;
  f.space.tabs[1].active = true;
  tick(f.cx);
  assert.equal(loads, 1);
  board.boardDue = Date.now() + 100000;
  tick(f.cx);
  assert.equal(loads, 1);
  f.state.visible = false;
  board.boardDue = 0;
  tick(f.cx);
  assert.equal(loads, 1);
  delete f.space.tabs;
});

test("a branch linked to a ticket gets the PR footer in the create prompt, and nothing is posted by Herdr", async () => {
  const f = fixture();
  const data = { ...f.data, commonDir: "/checkout/.git", templates: [] };
  f.view.current.data = data;
  f.view.config = { ...f.view.config, branch: { ...f.view.config.branch, footer: "Closes {key}" } };
  const plain = () => { f.view.send(data, { create: true }, null, f.cx); return f.outputs.clipboard.at(-1); };
  const without = plain();
  assert.ok(!without.includes("End the description"));
  assert.match(without, /^Open a draft GitHub pull request/);
  const key = JSON.stringify(["machine.box", "/checkout/.git"]);
  f.sharedValues.set("tickets.data", { [key]: { entries: [{ conn: "t", key: "ENG-7", branch: "pr-branch" }, { conn: "t", key: "bad key", branch: "other" }] } });
  const withKey = plain();
  assert.match(withKey, /\n\nEnd the description with this line, as written: Closes ENG-7\n\nCreate it with `gh pr create --draft`/);
  f.view.config.branch.footer = "";
  assert.equal(plain(), without);
  f.view.config.branch.footer = "Closes {key}";
  f.sharedValues.set("tickets.data", { [key]: { entries: [{ conn: "t", key: "bad key", branch: "pr-branch" }] } });
  assert.equal(plain(), without);
  assert.deepEqual(f.outputs.calls.filter(([cmd]) => cmd === "gh"), []);
  await f.flush();
});

const SENT_FILE ="/app/data/pull-request-integrations/sent-prompts.json";

function previewed(f, selection) {
  const { data } = pullRequest(f);
  data.pr.author = { login: "owner" };
  const comment = { id: "thread", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: "Fix the guard" };
  data.comments = [comment];
  f.view.previewPrompt(data, selection ?? { comments: [comment] }, f.cx);
  const overlay = f.outputs.overlays.at(-1);
  f.state.props = { ...overlay.props, overlay: "overlay-1" };
  const dialog = new PullRequest();
  dialog.init(null, f.cx);
  return { data, overlay, dialog };
}

test("the edited preview text is what the agent receives, through the opening copy's queue", async () => {
  const f = fixture();
  f.agent.status = "idle";
  const { data, overlay, dialog } = previewed(f);
  assert.match(overlay.props.promptId, /^preview-/);
  dialog.promptEditor.set_value("Please only fix the guard.");
  dialog.sendPreview(f.cx);
  assert.deepEqual(f.sharedValues.get("prompt.outbox"), { id: overlay.props.promptId, text: "Please only fix the guard." });
  assert.deepEqual(f.outputs.commands, []);

  f.view.collectOutbox(f.cx);
  await f.flush();
  assert.equal(f.sharedValues.get("prompt.outbox"), null);
  assert.deepEqual(f.outputs.commands, [["send", "--json", "--if", "idle", "--", f.agent.address, "Please only fix the guard."]]);
  assert.equal(f.view.actionNote, "Sent to Claude Code");
  f.view.collectOutbox(f.cx);
  await f.flush();
  assert.equal(f.outputs.commands.length, 1);
  const log = JSON.parse(f.files.get(SENT_FILE));
  const [entries] = Object.values(log);
  assert.deepEqual(entries.map(e => [e.text, e.how, e.agent]), [["Please only fix the guard.", "sent", "Claude Code"]]);
  assert.equal(f.view.lastSent(data).text, "Please only fix the guard.");
  assert.ok([...f.files.keys()].every(path => path.startsWith("/app/data/pull-request-integrations/")));
});

test("a busy agent keeps the edited text queued and an outbox for another preview is ignored", async () => {
  const f = fixture();
  const { dialog } = previewed(f);
  dialog.promptEditor.set_value("Edited");
  dialog.sendPreview(f.cx);
  f.view.collectOutbox(f.cx);
  await f.flush();
  assert.match(f.view.actionNote, /Queued for Claude Code/);
  assert.equal(f.view.pending.get(f.agent.address)[0].task, "Edited");
  f.sharedValues.set("prompt.outbox", { id: "preview-unknown", text: "Other copy" });
  f.view.collectOutbox(f.cx);
  assert.equal(f.view.pending.get(f.agent.address).length, 1);
  assert.equal(f.sharedValues.get("prompt.outbox").id, "preview-unknown");
});

test("Reset restores the generated prompt, Copy takes the edit, and empty or oversized text is not sent", async () => {
  const f = fixture();
  const { overlay, dialog } = previewed(f);
  dialog.promptEditor.set_value("changed");
  dialog.copyPreview(f.cx);
  assert.equal(f.outputs.clipboard.at(-1), "changed");
  dialog.resetPreview(f.cx);
  assert.equal(dialog.promptEditor.value(), overlay.props.promptPreview);
  for (const [text, note] of [["   ", /empty/], ["x".repeat(30081), /longer than 30080/]]) {
    f.view.previews.set(overlay.props.promptId, { data: f.view.current.data, selection: {} });
    f.sharedValues.set("prompt.outbox", { id: overlay.props.promptId, text });
    f.view.collectOutbox(f.cx);
    assert.match(f.view.actionNote, note);
  }
  assert.deepEqual(f.outputs.commands, []);
  assert.equal(f.view.pending.size, 0);
});

test("a copied prompt and a new agent tab are logged, and the sent prompt can be viewed", async () => {
  const f = fixture();
  const { data } = pullRequest(f);
  const feedback = { id: "t", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: "Fix it" };
  data.pr.author = { login: "owner" };
  data.comments = [feedback];
  f.view.send(data, { comments: [feedback] }, null, f.cx);
  await f.flush();
  const copied = f.outputs.clipboard[0];
  const program = { key: "codex", name: "Codex", run: ["codex"], installed: true };
  f.view.send(data, { comments: [feedback] }, { program }, f.cx);
  await f.flush();
  const [entries] = Object.values(JSON.parse(f.files.get(SENT_FILE)));
  assert.deepEqual(entries.map(e => [e.how, e.text]), [["copied", copied], ["started", copied]]);
  f.view.viewSent(data, f.cx);
  const overlay = f.outputs.overlays.at(-1);
  assert.deepEqual([overlay.props.promptReadonly, overlay.props.promptPreview], [true, copied]);
  f.state.props = overlay.props;
  const viewer = new PullRequest();
  viewer.init(null, f.cx);
  assert.equal(viewer.promptEditor.options.readonly, true);
  for (let i = 0; i < 22; i++) f.view.recordSent(data, `again ${i}`, "copied", null, f.cx);
  await f.flush();
  assert.equal(Object.values(JSON.parse(f.files.get(SENT_FILE)))[0].length, 20);
});

test("a personal template changes the prompt that is previewed and sent, and a broken one falls back", async () => {
  const f = fixture();
  const { data } = pullRequest(f);
  data.templates = [];
  f.files.set("/app/data/pull-request-integrations/prompts/create.md", "Open a PR for {{branch}} please");
  f.view.prime(data, null, f.cx);
  await f.flush();
  f.view.send(data, { create: true }, null, f.cx);
  assert.equal(f.outputs.clipboard.at(-1), "Open a PR for \"pr-branch\" please");
  f.files.set("/app/data/pull-request-integrations/prompts/create.md", "{{#oops}}");
  f.view.templates.clear();
  f.view.prime(data, null, f.cx);
  await f.flush();
  f.view.send(data, { create: true }, null, f.cx);
  assert.match(f.outputs.clipboard.at(-1), /^Open a draft GitHub pull request/);
  assert.match(f.view.actionNote, /Prompt copied|built-in wording/);
});

test("a GitLab merge request is drawn and prompted in its own words", () => {
  const f = fixture();
  const data = { ...f.data, kind: "pr", hostKind: "gitlab", host: "GitLab", noun: "merge request", ref: "!", createCommand: "glab mr create --draft",
    pr: { number: 7, url: "https://gitlab.com/g/p/-/merge_requests/7", author: { login: "owner" } }, repo: "g/p", checks: [{ name: "build", status: "failed" }] };
  f.view.current.data = data;
  f.view.send(data, { checks: data.checks }, null, f.cx);
  assert.match(f.outputs.clipboard.at(-1), /^Address the following failing checks for merge request !7\.\n\nhttps:\/\/gitlab\.com\/g\/p\/-\/merge_requests\/7\n\nUse the quoted GitLab text/);
});

const DIR = "/app/data/pull-request-integrations";

function opened(f, props) {
  f.state.props = props;
  const view = new PullRequest();
  view.init(null, f.cx);
  return view;
}

test("nothing creates text-box state while drawing: settings, the automation editor, Start, the link picker and the ticket form", async () => {
  const f = fixture();
  const widget = new Proxy({}, { get: (target, key) => key === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : key === "children" ? (values) => { values.forEach(value => assert.ok(value === widget || typeof value === "string")); return widget; }
    : key === "child" ? (value) => { assert.ok(value === widget || typeof value === "string", "Expected a valid Herdr child"); return widget; } : () => widget });
  const host = globalThis[Symbol.for(symbol)];
  const inputs = [];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex", "Editor"]) host[name] = () => widget;
  host.Input = (state) => { inputs.push(state); return widget; };
  host.theme = () => new Proxy({}, { get: () => "#333333" });
  // the mocked creators really do throw during render (the harness enforces Herdr's rule)
  const probe = opened(f, { view: "settings" });
  probe.render = PullRequest.prototype.render;
  probe.paint = () => { host.InputState({}); };
  assert.throws(() => probe.render(f.cx), /cannot run during render/);

  const view = opened(f, { view: "settings", section: "connections" });
  await f.flush();
  const key = JSON.stringify(["machine.box", "/checkout"]);
  view.config = { ...view.config, connections: [{ id: "gh", kind: "github", role: "both", name: "GH" }, { id: "gl", kind: "gitlab", role: "both", name: "GL", host: "git.corp.example" },
    { id: "l", kind: "local", role: "tracker", name: "L", folder: "/t" }, { id: "c", kind: "command", role: "tracker", name: "C", command: "/opt/t", canCreate: true }],
  repos: { [key]: { tickets: ["c", "l"], scope: { c: "team" }, host: null } }, statusMap: { c: { todo: "Open", writeBack: true } } };
  view.repoNow = { key, folder: "/checkout", hash: "0".repeat(16), detect: { host: "github", hostname: "github.com", trackers: ["gh"] } };
  // a box that does not exist yet is skipped, and noted, not created during the draw
  for (const section of ["connections", "repos", "status", "branch", "prompts"]) {
    view.section = section;
    view.releaseFields();
    view.fieldsDirty = false;
    assert.equal(view.render(f.cx), widget, section);
    assert.equal(view.fieldsDirty, true, section);
  }
  // opening a section, or an edit that adds a connection, makes the boxes first; the draw then shows them
  for (const section of ["connections", "repos", "status", "branch", "prompts"]) {
    inputs.length = 0;
    view.openSection(section, f.cx);
    assert.equal(view.render(f.cx), widget, section);
    assert.ok(inputs.length > 0, `${section} draws its text boxes`);
    assert.equal(view.fieldsDirty, false);
  }
  view.section = "connections";
  view.edit(f.cx, data => ({ ...data, connections: [...data.connections, { id: "gl2", kind: "gitlab", role: "both", name: "More" }] }));
  inputs.length = 0;
  view.render(f.cx);
  assert.ok(view.fields.has("gl2.name"), "a new connection's boxes exist before the next draw");
  // the timer makes any that are still missing, outside of drawing
  view.releaseFields();
  view.render(f.cx);
  assert.equal(view.fieldsDirty, true);
  f.ticks.at(-1)(f.cx);
  assert.equal(view.fieldsDirty, false);
  assert.ok(view.fields.size > 0);

  const panel = opened(f, { view: "automations" });
  await f.flush();
  panel.editAuto({ id: "x1", name: "Review", kind: "prompt", agent: "claude", prompt: "p", command: "", repo: "", folder: "/checkout", on: null, where: "space", trigger: "manual", overlap: "skip", closeOnSuccess: false, notify: true }, f.cx);
  assert.equal(panel.render(f.cx), widget);
  panel.autoDraft.kind = "command";
  panel.render(f.cx);
  panel.materialize();
  inputs.length = 0;
  panel.render(f.cx);
  assert.ok(inputs.length >= 4 && panel.autoFields.has("command"));

  const start = opened(f, { view: "start", start: { ticket: { key: "E-1", title: "T", body: "b" }, conn: "t", repo: { folder: "/checkout", on: null, key: "K", name: "r", commonDir: "/c/.git" } } });
  await f.flush();
  assert.equal(start.render(f.cx), widget);

  const board = opened(f, { view: "board" });
  const entry = { conn: "c", ticket: { key: "ENG-1", title: "One", status: "Todo" }, branch: null, pr: null, column: "todo" };
  board.board = { kind: "ok", canCreate: true, trackers: [{ id: "c" }], errors: [], columns: { todo: [entry], progress: [], review: [], done: [] } };
  assert.equal(board.render(f.cx), widget);
  board.toggleCreate(f.cx);
  inputs.length = 0;
  assert.equal(board.render(f.cx), widget);
  assert.equal(inputs.length, 1, "the new-ticket box");
  board.creating = false;
  assert.equal(board.render(f.cx), widget);
});

test("the board's first load uses the saved trackers, not the defaults", async () => {
  const f = fixture();
  const key = JSON.stringify(["machine.box", "/checkout/.git"]);
  const calls = withTracker(f, { repos: { [key]: { tickets: ["t"], scope: {}, host: null } } });
  f.state.git = async argv => argv[0] === "rev-parse" ? ok("/checkout\n/checkout/.git\n") : argv[0] === "remote" ? ok("origin\tgit@github.com:o/r.git (fetch)\n") : ok("main\n");
  f.state.gh = async () => ok("[]");
  const board = opened(f, { view: "board" });
  // the saved file has not been read yet: the load that init started has to wait for it
  assert.deepEqual(board.config.connections, []);
  await f.flush();
  assert.deepEqual(board.board.trackers.map(c => c.id), ["t"]);
  assert.deepEqual(board.board.columns.todo.map(e => e.ticket.key), ["ENG-1", "ENG-2"]);
  assert.equal(calls.filter(argv => argv[0] === "list").length, 1, "one load, with the saved tracker");
});

test("the automation editor says a command's tab closes when it ends", async () => {
  const f = fixture();
  const rendered = [];
  const widget = new Proxy({}, { get: (target, key) => key === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : key === "child" ? (value) => { if (typeof value === "string") rendered.push(value); return widget; } : key === "children" ? () => widget : () => widget });
  const host = globalThis[Symbol.for(symbol)];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex", "Input", "Editor"]) host[name] = () => widget;
  host.theme = () => new Proxy({}, { get: () => "#333" });
  const panel = opened(f, { view: "automations" });
  await f.flush();
  panel.editAuto({ id: "x", name: "N", kind: "command", command: "ls", prompt: "", repo: "", folder: "/checkout", on: null, where: "space", trigger: "manual", overlap: "skip", closeOnSuccess: false, notify: true }, f.cx);
  panel.render(f.cx);
  assert.ok(rendered.some(text => /closes when the command ends/.test(text)));
  assert.ok(rendered.some(text => /Clear the finished run after success/.test(text)));
  assert.ok(!rendered.some(text => /Close the tab after success/.test(text)));
});

test("the Integrations and Tickets tabs draw every section without a bad child", async () => {
  const f = fixture();
  const widget = new Proxy({}, { get: (target, key) => key === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : key === "children" ? (values) => { values.forEach(value => assert.ok(value === widget || typeof value === "string")); return widget; }
    : key === "child" ? (value) => { assert.ok(value === widget || typeof value === "string", "Expected a valid Herdr child"); return widget; } : () => widget });
  const host = globalThis[Symbol.for(symbol)];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex", "Input", "Editor"]) host[name] = () => widget;
  const theme = new Proxy({}, { get: () => "#333333" });
  const { drawSettings } = await import("./settings.js");
  const { drawBoard } = await import("./board.js");
  const view = opened(f, { view: "settings" });
  await f.flush();
  view.config = { ...view.config, connections: [{ id: "gh", kind: "github", role: "both", name: "GH" }, { id: "gl", kind: "gitlab", role: "host", name: "GL" },
    { id: "l", kind: "local", role: "tracker", name: "L" }, { id: "c", kind: "command", role: "tracker", name: "C", canCreate: true }] };
  view.repoNow = { key: "k", folder: "/r", hash: "0".repeat(16), detect: { host: "github", hostname: "github.com", trackers: ["gh"] } };
  for (const section of ["connections", "repos", "status", "branch", "prompts"]) {
    view.section = section;
    assert.equal(drawSettings(view, theme), widget);
  }
  const board = opened(f, { view: "board" });
  const entry = { conn: "c", ticket: { key: "ENG-1", title: "One", status: "Todo", labels: [] }, branch: "ENG-1-x", pr: { number: 3 }, column: "review" };
  for (const state of [null, { kind: "remote" }, { kind: "ok", trackers: [], columns: {}, errors: [] },
    { kind: "ok", canCreate: true, trackers: [{ id: "c" }], errors: [{ name: "C", message: "down" }],
      columns: { todo: [], progress: [], review: [entry], done: [] } }]) {
    board.board = state;
    board.creating = Boolean(state?.canCreate);
    assert.equal(drawBoard(board, theme), widget);
  }
});

test("Edit template opens Integrations on the Prompts section for that template", () => {
  const f = fixture();
  const { dialog } = previewed(f);
  assert.equal(dialog.promptTemplate, "fix");
  dialog.editTemplate(f.cx);
  assert.deepEqual(f.outputs.actions.at(-1), ["tab.new", { name: "Integrations", mod: "pull-request", props: { view: "settings", section: "prompts", template: "fix" } }]);
  assert.deepEqual(f.outputs.closed, ["overlay-1"]);
  const created = fixture();
  const again = previewed(created, { create: true });
  assert.equal(again.dialog.promptTemplate, "create");
});

test("settings save themselves 300 ms after the last change and tell other copies", async () => {
  const f = fixture();
  const view = opened(f, { view: "settings" });
  await f.flush();
  const github = view.field("probe", "", () => {});
  assert.ok(github);
  view.edit(f.cx, data => ({ ...data, connections: [{ id: "gitlab-1", kind: "gitlab", role: "both", name: "GitLab" }] }));
  view.field("gitlab-1.host", "", (data, value) => ({ ...data, connections: data.connections.map(c => ({ ...c, host: value })) })).type("git.corp.example", f.cx);
  assert.equal(view.config.connections[0].host, "git.corp.example");
  assert.equal(f.files.has(`${DIR}/integrations.json`), false);
  assert.equal(view.settingsNote, "Saving…");
  await f.fire();
  const saved = JSON.parse(f.files.get(`${DIR}/integrations.json`));
  assert.deepEqual(saved.connections, [{ id: "gitlab-1", kind: "gitlab", role: "both", name: "GitLab", host: "git.corp.example" }]);
  assert.equal(f.sharedValues.get("integrations.rev"), 1);
  assert.equal(view.settingsNote, null);
  // Another copy saved first: the stale write is retried on what is there now.
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({ ...saved, branch: { ...saved.branch, footer: "Fixes {key}" } }));
  view.edit(f.cx, data => ({ ...data, connections: [...data.connections, { id: "local-1", kind: "local", role: "tracker", name: "Notes" }] }));
  await f.fire();
  const merged = JSON.parse(f.files.get(`${DIR}/integrations.json`));
  assert.deepEqual([merged.connections.length, merged.branch.footer], [2, "Fixes {key}"]);
  assert.ok([...f.files.keys()].every(path => path.startsWith(`${DIR}/`)));
});

test("a template saved in Integrations is what the Pull Requests panel then uses", async () => {
  const f = fixture();
  const view = opened(f, { view: "settings", template: "create" });
  await f.flush();
  assert.equal(view.promptEdit.id, "create");
  assert.match(view.promptEdit.editor.value(), /^Open a draft \{\{host\}\}/);
  view.promptEdit.editor.set_value("Please open a PR for {{branch}}.");
  view.saveTemplate(f.cx);
  await f.flush();
  assert.equal(f.files.get(`${DIR}/prompts/create.md`), "Please open a PR for {{branch}}.");
  assert.equal(f.sharedValues.get("integrations.rev"), 1);
  const panel = f.view, { data } = pullRequest(f);
  data.templates = [];
  panel.prime(data, null, f.cx);
  await f.flush();
  panel.send(data, { create: true }, null, f.cx);
  assert.equal(f.outputs.clipboard.at(-1), "Please open a PR for \"pr-branch\".");
  view.resetTemplate(f.cx);
  await f.flush();
  assert.equal(f.files.get(`${DIR}/prompts/create.md`), "");
  f.sharedValues.set("integrations.rev", 2);
  panel.prime(data, null, f.cx);
  await f.flush();
  panel.send(data, { create: true }, null, f.cx);
  assert.match(f.outputs.clipboard.at(-1), /^Open a draft GitHub pull request/);
});

test("the board reads trackers, links branches and moves a ticket once when its PR opens", async () => {
  const f = fixture();
  const key = JSON.stringify([f.space.machine, "/checkout/.git"]);
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({ version: 1, connections: [{ id: "t", kind: "command", role: "tracker", name: "Tracker", command: "/opt/t", keyPattern: "^[A-Z]+-\\d+$" }],
    repos: { [key]: { tickets: ["t"], scope: {}, host: null } }, statusMap: { t: { writeBack: true, onPr: "In Review" } }, branch: {} }));
  const tracker = [];
  let status = "Todo";
  f.state.git = async argv => argv[0] === "rev-parse" ? ok("/checkout\n/checkout/.git\n") : argv[0] === "remote" ? ok("origin\tgit@github.com:o/r.git (fetch)\n") : ok("refs/heads/main\nrefs/heads/ENG-1-start\n");
  f.state.gh = async () => ok(JSON.stringify([{ number: 4, headRefName: "ENG-1-start", state: "OPEN", url: "https://github.com/o/r/pull/4", title: "x" }]));
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => {
    if (cmd !== "/opt/t") return exec(cmd, argv, opts);
    tracker.push(argv);
    if (argv[0] === "move") status = argv[2];
    return Promise.resolve(ok(argv[0] === "list" ? JSON.stringify([{ key: "ENG-1", title: "One", status }]) : ""));
  };
  const board = opened(f, { view: "board" });
  await f.flush();
  assert.deepEqual(board.board.columns.todo.map(e => [e.ticket.key, e.pr.number, e.branch]), [["ENG-1", 4, "ENG-1-start"]]);
  board.loadBoardNow(f.cx, true);
  await f.flush();
  assert.deepEqual(board.board.columns.review.map(e => [e.ticket.key, e.pr.number, e.branch]), [["ENG-1", 4, "ENG-1-start"]]);
  assert.deepEqual(tracker.filter(a => a[0] === "move"), [["move", "ENG-1", "In Review"]]);
  assert.equal(JSON.parse(f.files.get(`${DIR}/ticket-links.json`))[key]["ENG-1-start"].column, "review");
  board.loadBoardNow(f.cx, true);
  await f.flush();
  assert.equal(tracker.filter(a => a[0] === "move").length, 1);
  board.selectTicket(board.board.columns.review[0], f.cx);
  assert.deepEqual(f.sharedValues.get("tickets.selected")[key], { conn: "t", key: "ENG-1", branch: "ENG-1-start" });
  assert.deepEqual(f.outputs.actions.slice(-2), [["layout.select", { stack: "panel-body", child: "ticket" }], ["layout.show", { id: "panel" }]]);
  assert.ok([...f.files.keys()].every(path => path.startsWith(`${DIR}/`)));
});

const TRACKER = { id: "t", kind: "command", role: "tracker", name: "Tracker", command: "/opt/t", keyPattern: "^[A-Z]+-\\d+$" };

function withTracker(f, extra = {}) {
  const calls = [];
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => {
    if (cmd !== "/opt/t") return exec(cmd, argv, opts);
    calls.push(argv);
    return Promise.resolve(argv[0] === "list" ? json([{ key: "ENG-1", title: "One", status: "Todo" }, { key: "ENG-2", title: "Two", status: "Todo" }])
      : argv[0] === "get" ? json({ key: argv[1], title: "One", status: "Todo" }) : ok(""));
  };
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({ version: 1, connections: [{ ...TRACKER, canCreate: true }], repos: {}, statusMap: { t: { onStart: "Doing", onMerge: "Shipped" } }, branch: {}, ...extra }));
  return calls;
}
const json = (value) => ok(JSON.stringify(value));

const JIRA = { id: "jira-1", kind: "jira", role: "tracker", name: "Fixture Jira", edition: "data-center",
  credentialPath: "/dummy/jira.json", projectKey: "TEAM", issueTypeId: "2" };
const jiraReply = data => json({ ok: true, status: 200, data, siteUrl: "https://jira.example/jira" });

function mockTrackerHelper(response) {
  const host = globalThis[Symbol.for(symbol)];
  const exec = host.exec, calls = [];
  host.exec = (cmd, argv, opts) => {
    if (cmd !== "python3") return exec(cmd, argv, opts);
    assert.deepEqual(argv.slice(0, 2), ["-I", "/app/mods/pull-request/tracker-http.py"]);
    assert.deepEqual(opts, { on: null, timeout: 20000 });
    const request = JSON.parse(argv[2]);
    calls.push(request);
    return Promise.resolve(response(request));
  };
  return calls;
}

test("Jira settings discard a late check, validate manual selection, and autosave its IDs", async () => {
  const f = fixture();
  const { projectKey, issueTypeId, ...initial } = JIRA;
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({ connections: [{ ...initial, edition: "cloud" }] }));
  let release;
  const stalled = new Promise(done => { release = done; });
  const calls = mockTrackerHelper(({ provider, route, credentialPath }) => {
    if (provider === "jira:cloud") { assert.equal(route, "/rest/api/3/myself"); return stalled; }
    assert.equal(credentialPath, "/dummy/rotated.json");
    const data = { "/rest/api/2/myself": { name: "me", displayName: "Fixture User" }, "/rest/api/2/project": [{ key: "TEAM", name: "My Project" }],
      "/rest/api/2/project/TEAM": { key: "TEAM", name: "My Project", issueTypes: [{ id: "2", name: "Task" }] },
      "/rest/api/2/project/TEAM/statuses": [{ statuses: [{ name: "In Review" }] }],
    }[route];
    assert.ok(data, route);
    return jiraReply(data);
  });
  const view = opened(f, { view: "settings" });
  await f.flush();
  view.checkAuth(view.config.connections[0], f.cx);
  view.checkAuth(view.config.connections[0], f.cx);
  view.edit(f.cx, data => setConnection(data, JIRA.id, { edition: "data-center" }));
  release(jiraReply({ accountId: "late" }));
  await f.flush();
  assert.equal(view.auth.has(JIRA.id), false);
  assert.equal(view.discovery.has(JIRA.id), false);
  assert.equal(view.config.connections[0].credentialPath, undefined);
  assert.equal(calls.length, 1);

  view.edit(f.cx, data => setConnection(data, JIRA.id, { credentialPath: "/dummy/rotated.json" }));
  view.checkAuth(view.config.connections[0], f.cx);
  await f.flush();
  assert.equal(view.auth.get(JIRA.id).message, "Signed in as Fixture User");
  assert.deepEqual(view.discovery.get(JIRA.id).projects, [{ id: "TEAM", name: "My Project" }]);
  const projectInput = view.field(`${JIRA.id}.select.projectKey`, "", data => data);
  let notified = 0;
  const filterCx = { ...f.cx, notify: () => notified++ };
  projectInput.type("TEAM", filterCx);
  assert.equal(notified, 1);
  assert.equal(view.config.connections[0].projectKey, undefined);
  view.chooseTrackerValue(view.config.connections[0], "projectKey", projectInput.value(), f.cx);
  await f.flush();
  assert.deepEqual(view.discovery.get(JIRA.id).statuses, ["In Review"]);
  assert.equal(view.config.connections[0].projectKey, projectKey);
  view.chooseTrackerValue(view.config.connections[0], "issueTypeId", issueTypeId, f.cx);
  await f.fire();
  await f.fire();
  assert.deepEqual(JSON.parse(f.files.get(`${DIR}/integrations.json`)).connections[0], { ...JIRA, credentialPath: "/dummy/rotated.json" });
});

test("the board, Start and Ticket view use the local Jira helper from a remote repo", async () => {
  const f = fixture();
  const repoKey = JSON.stringify(["machine.box", "/checkout/.git"]);
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({
    connections: [JIRA], repos: { [repoKey]: { tickets: [JIRA.id], scope: { [JIRA.id]: "team" } } },
    statusMap: { [JIRA.id]: { onStart: "Doing", onMerge: "Shipped" } }, branch: { base: "main" },
  }));
  f.state.git = async argv => {
    if (argv.includes("--show-toplevel")) return ok("/checkout\n/checkout/.git\n");
    if (argv[0] === "remote" || argv[0] === "for-each-ref") return ok("");
    if (argv[0] === "rev-parse" && argv[3]?.startsWith("refs/heads/")) return { code: 1 };
    return ok("abc\n");
  };
  let status = "Open";
  const ticket = () => ({ key: "TEAM-1", fields: { project: { key: "TEAM" }, summary: "Fixture", status: { name: status }, description: "Example" } });
  const calls = mockTrackerHelper(({ route, method, body, provider }) => {
    assert.equal(provider, "jira:data-center");
    if (route.endsWith("/search")) return jiraReply({ issues: [ticket()], startAt: 0, total: 1 });
    if (route.includes("/issue/TEAM-1?fields=")) return jiraReply(ticket());
    if (route.endsWith("?expand=transitions.fields")) return jiraReply({ transitions: [{ id: "4", to: { name: "Doing" } }, { id: "5", to: { name: "Shipped" } }] });
    if (route.endsWith("/transitions") && method === "POST") {
      status = body.transition.id === "4" ? "Doing" : "Shipped";
      return jiraReply(null);
    }
    if (route.endsWith("/myself")) return jiraReply({ name: "fixture-user" });
    if (route.endsWith("/assignee")) return jiraReply(null);
    if (route.endsWith("/issue") && method === "POST") return jiraReply({ key: "TEAM-2" });
    assert.fail(route);
  });
  const board = opened(f, { view: "board" });
  await f.flush();
  const entry = board.board.columns.todo[0];
  assert.equal(entry.ticket.url, "https://jira.example/jira/browse/TEAM-1");
  board.newTicketField().set_value("One new ticket");
  board.createTicket(f.cx);
  board.createTicket(f.cx);
  await f.flush();
  assert.equal(calls.filter(call => call.route.endsWith("/issue")).length, 1);

  board.startDialog(entry, f.cx);
  const start = opened(f, f.outputs.overlays.at(-1).props);
  await f.flush();
  start.beginStart(f.cx);
  await f.flush();
  assert.deepEqual(start.startState.steps.map(step => [step.id, step.ok]), [["worktree", true], ["space", true], ["move", true], ["assign", true], ["link", true]]);
  assert.deepEqual(calls.find(call => call.route.endsWith("/assignee")).body, { name: "fixture-user" });

  const panel = opened(f, { view: "ticket" });
  await f.flush();
  const branch = start.startBranch.value();
  panel.ticketRepoKey = repoKey;
  panel.ticketItem = { selected: { conn: JIRA.id, key: "TEAM-1", branch } };
  const note = await panel.afterMerge({ branch, folder: "/checkout", on: "machine.box" }, { moveDone: true }, { kind: "merge" });
  assert.match(note, /TEAM-1 moved to Shipped/);
  assert.deepEqual(JSON.parse(f.files.get(`${DIR}/ticket-links.json`))[repoKey][branch], { conn: JIRA.id, key: "TEAM-1", column: "done" });
});

test("the ticket panel reads the ticket's own worktree, hands its prompt the ticket, and merges with the F5 extras", async () => {
  const f = fixture();
  const calls = withTracker(f);
  f.state.active = "ticket";
  f.state.extraSpaces = [{ id: "machine.box/wt", machine: "machine.box", folder: "/wt", branch: "ENG-1-x" }];
  const key = JSON.stringify(["machine.box", "/checkout"]);
  f.sharedValues.set("tickets.selected", { [key]: { conn: "t", key: "ENG-1", branch: "ENG-1-x" } });
  f.sharedValues.set("tickets.data", { [key]: { entries: [{ conn: "t", key: "ENG-1", title: "One \"quoted\"", status: "Doing", url: "https://t.example/ENG-1", branch: "ENG-1-x", column: "review", pr: { number: 14 } }] } });
  const view = opened(f, { view: "ticket" });
  await f.flush();
  const pr = { number: 14, url: "https://github.com/owner/repo/pull/14", state: "OPEN", isDraft: false, reviewDecision: "APPROVED", mergeable: "MERGEABLE", baseRefName: "main",
    headRefOid: "a".repeat(40), mergeStateStatus: "CLEAN", statusCheckRollup: [{ state: "SUCCESS" }], author: { login: "owner" }, title: "T" };
  const read = [];
  view.read = async (loc) => { read.push(loc); return { kind: "pr", folder: "/wt", on: "machine.box", branch: "ENG-1-x", pr, repo: "owner/repo", checks: checksOf(pr.statusCheckRollup),
    loadComments: async () => ({ comments: [], merge: { method: "SQUASH", canMerge: true, canAuto: false, queue: false, queued: false } }) }; };
  view.syncTicket(f.cx);
  await f.flush();
  view.syncTicket(f.cx);
  await f.flush();
  assert.deepEqual(read[0], { cwd: "/wt", on: "machine.box", space: "machine.box/wt", branch: "ENG-1-x" });
  assert.equal(view.current.data.ticket.key, "ENG-1");
  assert.equal(view.ticketSpace, "machine.box/wt");
  view.goToWorktree(f.cx);
  assert.deepEqual(f.outputs.actions.at(-1), ["space.select", { id: "machine.box/wt" }]);
  // F4: the prompt carries the ticket, quoted on one line
  view.send(view.current.data, { checks: [{ name: "unit", status: "failed" }] }, null, f.cx);
  assert.match(f.outputs.clipboard.at(-1), /\n\nTicket ENG-1: "One \\"quoted\\""\n\nUse the quoted GitHub text/);
  // F5: merge deletes the branch, moves the ticket to Done and offers worktree removal
  view.mergeOptions.removeWorktree = true;
  const data = view.current.data;
  data.merge = { method: "SQUASH", canMerge: true, canAuto: false, queue: false, queued: false };
  data.comments = [];
  const action = mergeAction(data);
  assert.equal(action.kind, "merge");
  f.state.gh = async argv => ok(argv[0] === "api" ? JSON.stringify(mergeSettings(data, pr)) : argv[1] === "view" ? JSON.stringify(pr) : "merged\n");
  view.mergeConfirmation = action.key;
  view.merge(data, action, f.cx);
  await f.flush();
  const merged = f.outputs.calls.find(([cmd, argv]) => cmd === "gh" && argv[1] === "merge");
  assert.deepEqual(merged[1], ["pr", "merge", "14", "--repo", "github.com/owner/repo", "--match-head-commit", "a".repeat(40), "--squash", "--delete-branch"]);
  assert.deepEqual(calls.filter(argv => argv[0] === "move"), [["move", "ENG-1", "Shipped"]]);
  assert.deepEqual(f.outputs.overlays.at(-1), { mod: "agents-servers", kind: "dialog", width: 440, height: 260, props: { removeWorktree: { space: "machine.box/wt" } } });
  assert.match(view.actionNote, /ENG-1 moved to Shipped/);
});

test("a capped prompt can be previewed and sent back unchanged", async () => {
  const f = fixture();
  f.agent.status = "idle";
  const { data } = pullRequest(f);
  data.pr.author = { login: "owner" };
  const comments = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, source: "review-thread", reviewState: "COMMENTED", author: "rev", body: "y".repeat(6000) }));
  data.comments = comments;
  f.view.previewPrompt(data, { comments }, f.cx);
  const overlay = f.outputs.overlays.at(-1);
  f.state.props = { ...overlay.props, overlay: "overlay-1" };
  const dialog = new PullRequest();
  dialog.init(null, f.cx);
  const text = dialog.promptEditor.value();
  assert.ok(text.length > 30000 && text.endsWith("Additional details are in the pull request."));
  dialog.sendPreview(f.cx);
  f.view.collectOutbox(f.cx);
  await f.flush();
  assert.doesNotMatch(f.view.actionNote ?? "", /nothing was sent/);
  assert.equal(f.outputs.commands.at(-1).at(-1), text);
});

test("a sign-in problem on GitLab names glab, not gh", async () => {
  const f = fixture();
  const item = { loc: f.view.current.loc, data: null, failed: new Set(), logs: new Map() };
  f.view.finish(item, { kind: "auth", hostKind: "gitlab", noun: "merge request", host: "GitLab" });
  assert.deepEqual([item.data.kind, item.data.hostKind], ["auth", "gitlab"]);
  const rendered = [];
  const widget = new Proxy({}, { get: (target, key) => key === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : key === "child" ? (value) => { if (typeof value === "string") rendered.push(value); return widget; } : key === "children" ? () => widget : () => widget });
  const host = globalThis[Symbol.for(symbol)];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex"]) host[name] = () => widget;
  const theme = new Proxy({}, { get: () => "#333" });
  draw(f.view, theme, item);
  assert.ok(rendered.some(line => line.includes("Run glab auth login")), rendered.join("|"));
  assert.ok(!rendered.some(line => line.includes("gh auth login")));
});

test("an automation whose worktree is gone is paused once, with one failed run and one notice", async () => {
  const f = fixture();
  const cron = { id: "w", name: "Wt", kind: "command", command: "x", folder: "/checkout", on: null, where: "worktree:gone", trigger: { cron: "* * * * *" }, overlap: "skip", notify: true };
  f.files.set(`${DIR}/automations.json`, JSON.stringify([cron]));
  f.state.git = async () => ok("worktree /checkout\nbranch refs/heads/main\n");
  const host = globalThis[Symbol.for(symbol)];
  host.hc = async () => ok("{}");
  host.notify = (n) => f.outputs.notices.push(n);
  const view = opened(f, { view: "scheduler" });
  await f.flush();
  for (let i = 0; i < 3; i++) { view.lastTick = Date.now() - 61000; view.schedulerTick(f.cx); await f.flush(); }
  const runs = JSON.parse(f.files.get(`${DIR}/automation-runs.json`)).w;
  assert.deepEqual(runs.map(r => [r.status, r.note]), [["failed", "Worktree gone: pick another"]]);
  assert.equal(f.outputs.notices.length, 1);
  const saved = JSON.parse(f.files.get(`${DIR}/automations.json`))[0];
  assert.deepEqual([saved.paused, saved.note], [true, "Worktree gone: pick another"]);
  // resuming clears the note
  const panel = opened(f, { view: "automations" });
  await f.flush();
  panel.pauseAuto(panel.autoList[0], f.cx);
  await f.flush();
  const resumed = JSON.parse(f.files.get(`${DIR}/automations.json`))[0];
  assert.deepEqual([resumed.paused, resumed.note], [undefined, undefined]);
});

test("write-back for review and for merge both run, each once", async () => {
  const f = fixture();
  const calls = withTracker(f, { statusMap: { t: { writeBack: true, onPr: "In Review", onMerge: "Shipped" } } });
  const board = opened(f, { view: "board" });
  await f.flush();
  board.config = await board.integrations.load();
  const ticket = { key: "ENG-1", title: "One", status: "Doing" };
  const view = (column, state) => ({ repoKey: "K", folder: "/checkout", columns: { review: [], done: [], [column]: [{ conn: "t", ticket, branch: "b", pr: { number: 1, state } }] } });
  await board.writeBack(view("review", "OPEN"), {}, { on: null });
  await board.writeBack(view("review", "OPEN"), { K: { b: { conn: "t", key: "ENG-1", column: "review" } } }, { on: null });
  await board.writeBack(view("done", "MERGED"), { K: { b: { conn: "t", key: "ENG-1", column: "review" } } }, { on: null });
  await board.writeBack(view("done", "MERGED"), { K: { b: { conn: "t", key: "ENG-1", column: "done" } } }, { on: null });
  assert.deepEqual(calls.filter(argv => argv[0] === "move"), [["move", "ENG-1", "In Review"], ["move", "ENG-1", "Shipped"]]);
});

test("the ticket panel follows the repo of the focused pane and refuses another repo's worktree", async () => {
  const f = fixture();
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => cmd === "git" && argv.includes("--git-common-dir") ? Promise.resolve(ok(`${opts.cwd}/.git\n`)) : exec(cmd, argv, opts);
  f.state.active = "ticket";
  f.shell.cwd = "/a";
  const view = opened(f, { view: "ticket" });
  await f.flush();
  const keyA = JSON.stringify(["machine.box", "/a/.git"]), keyB = JSON.stringify(["machine.box", "/b/.git"]);
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.ticketRepoKey, keyA);
  f.shell.cwd = "/b";
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.ticketRepoKey, keyB);
  // a worktree whose branch has the ticket's name, but which belongs to another repository, is not shown
  f.state.extraSpaces = [{ id: "machine.box/wt", machine: "machine.box", folder: "/wt", branch: "ENG-1-x" }];
  f.sharedValues.set("tickets.selected", { [keyB]: { conn: "t", key: "ENG-1", branch: "ENG-1-x" } });
  f.sharedValues.set("tickets.data", { [keyB]: { entries: [{ conn: "t", key: "ENG-1", title: "One", branch: "ENG-1-x", pr: { number: 1 } }] } });
  view.read = async () => ({ kind: "pr", folder: "/wt", on: "machine.box", branch: "ENG-1-x", commonDir: "/elsewhere/.git", pr: { number: 1, state: "OPEN" }, checks: [], repo: "o/r" });
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.current, null);
  assert.match(view.ticketNote, /another repository/);
});

test("a git failure while finding the repo does not leave the ticket panel stuck", async () => {
  const f = fixture();
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => opts.cwd === "/gone" ? Promise.reject(new Error("cwd is gone")) : exec(cmd, argv, opts);
  f.state.active = "ticket";
  f.shell.cwd = "/gone";
  const view = opened(f, { view: "ticket" });
  await f.flush();
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.ticketResolving, false);
  assert.equal(view.ticketRepoKey, null);
  f.shell.cwd = "/checkout";
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.ticketRepoKey, JSON.stringify(["machine.box", "/checkout"]));
});

test("a branch name shared by two repositories shows the worktree of the right one", async () => {
  const f = fixture();
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => cmd === "git" && argv.includes("--git-common-dir") ? Promise.resolve(ok("/a/.git\n")) : exec(cmd, argv, opts);
  f.state.active = "ticket";
  const view = opened(f, { view: "ticket" });
  await f.flush();
  view.syncTicket(f.cx);
  await f.flush();
  const key = JSON.stringify(["machine.box", "/a/.git"]);
  assert.equal(view.ticketRepoKey, key);
  f.state.extraSpaces = [{ id: "machine.box/other", machine: "machine.box", folder: "/other", branch: "ENG-1-x" }, { id: "machine.box/mine", machine: "machine.box", folder: "/mine", branch: "ENG-1-x" }];
  f.sharedValues.set("tickets.selected", { [key]: { conn: "t", key: "ENG-1", branch: "ENG-1-x" } });
  f.sharedValues.set("tickets.data", { [key]: { entries: [{ conn: "t", key: "ENG-1", title: "One", branch: "ENG-1-x", pr: { number: 1 } }] } });
  const reads = [];
  view.read = async (loc) => { reads.push(loc.cwd); return { kind: "empty", folder: loc.cwd, on: "machine.box", branch: "ENG-1-x", commonDir: loc.cwd === "/mine" ? "/a/.git" : "/b/.git" }; };
  view.syncTicket(f.cx);
  await f.flush();
  assert.deepEqual(reads, ["/other", "/mine"]);
  assert.equal(view.current.loc.cwd, "/mine");
  assert.equal(view.ticketSpace, "machine.box/mine");
  assert.equal(view.ticketNote, null);
});

test("auto-merge and the merge queue do not move the ticket or offer worktree removal; a real merge does", async () => {
  const f = fixture();
  const calls = withTracker(f);
  f.state.extraSpaces = [];
  const view = opened(f, { view: "ticket" });
  await f.flush();
  view.ticketItem = { selected: { conn: "t", key: "ENG-1", branch: "ENG-1-x" } };
  view.ticketRepoKey = "K";
  view.current = { loc: { cwd: "/wt", on: null, space: "s9" }, data: {} };
  const data = { folder: "/wt", on: null, pr: { number: 14 } };
  const extras = { moveDone: true, removeWorktree: true };
  for (const kind of ["auto", "queue"]) assert.equal(await view.afterMerge(data, extras, { kind }), "Will move to Done when it merges");
  assert.equal(await view.afterMerge(data, { moveDone: false, removeWorktree: true }, { kind: "auto" }), null);
  assert.deepEqual(calls.filter(argv => argv[0] === "move"), []);
  assert.equal(f.outputs.overlays.length, 0);
  assert.match(await view.afterMerge(data, extras, { kind: "merge" }), /ENG-1 moved to Shipped/);
  assert.deepEqual(calls.filter(argv => argv[0] === "move"), [["move", "ENG-1", "Shipped"]]);
  assert.equal(f.outputs.overlays.length, 1);
});

test("Start creates the worktree and space first and keeps them when the tracker fails", async () => {
  const f = fixture();
  withTracker(f);
  const git = [];
  f.state.git = async argv => { git.push(argv); return argv[0] === "rev-parse" && argv[3]?.startsWith("refs/heads/") ? { code: 1, stdout: "", stderr: "" } : ok("abc\n"); };
  const exec = globalThis[Symbol.for(symbol)].exec;
  globalThis[Symbol.for(symbol)].exec = (cmd, argv, opts) => cmd === "/opt/t" && argv[0] === "move" ? Promise.resolve({ code: 1, stdout: "", stderr: "no state Doing" }) : cmd === "/opt/t" ? Promise.resolve(ok("")) : exec(cmd, argv, opts);
  const view = opened(f, { view: "start", start: { ticket: { key: "ENG-1", title: "Login redirect", body: "Details", status: "Todo" }, conn: "t",
    repo: { folder: "/checkout", on: "machine.box", key: "K", name: "repo", commonDir: "/checkout/.git" } } });
  await f.flush();
  assert.equal(view.startState.ready, true);
  assert.equal(view.startBranch.value(), "eng-1-login-redirect");
  assert.equal(view.startState.agentKey, "claude");
  assert.match(view.startEditor.value(), /^Start work on ticket ENG-1: "Login redirect"/);
  view.startEditor.set_value("Edited start prompt");
  view.beginStart(f.cx);
  await f.flush();
  assert.deepEqual(view.startState.steps.map(s => [s.id, s.ok]), [["worktree", true], ["space", true], ["move", false], ["link", true]]);
  assert.ok(git.some(argv => argv[0] === "worktree" && argv.join(" ") === "worktree add --no-track -b eng-1-login-redirect /home/u/.herdr/worktrees/repo/eng-1-login-redirect abc"));
  const [, space] = f.outputs.actions.find(([name]) => name === "space.new");
  assert.deepEqual(space, { name: "ENG-1 Login redirect", folder: "/home/u/.herdr/worktrees/repo/eng-1-login-redirect", machine: "machine.box", argv: ["claude"], task: "Edited start prompt" });
  assert.equal(JSON.parse(f.files.get(`${DIR}/ticket-links.json`)).K["eng-1-login-redirect"].key, "ENG-1");
  assert.ok(f.sharedValues.get("tickets.refresh") > 0);
  assert.equal(view.startState.finished, true);
});

test("the board keeps saved branch links and skips PR queries when write-back is disabled", async () => {
  const f = fixture();
  const key = JSON.stringify(["machine.box", "/checkout/.git"]);
  withTracker(f, { repos: { [key]: { tickets: ["t"], scope: {}, host: null } } });
  f.files.set(`${DIR}/ticket-links.json`, JSON.stringify({ [key]: { spike: { conn: "t", key: "ENG-2" } } }));
  f.state.git = async argv => argv[0] === "rev-parse" ? ok("/checkout\n/checkout/.git\n") : argv[0] === "remote" ? ok("origin\tgit@github.com:o/r.git (fetch)\n") : ok("refs/heads/main\nrefs/heads/spike\n");
  let prCalls = 0;
  f.state.gh = async () => { prCalls++; return ok("[]"); };
  const board = opened(f, { view: "board" });
  await f.flush();
  board.loadBoardNow(f.cx, true);
  await f.flush();
  assert.deepEqual(board.board.columns.todo.map(e => [e.ticket.key, e.branch]), [["ENG-1", null], ["ENG-2", "spike"]]);
  assert.equal(prCalls, 0);
});

test("opening a ticket loads its description and comments and looks up its branch once", async () => {
  const f = fixture();
  const key = JSON.stringify(["machine.box", "/checkout/.git"]);
  const teamId = "00000000-0000-0000-0000-000000000001";
  const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const branch = "eng-1-feature";
  const url = "https://github.com/o/r/pull/9";
  const connection = { id: "t", kind: "linear", teamId, credentialPath: "/app/linear.json" };
  f.files.set(`${DIR}/integrations.json`, JSON.stringify({ connections: [connection] }));
  f.sharedValues.set("tickets.selected", { [key]: { conn: "t", key: "ENG-1", branch } });
  f.sharedValues.set("tickets.data", { [key]: { entries: [{ conn: "t", key: "ENG-1", title: "One", branch }] } });
  f.state.active = "ticket";
  f.state.git = async argv => argv[0] === "remote" ? ok("origin\tgit@github.com:o/r.git (fetch)\n") : ok("/checkout/.git\n");
  f.state.gh = async argv => {
    assert.deepEqual(argv.slice(0, 2), ["pr", "view"]);
    assert.deepEqual(argv.slice(-2), ["--", branch]);
    return json({ number: 9, url, headRefName: branch, state: "OPEN" });
  };
  const native = globalThis[Symbol.for(symbol)], exec = native.exec;
  const requests = [];
  native.exec = (command, argv, options) => {
    if (command !== "python3") return exec(command, argv, options);
    const request = JSON.parse(argv[2]);
    const { after } = request.body.variables;
    requests.push(after);
    assert.match(request.body.query, /^query TicketDetails/);
    return Promise.resolve(json({ ok: true, status: 200, data: { data: { issue: { identifier: "ENG-1", title: "One", team: { id: teamId },
      state: { name: "In progress" }, description: "### Implement this", comments: {
        nodes: [{ id: id(after ? 3 : 2), body: after ? "Second page" : "A comment", user: { name: "Dev" } }],
        pageInfo: { hasNextPage: !after, endCursor: after ? null : "next" },
      } } } } }));
  };
  const view = opened(f, { view: "ticket" });
  view.syncTicket(f.cx);
  await f.flush();
  view.syncTicket(f.cx);
  await f.flush();
  assert.equal(view.ticketDetails.ticket.body, "### Implement this");
  assert.deepEqual(view.ticketDetails.comments.map(comment => comment.body), ["A comment"]);
  assert.equal(view.ticketPrLookup.pr.url, url);
  view.loadTicketDetails(f.cx, true);
  view.syncTicket(f.cx);
  await f.flush();
  assert.deepEqual(view.ticketDetails.comments.map(comment => comment.body), ["A comment", "Second page"]);
  assert.deepEqual(requests, [null, "next"]);
  assert.equal(f.outputs.calls.filter(([command]) => command === "gh").length, 1);

  const rendered = [], ids = [], bodies = [], scrollbars = [];
  const widget = new Proxy({}, { get: (_target, name) => name === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : name === "child" ? (child) => { if (typeof child === "string") rendered.push(child); return widget; }
    : name === "id" ? (id) => { ids.push(id); return widget; } : () => widget });
  for (const name of ["div", "h_flex", "v_flex"]) native[name] = () => widget;
  native.markdown = (_id, body) => { bodies.push(body); return widget; };
  native.scrollbar = (axis, id) => { scrollbars.push([axis, id]); return widget; };
  const theme = new Proxy({}, { get: () => "#333" });
  const { drawBoard } = await import("./board.js");
  const { drawTicket } = await import("./ticket.js");
  const linked = { conn: "t", column: "progress", ticket: { key: "ENG-1", title: "One", body: "A description" }, branch, pr: { number: 9, url } };
  const unlinked = { conn: "t", column: "progress", ticket: { key: "ENG-2", title: "Two" } };
  drawBoard({ board: { kind: "ok", trackers: [{}], canCreate: true, columns: { todo: [], progress: [linked, unlinked], review: [], done: [] } } }, theme);
  assert.ok(rendered.includes("A description") && rendered.includes(branch));
  assert.ok(ids.includes("pr-t-ENG-1") && ids.includes("start-t-ENG-2"));
  assert.equal(ids.includes("start-t-ENG-1"), false);
  assert.deepEqual(scrollbars, [["vertical", "board-scroll-todo"], ["vertical", "board-scroll-progress"],
    ["vertical", "board-scroll-review"], ["vertical", "board-scroll-done"], ["horizontal", "board-columns"]]);
  drawTicket(view, theme);
  assert.deepEqual(bodies, ["### Implement this", "A comment", "Second page"]);
  assert.deepEqual(scrollbars.at(-1), ["vertical", "ticket-scroll-t-ENG-1"]);
  drawTicket({ ticketItem: { selected: { conn: "t", key: "ENG-2" } } }, theme);
  assert.deepEqual(scrollbars.at(-1), ["vertical", "ticket-scroll-t-ENG-2"]);
});

test("the scheduler runs due schedules and queued runs once, skips overlaps and offers missed runs", async () => {
  const f = fixture();
  const cron = { id: "n", name: "Nightly", kind: "command", command: "npm test", folder: "/checkout", on: null, where: "space", trigger: { cron: "* * * * *" }, overlap: "skip", notify: true };
  f.files.set(`${DIR}/automations.json`, JSON.stringify([cron, { ...cron, id: "m", name: "Manual", trigger: "manual" }, { ...cron, id: "old", name: "Old", trigger: { cron: "0 3 * * *" } }]));
  f.files.set(`${DIR}/automation-runs.json`, JSON.stringify({ _tick: Date.now() - 3 * 86400000 }));
  const waits = [];
  f.state.send = async () => ok("{}");
  const hc = globalThis[Symbol.for(symbol)];
  hc.hc = async (argv) => {
    f.outputs.commands.push(argv);
    if (argv[0] === "run") return ok(JSON.stringify({ address: "t77" }));
    if (argv[0] === "wait") { waits.push(argv); return ok(JSON.stringify(waits.length < 2 ? { ended: false } : { ended: true, exit_code: 0 })); }
    return ok("log line\n");
  };
  hc.notify = (n) => f.outputs.notices.push(n);
  f.state.terminalList = [{ address: "t77" }];
  const view = opened(f, { view: "scheduler" });
  await f.flush();
  assert.deepEqual(view.missed.sort(), ["n", "old"]);
  assert.deepEqual(view.status.missed.sort(), ["n", "old"]);
  view.lastTick = Date.now() - 61000;
  view.schedulerTick(f.cx);
  await f.flush();
  const runs = JSON.parse(f.files.get(`${DIR}/automation-runs.json`));
  assert.equal(f.outputs.commands.filter(a => a[0] === "run").length, 1);
  assert.deepEqual(runs.n.map(r => [r.n, r.status, r.trigger]), [[1, "ok", "schedule"]]);
  assert.equal(waits.length, 2);
  assert.ok(runs.n[0].log.startsWith(`${DIR}/automation-logs/n-`));
  assert.deepEqual(f.outputs.actions.find(([name]) => name === "terminal.keep"), ["terminal.keep", { terminal: "t77", place: "tab" }]);
  assert.match(f.outputs.notices.at(-1).title, /Nightly: ok/);
  // a queued run from the panel runs once; the same entry is not run twice
  f.sharedValues.set("automations.queue", [{ key: "k1", id: "m", trigger: "manual" }]);
  view.lastTick = Date.now();
  waits.length = 0;
  view.schedulerTick(f.cx); await f.flush();
  view.schedulerTick(f.cx); await f.flush();
  assert.equal(JSON.parse(f.files.get(`${DIR}/automation-runs.json`)).m.length, 1);
  // a missed run is only run when chosen, and skipping drops it
  f.sharedValues.set("automations.queue", [{ key: "k1", id: "m", trigger: "manual" }, { key: "k2", id: "old", trigger: "skip" }, { key: "k3", id: "n", trigger: "skip" }]);
  view.schedulerTick(f.cx); await f.flush();
  assert.deepEqual(view.missed, []);
  // overlap: a second start while one runs is recorded as skipped
  view.running.set("n", { n: 9, since: Date.now() });
  view.startRun("n", "manual", f.cx);
  await f.flush();
  assert.equal(JSON.parse(f.files.get(`${DIR}/automation-runs.json`)).n.at(-1).status, "skipped");
  assert.ok(f.sharedValues.get("automations.status").scheduled >= 2);
});

test("the Automations panel saves, queues and the new views draw without a bad child", async () => {
  const f = fixture();
  const panel = opened(f, { view: "automations" });
  await f.flush();
  panel.editAuto({ id: "x1", name: "Review", kind: "prompt", agent: "claude", prompt: "", command: "", repo: "", folder: "/checkout", on: null, where: "space", trigger: "manual", overlap: "skip", closeOnSuccess: false, notify: true }, f.cx);
  panel.saveAuto(f.cx);
  assert.match(panel.autoNote, /Write the prompt/);
  panel.autoPrompt.set_value("Review the diff");
  panel.autoField("cron", "", (draft, value) => { draft.trigger = value ? { cron: value } : "manual"; }).type("not a cron", f.cx);
  panel.saveAuto(f.cx);
  assert.match(panel.autoNote, /not valid/);
  panel.autoField("cron", "", () => {}).type("0 9 * * 1-5", f.cx);
  panel.saveAuto(f.cx);
  await f.flush();
  assert.deepEqual(JSON.parse(f.files.get(`${DIR}/automations.json`)).map(a => [a.id, a.trigger, a.prompt]), [["x1", { cron: "0 9 * * 1-5" }, "Review the diff"]]);
  panel.queueRun("x1", "manual", f.cx);
  assert.deepEqual(f.sharedValues.get("automations.queue").map(e => [e.id, e.trigger]), [["x1", "manual"]]);
  const widget = new Proxy({}, { get: (target, key) => key === "when" ? (on, render) => { if (on) render(widget); return widget; }
    : key === "children" ? (values) => { values.forEach(value => assert.ok(value === widget || typeof value === "string")); return widget; }
    : key === "child" ? (value) => { assert.ok(value === widget || typeof value === "string", "Expected a valid Herdr child"); return widget; } : () => widget });
  const host = globalThis[Symbol.for(symbol)];
  for (const name of ["div", "svg", "image", "h_flex", "v_flex", "Input", "Editor"]) host[name] = () => widget;
  const theme = new Proxy({}, { get: () => "#333333" });
  const { drawAutomations } = await import("./automations-ui.js");
  const { drawScheduler } = await import("./scheduler.js");
  const { drawStart } = await import("./start.js");
  const { drawTicket } = await import("./ticket.js");
  f.sharedValues.set("automations.status", { at: Date.now(), scheduled: 1, running: [{ id: "x1", n: 1 }], missed: ["x1"], next: { x1: Date.now() + 1000 } });
  panel.autoRuns = { x1: [{ n: 1, status: "failed", trigger: "manual", at: Date.now(), ms: 1500, note: "Exited with 3", log: "/x" }] };
  for (const mode of ["list", "detail", "edit", "stale"]) {
    panel.autoDraft = null; panel.autoSel = null;
    if (mode === "detail") panel.autoSel = "x1";
    if (mode === "edit") panel.editAuto(panel.autoList[0], f.cx);
    if (mode === "stale") f.sharedValues.set("automations.status", { at: 1, scheduled: 0, running: [], missed: [], next: {} });
    assert.equal(drawAutomations(panel, theme), widget);
  }
  const scheduler = opened(f, { view: "scheduler" });
  for (const status of [{ scheduled: 2, running: [], missed: [] }, { scheduled: 2, running: [{ id: "a" }], missed: [] }, { scheduled: 2, running: [], missed: ["a"] }]) {
    scheduler.status = status;
    assert.equal(drawScheduler(scheduler, theme), widget);
  }
  scheduler.showAutomations();
  assert.deepEqual(f.outputs.actions.at(-2), ["layout.select", { stack: "panel-body", child: "automations" }]);
  const start = opened(f, { view: "start", start: { ticket: { key: "E-1", title: "T" }, conn: "t", repo: { folder: "/checkout", on: null, key: "K", name: "r", commonDir: "/c/.git" } } });
  await f.flush();
  start.startState.steps = [{ id: "worktree", label: "worktree created", ok: true }, { id: "move", label: "moved", ok: false, error: "no" }];
  assert.equal(drawStart(start, theme), widget);
  const ticket = opened(f, { view: "ticket" });
  ticket.ticketItem = { selected: { key: "E-1" }, entry: { key: "E-1", title: "T", status: "Doing", url: "https://t.example/E-1", branch: "b", pr: { number: 1 } } };
  ticket.current = { loc: { cwd: "/w", on: null, space: "s" }, data: { kind: "pr", folder: "/w", branch: "b", pr: { number: 1, state: "OPEN", url: "https://github.com/o/r/pull/1", title: "x" }, checks: [{ name: "u", status: "failed" }], comments: [] } };
  assert.equal(drawTicket(ticket, theme), widget);
  ticket.ticketItem = null;
  assert.equal(drawTicket(ticket, theme), widget);
});
