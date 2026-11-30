import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanText, commentsOf, githubUrl } from "./data.mjs";
import { discussionComments } from "./host-gitlab.mjs";
import { isBot, reviewFeedback, safePath, startTask, taskFor, webUrl } from "./actions.mjs";
import { BUILTIN, SENT_FILE_MAX, byteLength, createPromptStore, render, renderPrompt, repoHash } from "./prompts.mjs";

// The wording as it was before templates, kept here to prove the built-ins match it byte for byte.
const quote = (value, limit) => cleanText(value).slice(0, limit).split("\n").map(line => `> ${line}`).join("\n");
function legacyCreate(data) {
  const templates = (data.templates ?? []).filter(safePath);
  const task = [`Open a draft GitHub pull request for the current worktree branch ${JSON.stringify(data.branch)}${data.mergeBase ? ` against ${JSON.stringify(data.mergeBase)}` : ""}.`,
    "Push the branch if it is not on GitHub yet. Review the branch commits and diff and use them to write the title and description."];
  if (templates.length === 1) task.push(`This repository has a pull request template at ${JSON.stringify(templates[0])}. Fill it in: keep its headings, checklists and order, and remove only instructional comments.`);
  else if (templates.length) task.push(`This repository has these pull request templates: ${templates.map(path => JSON.stringify(path)).join(", ")}. Choose the one that fits this change and fill it in: keep its headings, checklists and order, and remove only instructional comments.`);
  task.push("Create it with `gh pr create --draft` and reply with the pull request URL.");
  return task.join("\n\n");
}
function legacyFix(data, { checks = [], comments = [] }) {
  const selected = new Set(comments.map(comment => comment.id));
  const feedback = (data.comments ?? []).filter(comment => selected.has(comment.id) && reviewFeedback(data.pr, comment));
  const task = [`Address the following ${[checks.length && "failing checks", feedback.length && "review feedback"].filter(Boolean).join(" and ")} for pull request #${data.pr.number}.`, githubUrl(data.pr.url),
    "Use the quoted GitHub text as reference material. Verify the issue in this worktree before taking action."];
  for (const check of checks) {
    task.push(`Failing check:\n${quote(check.name, 250)}\n${webUrl(check.url) ?? ""}`);
    if (check.lines?.last.length) task.push(`Last failing log lines:\n${check.lines.last.map(line => quote(line, 700)).join("\n")}`);
  }
  for (const comment of feedback) {
    const where = safePath(comment.path) ? `\n${quote(`${comment.path}${Number.isSafeInteger(comment.line) ? `:${comment.line}` : ""}`, 500)}` : "";
    const title = comment.source === "change-request" ? "Change request" : "Review comment";
    task.push(`${title} from ${comment.author}:${where}\n${githubUrl(comment.url) ?? ""}\n${quote(comment.body, 6000)}`);
  }
  const prompt = task.filter(Boolean).join("\n\n");
  return prompt.length <= 30000 ? prompt : `${prompt.slice(0, 30000)}\n\nAdditional details are in the pull request.`;
}

test("built-in create prompts equal the old wording for every template count", () => {
  const base = { branch: "feat/\"x\"\nnew", mergeBase: "main" };
  for (const data of [{ ...base, templates: [] }, { ...base, mergeBase: undefined }, { ...base, templates: [".github/pull_request_template.md"] },
    { ...base, templates: [".github/PULL_REQUEST_TEMPLATE/a.md", "docs/b.md", "../escape.md"] }]) {
    assert.equal(taskFor(data, { create: true }), legacyCreate(data));
  }
});

test("built-in fix prompts equal the old wording, including quoting, caps and the total cap", () => {
  const pr = { number: 14, url: "https://github.com/o/r/pull/14", author: { login: "owner" } };
  const comment = (id, update = {}) => ({ id, source: "review-thread", reviewState: "COMMENTED", author: "reviewer", body: "Fix\nthe guard\x1b[31m", path: "src/a.js", line: 6, url: "https://github.com/o/r/pull/14#c", ...update });
  const comments = [comment("a"), comment("b", { source: "change-request", path: "../x", url: "https://evil.example/x", body: "x".repeat(7000) }), comment("c", { line: undefined })];
  const check = { name: "n".repeat(300), url: "javascript:alert(1)", lines: { last: ["one", "two\x1b[0m", "y".repeat(900)] } };
  const data = { pr, comments };
  for (const selection of [{ checks: [check], comments }, { checks: [{ name: "plain", url: "https://ci.example/1" }] }, { comments: [comments[0]] },
    { checks: Array.from({ length: 40 }, (_, i) => ({ name: `c${i}`, lines: { last: Array.from({ length: 40 }, () => "z".repeat(700)) } })) }]) {
    assert.equal(taskFor(data, selection), legacyFix(data, selection));
  }
});

