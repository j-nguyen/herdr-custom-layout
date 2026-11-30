// The Tickets board (D8): tickets from the repo's trackers, placed in columns by what exists for them.
// Takes exec/file functions as parameters and imports nothing from herdr.
import { matchHost, parseRemotes } from "./hosts.mjs";
import { settingsFor, statusNames } from "./integrations.mjs";

export const POLL = 120000;
export const COLUMNS = [["todo", "To do"], ["progress", "In progress"], ["review", "In review"], ["done", "Done"], ["untracked", "Untracked"]];
const DONE_WORDS = ["done", "closed", "merged", "resolved", "complete", "completed"];
const BASES = new Set(["main", "master", "develop", "trunk"]);

const unanchored = (pattern) => String(pattern ?? "^[\\w.-]+$").replace(/^\^/, "").replace(/\$$/, "");

/** The ticket a branch name mentions: the first word-like token that is a known key. */
export function keyInBranch(branch, keys, pattern) {
  let re;
  try { re = new RegExp(`(?<![A-Za-z0-9])(?:${unanchored(pattern)})(?![A-Za-z0-9])`, "gi"); } catch { return null; }
  const known = new Map(keys.map(key => [key.toLowerCase(), key]));
  for (const match of branch.matchAll(re)) {
    const key = known.get(match[0].toLowerCase());
    if (key) return key;
  }
  return null;
}

/** Which column a ticket belongs in. A linked open PR beats a linked branch; the tracker's own status decides the rest. */
export function columnOf(ticket, map = {}, { branch, pr } = {}) {
  const status = String(ticket.status ?? "").toLowerCase();
  const names = (field) => statusNames(map[field]).map(name => name.toLowerCase());
  if (names("done").includes(status) || (!names("done").length && DONE_WORDS.includes(status))) return "done";
  if (pr?.state === "MERGED") return "done";
  if (pr && pr.state !== "CLOSED") return "review";
  if (branch) return "progress";
  if (names("review").includes(status)) return "review";
  if (names("progress").includes(status)) return "progress";
  return "todo";
}

/**
 * Columns from tickets, local branches and open PRs. A branch is linked by its name, or by an entry in
 * ticket-links.json (`links[branch] = {conn, key}`), which wins.
 */
export function buildBoard({ tickets, branches, prs, links = {}, statusMap = {} }) {
  const columns = Object.fromEntries(COLUMNS.map(([id]) => [id, []]));
  const byKey = new Map(tickets.map(entry => [`${entry.conn.id}:${entry.ticket.key}`, entry]));
  const linkedTo = new Map(); // entry key -> {branch, pr}
  const claimed = new Set();
  // A branch can have several PRs over time: an open one wins, then a merged one, then the newest.
  const rank = (pr) => pr.state === "OPEN" ? 0 : pr.state === "MERGED" ? 1 : 2;
  const prByBranch = new Map();
  for (const pr of prs) {
    const have = prByBranch.get(pr.branch);
    if (!have || rank(pr) < rank(have) || (rank(pr) === rank(have) && (pr.number ?? 0) > (have.number ?? 0))) prByBranch.set(pr.branch, pr);
  }
  for (const branch of new Set([...branches, ...prByBranch.keys()])) {
    let hit = links[branch] && byKey.has(`${links[branch].conn}:${links[branch].key}`) ? `${links[branch].conn}:${links[branch].key}` : null;
    if (!hit) {
      for (const entry of tickets) {
        if (keyInBranch(branch, [entry.ticket.key], entry.pattern) && !linkedTo.has(`${entry.conn.id}:${entry.ticket.key}`)) { hit = `${entry.conn.id}:${entry.ticket.key}`; break; }
      }
    }
    if (hit) { claimed.add(branch); if (!linkedTo.has(hit)) linkedTo.set(hit, { branch, pr: prByBranch.get(branch) }); }
  }
  for (const entry of tickets) {
    const id = `${entry.conn.id}:${entry.ticket.key}`, link = linkedTo.get(id);
    const column = columnOf(entry.ticket, statusMap[entry.conn.id], link);
    columns[column].push({ conn: entry.conn.id, ticket: entry.ticket, branch: link?.branch ?? null, pr: link?.pr ?? null, column });
  }
  // Merged and closed PRs only matter when a ticket is linked to them.
  for (const [branch, pr] of prByBranch) if (!claimed.has(branch) && pr.state === "OPEN") columns.untracked.push({ branch, pr, column: "untracked" });
  for (const branch of branches) if (!claimed.has(branch) && !prByBranch.has(branch)) columns.untracked.push({ branch, pr: null, column: "untracked" });
  return columns;
}

