import assert from "node:assert/strict";
import { test } from "node:test";
import { createTrackerHttp } from "./source-http.mjs";

const connection = { kind: "jira", edition: "data-center", credentialPath: "/local/tracker credentials.json", token: "ignore-me" };
const read = { method: "GET", route: "/rest/api/2/myself", operation: "read" };
const wrap = exec => createTrackerHttp({ appHome: () => "/native", exec });

test("runs the isolated helper locally and passes only allowed connection metadata", async () => {
  const http = wrap(async (cmd, [isolated, script, request], options) => {
    assert.deepEqual([cmd, isolated, script, options], ["python3", "-I", "/native/mods/pull-request/tracker-http.py", { on: null, timeout: 20000 }]);
    assert.deepEqual(JSON.parse(request), { credentialPath: connection.credentialPath, provider: "jira:data-center", ...read });
    return { code: 0, stdout: '{"ok":true,"status":200,"data":{"name":"viewer"},"siteUrl":"https://jira.example/jira"}' };
  });
  assert.deepEqual(await http(connection, read), { data: { name: "viewer" }, siteUrl: "https://jira.example/jira" });
});

test("rejects unsafe paths, discards raw output, and reports uncertain writes and rate limits", async () => {
  const fail = wrap(async () => { throw new Error("private text"); });
  await assert.rejects(fail({ ...connection, credentialPath: "relative" }, read), { kind: "validation" });
  await assert.rejects(fail(connection, { ...read, operation: "write" }), { kind: "network", message: /outcome is unknown/ });
  const bad = wrap(async () => ({ code: 0, stdout: "private data", stderr: "private data" }));
  await assert.rejects(bad(connection, read), { kind: "invalid-response", message: "The tracker returned an invalid response." });
  const rate = wrap(async () => ({ code: 0, stdout: '{"ok":false,"kind":"rate","message":"private data","status":429}' }));
  await assert.rejects(rate(connection, read), { kind: "rate", message: /rate limit/ });
});
