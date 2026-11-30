// The personal Integrations file (D6, D15): connections, per-repo choices, status mapping, branch and PR settings.
// <D>/integrations.json is written with a stale-snapshot check. Tokens are never stored (D12): fields not listed
// here are dropped on every load and save. Imports nothing from herdr.
import { matchHost, parseRemotes } from "./hosts.mjs";

export const KINDS = { github: "GitHub", gitlab: "GitLab", linear: "Linear", jira: "Jira", local: "Local markdown folder", command: "Custom command" };
export const HOST_KINDS = ["github", "gitlab"];
export const API_TRACKERS = ["linear", "jira"];
export const JIRA_EDITIONS = { cloud: "Cloud", "data-center": "Data Center" };
export const validLinearId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const validJiraProject = value => typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value);
export const validJiraType = value => typeof value === "string" && /^[0-9]{1,32}$/.test(value);
export const validCredentialPath = value => typeof value === "string" && value.startsWith("/") && value.length <= 4096 && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const text = (value, limit = 200) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, limit) : "";
const id = (value) => /^[\w-]{1,40}$/.test(value ?? "") ? value : null;

export const defaultBranch = () => ({ name: "{key}-{slug}", base: "", agent: "", footer: "Closes {key}" });
export const defaultStatus = () => ({ todo: "", progress: "", review: "", done: "", onStart: "", onPr: "", onMerge: "", writeBack: false, onlyOnStart: false });
export const defaultIntegrations = () => ({ version: 1, connections: [], repos: {}, statusMap: {}, branch: defaultBranch() });

/** Space ids change, so per-repo choices key on the machine and git common dir (D7). */
export const repoKeyOf = (on, commonDir) => JSON.stringify([on ?? null, commonDir]);

function connectionOf(raw) {
  const kind = Object.hasOwn(KINDS, raw?.kind) ? raw.kind : null, cid = id(raw?.id);
  if (!kind || !cid) return null;
  const out = { id: cid, kind, role: HOST_KINDS.includes(kind) && raw.role === "host" ? "host" : raw.role === "tracker" || !HOST_KINDS.includes(kind) ? "tracker" : "both",
    name: text(raw.name, 60) || KINDS[kind] };
  if (API_TRACKERS.includes(kind)) {
    if (validCredentialPath(raw.credentialPath)) out.credentialPath = raw.credentialPath;
    if (kind === "linear") {
      if (validLinearId(raw.teamId)) out.teamId = raw.teamId;
      if (out.teamId && validLinearId(raw.projectId)) out.projectId = raw.projectId;
    } else {
      out.edition = raw.edition === "data-center" ? "data-center" : "cloud";
      if (validJiraProject(raw.projectKey)) out.projectKey = raw.projectKey;
      if (out.projectKey && validJiraType(raw.issueTypeId)) out.issueTypeId = raw.issueTypeId;
    }
    return out;
  }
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
  const trackerOnly = new Set();
  for (const item of Array.isArray(raw?.connections) ? raw.connections : []) {
    const connection = connectionOf(item);
    if (connection && !seen.has(connection.id)) {
      seen.add(connection.id);
      if (API_TRACKERS.includes(connection.kind)) trackerOnly.add(connection.id);
      out.connections.push(connection);
    }
  }
  for (const [key, repo] of Object.entries(raw?.repos && typeof raw.repos === "object" ? raw.repos : {})) {
    out.repos[key] = { tickets: (Array.isArray(repo?.tickets) ? repo.tickets : []).filter(c => seen.has(c)),
      scope: Object.fromEntries(Object.entries(repo?.scope ?? {}).filter(([c]) => seen.has(c)).map(([c, s]) => [c, text(s, 40)])),
      host: repo?.host === "none" || (seen.has(repo?.host) && !trackerOnly.has(repo.host)) ? repo.host : null };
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
// Settings contain JSON data only; Herdr's QuickJS runtime has no structuredClone.
const clone = (data) => JSON.parse(JSON.stringify(data));
const uniqueId = (data, kind) => { let n = 1; while (data.connections.some(c => c.id === `${kind}-${n}`)) n++; return `${kind}-${n}`; };

export const addConnection = (data, kind) => {
  const next = clone(data), cid = uniqueId(next, kind);
  const connection = connectionOf({ id: cid, kind });
  if (connection) next.connections.push(connection);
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
  if (at >= 0) {
    const current = next.connections[at];
    const updated = { ...current, ...patch, id: cid, kind: current.kind };
    if (current.kind === "jira" && updated.edition !== current.edition) {
      delete updated.credentialPath;
      delete updated.projectKey;
      delete updated.issueTypeId;
    }
    if (current.kind === "jira" && updated.projectKey !== current.projectKey) delete updated.issueTypeId;
    if (current.kind === "linear" && updated.teamId !== current.teamId) delete updated.projectId;
    next.connections[at] = connectionOf(updated) ?? current;
  }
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
