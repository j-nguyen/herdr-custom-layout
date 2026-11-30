import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseAgent, idle, safePath, sendArgs, taskFor, webUrl, worktreeAgents } from "./actions.mjs";

test("only offers agents in the exact space, worktree and branch", () => {
  const codex = { key: "codex", name: "Codex" }, claude = { key: "claude", name: "Claude Code", installed: true };
  const agent = { address: "remote/t1", pane: "one", space: "remote/work", status: "working", program: codex };
  const running = [agent, { ...agent, pane: "two", address: "remote/t2" }, { ...agent, pane: "three", address: "remote/t3" }, { ...agent, space: "other" }];
  const panes = [{ pane: "one", terminal: "remote/t1", cwd: "/repo/pr/src", branch: "feature" },
    { pane: "two", terminal: "remote/t2", cwd: "/repo/pr-neighbor", branch: "feature" },
    { pane: "three", terminal: "remote/t3", cwd: "/repo/pr", branch: "other" }];
  const matching = worktreeAgents(running, panes, "remote/work", { folder: "/repo/pr", branch: "feature" });
  assert.deepEqual(matching, [agent]);
  assert.equal(chooseAgent(matching, [claude], "claude").agent.address, "remote/t1");
  assert.equal(chooseAgent([], [{ ...codex, installed: false }, claude], "codex").program.key, "claude");
  assert.equal(idle(agent), false);
  assert.equal(idle({ status: "done" }), true);
});

test("passes untrusted check and review content as one argv and rejects traversal and unsafe URLs", () => {
  const malicious = "'`touch /tmp/bad` $(false)\x1b[31m";
  const comment = { id: "inline", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: malicious, path: "src/a.js", line: 6 };
  const data = { pr: { number: 14, url: "https://github.com/owner/repo/pull/14", author: { login: "owner" } }, comments: [comment] };
  const task = taskFor(data, { checks: [{ name: malicious, lines: { last: [malicious] } }], comments: [comment] });
  assert.ok(task.includes("> '`touch /tmp/bad` $(false)"));
  assert.ok(!task.includes("\x1b"));
  assert.ok(task.includes("src/a.js:6"));
  assert.deepEqual(sendArgs("remote/t1", task), ["send", "--json", "--if", "idle", "--", "remote/t1", task]);
  assert.equal(safePath("../secret"), false);
  assert.equal(safePath("C:\\secret"), false);
  assert.equal(safePath("src/quote ' file.js"), true);
  assert.equal(webUrl("javascript:alert(1)"), null);
  assert.equal(webUrl("https://github.com@other.example/foo"), null);
  assert.equal(webUrl("https://ci.example/jobs?id=4&team=x"), "https://ci.example/jobs?id=4&team=x");
});

test("uses only selected submitted review feedback from the current PR data", () => {
  const inline = { id: "inline", source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: "Fix the guard" };
  const changes = { id: "changes", source: "change-request", author: "another-reviewer", body: "Add a regression test" };
  const discussion = { id: "discussion", source: "conversation", author: "reviewer", body: "General update" };
  const resolved = { ...inline, id: "resolved", resolved: true, body: "Resolved finding" };
  const draft = { ...inline, id: "draft", reviewState: "PENDING", body: "Unsubmitted finding" };
  const self = { ...inline, id: "self", author: "OWNER", body: "Author note" };
  const comments = [inline, changes, discussion, resolved, draft, self];
  const data = { pr: { number: 14, author: { login: "owner" } }, comments };
  const task = taskFor(data, { comments });
  assert.match(task, /Review comment from reviewer:\n\n> Fix the guard/);
  assert.match(task, /Change request from another-reviewer:\n\n> Add a regression test/);
  for (const comment of [discussion, resolved, draft, self]) assert.ok(!task.includes(comment.body));
  assert.equal(taskFor(data, { comments: [{ ...resolved, resolved: false }] }), null);
  assert.equal(taskFor(data, { comments: [discussion] }), null);
});
