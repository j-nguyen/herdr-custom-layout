// A folder of `<KEY>.md` files with front matter (`title`, `status`, `assignee`, `labels`), one per ticket.
import { normalizeList, normalizeTicket, ran } from "./sources.mjs";
import { safePath } from "./actions.mjs";

const KEY = "^[A-Za-z0-9][\\w.-]{0,39}$";

export function parseTicketFile(key, text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text ?? "");
  const fields = {};
  for (const line of (match?.[1] ?? "").split(/\r?\n/)) {
    const pair = /^([a-z]+):\s*(.*)$/i.exec(line);
    if (pair) fields[pair[1].toLowerCase()] = pair[2].trim();
  }
  return { key, title: fields.title || key, status: fields.status, assignee: fields.assignee, body: (match ? match[2] : text ?? "").trim(),
    labels: fields.labels ? fields.labels.split(",").map(label => label.trim()) : [] };
}

export function ticketFile(ticket) {
  const head = [["title", ticket.title], ["status", ticket.status], ["assignee", ticket.assignee], ["labels", (ticket.labels ?? []).join(", ")]]
    .filter(([, value]) => value).map(([name, value]) => `${name}: ${String(value).replace(/[\r\n]+/g, " ")}`);
  return `---\n${head.join("\n")}\n---\n${ticket.body ?? ""}\n`;
}

/**
 * Sets one front matter field and leaves every other byte of the file alone: the existing `name:` line is replaced,
 * or a new one is added before the closing `---`; a file with no front matter gets a small one in front.
 */
export function setField(text, name, value) {
  const line = `${name}: ${String(value).replace(/[\r\n]+/g, " ")}`;
  // The fields keep their own line ends; the new line is added after the last one.
  const match = /^(---\r?\n)((?:[\s\S]*?\r?\n)?)---(?=\r?\n|$)/.exec(text);
  if (!match) return `---\n${line}\n---\n${text}`;
  const [head, open, fields] = match;
  const eol = open.endsWith("\r\n") ? "\r\n" : "\n";
  const pattern = new RegExp(`^${name}:.*$`, "mi");
  const next = pattern.test(fields) ? fields.replace(pattern, line) : `${fields}${line}${eol}`;
  return `${open}${next}---${text.slice(head.length)}`;
}

export function localSource(connection, { exec, read, write }) {
  const folder = connection.folder;
  const path = (key) => {
    const file = `${key}.md`;
    if (!folder || !safePath(file)) throw new Error("Invalid ticket file");
    return `${folder.replace(/\/$/, "")}/${file}`;
  };
  const load = async (key) => parseTicketFile(key, await read(path(key)));
  const rewrite = async (key, name, value) => {
    const file = path(key), text = await read(file);
    if (text === null) throw new Error(`${key}.md does not exist`);
    await write(file, setField(text, name, value), text);
  };
  // The folder is on this computer (it is read and written here), so it is listed here too.
  const names = async () => ran(await exec("ls", ["-1", "--", folder], { timeout: 10000 }), "ls").split("\n");
  return {
    caps: { list: true, get: true, create: true, move: true, assign: true },
    keyPattern: KEY,
    url: () => null,
    async list() {
      if (!folder) throw new Error("Pick a folder for this tracker");
      const keys = (await names()).filter(name => name.endsWith(".md")).map(name => name.slice(0, -3)).slice(0, 200);
      const tickets = [];
      for (const key of keys) { try { tickets.push(await load(key)); } catch { /* skip an unreadable file */ } }
      return normalizeList(tickets, { pattern: KEY });
    },
    async get(key) { return normalizeTicket(await load(key), { pattern: KEY }); },
    async create({ title, body = "" }) {
      const prefix = connection.prefix || "T";
      const used = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)\\.md$`);
      const next = Math.max(0, ...(await names()).map(name => Number(used.exec(name)?.[1] ?? 0))) + 1;
      const key = `${prefix}-${next}`;
      await write(path(key), ticketFile({ title: String(title).slice(0, 200), status: "todo", body }), null);
      return { key };
    },
    async move(key, status) { await rewrite(key, "status", status); },
    async assign(key) { await rewrite(key, "assignee", "me"); },
  };
}
