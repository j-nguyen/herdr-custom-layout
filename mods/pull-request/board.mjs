// The Tickets board groups tickets by their tracker status.
// Takes exec/file functions as parameters and imports nothing from herdr.
import { matchHost, parseRemotes } from "./hosts.mjs";
import { settingsFor, statusNames } from "./integrations.mjs";

export const POLL = 120000;
export const COLUMNS = [["todo", "To do"], ["progress", "In progress"], ["review", "In review"], ["done", "Done"]];
const DONE_NAMES = ["done", "closed", "merged", "resolved", "complete", "completed", "canceled", "cancelled", "duplicate"];
const REVIEW_NAMES = ["review", "in review", "code review", "in code review", "ready for review", "reviewing"];
const PROGRESS_NAMES = ["in progress", "doing", "started"];
const BASES = new Set(["main", "master", "develop", "trunk"]);
const prRank = (pr) => pr.state === "OPEN" ? 0 : pr.state === "MERGED" ? 1 : 2;
const preferPr = (a, b) => prRank(a) - prRank(b) || b.number - a.number;
export const canStartTicket = (entry) => !entry.branch && !entry.pr;

const unanchored = (pattern) => String(pattern ?? "^[\\w.-]+$").replace(/^\^/, "").replace(/\$$/, "");

function branchPattern(pattern) {
  try { return new RegExp(`(?<![A-Za-z0-9])(?:${unanchored(pattern)})(?![A-Za-z0-9])`, "gi"); }
  catch { return null; }
}

function indexTickets(tickets) {
  const patterns = new Map();
  for (const [order, { conn, ticket, pattern }] of tickets.entries()) {
    if (!patterns.has(pattern)) patterns.set(pattern, { regex: branchPattern(pattern), keys: new Map() });
    const { regex, keys } = patterns.get(pattern);
    if (!regex) continue;
    const key = ticket.key.toLowerCase();
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push({ id: `${conn.id}:${ticket.key}`, order });
  }
  return patterns;
}

function unlinkedTicketInBranch(branch, patterns, linkedTo) {
  let best;
  for (const { regex, keys } of patterns.values()) {
    if (!regex) continue;
    for (const match of branch.matchAll(regex)) {
      const candidates = keys.get(match[0].toLowerCase());
      const candidate = candidates?.find(item => !linkedTo.has(item.id));
      // Keep the first ticket in tracker order when a branch names several tickets.
      if (candidate && (!best || candidate.order < best.order)) best = candidate;
    }
  }
  return best?.id;
}

export function columnOf(ticket, map = {}) {
  const status = String(ticket.status ?? "").trim().toLowerCase();
  const names = (field) => statusNames(map[field]).map(name => name.toLowerCase());
  const mapped = ["done", "review", "progress", "todo"].find(column => names(column).includes(status));
  if (mapped) return mapped;
  if (["completed", "canceled", "duplicate"].includes(ticket.statusType) || (!names("done").length && DONE_NAMES.includes(status))) return "done";
  if (!names("review").length && REVIEW_NAMES.includes(status)) return "review";
  if (ticket.statusType === "started" || (!names("progress").length && PROGRESS_NAMES.includes(status))) return "progress";
  return "todo";
}

/**
 * Local branches and PRs provide context for tickets. A saved branch link takes precedence over the branch name.
 */
export function buildBoard({ tickets, branches, prs, links = {}, statusMap = {}, repositories = new Set() }) {
  const columns = Object.fromEntries(COLUMNS.map(([id]) => [id, []]));
  const byKey = new Map(tickets.map(entry => [`${entry.conn.id}:${entry.ticket.key}`, entry]));
  const patterns = indexTickets(tickets);
  const linkedTo = new Map(); // entry key -> {branch, pr}
  const prByBranch = new Map();
  for (const pr of prs) {
    const have = prByBranch.get(pr.branch);
    if (!have || preferPr(pr, have) < 0) prByBranch.set(pr.branch, pr);
  }
  const knownBranches = new Set([...branches, ...prByBranch.keys()]);
  const savedBranches = new Set();
  for (const branch of knownBranches) {
    const saved = links[branch];
    if (!saved) continue;
    const id = `${saved.conn}:${saved.key}`;
    if (!byKey.has(id)) continue;
    savedBranches.add(branch);
    if (!linkedTo.has(id)) linkedTo.set(id, { branch, pr: prByBranch.get(branch), saved: true });
  }
  for (const branch of knownBranches) {
    if (savedBranches.has(branch)) continue;
    const hit = unlinkedTicketInBranch(branch, patterns, linkedTo);
    if (hit && !linkedTo.has(hit)) linkedTo.set(hit, { branch, pr: prByBranch.get(branch) });
  }
  for (const entry of tickets) {
    const id = `${entry.conn.id}:${entry.ticket.key}`, link = linkedTo.get(id);
    const column = columnOf(entry.ticket, statusMap[entry.conn.id]);
    const attached = entry.ticket.pullRequests?.filter(pr => repositories.has(pr.repository) && (!link?.saved || !pr.branch || pr.branch === link.branch));
    const pr = link?.pr ?? attached?.sort(preferPr)[0] ?? null;
    const branch = pr?.branch ?? link?.branch ?? null;
    columns[column].push({ conn: entry.conn.id, ticket: entry.ticket, branch, pr, column });
  }
  return columns;
}