/** Tickets that just reached "In review" and whose tracker should hear about it, once each (F3, Q2). */
export function writeBacks(columns, statusMap = {}, links = {}) {
  const plan = [];
  for (const entry of columns.review) {
    const map = statusMap[entry.conn];
    if (!entry.pr || !entry.branch || !map?.writeBack || map.onlyOnStart || !statusNames(map.onPr).length) continue;
    const target = statusNames(map.onPr)[0];
    if (links[entry.branch]?.column === "review" || links[entry.branch]?.writeback || entry.ticket.status === target) continue;
    plan.push({ conn: entry.conn, key: entry.ticket.key, branch: entry.branch, status: target, column: "review" });
  }
  // A PR that merged (by the panel's merge, auto-merge, the queue, or by hand) moves its ticket on, once.
  for (const entry of columns.done) {
    const map = statusMap[entry.conn], target = statusNames(map?.onMerge)[0];
    if (entry.pr?.state !== "MERGED" || !entry.branch || !map?.writeBack || map.onlyOnStart || !target) continue;
    if (links[entry.branch]?.column === "done" || links[entry.branch]?.writeback) continue;
    const settled = [...statusNames(map.done), target].map(name => name.toLowerCase());
    if (settled.includes(String(entry.ticket.status).toLowerCase())) continue;
    plan.push({ conn: entry.conn, key: entry.ticket.key, branch: entry.branch, status: target, column: "done" });
  }
  return plan;
}

/** What other copies of the mod (the ticket panel) may read about the board's tickets, as plain data. */
export const shareable = (columns) => Object.values(columns).flat().filter(entry => entry.ticket).map(entry => ({
  conn: entry.conn, key: entry.ticket.key, title: entry.ticket.title, status: entry.ticket.status, url: entry.ticket.url, branch: entry.branch,
  column: entry.column, pr: entry.pr ? { number: entry.pr.number, url: entry.pr.url, state: entry.pr.state } : null }));

/** Tickets a branch could be linked to: the ones with no branch yet, matching a search by key or title. */
export function linkCandidates(columns, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  return Object.values(columns).flat().filter(entry => entry.ticket && !entry.branch && entry.column !== "done")
    .filter(entry => !needle || `${entry.ticket.key} ${entry.ticket.title}`.toLowerCase().includes(needle)).slice(0, 8);
}

export const markMoved = (links, { branch, conn, key, column = "review" }) => ({ ...links, [branch]: { conn, key, column } });

export function linkBranch(links, branch, conn, key) {
  if (!/^[\w./-]{1,200}$/.test(branch) || branch.startsWith("-")) throw new Error("Invalid branch name");
  const linked = links[branch];
  if (linked?.writeback) {
    if (linked.conn !== conn || linked.key !== key) throw new Error("Resolve the pending tracker update before linking another ticket.");
    return links;
  }
  return { ...links, [branch]: { conn, key, column: linked?.column ?? "" } };
}

export const linksFor = (all, repoKey) => all?.[repoKey] ?? {};
export const withLinks = (all, repoKey, links) => ({ ...(all ?? {}), [repoKey]: links });

export function pendingWritebacks(links) {
  return Object.entries(links).flatMap(([branch, link]) => link?.writeback ? [{
    branch, conn: link.conn, key: link.key, column: link.writeback.column, status: link.writeback.target, attempt: link.writeback.attempt,
  }] : []);
}

const sameLink = (link, item) => link?.conn === item.conn && link?.key === item.key;
const ownsWriteback = (link, item) => Boolean(link?.writeback) && sameLink(link, item) &&
  link.writeback.attempt === item.attempt && link.writeback.target === item.status && link.writeback.column === item.column;