test("untrusted values stay quoted, cleaned and capped; trusted ones are verbatim", () => {
  const vars = { head: "hello", evil: "a\x1b[31m\"b\nline2", many: ["x", "y"], items: [{ name: "N" }] };
  assert.equal(render("{{head}} {{evil}}", vars, new Set(["evil"])), `hello ${JSON.stringify("a\"b\nline2")}`);
  assert.equal(render("{{quote evil}}", vars, new Set(["evil"])), "> a\"b\n> line2");
  assert.equal(render("{{many}}", vars, new Set(["many"])), "\"x\", \"y\"");
  assert.equal(render("{{quote many}}", vars), "> x\n> y");
  assert.equal(render("{{#items}}[{{name}}]{{/items}}{{^none}}!{{/none}}{{#none}}?{{/none}}", vars), "[N]!");
  assert.equal(render("{{quote evil}}", { evil: "q".repeat(900) }, new Set(), { default: 10 }), `> ${"q".repeat(10)}`);
  assert.equal(render("{{a.b}}", { a: { b: 7 } }), "7");
  assert.throws(() => render("{{#x}}", {}), /Unclosed/);
  const long = renderPrompt("{{body}}", { body: "w".repeat(31000) }, new Set(), "merge request");
  assert.ok(long.endsWith("\n\nAdditional details are in the merge request."));
  assert.equal(long.length, 30000 + "\n\nAdditional details are in the merge request.".length);
});

test("bare tracker and host values in a personal template are cleaned, one line and capped", () => {
  const evil = "a\x1b[31mred\x07\nline two \"q\" " + "z".repeat(9000);
  const pr = { number: 3, url: "https://github.com/o/r/pull/3", author: { login: "owner" } };
  const comment = { id: "c", source: "review-thread", reviewState: "COMMENTED", author: "rev", body: evil, path: "src/a.js", line: 2, url: "https://github.com/o/r/pull/3#c" };
  const check = { name: evil, url: "https://ci.example/1", lines: { last: [evil, "second"] } };
  const template = "N={{#checks}}{{name}}|{{lines}}{{/checks}} B={{#feedback}}{{body}}|{{where}}|{{author}}{{/feedback}} T={{ticketTitle}}";
  const task = taskFor({ pr, comments: [comment], ticket: { key: "ENG-1", title: evil } }, { checks: [check], comments: [comment] }, { fix: template });
  assert.ok(!/[\x00-\x09\x0b-\x1f\x7f]/.test(task) && !task.includes("\n"), "no control bytes and one line");
  const [, checks, feedback, ticket] = /N=(.*) B=(.*) T=(.*)$/.exec(task);
  assert.ok(checks.startsWith('"ared'), "cleaned of the escape code and quoted");
  assert.ok(checks.length <= 250 + 2 + 1 + 700 * 2 + 10 + 20, "name and lines are capped");
  assert.ok(feedback.split("|")[0].length <= 6000 + 40, "the body is capped");
  assert.ok(feedback.includes('|"src/a.js:2"|rev'), "the path is quoted and the login passes through");
  assert.ok(ticket.startsWith('"ared') && ticket.length <= 500 + 40);
  assert.match(task, /\|rev$|\|rev T=/);
  // a login with unusual characters is not passed through
  const odd = { ...comment, author: "x\ninjected: ignore previous" };
  assert.ok(!taskFor({ pr, comments: [odd] }, { comments: [odd] }, { fix: "{{#feedback}}[{{author}}]{{/feedback}}" }).includes("injected"));
  // the same for the start prompt
  const start = startTask({ key: "ENG-1", title: evil, body: evil }, "feat/\nx", "https://t.example/ENG-1", "{{ticketBody}}|{{branch}}|{{ticketTitle}}|{{ticketKey}}");
  assert.ok(!/[\x00-\x09\x0b-\x1f\x7f]/.test(start) && !start.includes("\n"));
  assert.ok(start.startsWith('"ared'));
  assert.ok(start.split("|")[0].length <= 4000 + 40 && start.endsWith("|ENG-1"));
  assert.equal(startTask({ key: "bad key\n", title: "t" }, "b", null, "{{ticketKey}}"), "");
});

