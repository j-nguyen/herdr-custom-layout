import { View, div } from "gpui-kit";
import { addConnection, createIntegrationsStore, setConnection } from "./integrations.mjs";
import { createTrackerHttp } from "./source-http.mjs";
import { createSources } from "./sources.mjs";
import { buildBoard, createLinksStore, pendingWritebacks, updateLinkedTicket } from "./board.mjs";

const expect = (condition, message) => { if (!condition) throw new Error(message); };
const files = new Map();
const disk = {
  dir: "/dummy",
  read: async path => files.get(path) ?? null,
  write: async (path, value, expected) => {
    expect((files.get(path) ?? null) === expected, "Stale fixture write");
    files.set(path, value);
  },
};
const integration = createIntegrationsStore(disk);
await integration.change(data => addConnection(data, "jira"));
await integration.change(data => setConnection(data, "jira-1", { edition: "data-center" }));
await integration.change(data => setConnection(data, "jira-1", { credentialPath: "/dummy/jira.json", projectKey: "TEAM" }));
const saved = await integration.change(data => setConnection(data, "jira-1", { issueTypeId: "1" }));
const connection = saved.connections[0];
expect(connection.edition === "data-center" && connection.issueTypeId === "1", "QuickJS settings edit failed");

const status = "Ready for verification by the release management team";
let ticketStatus = "Open", moves = 0;
const trackerHttp = createTrackerHttp({
  appHome: () => "/dummy",
  exec: async (program, argv, options) => {
    expect(program === "python3" && argv[0] === "-I" && argv[1] === "/dummy/mods/pull-request/tracker-http.py", "Wrong tracker helper");
    expect(options.on === null && options.timeout === 20000, "Tracker helper must run locally");
    const { credentialPath, provider, method, route, body } = JSON.parse(argv[2]);
    expect(provider === "jira:data-center" && credentialPath === "/dummy/jira.json", "Wrong connection metadata");
    let data;
    if (route.endsWith("/myself")) data = { name: "fixture", displayName: "Fixture user" };
    else if (route.includes("/issue/TEAM-1?fields")) data = { key: "TEAM-1", fields: { project: { key: "TEAM" }, summary: "Example", status: { name: ticketStatus }, description: "Example\nbody" } };
    else if (route.endsWith("?expand=transitions.fields")) data = { transitions: [{ id: "9", to: { name: status } }] };
    else if (route.endsWith("/transitions") && method === "POST") {
      expect(body.transition.id === "9", "Wrong transition");
      moves++;
      ticketStatus = status;
      return { code: 0, stdout: JSON.stringify({ ok: false, kind: "network", message: "Fixture timeout" }) };
    } else throw new Error("Unexpected fixture route");
    return { code: 0, stdout: JSON.stringify({ ok: true, status: 200, siteUrl: "https://jira.example/jira", data }) };
  },
});
const source = createSources({ trackerHttp })(connection, { on: "remote.example", cwd: "/remote/repo" });
expect((await source.checkAuth()).name === "Fixture user", "Jira auth fixture failed");
expect((await source.get("TEAM-1")).url === "https://jira.example/jira/browse/TEAM-1", "Data Center lost its context path");

const store = createLinksStore(disk);
const repoKey = "remote-repo";
const item = { branch: "team-1-example", conn: "jira-1", key: "TEAM-1", column: "review", status };
try {
  await updateLinkedTicket({ store, repoKey, item, source, mode: "automatic", attempt: "native-attempt" });
  throw new Error("Expected an uncertain update");
} catch (error) { expect(error.kind === "network", "Wrong error for uncertain update"); }
const [claim] = pendingWritebacks((await store.load())[repoKey]);
expect(claim.status === status, "The pending writeback lost its exact target");
expect(await updateLinkedTicket({ store, repoKey, item: claim, source, mode: "check" }) === "reconciled", "Could not reconcile");
expect(moves === 1 && (await source.get("TEAM-1")).status === status, "The uncertain update replayed or lost its status");

const linear = { id: "linear" };
const pattern = "^[A-Z][A-Z0-9_]*-[1-9][0-9]*$";
const tickets = Array.from({ length: 200 }, (_, i) => ({ conn: linear, pattern, ticket: { key: `DEV-${i + 1}`, status: "Todo" } }));
const branches = ["dev-1-linked", ...Array.from({ length: 1049 }, (_, i) => `dev-${i + 300}-untracked`)];
const columns = buildBoard({ tickets, branches, prs: [] });
expect(columns.todo.length === 200 && columns.todo[0].branch === "dev-1-linked", "Large board did not match tickets and branches");
expect(Object.keys(columns).length === 4, "The board drew a column without tickets");

export default class TrackerFixture extends View {
  render() { return div().child("Native tracker fixture passed"); }
}
