// Ticket trackers behind one interface (D3). Each adapter is a source-*.mjs file; only those run tracker CLIs
// or the custom command. Takes exec/file functions as parameters and imports nothing from herdr.
import { cleanText } from "./data.mjs";
import { webUrl } from "./actions.mjs";
import { githubSource } from "./source-github.mjs";
import { gitlabSource } from "./source-gitlab.mjs";
import { localSource } from "./source-local.mjs";
import { commandSource } from "./source-command.mjs";
import { linearSource } from "./source-linear.mjs";
import { jiraSource } from "./source-jira.mjs";
import { trackerError } from "./source-http.mjs";

export const CAPS = ["list", "get", "create", "move", "assign"];
const LIMIT = { key: 64, title: 200, body: 4000, status: 200, assignee: 80, label: 40 };
export const MAX_TICKETS = 200;
export const MAX_DISCOVERY = 500;
export const PAGE_SIZE = 100;
export const ALL_CAPS = Object.fromEntries(CAPS.map(name => [name, true]));

export function trackerScope(scope) {
  if (scope !== "mine" && scope !== "team") throw trackerError("validation", "Choose the mine or team ticket scope.");
  return scope;
}

export function trackerList(items) {
  if (!Array.isArray(items)) throw trackerError("invalid-response");
  return items;
}

export async function trackerPages(load, limit, first = null) {
  const items = [], seen = new Set([first]);
  let position = first;
  for (let page = 0; page < 10; page++) {
    const { values, next } = await load(position);
    const batch = trackerList(values);
    if (batch.length > PAGE_SIZE || (next !== null && (!batch.length || seen.has(next)))) throw trackerError("invalid-response");
    const room = limit - items.length;
    items.push(...batch.slice(0, room));
    if (next === null) return { items, truncated: batch.length > room };
    if (items.length >= limit) return { items, truncated: true };
    seen.add(next);
    position = next;
  }
  return { items, truncated: true };
}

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
export function normalizeTicket(raw, { pattern, urlOf, bodyLimit = LIMIT.body } = {}) {
  const key = String(raw?.key ?? "");
  if (!keyOk(key, pattern)) return null;
  const url = webUrl(raw.url) ?? (urlOf ? webUrl(urlOf(key)) : null);
  return { key, title: cap(raw.title, LIMIT.title), status: cap(raw.status, LIMIT.status), url,
    ...(typeof raw.statusType === "string" && { statusType: cap(raw.statusType, 40).toLowerCase() }),
    body: cap(raw.body, bodyLimit), assignee: cap(raw.assignee, LIMIT.assignee),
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

const ADAPTERS = { github: githubSource, gitlab: gitlabSource, local: localSource, command: commandSource, linear: linearSource, jira: jiraSource };

/**
 * `sourceFor(connection, { cwd, on })` → TicketSource. `deps` = { exec, read, write, trackerHttp }.
 * { kind, caps, keyPattern, url(key), list({scope}), get(key), details(key, after), create(f), move(key, status), assign(key), checkAuth?(), metadata?() }
 */
export function createSources(deps) {
  return function sourceFor(connection, ctx = {}) {
    const adapter = Object.hasOwn(ADAPTERS, connection?.kind) ? ADAPTERS[connection.kind] : null;
    if (!adapter) return null;
    const source = adapter(connection, { ...deps, ...ctx });
    const guard = (name) => async (...args) => {
      if (!source.caps[name]) throw new Error(`${connection.name || connection.kind} does not support ${name}`);
      return source[name](...args);
    };
    return { kind: connection.kind, id: connection.id, name: connection.name, caps: source.caps, keyPattern: source.keyPattern,
      ...(source.checkAuth && { checkAuth: source.checkAuth, metadata: source.metadata }),
      url: (key) => webUrl(source.url?.(key)) ?? null,
      list: guard("list"), get: async (key) => source.get(checkKey(key, source.keyPattern)),
      details: async (key, after = null) => {
        checkKey(key, source.keyPattern);
        if (!source.details) return { ticket: await source.get(key), comments: null, next: null };
        const page = await source.details(key, after);
        return { ...page, comments: page.comments.map(comment => ({ ...comment, body: cap(comment.body, 16000), author: cap(comment.author, LIMIT.assignee) })) };
      },
      create: guard("create"),
      move: async (key, status) => {
        checkKey(key, source.keyPattern);
        if (typeof status === "string" && status.length > LIMIT.status) throw trackerError("validation", "Tracker status names must be 200 characters or fewer.");
        return guard("move")(key, cap(status, LIMIT.status));
      },
      assign: async (key) => { checkKey(key, source.keyPattern); return guard("assign")(key); } };
  };
}
