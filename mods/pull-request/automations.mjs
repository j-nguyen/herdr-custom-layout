// Automations (D13, D14): a prompt for an agent or a command, run by hand or on a cron schedule, with a short history.
// Takes hc/run/exec/sleep and file functions as parameters and imports nothing from herdr.
import { sendArgs, worktreeAgents, idle } from "./actions.mjs";
import { createWorktree } from "./start.mjs";

export const HISTORY = 50;
export const LOG_LINES = 200;
// Herdr stops any `hc` call that takes more than 30 s, so each wait asks for much less and is repeated.
export const WAIT_SECONDS = 20;
const KEEP_POLL = 250;
const KEEP_POLLS = 20;
export const TICK = 30000;
const WAIT_ERRORS = 5;
const WAIT_PAUSE = 5000;
const CRON_LIMIT = 200;

// ---- cron: minute hour day-of-month month day-of-week, local time ----
const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function field(text, [min, max]) {
  const out = new Set();
  for (const part of String(text).split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Invalid schedule field "${part}"`);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!(step >= 1)) throw new Error("A schedule step must be 1 or more");
    let [from, to] = m[1] === "*" ? [min, max] : m[1].includes("-") ? m[1].split("-").map(Number) : [Number(m[1]), m[2] === undefined ? Number(m[1]) : max];
    if (from < min || to > max || from > to) throw new Error(`"${part}" is outside ${min}-${max}`);
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return out;
}

/** Parses five cron fields: `*`, lists, ranges, steps, day-of-week 0 or 7 for Sunday. */
export function parseCron(expression) {
  const parts = String(expression ?? "").trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("A schedule has five fields: minute hour day month weekday");
  const [minute, hour, dom, month, dow] = parts.map((part, i) => field(part, FIELDS[i]));
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return { minute, hour, dom, month, dow, hourAny: parts[1].startsWith("*"), domAny: parts[2].startsWith("*"), dowAny: parts[4].startsWith("*") };
}

const dayMatches = (cron, date) => {
  const byDom = cron.dom.has(date.getDate()), byDow = cron.dow.has(date.getDay());
  return cron.month.has(date.getMonth() + 1) && (cron.domAny || cron.dowAny ? byDom && byDow : byDom || byDow);
};

// The same test on a wall-clock time held in a Date's UTC fields (used for times that were skipped).
const wallMatches = (cron, wall) => {
  const byDom = cron.dom.has(wall.getUTCDate()), byDow = cron.dow.has(wall.getUTCDay());
  return cron.month.has(wall.getUTCMonth() + 1) && (cron.domAny || cron.dowAny ? byDom && byDow : byDom || byDow) &&
    cron.hour.has(wall.getUTCHours()) && cron.minute.has(wall.getUTCMinutes());
};

/** The first minute after `after` (a Date or ms) that the schedule names, or null within 5 years. */
export function nextFire(cron, after) {
  const base = typeof after === "number" ? after : after.getTime();
  // Steps are in epoch milliseconds, so a clock that goes back an hour can never take the search backwards.
  let ms = Math.floor(base / 60000) * 60000 + 60000;
  const limit = ms + 5 * 366 * 86400000;
  while (ms < limit) {
    const at = new Date(ms);
    // When the clocks go forward, a time inside the skipped hour never happens. Like Vixie cron, such a job runs
    // once, right after the jump.
    const before = new Date(ms - 60000).getTimezoneOffset(), now = at.getTimezoneOffset();
    if (now < before) {
      const wallBefore = ms - 60000 - before * 60000;
      for (let k = 1; k <= before - now; k++) if (wallMatches(cron, new Date(wallBefore + k * 60000))) return ms;
    }
    if (!dayMatches(cron, at)) {
      const midnight = new Date(ms);
      midnight.setDate(midnight.getDate() + 1);
      midnight.setHours(0, 0, 0, 0);
      ms = Math.max(midnight.getTime(), ms + 60000);
      continue;
    }
    if (!cron.hour.has(at.getHours())) { ms += (60 - at.getMinutes()) * 60000; continue; }
    if (!cron.minute.has(at.getMinutes())) { ms += 60000; continue; }
    // A job pinned to an hour runs once in an hour that repeats when the clocks go back (an hourly "*" job runs through it).
    const earlier = new Date(ms - 3600000);
    if (!cron.hourAny && earlier.getHours() === at.getHours() && earlier.getMinutes() === at.getMinutes() && earlier.getDate() === at.getDate()) { ms += 60000; continue; }
    return ms;
  }
  return null;
}

// ---- the personal files ----
const text = (value, limit) => typeof value === "string" ? value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, limit) : "";
const WHERE = /^(?:space|worktree:[a-z0-9][\w./-]{0,100}|new-worktree:[a-z0-9][\w./-]{0,100})$/i;

export function normalizeAutomation(raw) {
  const id = /^[\w-]{1,40}$/.test(raw?.id ?? "") ? raw.id : null;
  const kind = raw?.kind === "command" ? "command" : raw?.kind === "prompt" ? "prompt" : null;
  if (!id || !kind) return null;
  let trigger = "manual";
  // The stored text is what was checked: nothing is cut after parsing, and an over-long schedule is refused.
  if (typeof raw.trigger?.cron === "string" && raw.trigger.cron.trim()) {
    const cron = text(raw.trigger.cron, CRON_LIMIT + 1).trim();
    try { if (cron.length > CRON_LIMIT) throw new Error("too long"); parseCron(cron); trigger = { cron }; } catch { /* a bad schedule stays manual */ }
  }
  const out = { id, name: text(raw.name, 60).trim() || id, kind, repo: text(raw.repo, 400), folder: text(raw.folder, 400), on: typeof raw.on === "string" ? text(raw.on, 80) : null,
    where: WHERE.test(raw.where ?? "") ? raw.where : "space", trigger, overlap: raw.overlap === "queue" ? "queue" : "skip",
    closeOnSuccess: raw.closeOnSuccess === true, notify: raw.notify !== false };
  if (kind === "prompt") { out.agent = text(raw.agent, 40); out.prompt = text(raw.prompt, 8000); } else out.command = text(raw.command, 2000);
  if (raw.paused === true) out.paused = true;
  if (typeof raw.note === "string" && raw.note.trim()) out.note = text(raw.note, 200).trim();
  return out;
}

export const normalizeAutomations = (list) => {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(normalizeAutomation).filter(item => item && !seen.has(item.id) && seen.add(item.id));
};

/** `<D>/automations.json` and `<D>/automation-runs.json`, written with a stale-snapshot check and one retry. */
export function createAutomationStore({ dir, read, write }) {
  const files = { automations: `${dir}/automations.json`, runs: `${dir}/automation-runs.json` };
  const parse = (raw, fallback) => { try { const value = JSON.parse(raw ?? "null"); return value ?? fallback; } catch { return fallback; } };
  async function change(file, fallback, edit) {
    for (let attempt = 0; ; attempt++) {
      const current = await read(file);
      const next = edit(parse(current, fallback));
      try { await write(file, `${JSON.stringify(next)}\n`, current); return next; }
      catch (error) { if (attempt) throw error; }
    }
  }
  return {
    files,
    async load() { return normalizeAutomations(parse(await read(files.automations), [])); },
    save: (edit) => change(files.automations, [], list => normalizeAutomations(edit(normalizeAutomations(list)))),
    async loadRuns() { const runs = parse(await read(files.runs), {}); return runs && typeof runs === "object" ? runs : {}; },
    /** Adds a run to an automation's history, keeping the last 50. */
    addRun: (id, entry) => change(files.runs, {}, runs => ({ ...runs, [id]: [...(runs[id] ?? []), entry].slice(-HISTORY) })),
    setTick: (at) => change(files.runs, {}, runs => ({ ...runs, _tick: at })),
    async writeLog(id, n, body) {
      const path = `${dir}/automation-logs/${id}-${n % HISTORY}.log`;
      const current = await read(path);
      await write(path, `${String(body).split("\n").slice(-LOG_LINES).join("\n")}\n`, current);
      return path;
    },
    readLog: (path) => read(path),
  };
}

// ---- when to run ----
const asCron = (automation) => automation.trigger?.cron ? parseCron(automation.trigger.cron) : null;

/** Automations whose schedule fell in (from, to]: the ones to run now, or at startup the ones that were missed. */
export function dueBetween(automations, from, to) {
  return automations.filter(item => !item.paused && asCron(item)).filter(item => {
    const at = nextFire(asCron(item), from);
    return at !== null && at <= to;
  }).map(item => item.id);
}

export function nextRuns(automations, now) {
  return Object.fromEntries(automations.filter(item => !item.paused && asCron(item)).map(item => [item.id, nextFire(asCron(item), now)]));
}

/** `skip` drops a run that overlaps one in progress; `queue` holds one. */
export function overlapDecision(automation, { running, queued }) {
  if (!running) return "start";
  if (automation.overlap === "queue") return queued ? "drop" : "queue";
  return "skip";
}

// ---- running ----
const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const DAY = 86400000;

function parseWorktrees(output) {
  return String(output).split("\n\n").map(block => {
    const path = /^worktree (.+)$/m.exec(block)?.[1], branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    return path ? { path, branch } : null;
  }).filter(Boolean);
}

/**
 * One command run: a terminal in a tab (`hc run --bg` + `terminal.keep`), then `hc wait --json` looped past
 * each timeout until the terminal ends (a run is not cut off at the 180 s default).
 */
export async function runCommand({ automation, folder, n, hc, run, sleep, known, now = Date.now, maxMs = DAY }) {
  const started = now();
  const name = `${slug(automation.name).slice(0, 24)}-${n}`.replace(/^-/, "r");
  const args = ["run", "--bg", "--no-parent", "--json", "--name", name, "--cwd", folder, ...automation.on ? ["--on", automation.on] : [], "--", "sh", "-c", automation.command];
  const launched = await hc(args);
  if (launched.code !== 0) throw new Error((launched.stderr || launched.stdout || "could not start").trim().slice(0, 200));
  const terminal = JSON.parse(launched.stdout).address;
  // From here on the terminal exists, so whatever goes wrong is reported with it and never looks like a failed start.
  try { return await follow(); } catch (error) {
    return { terminal, status: "lost", ms: now() - started, note: String(error?.message ?? error).slice(0, 200) };
  }

  async function follow() {
    // The window learns of a new terminal a moment after `hc run` returns; keeping it before that fails silently.
    for (let i = 0; known && i < KEEP_POLLS && !known(terminal); i++) await sleep(KEEP_POLL);
    run("terminal.keep", { terminal, place: "tab" });
    return watch();
  }

  async function watch() {
  let errors = 0;
  for (;;) {
    // The host kills an `hc` call after 30 s and rejects it; that is an error to wait out like any other.
    let waited;
    try { waited = await hc(["wait", "--json", "--timeout", String(WAIT_SECONDS), terminal]); }
    catch (error) { waited = { code: 1, stdout: "", stderr: String(error?.message ?? error) }; }
    let info;
    try { info = JSON.parse(waited.stdout); } catch { info = null; }
    if (info?.error?.kind === "not_found") return { terminal, status: "lost", ms: now() - started, note: "The terminal went away" };
    // Any other error reply (the core is busy, a machine is unreachable) is waited out, not spun on.
    if (info?.error || (waited.code !== 0 && !info?.ended)) {
      if (++errors >= WAIT_ERRORS) return { terminal, status: "lost", ms: now() - started, note: String(info?.error?.message ?? waited.stderr ?? "hc wait failed").trim().slice(0, 200) || "hc wait failed" };
      await sleep(WAIT_PAUSE);
      continue;
    }
    errors = 0;
    // Only the program ending finishes the run; a status word, matched output or a message does not.
    if (info?.ended === true && (info.reason === "exit" || typeof info.exit_code === "number" || info.signal)) {
      const code = info.exit_code, ok = code === 0;
      const note = ok ? "" : typeof code === "number" ? `Exited with ${code}` : info.signal ? `Ended by signal ${info.signal}` : "Ended without an exit code";
      return { terminal, status: ok ? "ok" : "failed", exit: code ?? null, ms: now() - started, note };
    }
    if (now() - started > maxMs) return { terminal, status: "timeout", ms: now() - started, note: "Still running after 24 hours" };
    if (!info) await sleep(1000);
  }
  }
}

/**
 * A prompt run: to the worktree's agent when one is there, else a new tab (or space) with the agent and the prompt.
 * `new-worktree:<base>` creates a fresh worktree first. Returns what happened.
 */
/** The folder an automation runs in: the repo, one of its worktrees, or a fresh worktree made for this run (D10). */
export async function placeFor({ automation, n, exec, directory, repoName }) {
  if (automation.where.startsWith("new-worktree:")) {
    const branch = `auto-${slug(automation.name).slice(0, 30)}-${n}`;
    return { branch, folder: await createWorktree(exec, { folder: automation.folder, on: automation.on, directory, repoName, branch, base: automation.where.slice(13) }) };
  }
  if (automation.where.startsWith("worktree:")) {
    const branch = automation.where.slice(9);
    const list = await exec("git", ["worktree", "list", "--porcelain"], { cwd: automation.folder, on: automation.on, timeout: 20000 });
    const match = parseWorktrees(list.stdout).find(item => item.branch === branch);
    if (!match) throw Object.assign(new Error(`No worktree on branch ${branch}`), { gone: true });
    return { branch, folder: match.path };
  }
  return { branch: null, folder: automation.folder };
}

export async function runPrompt({ automation, n, hc, run, exec, spaces, panes, agents, harnesses, directory, repoName, now = Date.now }) {
  const started = now();
  const program = harnesses.find(item => item.key === automation.agent) ?? harnesses[0];
  if (!program) throw new Error("No agent is installed to run this prompt");
  const { folder, branch } = await placeFor({ automation, n, exec, directory, repoName });
  const space = spaces.find(item => item.folder === folder && (item.machine ?? null) === (automation.on ?? null));
  const running = space ? worktreeAgents(agents, panes, space.id, { folder, branch: branch ?? space.branch }).filter(agent => agent.program?.key === program.key) : [];
  const target = running.find(idle);
  if (target) {
    const result = await hc(sendArgs(target.address, automation.prompt));
    if (result.code !== 0) throw new Error((result.stderr || result.stdout || "send failed").trim().slice(0, 200));
    return { terminal: target.address, status: "sent", ms: now() - started, note: `Sent to ${program.name}` };
  }
  if (running.length && !target) throw new Error(`${program.name} is busy in that worktree`);
  const name = automation.name;
  if (space) run("tab.new", { space: space.id, name, folder, argv: program.run, task: automation.prompt, focus: false });
  else run("space.new", { name, folder, argv: program.run, task: automation.prompt, focus: false, ...automation.on ? { machine: automation.on } : {} });
  return { terminal: null, status: "started", ms: now() - started, note: `Started ${program.name}` };
}

/** Last lines of a command's terminal, kept as the run's log. */
export async function readRunLog(hc, terminal) {
  const result = await hc(["read", terminal, "--lines", String(LOG_LINES)]);
  return result.code === 0 ? result.stdout : "";
}
