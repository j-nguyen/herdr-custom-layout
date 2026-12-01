import assert from "node:assert/strict";
import { test } from "node:test";
import { checksOf, summary } from "./data.mjs";
import { createGithub, createReviewReader, hostFor, matchHost, parseRemotes } from "./hosts.mjs";
import { createGitlab, discussionComments, jobChecks, mergeRequestOf, mergeSettings, remoteHostOf } from "./host-gitlab.mjs";
import { mergeAction } from "./actions.mjs";

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const bad = (stderr, code = 1) => ({ code, stdout: "", stderr });
const json = (value) => ok(JSON.stringify(value));

test("parses remote hosts from https, ssh and scp-style URLs", () => {
  assert.equal(remoteHostOf("https://user@GitLab.Example.com:8443/g/p.git"), "gitlab.example.com");
  assert.equal(remoteHostOf("ssh://git@gitlab.com:2222/g/p.git"), "gitlab.com");
  assert.equal(remoteHostOf("git@github.com:o/r.git"), "github.com");
  assert.equal(remoteHostOf("/local/path"), null);
  assert.deepEqual(parseRemotes("origin\tgit@github.com:o/r.git (fetch)\norigin\tgit@github.com:o/r.git (push)\nmirror\thttps://gitlab.com/g/p (fetch)\n"),
    [{ name: "origin", host: "github.com", repository: "github.com/o/r" }, { name: "mirror", host: "gitlab.com", repository: "gitlab.com/g/p" }]);
});

test("hostFor picks the repo setting, then a matching connection, then github.com, then gitlab.com, then nothing", () => {
  const remote = (host) => [{ name: "origin", host }];
  const corp = { id: "corp", kind: "gitlab", host: "git.corp.example" };
  const ghe = { id: "ghe", kind: "github", host: "ghe.example" };
  assert.equal(hostFor(remote("github.com"), null, []).kind, "github");
  assert.equal(hostFor(remote("gitlab.com"), null, []).kind, "gitlab");
  assert.equal(hostFor(remote("git.corp.example"), null, []), null);
  assert.equal(hostFor(remote("git.corp.example"), null, [corp, ghe]).kind, "gitlab");
  assert.equal(matchHost(remote("git.corp.example"), null, [corp]).hostname, "git.corp.example");
  assert.equal(hostFor(remote("github.com"), { host: "corp" }, [corp]).kind, "gitlab");
  assert.equal(hostFor(remote("github.com"), { host: "missing" }, [corp]).kind, "github");
  assert.equal(hostFor(remote("github.com"), { host: "none" }, [corp]), null);
  assert.equal(hostFor(remote("gitlab.com"), null, [{ id: "x", kind: "jira", host: "gitlab.com" }]).kind, "gitlab");
  assert.equal(hostFor([], null, []), null);
  const host = hostFor(remote("gitlab.com"), null, []);
  assert.deepEqual([host.noun, host.ref], ["merge request", "!"]);
  assert.deepEqual([hostFor(remote("github.com"), null, []).noun, hostFor(remote("github.com"), null, []).ref], ["pull request", "#"]);
});

const MR = {
  iid: 7, title: "Add the thing", web_url: "https://gitlab.com/g/p/-/merge_requests/7", state: "opened", draft: false,
  source_branch: "feature", target_branch: "main", sha: "a".repeat(40), detailed_merge_status: "mergeable", has_conflicts: false,
  author: { username: "owner" }, changes_count: "3", updated_at: "2026-11-30T10:00:00Z", merge_when_pipeline_succeeds: false,
  approved_by: [{ user: { username: "reviewer" } }], reviewers: [{ username: "second" }], head_pipeline: { id: 99, status: "failed" },
};
const JOBS = [
  { id: 1, name: "unit", stage: "test", status: "failed", web_url: "https://gitlab.com/g/p/-/jobs/1", started_at: "2026-11-30T10:00:00Z", finished_at: "2026-11-30T10:01:00Z" },
  { id: 2, name: "lint", stage: "test", status: "success" }, { id: 3, name: "deploy", stage: "ship", status: "manual" },
  { id: 4, name: "flaky", stage: "test", status: "failed", allow_failure: true }, { id: 5, name: "build", stage: "build", status: "running" },
];
const DISCUSSIONS = [
  { id: "d1", notes: [{ id: 11, type: "DiffNote", resolvable: true, resolved: false, body: "Fix the guard", author: { username: "reviewer" },
    position: { new_path: "src/a.js", new_line: 6 }, created_at: "2026-11-30T09:00:00Z" }, { id: 12, body: "ok", author: { username: "owner" }, created_at: "2026-11-30T09:30:00Z" }] },
  { id: "d2", individual_note: true, notes: [{ id: 13, body: "General", author: { username: "reviewer" }, created_at: "2026-11-30T09:40:00Z" }] },
  { id: "d3", notes: [{ id: 14, system: true, body: "added 1 commit", author: { username: "owner" } }] },
];

