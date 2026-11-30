// A user-supplied program that speaks the tracker contract (D3):
//   list --scope mine|team -> JSON array, get KEY, move KEY STATUS, create --title T --body B; exit 0 = ok.
// The command is a program followed by arguments separated by spaces. It is never run through a shell.
import { normalizeList, normalizeTicket, parseJson, ran, templateUrl } from "./sources.mjs";

const KEY = "^[\\w][\\w.-]{0,63}$";

export function splitCommand(command) {
  const words = [...String(command ?? "").matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
  if (!words.length) throw new Error("Set the command for this tracker");
  return words;
}

export function commandSource(connection, { exec, cwd, on }) {
  const pattern = connection.keyPattern || KEY;
  const run = async (args) => {
    const [program, ...fixed] = splitCommand(connection.command);
    return ran(await exec(program, [...fixed, ...args], { cwd, on, timeout: 30000 }), program);
  };
  const urlOf = templateUrl(connection.urlTemplate);
  return {
    caps: { list: true, get: true, create: Boolean(connection.canCreate), move: true, assign: false },
    keyPattern: pattern,
    url: urlOf ?? (() => null),
    async list({ scope = "mine" } = {}) { return normalizeList(parseJson(await run(["list", "--scope", scope === "team" ? "team" : "mine"]), "The command"), { pattern, urlOf }); },
    async get(key) { return normalizeTicket(parseJson(await run(["get", key]), "The command"), { pattern, urlOf }); },
    async create({ title, body = "" }) { await run(["create", "--title", String(title), "--body", String(body)]); return {}; },
    async move(key, status) { await run(["move", key, status]); },
    async assign() { throw new Error("assign is not supported"); },
  };
}
