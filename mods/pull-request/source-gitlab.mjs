// GitLab issues through `glab api`, run in the repository's folder.
import { normalizeList, normalizeTicket, parseJson, ran } from "./sources.mjs";

const KEY = "^\\d{1,9}$";
const ticketOf = (issue) => ({ key: String(issue.iid), title: issue.title, status: issue.state === "closed" ? "closed" : "opened", url: issue.web_url,
  body: issue.description, assignee: issue.assignees?.[0]?.username, labels: issue.labels });

export function gitlabSource(connection, { exec, cwd, on }) {
  const opts = { cwd, on, timeout: 20000 };
  const host = connection.host && connection.host !== "gitlab.com" ? ["--hostname", connection.host] : [];
  const api = async (path, ...extra) => ran(await exec("glab", ["api", ...host, ...extra, path], opts), "glab");
  return {
    caps: { list: true, get: true, create: true, move: true, assign: true },
    keyPattern: KEY,
    url: () => null,
    async list({ scope = "mine" } = {}) {
      const query = `state=all&per_page=100&scope=${scope === "mine" ? "assigned_to_me" : "all"}`;
      return normalizeList(parseJson(await api(`projects/:id/issues?${query}`), "glab").map(ticketOf), { pattern: KEY });
    },
    async get(key) { return normalizeTicket(ticketOf(parseJson(await api(`projects/:id/issues/${key}`), "glab")), { pattern: KEY }); },
    async create({ title, body = "" }) {
      const issue = parseJson(await api("projects/:id/issues", "-X", "POST", "-f", `title=${title}`, "-f", `description=${body}`), "glab");
      return { url: issue.web_url, key: String(issue.iid) };
    },
    async move(key, status) { await api(`projects/:id/issues/${key}`, "-X", "PUT", "-f", `state_event=${status === "done" || status === "closed" ? "close" : "reopen"}`); },
    async assign(key) {
      const user = parseJson(await api("user"), "glab");
      await api(`projects/:id/issues/${key}`, "-X", "PUT", "-F", `assignee_ids[]=${Number(user.id)}`);
    },
  };
}