function gitlab({ remote = "git@gitlab.com:g/p.git", branch = "feature", view = json(MR), project = { path_with_namespace: "g/p", default_branch: "main" } } = {}) {
  const calls = [];
  const exec = async (cmd, argv, options) => {
    calls.push([cmd, argv, { ...options }]);
    if (cmd === "git") {
      if (argv.includes("--show-toplevel")) return ok("/work\n");
      if (argv.includes("--git-common-dir")) return ok("/work/.git\n");
      if (argv[0] === "remote") return ok(`origin\t${remote} (fetch)\n`);
      if (argv[0] === "symbolic-ref") return ok(`${branch}\n`);
      if (argv[0] === "rev-list" && argv.includes("^refs/remotes/origin/main")) return ok("2\n");
      if (argv.includes("status")) return ok(" M a.js\0");
      if (argv[0] === "ls-files") return ok(".gitlab/merge_request_templates/Default.md\0");
      return bad("missing ref");
    }
    if (argv[0] === "api") {
      const path = argv.at(-1);
      if (path === "projects/:id") return json(project);
      if (path.startsWith("projects/:id/pipelines/99/jobs")) return json(JOBS);
      if (path.includes("/discussions")) return json(DISCUSSIONS);
      if (path === "user") return json({ username: "me" });
      if (path.includes("scope=created_by_me")) return json([{ iid: 3, title: "Mine", web_url: "https://gitlab.com/g/p/-/merge_requests/3", source_branch: "x", state: "opened" }]);
      if (path.includes("/trace")) return ok("line\n");
      if (path.endsWith("/retry")) return json({});
      return bad("404 not found");
    }
    if (argv[0] === "mr") return view;
    if (argv[0] === "auth") return ok();
    return bad("unexpected");
  };
  return { gitlab: createGitlab(exec), exec, calls };
}

test("a merge request becomes the pull request shape with noun and ref", async () => {
  const { gitlab: host, calls } = gitlab();
  const data = await host.read({ cwd: "/work/src", on: null });
  assert.deepEqual([data.kind, data.noun, data.ref, data.hostKind, data.branch, data.repo, data.commonDir], ["pr", "merge request", "!", "gitlab", "feature", "g/p", "/work/.git"]);
  assert.deepEqual([data.pr.number, data.pr.state, data.pr.baseRefName, data.pr.headRefOid, data.pr.reviewDecision, data.pr.mergeStateStatus, data.pr.mergeable],
    [7, "OPEN", "main", "a".repeat(40), "APPROVED", "CLEAN", "MERGEABLE"]);
  assert.deepEqual([data.pr.author.login, data.pr.changedFiles, data.pr.reviewRequests[0].login], ["owner", 3, "second"]);
  assert.deepEqual(data.checks.map(c => [c.name, c.status]), [["unit", "failed"], ["lint", "passed"], ["deploy", "other"], ["flaky", "other"], ["build", "running"]]);
  assert.deepEqual(summary(data.pr, data.checks), { number: 7, state: "OPEN", reviewDecision: "APPROVED", failed: 1, running: 1, passed: 1, total: 5 });
  assert.deepEqual(Object.keys(data.checks[0]).sort(), Object.keys(checksOf([{ name: "x", status: "COMPLETED", conclusion: "FAILURE" }])[0]).sort());
  const comments = await data.loadComments();
  assert.deepEqual(comments.comments.map(c => [c.id, c.source, c.author, c.path, c.line, c.count, c.replyAuthor]),
    [["d1", "review-thread", "reviewer", "src/a.js", 6, 2, "owner"], ["d2", "conversation", "reviewer", undefined, undefined, 1, "reviewer"]]);
  assert.equal(comments.login, "me");
  assert.deepEqual(comments.merge, { method: "MERGE", canMerge: false, canAuto: false, queue: false, queued: false });
  assert.ok(calls.every(([cmd]) => cmd !== "gh"));
});

