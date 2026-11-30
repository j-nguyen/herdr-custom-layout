// The personal Integrations file (D6, D15): connections, per-repo choices, status mapping, branch and PR settings.
// <D>/integrations.json is written with a stale-snapshot check. Tokens are never stored (D12): fields not listed
// here are dropped on every load and save. Imports nothing from herdr.
import { matchHost, parseRemotes } from "./hosts.mjs";

export const KINDS = { github: "GitHub", gitlab: "GitLab", local: "Local markdown folder", command: "Custom command" };
export const HOST_KINDS = ["github", "gitlab"];
const COLUMNS = ["todo", "progress", "review", "done"];
const text = (value, limit = 200) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, limit) : "";
const id = (value) => /^[\w-]{1,40}$/.test(value ?? "") ? value : null;

export const defaultBranch = () => ({ name: "{key}-{slug}", base: "", agent: "", footer: "Closes {key}" });
export const defaultStatus = () => ({ todo: "", progress: "", review: "", done: "", onStart: "", onPr: "", onMerge: "", writeBack: false, onlyOnStart: false });
export const defaultIntegrations = () => ({ version: 1, connections: [], repos: {}, statusMap: {}, branch: defaultBranch() });

/** Space ids change, so per-repo choices key on the machine and git common dir (D7). */
export const repoKeyOf = (on, commonDir) => JSON.stringify([on ?? null, commonDir]);

function connectionOf(raw) {
  const kind = KINDS[raw?.kind] ? raw.kind : null, cid = id(raw?.id);
  if (!kind || !cid) return null;
  const out = { id: cid, kind, role: HOST_KINDS.includes(kind) && raw.role === "host" ? "host" : raw.role === "tracker" || !HOST_KINDS.includes(kind) ? "tracker" : "both",
    name: text(raw.name, 60) || KINDS[kind] };
  for (const [field, limit] of [["host", 100], ["folder", 400], ["command", 400], ["keyPattern", 100], ["urlTemplate", 300], ["prefix", 16]]) {
    const value = text(raw[field], limit).trim();
    if (value) out[field] = value;
  }
  if (kind === "command" && raw.canCreate === true) out.canCreate = true;
  return out;
}

/** Cleans anything read from the file: unknown fields (a pasted token included) are dropped. */
export function normalize(raw) {
  const out = defaultIntegrations();
  const seen = new Set();
  for (const item of Array.isArray(raw?.connections) ? raw.connections : []) {
    const connection = connectionOf(item);
    if (connection && !seen.has(connection.id)) { seen.add(connection.id); out.connections.push(connection); }
  }
  for (const [key, repo] of Object.entries(raw?.repos && typeof raw.repos === "object" ? raw.repos : {})) {
    out.repos[key] = { tickets: (Array.isArray(repo?.tickets) ? repo.tickets : []).filter(c => seen.has(c)),
      scope: Object.fromEntries(Object.entries(repo?.scope ?? {}).filter(([c]) => seen.has(c)).map(([c, s]) => [c, text(s, 40)])),
      host: repo?.host === "none" || seen.has(repo?.host) ? repo.host : null };
  }
  for (const [cid, map] of Object.entries(raw?.statusMap && typeof raw.statusMap === "object" ? raw.statusMap : {})) {
    if (!seen.has(cid)) continue;
    const base = defaultStatus();
    for (const field of Object.keys(base)) base[field] = typeof base[field] === "boolean" ? map?.[field] === true : text(map?.[field], 200);
    out.statusMap[cid] = base;
  }
  const branch = defaultBranch();
  for (const field of Object.keys(branch)) if (typeof raw?.branch?.[field] === "string") branch[field] = text(raw.branch[field], 120);
  out.branch = branch;
  return out;
}

export const statusNames = (value) => String(value ?? "").split(",").map(name => name.trim()).filter(Boolean);

/** What the PR reader needs for one repository: its host setting and the connections. */
export function settingsFor(data, repoKey) {
  return { repo: data.repos[repoKey] ?? {}, connections: data.connections };
}

export function detectRepo(remotesOutput, connections = [], repoSettings = null) {
  const match = matchHost(parseRemotes(remotesOutput), repoSettings, connections);
  if (!match) return { host: null, hostname: null, trackers: [] };
  const trackers = connections.filter(c => c.kind === match.host.kind && (c.host || (match.host.kind === "github" ? "github.com" : "gitlab.com")).toLowerCase() === match.hostname).map(c => c.id);
  return { host: match.host.kind, hostname: match.hostname, trackers };
}

// ---- pure edits, used by the settings tab ----
const clone = (data) => structuredClone(data);
const uniqueId = (data, kind) => { let n = 1; while (data.connections.some(c => c.id === `${kind}-${n}`)) n++; return `${kind}-${n}`; };

export const addConnection = (data, kind) => {
  const next = clone(data), cid = uniqueId(next, kind);
  next.connections.push({ id: cid, kind, role: HOST_KINDS.includes(kind) ? "both" : "tracker", name: KINDS[kind] });
  return next;
};
export const removeConnection = (data, cid) => {
  const next = clone(data);
  next.connections = next.connections.filter(c => c.id !== cid);
  delete next.statusMap[cid];
  for (const repo of Object.values(next.repos)) {
    repo.tickets = repo.tickets.filter(c => c !== cid);
    delete repo.scope[cid];
    if (repo.host === cid) repo.host = null;
  }
  return next;
};
export const setConnection = (data, cid, patch) => {
  const next = clone(data);
  const at = next.connections.findIndex(c => c.id === cid);
  if (at >= 0) next.connections[at] = connectionOf({ ...next.connections[at], ...patch, id: cid, kind: next.connections[at].kind }) ?? next.connections[at];
  return next;
};
export const setRepo = (data, key, patch) => {
  const next = clone(data);
  next.repos[key] = { tickets: [], scope: {}, host: null, ...next.repos[key], ...patch };
  return next;
};
export const toggleRepoTracker = (data, key, cid) => {
  const repo = data.repos[key] ?? { tickets: [] };
  const tickets = repo.tickets.includes(cid) ? repo.tickets.filter(c => c !== cid) : [...repo.tickets, cid];
  return setRepo(data, key, { tickets });
};
export const setStatus = (data, cid, patch) => {
  const next = clone(data);
  next.statusMap[cid] = { ...defaultStatus(), ...next.statusMap[cid], ...patch };
  return next;
};
export const setBranch = (data, patch) => ({ ...clone(data), branch: { ...data.branch, ...patch } });

/**
 * `<D>/integrations.json`. `change(edit)` reads the file, applies `edit` to it and writes with the text it read as
 * `expected`. A stale write re-reads, re-applies the same edit and retries once; then it reports `onSaved` (which
 * bumps `shared("integrations.rev")`).
 */
export function createIntegrationsStore({ dir, read, write, onSaved = () => {} }) {
  const file = `${dir}/integrations.json`;
  const parse = (raw) => { try { return normalize(JSON.parse(raw ?? "null")); } catch { return defaultIntegrations(); } };
  return {
    file,
    async load() { return parse(await read(file)); },
    async change(edit) {
      for (let attempt = 0; ; attempt++) {
        const current = await read(file);
        const next = normalize(edit(parse(current)));
        try { await write(file, `${JSON.stringify(next, null, 2)}\n`, current); }
        catch (error) { if (attempt) throw error; continue; }
        onSaved(next);
        return next;
      }
    },
  };
}
