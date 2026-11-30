import assert from "node:assert/strict";
import { test } from "node:test";
import { createSources, keyOk, MAX_TICKETS } from "./sources.mjs";
import { parseTicketFile, setField, ticketFile } from "./source-local.mjs";
import { splitCommand } from "./source-command.mjs";

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const json = (value) => ok(JSON.stringify(value));

function world(answer = () => ok("[]"), files = new Map()) {
  const calls = [];
  const exec = async (cmd, argv, options) => { calls.push([cmd, argv, options]); return answer(cmd, argv); };
  const read = async path => files.get(path) ?? null;
  const write = async (path, text, expected) => {
    if ((files.get(path) ?? null) !== expected) throw new Error("stale");
    files.set(path, text);
  };
  return { calls, files, sourceFor: createSources({ exec, read, write }) };
}
const ctx = { cwd: "/repo", on: null };

test("key checks reject option-like, spaced and pattern-breaking keys", () => {
  assert.equal(keyOk("PROJ-12", "^[A-Z]+-\\d+$"), true);
  for (const bad of ["-rf", "PROJ 12", "PROJ-1\n", "", "proj-1", "A".repeat(80)]) assert.equal(keyOk(bad, "^[A-Z]+-\\d+$"), false);
  assert.equal(keyOk("12", "("), false);
});

test("GitHub issues use argv only, declare caps and clean what they return", async () => {
  const { calls, sourceFor } = world(() => json([{ number: 7, title: "Fix\x1b[31m it", state: "OPEN", url: "https://github.com/o/r/issues/7",
    body: "x".repeat(9000), labels: [{ name: "bug" }], assignees: [{ login: "me" }] }, { number: "x; rm", title: "bad" }]));
  const source = sourceFor({ id: "gh", kind: "github" }, ctx);
  assert.deepEqual(source.caps, { list: true, get: true, create: true, move: true, assign: true });
  const [ticket, ...rest] = await source.list({ scope: "mine" });
  assert.equal(rest.length, 0);
  assert.deepEqual([ticket.key, ticket.title, ticket.status, ticket.assignee, ticket.labels], ["7", "Fix it", "open", "me", ["bug"]]);
  assert.equal(ticket.body.length, 4000);
  assert.deepEqual(calls[0], ["gh", ["issue", "list", "--state", "all", "--limit", "100", "--json", "number,title,state,url,body,labels,assignees", "--assignee", "@me"], { cwd: "/repo", on: null, timeout: 20000 }]);
  await source.move("7", "done");
  assert.deepEqual(calls.at(-1)[1], ["issue", "close", "7"]);
  await source.move("7", "todo");
  assert.deepEqual(calls.at(-1)[1], ["issue", "reopen", "7"]);
  await source.create({ title: "--web; ls", body: "$(x)" });
  assert.deepEqual(calls.at(-1)[1], ["issue", "create", "--title", "--web; ls", "--body", "$(x)"]);
  const before = calls.length;
  await assert.rejects(source.move("-1", "done"), /not a valid ticket key/);
  await assert.rejects(source.get("7 8"), /not a valid ticket key/);
  assert.equal(calls.length, before);
});

test("GitLab issues go through glab api with a hostname for self-hosted servers", async () => {
  const { calls, sourceFor } = world((cmd, argv) => argv.at(-1) === "user" ? json({ id: 5 }) : json([{ iid: 3, title: "T", state: "opened", web_url: "https://git.corp.example/g/p/-/issues/3" }]));
  const source = sourceFor({ kind: "gitlab", host: "git.corp.example" }, ctx);
  assert.equal((await source.list({ scope: "team" }))[0].key, "3");
  assert.deepEqual(calls[0][1], ["api", "--hostname", "git.corp.example", "projects/:id/issues?state=all&per_page=100&scope=all"]);
  await source.assign("3");
  assert.deepEqual(calls.at(-1)[1], ["api", "--hostname", "git.corp.example", "-X", "PUT", "-F", "assignee_ids[]=5", "projects/:id/issues/3"]);
  await source.move("3", "done");
  assert.deepEqual(calls.at(-1)[1].slice(-5), ["-X", "PUT", "-f", "state_event=close", "projects/:id/issues/3"].slice(-5));
});

