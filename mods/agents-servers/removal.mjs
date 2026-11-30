// Background worktree removal, as pure logic: no herdr or gpui imports, so `node --test` runs it.
// Every Herdr or machine call goes through the `ops` the caller injects (the pr.mjs pattern);
// removal.js wires the real ones.
//
// A job is { on, top, main, repo, branch, space, name, consent, id, trash, phase, error, failed, ... }.
// Phases: queued -> checking -> closing -> trashing -> pruning -> deleting -> (job deleted).
// `confirm` and `error` wait for the user. Each phase is saved before its work starts.

export const REMOVING_KEY = "worktrees.removing";
const CLOSE_WAIT_STEPS = 200; // x 50 ms: the 10 s the shipped dialog waited for terminals to stop
const RM_TIMEOUT = 600000;
const RM_ATTEMPTS = 6;

// Shipped worktree mod's `git`: { ok, out, err }. `exec` is herdr's.
export const gitOver = (exec, on) => async (cwd, args, timeout) => {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
};

// One at a time per key (a repo), in order; a failed one doesn't stop the next.
export function makeSerial() {
  const chains = new Map();
  return (key, fn) => {
    const prev = chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn);
    chains.set(key, next.catch(() => {}));
    return next;
  };
}

// Starts each runnable job once: `spawn(body)` runs `body(cx)`, which calls `start(job, cx)`, in the background. A job whose
// runner threw stays marked as running (until the copy restarts), so render never loops on it.
export function makeRunner({ jobs, spawn, start }) {
  const running = new Set();
  return {
    running,
    ensure() {
      for (const job of Object.values(jobs() ?? {})) {
        if (running.has(job.id) || !resumePhase(job.phase)) continue;
        running.add(job.id);
        spawn(async (cx) => {
          try { await start(job, cx); running.delete(job.id); } catch {}
        });
      }
    },
  };
}

// The hidden folder beside `top` that it is renamed to before it is deleted.
export function trashFor(top, id) {
  const clean = top.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return { top: clean, trash: `${clean.slice(0, cut)}/.${clean.slice(cut + 1)}.herdr-trash-${id}` };
}

// The trash path is part of the job once `top` is known, so it is persisted long before the `mv`.
// A job may start from only its space and `folder` (the menu's Remove worktree): `checking` then
// finds the checkout, its repo and trash. No consent: any risk asks on the row first.
export function newJob({ on, top, main, repo, branch, space, name, consent, folder }, id) {
  return {
    on: on ?? null, top: null, trash: null, main: main ?? null, repo: repo ?? null, branch: branch ?? "", space, name: name ?? "",
    folder: folder ?? null,
    consent: { dirty: Boolean(consent?.dirty), unpushed: [...(consent?.unpushed ?? [])] },
    id, phase: "queued", error: null, failed: null,
    ...(top ? trashFor(top, id) : {}),
  };
}

// What the row says when a job stops to ask: what removing it now would lose.
export function riskText(risk) {
  const parts = [];
  if (risk.dirty) parts.push("Uncommitted changes");
  if (risk.unpushed?.length) parts.push(`Unpushed commits in ${risk.unpushed.join(", ")}`);
  return parts.join(" · ") || "It has changed";
}

// The repo a folder belongs to: its main checkout and name, and whether the folder is itself a
// linked worktree. `repo` is the key spaces.js uses ([machine, git common dir]). null outside git.
export async function repoOf(git, folder, on = null) {
  const top = await git(folder, ["rev-parse", "--show-toplevel"]);
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  // A bare repo hidden beside its worktrees (<project>/.bare) is named after its project.
  const parts = main.split("/"), name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
  return { top: top.out, main, name, linked: main !== top.out, repo: JSON.stringify([on ?? null, common.out]) };
}