test("covers closed, merged, draft, conflicting and changes-requested merge requests", () => {
  assert.equal(mergeRequestOf({ ...MR, state: "merged" }).state, "MERGED");
  assert.equal(mergeRequestOf({ ...MR, state: "closed" }).state, "CLOSED");
  assert.equal(mergeRequestOf({ ...MR, draft: true, detailed_merge_status: "draft_status" }).isDraft, true);
  const conflict = mergeRequestOf({ ...MR, has_conflicts: true, detailed_merge_status: "conflict" });
  assert.deepEqual([conflict.mergeable, conflict.mergeStateStatus], ["CONFLICTING", "DIRTY"]);
  assert.equal(mergeRequestOf({ ...MR, approved_by: [], detailed_merge_status: "not_approved" }).reviewDecision, "REVIEW_REQUIRED");
  assert.equal(mergeRequestOf({ ...MR, detailed_merge_status: "requested_changes" }).reviewDecision, "CHANGES_REQUESTED");
  assert.equal(mergeRequestOf({ ...MR, merge_when_pipeline_succeeds: true }).autoMergeRequest !== null, true);
  assert.deepEqual(jobChecks([{ id: 9, name: "x", status: "canceled" }]).map(c => c.status), ["failed"]);
  assert.deepEqual(discussionComments(DISCUSSIONS, "https://gitlab.com/g/p/-/merge_requests/7")[0].url, "https://gitlab.com/g/p/-/merge_requests/7#note_11");
});

test("reads the empty and default states and the failure kinds", async () => {
  const empty = await gitlab({ view: bad("no merge requests found for branch feature") }).gitlab.read({ cwd: "/work", on: null });
  assert.deepEqual([empty.kind, empty.mergeBase, empty.ahead, empty.pushed, empty.dirty, empty.templates, empty.noun],
    ["empty", "main", 2, false, 1, [".gitlab/merge_request_templates/Default.md"], "merge request"]);
  const rows = await gitlab({ branch: "main" }).gitlab.read({ cwd: "/work", on: null });
  assert.deepEqual([rows.kind, rows.rows.length, rows.rows[0].number], ["default", 1, 3]);
  assert.equal((await gitlab({ view: bad("HTTP 401 Unauthorized") }).gitlab.read({ cwd: "/work", on: null })).kind, "auth");
  assert.equal((await gitlab({ view: bad("429 rate limit") }).gitlab.read({ cwd: "/work", on: null })).kind, "rate");
  assert.equal((await gitlab({ remote: "git@github.com:o/r.git" }).gitlab.read({ cwd: "/work", on: null })).kind, "remote");
  const missing = gitlab();
  const noGlab = createGitlab(async (cmd, argv, o) => { if (cmd === "glab") throw new Error("spawn glab: not found"); return missing.exec(cmd, argv, o); });
  const out = await noGlab.read({ cwd: "/work", on: null });
  assert.deepEqual([out.kind, out.message], ["missing", "Install GitLab CLI (glab)"]);
});

test("self-hosted hosts pass --hostname and glab actions use argv only", async () => {
  const { gitlab: host, calls } = gitlab({ remote: "git@git.corp.example:g/p.git" });
  const data = await host.read({ cwd: "/work", on: null }, { hostname: "git.corp.example" });
  assert.equal(data.kind, "pr");
  const apiCalls = calls.filter(([cmd, argv]) => cmd === "glab" && argv[0] === "api");
  assert.ok(apiCalls.length > 0 && apiCalls.every(([, argv]) => argv[1] === "--hostname" && argv[2] === "git.corp.example"));
  assert.deepEqual(calls.find(([cmd, argv]) => cmd === "glab" && argv[0] === "mr")[1], ["mr", "view", "feature", "--output", "json"]);
  await host.merge(data, { kind: "merge", method: "SQUASH" });
  assert.deepEqual(calls.at(-1)[1], ["mr", "merge", "7", "--yes", "--sha", "a".repeat(40), "--squash", "--auto-merge=false"]);
  await host.rerun(data, [{ runId: "1" }, { runId: "1" }]);
  assert.deepEqual(calls.at(-1)[1], ["api", "--hostname", "git.corp.example", "-X", "POST", "projects/:id/jobs/1/retry"]);
  assert.deepEqual(await host.logs({ runId: "1" }, data), ["line"]);
});

