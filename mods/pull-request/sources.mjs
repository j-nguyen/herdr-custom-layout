// Ticket trackers behind one interface (D3). Each adapter is a source-*.mjs file; only those run tracker CLIs
// or the custom command. Takes exec/file functions as parameters and imports nothing from herdr.
import { cleanText } from "./data.mjs";
import { webUrl } from "./actions.mjs";
import { githubSource } from "./source-github.mjs";
import { gitlabSource } from "./source-gitlab.mjs";
import { localSource } from "./source-local.mjs";
import { commandSource } from "./source-command.mjs";

export const CAPS = ["list", "get", "create", "move", "assign"];
const LIMIT = { key: 64, title: 200, body: 4000, status: 40, assignee: 80, label: 40 };
export const MAX_TICKETS = 200;

/** A key must match the tracker's pattern, never start with "-" and hold no spaces or control characters. */
export function keyOk(key, pattern) {
  if (typeof key !== "string" || !key || key.length > LIMIT.key || key.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(key)) return false;
  try { return new RegExp(pattern ?? "^[\\w.-]+$").test(key); } catch { return false; }
}

export function checkKey(key, pattern) {
  if (!keyOk(key, pattern)) throw new Error(`"${cleanText(key).slice(0, 40)}" is not a valid ticket key`);
  return key;
}

const cap = (value, limit) => cleanText(value).slice(0, limit);

/** One tracker item in the shape the board draws. Every string is cleaned and capped; the URL must be http(s). */
export function normalizeTicket(raw, { pattern, urlOf } = {}) {
  const key = String(raw?.key ?? "");
  if (!keyOk(key, pattern)) return null;
  const url = webUrl(raw.url) ?? (urlOf ? webUrl(urlOf(key)) : null);
  return { key, title: cap(raw.title, LIMIT.title), status: cap(raw.status, LIMIT.status), url,
    body: cap(raw.body, LIMIT.body), assignee: cap(raw.assignee, LIMIT.assignee),
    labels: (Array.isArray(raw.labels) ? raw.labels : []).slice(0, 10).map(label => cap(label, LIMIT.label)).filter(Boolean) };
}

export function normalizeList(items, options) {
  if (!Array.isArray(items)) throw new Error("The tracker did not return a list");
  return items.slice(0, MAX_TICKETS).map(item => normalizeTicket(item, options)).filter(Boolean);
}

export function ran(result, what) {
  if (result.code === 0) return result.stdout;
  throw new Error((cleanText(result.stderr || result.stdout).trim() || `${what} exited ${result.code}`).slice(0, 300));
}

export function parseJson(text, what) {
  try { return JSON.parse(text); } catch { throw new Error(`${what} did not return JSON`); }
}

/** Expands `{key}` in a connection's URL template. */
export const templateUrl = (template) => template ? (key) => template.replaceAll("{key}", encodeURIComponent(key)) : undefined;

const ADAPTERS = { github: githubSource, gitlab: gitlabSource, local: localSource, command: commandSource };

/**
 * `sourceFor(connection, { cwd, on })` → TicketSource. `deps` = { exec, read, write }.
 * { kind, caps, keyPattern, url(key), list({scope}), get(key), create(f), move(key, status), assign(key) }
 */
export function createSources(deps) {
  return function sourceFor(connection, ctx = {}) {
    const adapter = ADAPTERS[connection?.kind];
    if (!adapter) return null;
    const source = adapter(connection, { ...deps, ...ctx });
    const guard = (name) => async (...args) => {
      if (!source.caps[name]) throw new Error(`${connection.name || connection.kind} does not support ${name}`);
      return source[name](...args);
    };
    return { kind: connection.kind, id: connection.id, name: connection.name, caps: source.caps, keyPattern: source.keyPattern,
      url: (key) => webUrl(source.url?.(key)) ?? null,
      list: guard("list"), get: async (key) => source.get(checkKey(key, source.keyPattern)),
      create: guard("create"),
      move: async (key, status) => { checkKey(key, source.keyPattern); return guard("move")(key, cap(status, LIMIT.status)); },
      assign: async (key) => { checkKey(key, source.keyPattern); return guard("assign")(key); } };
  };
}
