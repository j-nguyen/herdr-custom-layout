import assert from "node:assert/strict";
import { test } from "node:test";
import { backoff, checksOf, commentSnapshot, commentsOf, createReader, prTemplates, failureLines, ghFailure, githubRemote, newComments, nextPoll, summary } from "./data.mjs";

const success = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const failure = (stderr, code = 1) => ({ code, stdout: "", stderr });
const json = (value) => success(JSON.stringify(value));
const loc = { cwd: "/work/linked/src", on: "box" };
const pr = { number: 14, url: "https://github.com/base/project/pull/14", statusCheckRollup: [
  { name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/base/project/actions/runs/123/jobs/456" },
  { name: "build", status: "IN_PROGRESS" }, { context: "lint", state: "SUCCESS" }, { context: "outside CI", state: "ERROR", targetUrl: "https://ci.example/test" },
] };

function fixture({ remote = "git@github.com:fork/project.git", branch = "feature", prResult = json(pr), auth = success(), threads = { nodes: [] },
  threadsResult = json({ data: { repository: { pullRequest: { reviewThreads: threads } } } }),
  conversation = json({ comments: [] }) } = {}) {
  const calls = [];
  const read = createReader(async (cmd, args, options) => {
    calls.push([cmd, args, { ...options }]);
    if (cmd === "git") {
      if (args.includes("--show-toplevel")) return success("/work/linked\n");
      if (args.includes("--git-common-dir")) return success("/work/main/.git\n");
      if (args[0] === "remote") return success(`origin\t${remote} (fetch)\n`);
      if (args[0] === "symbolic-ref") return success(`${branch}\n`);
      if (args[0] === "rev-list" && args.includes("^refs/remotes/origin/main")) return success("3\n");
      if (args.includes("status")) return success(" M work.js\0");
      if (args[0] === "ls-files") return success("docs/pull_request_template.md\0.github/PULL_REQUEST_TEMPLATE.md\0");
      return failure("missing ref");
    }
    if (args[0] === "repo") return json({ owner: { login: "fork" }, name: "project", defaultBranchRef: { name: "main" } });
    if (args[0] === "auth") return auth;
    if (args[1] === "user") return success("me\n");
    if (args[1] === "graphql") return threadsResult;
    if (args[1] === "list") return json([pr]);
    if (args.at(-1) === "comments") return conversation;
    return prResult;
  });
  return { read, calls };
}

test("reads selected machine and worktree, caches repo and login, and uses the PR's base repo for fork threads", async () => {
  const { read, calls } = fixture({ threads: { nodes: [], totalCount: 51 } });
  const out = await read(loc);
  const details = await out.loadComments();
  await (await read(loc)).loadComments();
  assert.equal(out.kind, "pr");
  assert.equal(details.limited, true);
  assert.deepEqual(summary(out.pr, out.checks), { number: 14, state: undefined, reviewDecision: undefined, failed: 2, running: 1, passed: 1, total: 4 });
  assert.equal(out.checks[0].runId, "123");
  assert.equal(out.checks[0].jobId, "456");
  assert.equal(out.checks[3].runId, undefined);
  assert.equal(nextPoll(out), 15000);
  assert.equal(nextPoll({ pr: { state: "OPEN", mergeStateStatus: "UNKNOWN" } }), 15000);
  assert.equal(nextPoll({ pr: { state: "MERGED", mergeStateStatus: "UNKNOWN" } }), 60000);
  assert.equal(nextPoll({ checks: checksOf([{ state: "SUCCESS" }]) }), 60000);
  assert.equal(calls.filter(([, args]) => args[0] === "repo").length, 1);
  assert.equal(calls.filter(([, args]) => args[1] === "user").length, 1);
  assert.ok(calls.filter(([cmd]) => cmd === "gh").every(([, , opts]) => opts.on === "box" && opts.cwd === "/work/linked"));
  assert.ok(calls.find(([, args]) => args.includes("owner=base")));
});

test("returns the PR before comment requests and keeps available comments if inline threads fail", async () => {
  const { read, calls } = fixture({
    threadsResult: failure("API rate limit exceeded"),
    conversation: json({ comments: [{ id: "available", body: "A conversation comment" }] }),
  });
  const out = await read(loc);
  assert.equal(out.pr.number, 14);
  assert.ok(calls.every(([, argv]) => !argv.includes("graphql") && !argv.includes("comments")));
  const details = await out.loadComments();
  assert.equal(details.commentsError, true);
  assert.equal(details.rateLimited, true);
  assert.deepEqual(details.comments.map(comment => comment.id), ["available"]);
});

test("distinguishes missing PR, default branch, logged out, rate limit and non-GitHub remote", async () => {
  const empty = await fixture({ prResult: failure("no pull requests found for branch feature") }).read(loc);
  assert.deepEqual([empty.kind, empty.mergeBase, empty.ahead, empty.pushed, empty.dirty], ["empty", "main", 3, false, 1]);
  assert.deepEqual(empty.templates, [".github/PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md"]);
  assert.equal((await fixture({ branch: "main" }).read(loc)).kind, "default");
  assert.equal((await fixture({ remote: "https://github.com.evil.example/a/b" }).read(loc)).kind, "remote");
  assert.equal((await fixture({ prResult: failure("HTTP 401: Bad credentials") }).read(loc)).kind, "auth");
  assert.equal((await fixture({ prResult: failure("not logged in"), auth: failure("invalid credentials") }).read(loc)).kind, "auth");
  assert.equal((await fixture({ prResult: failure("API rate limit exceeded") }).read(loc)).kind, "rate");
  assert.equal(ghFailure(failure("secondary rate limit")), "rate");
  assert.deepEqual([backoff(), backoff(300000), backoff(2400000)], [300000, 600000, 3600000]);
  assert.equal(githubRemote("origin\tssh://git@github.com:22/org/repo (fetch)"), true);
});

test("keeps the first inline request, detects replies, and excludes your own comments", () => {
  const thread = { id: "thread", path: "a.js", line: 4, first: { nodes: [{ author: { login: "reviewer" }, body: "First request", pullRequestReview: { state: "COMMENTED" } }] },
    last: { totalCount: 2, nodes: [{ author: { login: "reviewer" } }] } };
  const comments = commentsOf({ nodes: [thread] }, [{ id: "mine", author: { login: "me" }, body: "My reply" }]);
  assert.equal(comments[0].body, "First request");
  assert.equal(comments[0].source, "review-thread");
  assert.equal(comments[0].reviewState, "COMMENTED");
  assert.equal(comments[1].source, "conversation");
  assert.equal(newComments(comments, { thread: 1 }, "me"), 1);
  assert.equal(newComments(comments, commentSnapshot(comments), "me"), 0);
  assert.equal(newComments(comments, null, "me"), 0);
  assert.deepEqual(failureLines("test\tcase\t2026-11-29T00:00:00Z \x1b[31mAssertionError\x1b[0m\n"), ["AssertionError"]);
});

test("adds submitted change requests with bodies to the comment list", () => {
  const review = { id: "review", state: "CHANGES_REQUESTED", body: "Please add a test", author: { login: "reviewer" } };
  const approved = { ...review, id: "approved", state: "APPROVED" };
  const empty = { ...review, id: "empty", body: " " };
  const comments = commentsOf({}, [], [review, approved, empty]);
  assert.deepEqual(comments.map(c => [c.id, c.source, c.author]), [["review", "change-request", "reviewer"]]);
});

test("orders pull request templates the way GitHub picks them", () => {
  const out = ["docs/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE/feature.md", "PULL_REQUEST_TEMPLATE.md",
    ".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/Pull_Request_Template.md", ""].join("\0");
  assert.deepEqual(prTemplates(out), [".github/Pull_Request_Template.md", ".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/PULL_REQUEST_TEMPLATE/feature.md",
    "PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md"]);
  assert.deepEqual(prTemplates(""), []);
});