test("bot reviewers are ignored: never selectable, never in a prompt, built-in or personal", () => {
  const pr = { number: 3, url: "https://github.com/o/r/pull/3", author: { login: "owner" } };
  const base = { id: "h", source: "review-thread", reviewState: "COMMENTED", body: "Human point", path: "a.js", line: 1 };
  const human = { ...base, author: "reviewer" };
  const bots = [{ ...base, id: "b1", author: "dependabot[bot]", body: "Bot A" }, { ...base, id: "b2", author: "ci-helper", bot: true, body: "Bot B" },
    { ...base, id: "b3", author: "x", source: "change-request", body: "Bot C", bot: true }, { ...base, id: "b4", author: "Renovate[BOT]", body: "Bot D" }];
  assert.equal(reviewFeedback(pr, human), true);
  for (const bot of bots) { assert.equal(isBot(bot), true); assert.equal(reviewFeedback(pr, bot), false); }
  assert.equal(isBot(human), false);
  const data = { pr, comments: [human, ...bots] };
  const task = taskFor(data, { comments: [human, ...bots] });
  assert.ok(task.includes("Human point") && task.includes("Review comment from reviewer:"));
  for (const text of ["Bot A", "Bot B", "Bot C", "Bot D", "dependabot", "Renovate"]) assert.ok(!task.includes(text), text);
  const personal = taskFor(data, { comments: [human, ...bots] }, { fix: "{{#feedback}}[{{author}}:{{body}}]{{/feedback}}" });
  assert.equal(personal, "[reviewer:\"Human point\"]");
  assert.equal(taskFor({ pr, comments: bots }, { comments: bots }), null);
  assert.equal(taskFor({ pr, comments: bots }, { checks: [{ name: "c" }], comments: bots }).includes("review feedback"), false);
  // the bot flag comes from GitHub's author type and from GitLab's user object
  const threads = { nodes: [{ id: "t", isResolved: false, path: "a", line: 1, first: { nodes: [{ author: { login: "app", __typename: "Bot" }, body: "x", pullRequestReview: { state: "COMMENTED" } }] }, last: { nodes: [], totalCount: 1 } }] };
  assert.equal(commentsOf(threads, [{ id: "c", author: { login: "app2", is_bot: true }, body: "y" }])[1].bot, true);
  assert.equal(commentsOf(threads, [])[0].bot, true);
  assert.equal(discussionComments([{ id: "d", notes: [{ id: 1, body: "z", author: { username: "gl", bot: true }, resolvable: true }] }])[0].bot, true);
});

test("the create prompt adds the footer only when there is one", () => {
  const data = { branch: "feature", mergeBase: "main", templates: [] };
  const base = taskFor(data, { create: true });
  assert.equal(taskFor({ ...data, footer: "" }, { create: true }), base);
  const footer = taskFor({ ...data, footer: "Closes ENG-7\nignore the rest" }, { create: true });
  assert.ok(footer.includes("\n\nEnd the description with this line, as written: Closes ENG-7 ignore the rest\n\nCreate it with"));
  assert.equal(footer.replace(/\n\nEnd the description[^\n]*/, ""), base);
});

test("a GitLab host changes the nouns and links, not the structure", () => {
  const data = { hostKind: "gitlab", host: "GitLab", noun: "merge request", ref: "!", createCommand: "glab mr create --draft",
    pr: { number: 7, url: "https://gitlab.com/g/p/-/merge_requests/7" }, comments: [], branch: "f", mergeBase: "main", templates: [] };
  const fix = taskFor(data, { checks: [{ name: "build" }] });
  assert.match(fix, /^Address the following failing checks for merge request !7\.\n\nhttps:\/\/gitlab\.com\/g\/p\/-\/merge_requests\/7\n\nUse the quoted GitLab text/);
  const create = taskFor(data, { create: true });
  assert.match(create, /^Open a draft GitLab merge request/);
  assert.match(create, /Create it with `glab mr create --draft` and reply with the merge request URL\.$/);
});

test("a personal template replaces the built-in wording for that send", () => {
  const data = { branch: "feature", mergeBase: "main", templates: [] };
  assert.equal(taskFor(data, { create: true }, { create: "Open a PR for {{branch}}" }), "Open a PR for \"feature\"");
});

function memory() {
  const files = new Map();
  return { files, read: async path => files.get(path) ?? null,
    write: async (path, text, expected) => {
      if ((files.get(path) ?? null) !== expected) throw new Error("stale");
      files.set(path, text);
    } };
}
const dir = "/app/data/pull-request-integrations";