test("a local folder of markdown files lists, creates, moves and rejects unsafe keys", async () => {
  const files = new Map([["/t/A-1.md", "---\ntitle: First\nstatus: todo\nlabels: a, b\n---\nBody text\n"], ["/t/B-2.md", "no front matter"]]);
  const { calls, sourceFor } = world((cmd, argv) => ok("A-1.md\nB-2.md\nnotes.txt\n"), files);
  const source = sourceFor({ kind: "local", folder: "/t", prefix: "A" }, ctx);
  const list = await source.list();
  assert.deepEqual(list.map(t => [t.key, t.title, t.status, t.labels]), [["A-1", "First", "todo", ["a", "b"]], ["B-2", "B-2", "", []]]);
  assert.deepEqual(calls[0][1], ["-1", "--", "/t"]);
  await source.move("A-1", "progress");
  assert.match(files.get("/t/A-1.md"), /status: progress/);
  assert.match(files.get("/t/A-1.md"), /^---\ntitle: First/);
  const { key } = await source.create({ title: "New one", body: "b" });
  assert.equal(key, "A-2");
  assert.equal(files.get("/t/A-2.md"), "---\ntitle: New one\nstatus: todo\n---\nb\n");
  await assert.rejects(source.get("../x"), /not a valid ticket key/);
  await assert.rejects(source.move("Z-9", "done"), /does not exist/);
  assert.deepEqual(parseTicketFile("K", ticketFile({ title: "T", status: "s", body: "x" })).title, "T");
});

test("moving or assigning a local ticket edits one line and leaves every other byte alone", async () => {
  const original = "---\r\ntitle:   Spaced  \r\nstatus: todo\r\nowner: kim\r\ncustom: x:y\r\n---\r\n\r\n  Body with trailing spaces  \r\n\r\n";
  const files = new Map([["/t/A-1.md", original], ["/t/A-2.md", "plain body, no front matter\n"], ["/t/A-3.md", "---\n---\nonly\n"]]);
  const { calls, sourceFor } = world(() => ok("A-1.md\nA-2.md\nA-3.md\n"), files);
  const source = sourceFor({ kind: "local", folder: "/t" }, { cwd: "/r", on: "remote.box" });
  await source.move("A-1", "progress");
  assert.equal(files.get("/t/A-1.md"), original.replace("status: todo", "status: progress"));
  await source.assign("A-1");
  assert.equal(files.get("/t/A-1.md"), original.replace("status: todo", "status: progress").replace("custom: x:y", "custom: x:y\r\nassignee: me"));
  await source.move("A-2", "done");
  assert.equal(files.get("/t/A-2.md"), "---\nstatus: done\n---\nplain body, no front matter\n");
  await source.assign("A-3");
  assert.equal(files.get("/t/A-3.md"), "---\nassignee: me\n---\nonly\n");
  assert.equal(setField("---\nstatus: a\nstatus2: b\n---\n", "status", "z"), "---\nstatus: z\nstatus2: b\n---\n");
  // the folder is on this computer, so it is listed here even when the space is on another machine
  await source.list();
  const listing = calls.filter(([cmd]) => cmd === "ls");
  assert.ok(listing.length > 0 && listing.every(([, , options]) => !("on" in options) || options.on === undefined));
  await source.create({ title: "New", body: "" });
  assert.ok(calls.filter(([cmd]) => cmd === "ls").every(([, , options]) => options.on === undefined));
});

test("a custom command follows the contract, runs without a shell and omits create when not offered", async () => {
  const { calls, sourceFor } = world((cmd, argv) => json([{ key: "ENG-1", title: "Do it", status: "Todo" }, { key: "-bad", title: "x" }]));
  const conn = { kind: "command", command: `/opt/tracker --profile "my team"`, keyPattern: "^[A-Z]+-\\d+$", urlTemplate: "https://t.example/{key}" };
  const source = sourceFor(conn, ctx);
  assert.equal(source.caps.create, false);
  assert.equal(source.caps.assign, false);
  const [ticket] = await source.list({ scope: "team" });
  assert.deepEqual([ticket.key, ticket.url], ["ENG-1", "https://t.example/ENG-1"]);
  assert.deepEqual(calls[0].slice(0, 2), ["/opt/tracker", ["--profile", "my team", "list", "--scope", "team"]]);
  await source.move("ENG-1", "In Progress");
  assert.deepEqual(calls.at(-1)[1], ["--profile", "my team", "move", "ENG-1", "In Progress"]);
  await assert.rejects(source.create({ title: "x" }), /does not support create/);
  await assert.rejects(source.assign("ENG-1"), /does not support assign/);
  assert.equal(source.url("ENG-1"), "https://t.example/ENG-1");
  assert.deepEqual(splitCommand("a 'b c' d"), ["a", "b c", "d"]);
  assert.throws(() => splitCommand(" "), /Set the command/);
  const failing = world(() => ({ code: 2, stdout: "", stderr: "boom" })).sourceFor(conn, ctx);
  await assert.rejects(failing.list(), /boom/);
  const notJson = world(() => ok("hello")).sourceFor(conn, ctx);
  await assert.rejects(notJson.list(), /did not return JSON/);
});

test("lists are capped and unknown connection kinds have no source", async () => {
  const many = Array.from({ length: MAX_TICKETS + 50 }, (_, i) => ({ key: `K-${i}`, title: "t" }));
  const source = world(() => json(many)).sourceFor({ kind: "command", command: "x" }, ctx);
  assert.equal((await source.list()).length, MAX_TICKETS);
  assert.equal(world().sourceFor({ kind: "unknown" }, ctx), null);
});
