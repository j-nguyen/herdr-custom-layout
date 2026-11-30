import assert from "node:assert/strict";
import { test } from "node:test";
import { createSources } from "./sources.mjs";

const project = { key: "TEST", name: "Example Project" };
const issueType = { id: "10002", name: "Task", subtask: false };
const status = "Ready for verification by the release management team";
const paragraph = text => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const doc = (...lines) => ({ type: "doc", version: 1, content: lines.map(paragraph) });
const record = (cloud, key = "TEST-12", description = cloud ? doc("a", "", "b") : "a\n\nb") => ({ key, fields: {
  project, summary: "Example", status: { name: status }, description, labels: ["bug"], assignee: { displayName: "Dev" },
} });

function fixture(edition, overrides = {}) {
  const cloud = edition === "cloud", prefix = `/rest/api/${cloud ? "3" : "2"}`;
  const siteUrl = cloud ? "https://example.atlassian.net" : "https://jira.example/context";
  const calls = [];
  const trackerHttp = async (_, request) => {
    assert.ok(request.route.startsWith(prefix + "/"));
    const path = request.route.slice(prefix.length);
    calls.push({ ...request, path });
    let data;
    if (Object.hasOwn(overrides, path)) {
      data = typeof overrides[path] === "function" ? overrides[path](request) : overrides[path];
    } else if (path === "/myself") data = cloud ? { accountId: "cloud:user-id", displayName: "Dev" } : { name: "username", displayName: "Dev" };
    else if (path === "/project") data = [project];
    else if (path.startsWith("/project/search?")) data = { values: [project], startAt: 0, total: 1 };
    else if (path === "/project/TEST") data = { ...project, issueTypes: [issueType] };
    else if (path === "/project/TEST/statuses") data = [{ statuses: [{ name: status }, { name: "Done" }] }, { statuses: [{ name: status }] }];
    else if (path.startsWith("/issue/createmeta/TEST/issuetypes?")) data = { issueTypes: [issueType], startAt: 0, total: 1 };
    else if (path === "/search/jql") data = { issues: [record(cloud)], isLast: true };
    else if (path === "/search") data = { issues: [record(cloud)], startAt: 0, total: 1 };
    else if (path.startsWith("/issue/TEST-12?fields=")) data = record(cloud);
    else if (path.endsWith("?expand=transitions.fields")) data = { transitions: [{ id: "31", name: "Ship", to: { name: "Done" }, fields: {} }] };
    else if (path === "/issue") data = { key: "TEST-13", self: "https://api.atlassian.com/ignore" };
    else if (path.endsWith("/transitions") || path.endsWith("/assignee")) data = null;
    else throw new Error(`Unhandled fixture path ${path}`);
    return { data, siteUrl };
  };
  const connection = { kind: "jira", edition, projectKey: "TEST", issueTypeId: issueType.id, ...overrides.connection };
  return { calls, siteUrl, source: createSources({ trackerHttp })(connection) };
}

for (const edition of ["cloud", "data-center"]) {
  test(`Jira ${edition} discovers metadata and runs all five operations`, async () => {
    const { source, calls, siteUrl } = fixture(edition);
    const cloud = edition === "cloud";
    assert.equal((await source.checkAuth()).siteUrl, siteUrl);
    assert.deepEqual(await source.metadata(), { projects: [{ id: "TEST", name: project.name }],
      issueTypes: [{ id: issueType.id, name: issueType.name }], statuses: [status, "Done"], truncated: false });
    const [ticket] = await source.list();
    assert.equal(calls.at(-1).path, cloud ? "/search/jql" : "/search");
    assert.equal(calls.at(-1).body.jql, 'project = "TEST" AND assignee = currentUser() ORDER BY updated DESC');
    assert.ok(calls.at(-1).body.fields.includes("project"));
    assert.deepEqual(ticket, { key: "TEST-12", title: "Example", body: "a\n\nb", status, url: siteUrl + "/browse/TEST-12", assignee: "Dev", labels: ["bug"] });
    assert.deepEqual(await source.get(ticket.key), ticket);
    assert.deepEqual(await source.create({ title: "Create", body: "a\n\nb" }), { key: "TEST-13", url: siteUrl + "/browse/TEST-13" });
    assert.deepEqual(calls.at(-1).body.fields, { project: { key: "TEST" }, issuetype: { id: issueType.id }, summary: "Create",
      description: cloud ? doc("a", "", "b") : "a\n\nb" });
    await source.move(ticket.key, "Done");
    assert.deepEqual(calls.at(-1).body, { transition: { id: "31" } });
    assert.equal(calls.at(-1).operation, "write");
    await source.assign(ticket.key);
    assert.deepEqual(calls.at(-1).body, cloud ? { accountId: "cloud:user-id" } : { name: "username" });
    assert.equal(calls.at(-1).method, "PUT");
    assert.equal(calls.at(-1).path, "/issue/TEST-12/assignee");
  });
}

