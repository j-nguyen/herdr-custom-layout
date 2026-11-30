import assert from "node:assert/strict";
import { test } from "node:test";
import { activeWorktreeFirst } from "./tree.js";

test("moves the active branch first and keeps its agents and servers with it", () => {
  const main = { w: { id: "main" } };
  const branch = { w: { id: "branch" } };
  const current = { w: { id: "current", active: true }, agents: [{ address: "t1" }], servers: { ports: [3000] } };
  const archive = { w: { id: "archive" } };
  const worktrees = [main, branch, current, archive];
  assert.deepEqual(activeWorktreeFirst(worktrees), [current, main, branch, archive]);
  assert.deepEqual(worktrees, [main, branch, current, archive]);
  assert.deepEqual(activeWorktreeFirst([main, branch]), [main, branch]);
});
