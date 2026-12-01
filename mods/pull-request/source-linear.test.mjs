import assert from "node:assert/strict";
import { test } from "node:test";
import { createSources } from "./sources.mjs";

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [teamId, projectId, viewerId, issueId, stateId] = [1, 2, 3, 4, 5].map(id);
const connection = { id: "linear-1", kind: "linear", teamId, projectId };
const team = { id: teamId, name: "Engineering" };
const project = { id: projectId, name: "App" };
const status = "Needs verification for the complete release checklist";
const page = (nodes, endCursor = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });
const issue = { id: issueId, identifier: "ENG-123", title: "Fix example", description: "**Markdown**",
  url: "https://linear.app/example/issue/ENG-123/fix-example", team, project, state: { name: status, type: "started" }, assignee: { name: "Dev" },
  labels: { nodes: [{ name: "bug" }] } };

function fixture(options = {}) {
  const calls = [];
  const trackerHttp = async (config, request) => {
    assert.equal(config.kind, "linear");
    assert.equal(request.route, "/graphql");
    assert.equal(request.method, "POST");
    const [, name] = /^(?:query|mutation) (\w+)/.exec(request.body.query);
    calls.push([name, request.body.variables, request.operation]);
    const variables = request.body.variables;
    const data = ({
      Viewer: () => ({ viewer: { id: viewerId, name: "Dev" } }),
      Teams: () => ({ teams: page(variables.after ? [team] : [{ id: id(100), name: "Other" }], variables.after ? null : "opaque") }),
      SelectedTeam: () => ({ team }),
      TeamItems: () => ({ team: { ...team, projects: page([project]), states: page(options.states ?? [{ id: stateId, name: "Done" }, { id: id(6), name: status }]) } }),
      TeamProject: () => ({ team: { ...team, projects: { nodes: [project] } } }),
      Ticket: () => ({ issue: options.issue ?? issue }),
      TicketDetails: () => ({ issue: { ...(options.issue ?? issue), comments: options.comments?.(variables.after) ?? page([]) } }),
      Tickets: () => ({ issues: options.pages?.(variables.after) ?? page([issue]) }),
      UpdateTicket: () => ({ issueUpdate: { success: options.success ?? true } }),
      CreateTicket: () => ({ issueCreate: { success: true, issue } }),
    })[name]();
    return { data: options.envelope?.(name, data) ?? { data } };
  };
  return { calls, source: createSources({ trackerHttp })(connection, { cwd: "/remote", on: "remote" }) };
}

test("Linear discovers selected metadata and runs all five operations with GraphQL variables", async () => {
  const { source, calls } = fixture();
  assert.deepEqual(await source.checkAuth(), { id: viewerId, name: "Dev" });
  const metadata = await source.metadata();
  assert.deepEqual(metadata, { teams: [{ id: id(100), name: "Other" }, team], projects: [project], statuses: ["Done", status], truncated: false });
  const [ticket] = await source.list();
  assert.deepEqual(ticket, { key: "ENG-123", title: "Fix example", status, statusType: "started", url: issue.url, body: "**Markdown**", assignee: "Dev", labels: ["bug"] });
  assert.deepEqual(calls.at(-1)[1].filter, { team: { id: { eq: teamId } }, project: { id: { eq: projectId } }, assignee: { id: { eq: viewerId } } });
  assert.deepEqual(await source.get("ENG-123"), ticket);
  assert.deepEqual(await source.create({ title: "Create", body: "Body\nLine" }), { key: ticket.key, url: ticket.url });
  assert.deepEqual(calls.at(-1), ["CreateTicket", { input: { teamId, projectId, title: "Create", description: "Body\nLine" } }, "write"]);
  await source.move(ticket.key, "Done");
  assert.deepEqual(calls.at(-1), ["UpdateTicket", { id: issueId, input: { stateId } }, "write"]);
  await source.assign(ticket.key);
  assert.deepEqual(calls.at(-1), ["UpdateTicket", { id: issueId, input: { assigneeId: viewerId } }, "write"]);
});

test("Linear guards membership, status, URLs, and GraphQL failures", async () => {
  const foreign = fixture({ issue: { ...issue, team: { id: id(200) } } });
  await assert.rejects(foreign.source.get(issue.identifier), { kind: "missing" });
  await assert.rejects(foreign.source.assign(issue.identifier), { kind: "missing" });
  assert.equal(foreign.calls.some(call => call[2] === "write"), false);
  const offsite = fixture({ issue: { ...issue, url: "https://linear.app.example.test/issue" } });
  assert.equal((await offsite.source.get(issue.identifier)).url, null);
  const duplicate = fixture({ states: [{ id: stateId, name: "Done" }, { id: id(10), name: "Done" }] });
  await assert.rejects(duplicate.source.move(issue.identifier, "Done"), /unambiguous/);
  await assert.rejects(duplicate.source.move(issue.identifier, "x".repeat(201)), /200 characters/);
  await assert.rejects(duplicate.source.list({ scope: "all" }), /mine or team/);
  assert.equal(duplicate.calls.some(call => call[2] === "write"), false);
  await assert.rejects(fixture({ success: false }).source.assign(issue.identifier), /did not update/);
  const rate = fixture({ envelope: () => ({ errors: [{ message: "Private details", extensions: { code: "RATELIMITED" } }] }) });
  await assert.rejects(rate.source.checkAuth(), { kind: "rate", message: /rate limit/ });
});

test("Linear bounds list pages and rejects repeated or stalled cursors", async () => {
  const batched = fixture({
    pages: after => page(Array.from({ length: 100 }, (_, i) => ({ ...issue, identifier: `ENG-${i + (after ? 101 : 1)}` })), after ? "third" : "second"),
  });
  assert.equal((await batched.source.list({ scope: "team" })).length, 200);
  assert.deepEqual(batched.calls.map(call => call[1].after), [null, "second"]);
  for (const pages of [() => page([issue], "repeat"), () => page([], "empty")]) {
    await assert.rejects(fixture({ pages }).source.list({ scope: "team" }), { kind: "invalid-response" });
  }
});

test("Linear reads linked PRs with the list and paginates comments for a selected ticket", async () => {
  const pr = { url: "https://github.com/o/r/pull/42", metadata: { branch: "eng-123-example", status: "draft" } };
  const comment = { id: id(300), body: "## Context", createdAt: "2026-12-01T00:00:00Z", user: { name: "Dev" } };
  const { source, calls } = fixture({ pages: () => page([{ ...issue, attachments: { nodes: [pr, { url: "https://github.com/o/r/issues/9" }] } }]),
    comments: after => after ? page([{ ...comment, id: id(301), body: "Follow-up" }]) : page([comment], "next") });
  const [listed] = await source.list({ scope: "team" });
  assert.deepEqual(listed.pullRequests, [{ number: 42, url: pr.url, repository: "github.com/o/r", ref: "#", branch: "eng-123-example", state: "OPEN", fromTracker: true }]);
  assert.deepEqual(calls.map(([name]) => name), ["Tickets"]);
  const first = await source.details(issue.identifier);
  assert.equal(first.ticket.body, issue.description);
  assert.deepEqual(first.comments, [{ id: comment.id, body: comment.body, createdAt: comment.createdAt, author: "Dev" }]);
  assert.equal(first.next, "next");
  assert.equal((await source.details(issue.identifier, first.next)).comments[0].body, "Follow-up");
  assert.equal(calls.at(-1)[1].after, "next");
  const foreign = fixture({ issue: { ...issue, team: { id: id(399) } } });
  await assert.rejects(foreign.source.details(issue.identifier), { kind: "missing" });
});