const PROJECT = { path_with_namespace: "g/p", default_branch: "main", squash_option: "always", permissions: { project_access: { access_level: 40 } } };

test("GitLab merge is offered only when GitLab says the MR is mergeable, and is checked again before it runs", async () => {
  const { gitlab: host, calls } = gitlab({ project: PROJECT });
  const data = await host.read({ cwd: "/work", on: null });
  Object.assign(data, await data.loadComments());
  const action = mergeAction(data);
  assert.deepEqual([action.kind, action.method], ["merge", "SQUASH"]);
  const refused = (change, merge = {}) => mergeAction({ ...data, pr: { ...data.pr, ...change }, merge: { ...data.merge, ...merge } });
  for (const change of [{ isDraft: true }, { state: "MERGED" }, { mergeable: "CONFLICTING" }, { mergeStateStatus: "BLOCKED" }, { autoMergeRequest: {} },
    { url: "https://gitlab.com/g/p/-/merge_requests/8" }, { url: "javascript:alert(1)" }, { headRefOid: "short" }]) assert.equal(refused(change), null);
  assert.equal(refused({}, { canMerge: false }), null);
  const waiting = { detailedMergeStatus: "ci_still_running", pipelineRunning: true, mergeStateStatus: "BLOCKED", mergeable: "UNKNOWN" };
  assert.equal(refused(waiting), null);
  assert.equal(refused(waiting, { canAuto: true }).kind, "auto");
  assert.equal(refused({ ...waiting, mergeable: "CONFLICTING" }, { canAuto: true }), null);
  const guarded = (fresh) => { if (mergeAction(fresh)?.key !== action.key) throw new Error("changed"); };
  const stale = { ...data, pr: { ...data.pr, headRefOid: "c".repeat(40) } };
  const staleAction = mergeAction(stale);
  const before = calls.length;
  await assert.rejects(host.merge(stale, staleAction, fresh => { if (mergeAction(fresh)?.key !== staleAction.key) throw new Error("changed"); }), /changed/);
  assert.ok(!calls.slice(before).some(([, argv]) => argv[1] === "merge"), "nothing merged after a refused check");
  assert.ok(calls.slice(before).some(([, argv]) => argv[0] === "mr" && argv[1] === "view"), "the MR was read again");
  await host.merge(data, action, guarded);
  assert.deepEqual(calls.at(-1)[1], ["mr", "merge", "7", "--yes", "--sha", "a".repeat(40), "--squash", "--auto-merge=false"]);
  await host.merge(data, { ...action, deleteBranch: true }, guarded);
  assert.deepEqual(calls.at(-1)[1].slice(-2), ["--auto-merge=false", "--remove-source-branch"]);
  await host.merge(data, { kind: "auto", method: "MERGE" });
  assert.deepEqual(calls.at(-1)[1], ["mr", "merge", "7", "--yes", "--sha", "a".repeat(40), "--auto-merge"]);
  assert.equal(mergeSettings({ merge_method: "ff", permissions: { group_access: { access_level: 30 } } }, {}).method, "REBASE");
  assert.deepEqual(mergeSettings({ squash_option: "never" }, { head_pipeline: { status: "running" } }), { method: "MERGE", canMerge: false, canAuto: true, queue: false, queued: false });
});

test("GitLab squash follows the project setting and the MR's own choice", () => {
  const access = { permissions: { project_access: { access_level: 30 } } };
  assert.equal(mergeSettings({ ...access, squash_option: "always" }, { squash: false }).method, "SQUASH");
  assert.equal(mergeSettings({ ...access, squash_option: "default_on" }, { squash: false }).method, "MERGE", "the MR unticked the default");
  assert.equal(mergeSettings({ ...access, squash_option: "default_on" }, { squash: true }).method, "SQUASH");
  assert.equal(mergeSettings({ ...access, squash_option: "allow" }, { squash: true }).method, "SQUASH");
  assert.equal(mergeSettings({ ...access, squash_option: "allow" }, { squash: false }).method, "MERGE");
  assert.equal(mergeSettings({ ...access, squash_option: "never" }, { squash: true }).method, "MERGE");
});