/** Check, reserve and acknowledge a branch update through the links file's stale-write check. */
export async function updateLinkedTicket({ store, repoKey, item, source, mode, attempt }) {
  const changeBranch = async edit => {
    const all = await store.change(all => {
      const links = linksFor(all, repoKey);
      const changed = edit(links, links[item.branch]);
      return changed === links ? all : withLinks(all, repoKey, changed);
    });
    return linksFor(all, repoKey)[item.branch];
  };
  const acknowledge = move => changeBranch((links, link) => ownsWriteback(link, move) ? markMoved(links, move) : links);
  if (mode !== "automatic") {
    const current = linksFor(await store.load(), repoKey)[item.branch];
    if (!ownsWriteback(current, item)) return "unchanged";
    const ticket = await source.get(item.key);
    if (!ticket) throw new Error("Could not read the current ticket status.");
    if (ticket.status === item.status) {
      await acknowledge(item);
      return "reconciled";
    }
    if (mode !== "retry") return "needs-review";
  }
  const claim = await changeBranch((links, link) => {
    if (mode === "retry" ? !ownsWriteback(link, item) : link && (!sameLink(link, item) || link.writeback || link.column === item.column)) return links;
    const next = { conn: item.conn, key: item.key, column: link?.column ?? "",
      writeback: { target: item.status, column: item.column, attempt } };
    return { ...links, [item.branch]: next };
  });
  const move = { ...item, attempt };
  if (!ownsWriteback(claim, move)) return "unchanged";
  await source.move(item.key, item.status);
  await acknowledge(move);
  return "moved";
}

/** The ticket-links file (<D>/ticket-links.json), written with a stale-snapshot check and one retry. */
export function createLinksStore({ dir, read, write }) {
  const file = `${dir}/ticket-links.json`;
  const parse = (raw) => { try { const value = JSON.parse(raw ?? "{}"); return value && typeof value === "object" ? value : {}; } catch { return {}; } };
  return {
    file,
    async load() { return parse(await read(file)); },
    async change(edit) {
      for (let attempt = 0; ; attempt++) {
        const current = await read(file);
        const parsed = parse(current);
        const next = edit(parsed);
        if (next === parsed) return next;
        try { await write(file, `${JSON.stringify(next)}\n`, current); return next; }
        catch (error) { if (attempt) throw error; }
      }
    },
  };
}

export async function readBranches(exec, options) {
  const result = await exec("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads"], { ...options, timeout: 15000 });
  if (result.code !== 0) throw new Error("Could not list branches");
  return result.stdout.split("\n").map(name => name.trim()).filter(Boolean);
}

/**
 * Reads everything the board shows for one repository. `sourceFor` makes a TicketSource from a connection;
 * `hosts` are the review hosts. Tracker failures are reported per tracker and never hide the rest.
 */
export async function loadBoard({ exec, sourceFor, hosts, config, links, ctx }) {
  const top = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: ctx.cwd, on: ctx.on, timeout: 15000 });
  if (top.code !== 0) return { kind: "remote" };
  const [folder, commonDir] = top.stdout.split("\n").map(line => line.trim());
  const opts = { cwd: folder, on: ctx.on };
  const repoKey = JSON.stringify([ctx.on ?? null, commonDir]);
  const { repo, connections } = settingsFor(config, repoKey);
  const trackers = (repo.tickets ?? []).map(id => connections.find(c => c.id === id)).filter(Boolean);
  const errors = [];
  const remotes = await exec("git", ["remote", "-v"], { ...opts, timeout: 15000 });
  const match = remotes.code === 0 ? matchHost(parseRemotes(remotes.stdout), repo, connections) : null;
  const [branches, prs, lists] = await Promise.all([
    readBranches(exec, opts).catch(() => []),
    match ? hosts[match.host.kind].list(opts, { hostname: match.hostname }).catch((error) => { errors.push({ name: "Pull requests", message: String(error.message ?? error) }); return []; }) : [],
    Promise.all(trackers.map(async (connection) => {
      const source = sourceFor(connection, opts);
      try {
        const tickets = await source.list({ scope: repo.scope?.[connection.id] || "mine" });
        return tickets.map(ticket => ({ conn: connection, ticket, pattern: source.keyPattern }));
      } catch (error) { errors.push({ name: connection.name, message: String(error.message ?? error) }); return []; }
    })),
  ]);
  const base = config.branch.base;
  const tracked = lists.flat();
  const columns = buildBoard({ tickets: tracked, branches: branches.filter(name => name !== base && !BASES.has(name)), prs, links: linksFor(links, repoKey), statusMap: config.statusMap });
  return { kind: "ok", repoKey, folder, commonDir, repoName: commonDir.replace(/\/\.git\/?$/, "").split("/").filter(Boolean).pop() || "repo", columns, errors, trackers, host: match?.host.kind ?? null, canCreate: trackers.some(c => sourceFor(c, opts)?.caps.create) };
}
