// GitHub issues through `gh`, run in the repository's folder.
import { normalizeList, normalizeTicket, parseJson, ran } from "./sources.mjs";

const FIELDS = "number,title,state,url,body,labels,assignees";
const KEY = "^\\d{1,9}$";

const ticketOf = (issue) => ({ key: String(issue.number), title: issue.title, status: String(issue.state ?? "").toLowerCase(), url: issue.url,
  body: issue.body, assignee: issue.assignees?.[0]?.login, labels: (issue.labels ?? []).map(label => label.name) });

export function githubSource(connection, { exec, cwd, on }) {
  const opts = { cwd, on, timeout: 20000 };
  const gh = async (argv) => ran(await exec("gh", argv, opts), "gh");
  return {
    caps: { list: true, get: true, create: true, move: true, assign: true },
    keyPattern: KEY,
    url: () => null,
    async list({ scope = "mine" } = {}) {
      const argv = ["issue", "list", "--state", "all", "--limit", "100", "--json", FIELDS, ...scope === "mine" ? ["--assignee", "@me"] : []];
      return normalizeList(parseJson(await gh(argv), "gh").map(ticketOf), { pattern: KEY });
    },
    async get(key) { return normalizeTicket(ticketOf(parseJson(await gh(["issue", "view", key, "--json", FIELDS]), "gh")), { pattern: KEY }); },
    async create({ title, body = "" }) {
      const out = await gh(["issue", "create", "--title", String(title), "--body", String(body)]);
      return { url: out.trim().split("\n").at(-1) };
    },
    // "done" closes the issue; any other status reopens it.
    async move(key, status) { await gh(["issue", status === "done" || status === "closed" ? "close" : "reopen", key]); },
    async assign(key) { await gh(["issue", "edit", key, "--add-assignee", "@me"]); },
  };
}