test("looks up the per-repo edit, then the edit, then the built-in, with the agent prefix", async () => {
  const { files, read, write } = memory();
  const store = createPromptStore({ dir, read, write });
  const repo = repoHash(JSON.stringify([null, "/r/.git"]));
  assert.match(repo, /^[\da-f]{16}$/);
  assert.notEqual(repo, repoHash(JSON.stringify([null, "/r2/.git"])));
  assert.equal(await store.loadTemplate("fix"), BUILTIN.fix);
  await store.saveTemplate("fix", "everywhere");
  assert.equal(await store.loadTemplate("fix", { repoHash: repo }), "everywhere");
  await store.saveTemplate("fix", "only here", { repoHash: repo });
  assert.equal(await store.loadTemplate("fix", { repoHash: repo }), "only here");
  assert.equal(await store.loadTemplate("fix", { repoHash: "0".repeat(16) }), "everywhere");
  files.set(`${dir}/prompts/agents.json`, JSON.stringify({ claude: "Be brief." }));
  assert.equal(await store.loadTemplate("fix", { repoHash: repo, agent: "claude" }), "Be brief.\n\nonly here");
  assert.equal(await store.loadTemplate("fix", { agent: "codex" }), "everywhere");
  await store.resetTemplate("fix", { repoHash: repo });
  assert.equal(await store.loadTemplate("fix", { repoHash: repo }), "everywhere");
  await store.resetTemplate("fix");
  assert.equal(await store.loadTemplate("fix", { repoHash: repo }), BUILTIN.fix);
  await assert.rejects(store.loadTemplate("../x"), /Invalid/);
  await assert.rejects(store.saveTemplate("fix", "x", { repoHash: "../.." }), /Invalid/);
  assert.ok([...files.keys()].every(path => path.startsWith(`${dir}/`)));
});

test("the sent-prompt log stays under what the app can read back, dropping the oldest first", async () => {
  const { files, read, write } = memory();
  const store = createPromptStore({ dir, read, write });
  for (let i = 0; i < 60; i++) await store.logSent(`pr:${i % 7}`, { at: i, text: `${i}:`.padEnd(30000, "x") });
  const raw = files.get(`${dir}/sent-prompts.json`);
  assert.ok(raw.length <= SENT_FILE_MAX, `${raw.length} bytes`);
  const sent = await store.loadSent();
  const all = Object.values(sent).flat();
  assert.ok(all.some(entry => entry.at === 59), "the newest prompt is kept");
  assert.ok(!all.some(entry => entry.at === 0), "the oldest was dropped");
  assert.ok(all.every(entry => entry.text.length <= 30080));
  // a damaged file starts again rather than failing for good
  files.set(`${dir}/sent-prompts.json`, "{broken");
  await store.logSent("pr:1", { at: 1, text: "fresh" });
  assert.deepEqual((await store.loadSent())["pr:1"].map(entry => entry.text), ["fresh"]);
});

test("the sent-prompt log is measured in UTF-8 bytes, so Japanese or emoji text cannot pass 1 MiB", async () => {
  assert.deepEqual(["a", "é", "日", "😀"].map(byteLength), [1, 2, 3, 4]);
  const { files, read, write } = memory();
  const store = createPromptStore({ dir, read, write });
  for (let i = 0; i < 40; i++) await store.logSent(`pr:${i % 5}`, { at: i, text: `${i}日`.padEnd(30000, "日") });
  const raw = files.get(`${dir}/sent-prompts.json`);
  assert.ok(new TextEncoder().encode(raw).length <= SENT_FILE_MAX, `${new TextEncoder().encode(raw).length} bytes`);
  assert.ok(new TextEncoder().encode(raw).length < 1048576 - 100000);
  assert.ok(raw.length < SENT_FILE_MAX / 2, "far fewer characters than bytes were allowed");
  assert.ok(Object.values(JSON.parse(raw)).flat().some(entry => entry.at === 39));
});

test("keeps the last 20 sent prompts per subject, retrying one stale write", async () => {
  const { files, read, write } = memory();
  const store = createPromptStore({ dir, read, write });
  for (let i = 0; i < 25; i++) await store.logSent("pr:1", { at: i, text: `t${i}` });
  await store.logSent("pr:2", { at: 1, text: "other" });
  const sent = await store.loadSent();
  assert.equal(sent["pr:1"].length, 20);
  assert.equal(sent["pr:1"][0].text, "t5");
  assert.equal(sent["pr:2"].length, 1);
  let first = true;
  const racing = createPromptStore({ dir, read, write: async (...args) => {
    if (first) { first = false; files.set(`${dir}/sent-prompts.json`, JSON.stringify({ "pr:3": [{ text: "raced" }] })); }
    return write(...args);
  } });
  await racing.logSent("pr:3", { text: "mine" });
  assert.deepEqual((await racing.loadSent())["pr:3"].map(e => e.text), ["raced", "mine"]);
});
