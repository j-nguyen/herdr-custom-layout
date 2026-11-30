import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

const symbol = "pull-request.test.host";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const modules = {
      herdr: "agents checking closeOverlay exec focused hc knownAgents layout notify openOverlay panes props run setShared shared spaces terminals theme window",
      "gpui-kit": "View div image svg",
      "gpui-base": "Editor EditorState h_flex TextView v_flex",
    };
    if (!modules[specifier]) return next(specifier, context);
    const host = `globalThis[Symbol.for(${JSON.stringify(symbol)})]`;
    const source = modules[specifier].split(" ").map(name => {
      if (name === "View") return "export class View {}";
      if (name === "TextView") return `export const TextView = { markdown: (...args) => ${host}.markdown(...args) };`;
      if (name === "Editor" || name === "EditorState") return `export const ${name} = { new: (...args) => ${host}.${name}(...args) };`;
      return `export const ${name} = (...args) => ${host}.${name}(...args);`;
    }).join("\n");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { default: PullRequest, location } = await import("./main.js");
const { draw } = await import("./ui.js");
const { mergeAction } = await import("./actions.mjs");
const { checksOf } = await import("./data.mjs");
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
  const outputs = { calls: [], commands: [], actions: [], overlays: [], shared: [], notices: [], tasks: [], clipboard: [] };
  const saved = new Map();
  const state = { agent, shell, worker, space, outputs, active: "pull-request", visible: true, platform: "linux", terminalList: [],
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
    props: () => state.props, EditorState: options => ({ options, release() {} }),
    run: (...args) => outputs.actions.push(args), setShared: (...args) => outputs.shared.push(args),
    spaces: () => [space], terminals: () => state.terminalList, window: () => ({ visible: state.visible, platform: state.platform }),
  };
  const cx = { notify() {}, timer: { every() {} }, spawn(task) { outputs.tasks.push(task(cx)); }, write_to_clipboard(text) { outputs.clipboard.push(text); },
    async sleep() { assert.fail("Unexpected wait for a terminal in the mocked host"); } };
  const flush = async () => { while (outputs.tasks.length) await outputs.tasks.shift(); };
  const view = new PullRequest();
  view.init(null, cx);
  const data = { kind: "empty", folder: "/checkout", on: space.machine, branch: "pr-branch" };
  view.current = { loc: location(), data, failed: new Set(), logs: new Map() };
  return { ...state, state, cx, flush, view, data, saved, pick: { agent, program } };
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
  assert.equal(preview.promptEditor.options.readonly, true);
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