// The submodule repos git keeps for a checkout (nested ones too, checked out or not): { name, dir, pinned }.
async function modules(git, gitDir, config, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"]);
  if (!keys.ok) return out; // no .gitmodules, or no submodules in it
  // -z: "key\nvalue" records ended by NUL, so names and paths may hold spaces.
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"])).ok) continue; // never checked out
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`]);
    // Names are only unique within their parent: nested ones carry its name.
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"])).ok) await modules(git, dir, ["--blob", "HEAD:.gitmodules"], out, `${parent + name}/`);
  }
  return out;
}

// The worktree's submodules, and the names of those with commits that exist nowhere else: not on a
// remote, and not the commit the parent pins.
async function submodules(git, top) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"]);
  if (!gitDir.ok) throw new Error(gitDir.err || "git rev-parse failed.");
  const mods = await modules(git, gitDir.out, ["--file", `${top}/.gitmodules`]);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])]);
    if (!local.ok) throw new Error(local.err || `Couldn't check submodule ${m.name}.`);
    if (local.out) unpushed.push(m.name);
  }
  return { mods: mods.map((m) => m.name), unpushed };
}

// What removing `top` would lose: { dirty, mods (submodule names), unpushed (submodule names) }.
export async function readRisk(git, top) {
  const status = await git(top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"]);
  if (!status.ok) throw new Error(status.err || "git status failed.");
  const { mods, unpushed } = await submodules(git, top);
  return { dirty: status.out !== "", mods, unpushed };
}

// Why `top` can't go (locked), from `git worktree list --porcelain`; null when it isn't locked.
export function lockOf(listOut, top) {
  const checkout = listOut.split(/\n\n+/).map((record) => record.split("\n")).find(([path]) => path === `worktree ${top}`);
  const lock = checkout?.find((field) => field === "locked" || field.startsWith("locked "));
  if (!lock) return null;
  return lock === "locked" ? "This worktree is locked." : `This worktree is locked: ${lock.slice(7)}`;
}

const lists = (listOut, top) => listOut.split(/\n\n+/).some((record) => record.split("\n")[0] === `worktree ${top}`);

// Risk that appeared since the user consented.
export function changedSince(consent, risk) {
  return (risk.dirty && !consent.dirty) || risk.unpushed.some((name) => !consent.unpushed.includes(name));
}

export function unionConsent(consent, risk) {
  return { dirty: consent.dirty || risk.dirty, unpushed: [...new Set([...consent.unpushed, ...risk.unpushed])] };
}

// Where a job starts when a copy of the sidebar picks it up: queued..trashing begin again at
// checking (a re-run is harmless: top gone jumps on to pruning), pruning and deleting go on.
// null: it waits for the user (confirm, error) or is done.
export function resumePhase(phase) {
  if (phase === "pruning" || phase === "deleting") return phase;
  if (["queued", "checking", "closing", "trashing"].includes(phase)) return "checking";
  return null;
}

const timedOut = (x) => x?.timedOut === true || /time(d)?[ -]?out/i.test(String(x?.message ?? x?.stderr ?? ""));
const messageOf = (e) => String(e?.message ?? e).replace(/^Error: /, "");

// Runs one job to its end. `save(job)` stores it, `save(job, { remove: true })` deletes it.
// ops: { exec, exists(path, on), spaceOpen(id), closeSpace(job) -> terminal addresses, live(addresses),
//        sleep(ms), serial(key, fn) }. `exec` is herdr's. Returns the job as last saved.
export async function runRemoval(job, ops, save) {
  let j = { ...job };
  const set = async (patch) => {
    j = { ...j, ...patch };
    await save(j);
  };
  const start = resumePhase(j.phase);
  if (!start) return j;
  const git = gitOver(ops.exec, j.on);
  const listing = () => git(j.main, ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"]);
  let phase = start, force = Boolean(j.force);
  try {
    for (;;) {
      await set({ phase, error: null, failed: null });
      if (phase === "checking") {
        if (!j.top) {
          // Started from the menu: find the checkout the space's folder is in.
          if (!j.folder) throw new Error("This space has no folder.");
          const found = await repoOf(git, j.folder, j.on);
          if (!found) throw new Error("This folder is not in a git repository.");
          if (!found.linked) throw new Error("This is the repository's main checkout, not a worktree.");
          const branch = await git(found.top, ["symbolic-ref", "-q", "--short", "HEAD"]);
          await set({ ...trashFor(found.top, j.id), main: found.main, repo: found.repo, branch: branch.ok ? branch.out : "" });
        }
        // top gone, trash or not: nothing to check, no git in it.
        if (!(await ops.exists(j.top, j.on))) { phase = "pruning"; continue; }
        const repo = await repoOf(git, j.top, j.on);
        if (!repo) throw new Error("This folder is not in a git repository.");
        if (!repo.linked) throw new Error("This is the repository's main checkout, not a worktree.");
        const lock = await ops.serial(j.repo, async () => {
          const list = await listing();
          if (!list.ok) throw new Error(list.err || "git worktree list failed.");
          return lockOf(list.out, j.top);
        });
        if (lock) throw new Error(lock);
        const risk = await readRisk(git, j.top);
        if (changedSince(j.consent, risk)) {
          await set({ phase: "confirm", risk, error: `${riskText(risk)}: removing it loses them.` });
          return j;
        }
        force = risk.dirty || risk.mods.length > 0;
        await set({ force });
        phase = "closing";
      } else if (phase === "closing") {
        if (ops.spaceOpen(j.space)) {
          const terminals = await ops.closeSpace(j);
          // Closing the space queues the kills: wait for its programs to stop writing.
          for (let i = 0; terminals.length && ops.live(terminals); i++) {
            if (i >= CLOSE_WAIT_STEPS) throw new Error("The space's terminals haven't stopped yet.");
            await ops.sleep(50);
          }
        }
        phase = "trashing";
      } else if (phase === "trashing") {
        let r = null;
        try { r = await ops.exec("mv", ["--", j.top, j.trash], { on: j.on }); } catch { r = null; }
        if (r) {
          if (r.code !== 0) throw new Error((r.stderr ?? "").trim() || "mv failed.");
          if (j.removedByGit) await set({ removedByGit: false });
        } else {
          // mv can't start here: the shipped command does the removal, and nothing is left to delete.
          await set({ removedByGit: true });
          const removed = await git(j.main, ["worktree", "remove", ...(force ? ["--force"] : []), j.top], RM_TIMEOUT);
          if (!removed.ok) throw new Error(removed.err || "git worktree remove failed.");
        }
        phase = "pruning";
      } else if (phase === "pruning") {
        await ops.serial(j.repo, async () => {
          const pruned = await git(j.main, ["worktree", "prune"]);
          if (!pruned.ok) throw new Error(pruned.err || "git worktree prune failed.");
          const list = await listing();
          if (!list.ok) throw new Error(list.err || "git worktree list failed.");
          if (lists(list.out, j.top)) throw new Error("git still lists the worktree after pruning.");
        });
        phase = "deleting";
      } else {
        if (!j.removedByGit) {
          for (let attempt = 0; ; attempt++) {
            let r;
            try { r = await ops.exec("rm", ["-rf", "--", j.trash], { on: j.on, timeout: RM_TIMEOUT }); }
            catch (e) {
              if (timedOut(e) && attempt < RM_ATTEMPTS - 1) continue;
              // rm can't start: done when there is nothing in the trash.
              if (!(await ops.exists(j.trash, j.on))) break;
              throw new Error(`Couldn't delete ${j.trash}: ${messageOf(e)}`);
            }
            if (timedOut(r) && attempt < RM_ATTEMPTS - 1) continue;
            if (r.code !== 0) throw new Error((r.stderr ?? "").trim() || "rm failed.");
            break;
          }
        }
        await save(j, { remove: true });
        return { ...j, phase: "done" };
      }
    }
  } catch (e) {
    await save({ ...j, phase: "error", error: messageOf(e), failed: phase });
    return { ...j, phase: "error", error: messageOf(e), failed: phase };
  }
}