/** When enabled, a PR event can move its ticket once. */
export function writeBacks(columns, statusMap = {}, links = {}) {
  const plan = [];
  const active = Object.values(columns).flat().filter(entry => entry.column !== "done");
  for (const entry of active) {
    const map = statusMap[entry.conn];
    if (entry.pr?.state !== "OPEN" || entry.pr.fromTracker || !entry.branch || !map?.writeBack || map.onlyOnStart || !statusNames(map.onPr).length) continue;
    const target = statusNames(map.onPr)[0];
    if (["review", "done"].includes(links[entry.branch]?.column) || links[entry.branch]?.writeback || entry.ticket.status?.toLowerCase() === target.toLowerCase()) continue;
    plan.push({ conn: entry.conn, key: entry.ticket.key, branch: entry.branch, status: target, column: "review" });
  }
  for (const entry of active) {
    const map = statusMap[entry.conn], target = statusNames(map?.onMerge)[0];
    if (entry.pr?.state !== "MERGED" || entry.pr.fromTracker || !entry.branch || !map?.writeBack || map.onlyOnStart || !target) continue;
    if (links[entry.branch]?.column === "done" || links[entry.branch]?.writeback) continue;
    if (entry.ticket.status?.toLowerCase() === target.toLowerCase()) continue;
    plan.push({ conn: entry.conn, key: entry.ticket.key, branch: entry.branch, status: target, column: "done" });
  }
  return plan;
}

/** What other copies of the mod (the ticket panel) may read about the board's tickets, as plain data. */
export const shareable = (columns) => Object.values(columns).flat().filter(entry => entry.ticket).map(entry => ({
  conn: entry.conn, key: entry.ticket.key, title: entry.ticket.title, status: entry.ticket.status, url: entry.ticket.url, branch: entry.branch,
  column: entry.column, pr: entry.pr ? { number: entry.pr.number, url: entry.pr.url, state: entry.pr.state, ref: entry.pr.ref } : null }));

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
  const result = await exec("git", ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], { ...options, timeout: 15000 });
  if (result.code !== 0) throw new Error("Could not list branches");
  return result.stdout.split("\n").map(ref => /^(?:refs\/heads\/|refs\/remotes\/[^/]+\/)(.+)$/.exec(ref.trim())?.[1])
    .filter(branch => branch && branch !== "HEAD");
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
  const needsPrs = repo.host !== "none" && trackers.some(({ id }) => {
    const map = config.statusMap[id];
    return map?.writeBack && !map.onlyOnStart && (statusNames(map.onPr).length || statusNames(map.onMerge).length);
  });
  const remotes = trackers.length && repo.host !== "none" ? await exec("git", ["remote", "-v"], { ...opts, timeout: 15000 }) : null;
  const remotesFound = remotes?.code === 0 ? parseRemotes(remotes.stdout) : [];
  const match = needsPrs && remotes?.code === 0 ? matchHost(remotesFound, repo, connections) : null;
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
  const repositories = new Set(remotesFound.map(remote => remote.repository).filter(Boolean));
  const columns = buildBoard({ tickets: tracked, branches: branches.filter(name => name !== base && !BASES.has(name)), prs, links: linksFor(links, repoKey), statusMap: config.statusMap, repositories });
  return { kind: "ok", repoKey, folder, commonDir, repoName: commonDir.replace(/\/\.git\/?$/, "").split("/").filter(Boolean).pop() || "repo", columns, errors, trackers, host: match?.host.kind ?? null, canCreate: trackers.some(c => sourceFor(c, opts)?.caps.create) };
}