test("Jira pagination passes opaque Cloud tokens in the body and advances Data Center by actual length", async () => {
  const cloud = fixture("cloud", { "/search/jql": ({ body }) => body.nextPageToken
    ? { issues: [record(true, "TEST-13")], isLast: true }
    : { issues: [record(true)], nextPageToken: "https://example.test/opaque" } });
  const dc = fixture("data-center", { "/search": ({ body }) => ({
    issues: [record(false, `TEST-${body.startAt + 12}`)], startAt: body.startAt, total: 2,
  }) });
  for (const { calls, source } of [cloud, dc]) {
    assert.deepEqual((await source.list({ scope: "team" })).map(ticket => ticket.key), ["TEST-12", "TEST-13"]);
    assert.equal(calls[1].path, calls[0].path);
    assert.equal(calls[0].body.jql, 'project = "TEST" ORDER BY updated DESC');
  }
  assert.equal(cloud.calls[1].body.nextPageToken, "https://example.test/opaque");
  assert.deepEqual(dc.calls.map(call => call.body.startAt), [0, 1]);
  const loop = fixture("cloud", { "/search/jql": { issues: [record(true)], nextPageToken: "repeat" } });
  await assert.rejects(loop.source.list(), { kind: "invalid-response" });
  const stuck = fixture("data-center", { "/search": { issues: [record(false)], startAt: 0, total: 2 } });
  await assert.rejects(stuck.source.list(), { kind: "invalid-response" });
});

test("Jira validates project and type and refuses missing, ambiguous or incomplete transitions", async () => {
  const transitionPath = "/issue/TEST-12/transitions?expand=transitions.fields";
  const fieldsPath = "/issue/TEST-12?fields=summary,status,description,assignee,labels,project";
  const ordinary = { id: "3", to: { name: "Done" } };
  const required = { ...ordinary, fields: { comment: { required: true } } };
  for (const [transitions, message] of [[[], /unambiguous/], [[ordinary, { ...ordinary, id: "4" }], /unambiguous/], [[required], /requires more fields/]]) {
    const { source, calls } = fixture("cloud", { [transitionPath]: { transitions } });
    await assert.rejects(source.move("TEST-12", "Done"), message);
    assert.equal(calls.some(call => call.operation === "write"), false);
  }
  const foreign = record(true);
  foreign.fields.project = { key: "ELSE" };
  const wrong = fixture("cloud", { [fieldsPath]: foreign });
  await assert.rejects(wrong.source.assign("TEST-12"), { kind: "missing" });
  assert.equal(wrong.calls.length, 1);
  await assert.rejects(fixture("cloud", { connection: { projectKey: 'TEST" OR project = "OTHER' } }).source.list(), /Choose a Jira project/);
  await assert.rejects(fixture("cloud", { connection: { issueTypeId: "" } }).source.create({ title: "New" }), /Choose a Jira issue type/);
  await assert.rejects(fixture("cloud", { connection: { issueTypeId: "900" } }).source.metadata(), /could not find a supported issue type/);
});