test("a fast-forward GitLab project is merged without asking glab to rebase first", async () => {
  const { gitlab: host, calls } = gitlab({ project: { ...PROJECT, merge_method: "ff", squash_option: "never" } });
  const data = await host.read({ cwd: "/work", on: null });
  Object.assign(data, await data.loadComments());
  const action = mergeAction(data);
  assert.equal(action.method, "REBASE");
  await host.merge(data, action);
  assert.deepEqual(calls.at(-1)[1], ["mr", "merge", "7", "--yes", "--sha", "a".repeat(40), "--auto-merge=false"]);
});

test("GitLab create checks the branch, pushes it, then opens the form", async () => {
  const calls = [];
  const host = createGitlab(async (cmd, argv) => { calls.push([cmd, argv]); return argv[0] === "symbolic-ref" ? ok("other\n") : ok(); });
  const data = { folder: "/work", on: null, branch: "feature", remote: "origin", mergeBase: "main" };
  await assert.rejects(host.create(data), /branch has changed/);
  assert.deepEqual(calls.map(([cmd]) => cmd), ["git"]);
  calls.length = 0;
  const good = createGitlab(async (cmd, argv) => { calls.push([cmd, argv]); return argv[0] === "symbolic-ref" ? ok("feature\n") : ok(); });
  await good.create(data);
  assert.deepEqual(calls.map(([cmd, argv]) => [cmd, argv[0]]), [["git", "symbolic-ref"], ["git", "push"], ["glab", "mr"]]);
  assert.deepEqual(calls[1][1], ["push", "-u", "--", "origin", "feature"]);
});

test("the review reader keeps GitHub as before and falls to GitLab for a GitLab remote", async () => {
  const lab = gitlab();
  const calls = [];
  const exec = async (cmd, argv, o) => {
    calls.push(cmd);
    if (cmd === "git" && argv[0] === "remote") return ok("origin\tgit@gitlab.com:g/p.git (fetch)\n");
    return lab.exec(cmd, argv, o);
  };
  const read = createReviewReader(exec);
  const data = await read({ cwd: "/work", on: null });
  assert.deepEqual([data.kind, data.hostKind], ["pr", "gitlab"]);
  assert.ok(!calls.includes("gh"));
  assert.equal((await createReviewReader(exec, { settings: () => ({ repo: { host: "none" } }) })({ cwd: "/work", on: null })).kind, "disabled");
  const corp = [{ id: "corp", kind: "gitlab", host: "git.corp.example" }];
  const hosted = createReviewReader(async (cmd, argv, o) => {
    if (cmd === "git" && argv[0] === "remote") return ok("origin\tgit@git.corp.example:g/p.git (fetch)\n");
    return lab.exec(cmd, argv, o);
  }, { settings: () => ({ repo: {}, connections: corp }) });
  assert.equal((await hosted({ cwd: "/work", on: null })).hostKind, "gitlab");
  const plain = createReviewReader(async (cmd, argv, o) => cmd === "git" && argv[0] === "remote" ? ok("origin\tgit@git.corp.example:g/p.git (fetch)\n") : lab.exec(cmd, argv, o));
  assert.equal((await plain({ cwd: "/work", on: null })).kind, "remote");
});

test("the GitHub host wraps the existing gh calls", async () => {
  const calls = [];
  const host = createGithub(async (cmd, argv, o) => {
    calls.push([cmd, argv, o]);
    if (argv[0] === "run" && argv[1] === "view") return ok("job\tstep\t2026-11-30T00:00:00Z boom\n");
    return ok("[]");
  });
  assert.deepEqual([host.kind, host.noun, host.ref], ["github", "pull request", "#"]);
  assert.deepEqual(await host.logs({ runId: "5", jobId: "6" }, { repo: "o/r", folder: "/w", on: null }), ["boom"]);
  assert.deepEqual(calls[0][1], ["run", "view", "5", "--repo", "o/r", "--log-failed", "--job", "6"]);
  assert.equal(await host.rerun({ repo: "o/r", folder: "/w" }, [{ runId: "5" }, { runId: "5" }, {}]), 1);
  assert.deepEqual(calls[1][1], ["run", "rerun", "5", "--repo", "o/r", "--failed"]);
  assert.deepEqual(await host.list({ cwd: "/w", on: null }), []);
  assert.equal(calls[2][1].at(-1), "number,title,url,headRefName,state");
});
