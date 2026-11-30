// Start a ticket (F2, D10): a new worktree and branch, a space (with an agent), then the tracker.
// The worktree comes from `git worktree add -b` so the base branch is the caller's choice. Takes `exec` and `run`
// as parameters and imports nothing from herdr.
import { statusNames } from "./integrations.mjs";
import { linkBranch } from "./board.mjs";

/** A short lowercase form of a title for branch names. */
export function slug(text, max = 40) {
  return String(text ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
}

/** `{key}-{slug}` filled in; the result is `[a-z0-9-]{1,60}`. */
export function branchName(template, key, title) {
  const filled = String(template || "{key}-{slug}").replaceAll("{key}", String(key).toLowerCase()).replaceAll("{slug}", slug(title));
  return filled.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

export function worktreePath(directory, repoName, branch) {
  return `${String(directory).replace(/\/+$/, "")}/${repoName}/${branch}`;
}

const bad = (message) => Object.assign(new Error(message), { reported: true });
const out = (result) => (result.stderr || result.stdout || "").trim().split("\n").slice(-2).join(" ").slice(0, 200);

/** Checks a branch name and base, and that the branch is free. Returns nothing or throws. */
export async function checkStart(exec, { folder, on, branch, base }) {
  const opts = { cwd: folder, on, timeout: 20000 };
  if (!/^[a-z0-9-]{1,60}$/.test(branch) || branch.startsWith("-")) throw bad("The branch name may use a to z, 0 to 9 and dashes only");
  if (!base || base.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(base)) throw bad("Choose a base branch");
  if ((await exec("git", ["check-ref-format", "--branch", branch], opts)).code !== 0) throw bad("That is not a valid branch name");
  const taken = await exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], opts);
  if (taken.code === 0) throw bad(`Branch ${branch} already exists`);
  if ((await exec("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], opts)).code !== 0) throw bad(`Base ${base} was not found`);
}

/** `git worktree add -b branch <dir>/<repo>/<branch> base`; resolves with the new folder. */
export async function createWorktree(exec, { folder, on, directory, repoName, branch, base }) {
  await checkStart(exec, { folder, on, branch, base });
  const path = worktreePath(directory, repoName, branch);
  const result = await exec("git", ["worktree", "add", "--no-track", "-b", branch, path, base], { cwd: folder, on, timeout: 60000 });
  if (result.code !== 0) throw bad(`git could not create the worktree: ${out(result)}`);
  return path;
}

/**
 * The steps of F2 in order: worktree, space with the agent, tracker move and assign, link. A failing tracker step
 * is reported alone and keeps the worktree and the agent. `steps` lists what happened, for the dialog.
 */
export async function startTicket({ exec, run, source, links, config, ticket, conn, repo, branch, base, directory, agent, task, move = true, assign = true }) {
  const steps = [];
  const step = async (id, label, work) => {
    try { const value = await work(); steps.push({ id, label, ok: true }); return value; }
    catch (error) { steps.push({ id, label, ok: false, error: String(error.message ?? error) }); return undefined; }
  };
  const path = await step("worktree", "worktree created", () => createWorktree(exec, { folder: repo.folder, on: repo.on, directory, repoName: repo.name, branch, base }));
  if (!path) return { steps, ok: false };
  const started = await step("space", agent ? `${agent.name} started in a new space` : "space opened", async () => {
    run("space.new", { name: `${ticket.key} ${String(ticket.title ?? "").slice(0, 40)}`.trim(), folder: path, ...repo.on ? { machine: repo.on } : {},
      ...agent?.run?.length ? { argv: agent.run, task } : {} });
    return true;
  });
  const map = config.statusMap?.[conn.id] ?? {};
  if (source) {
    const target = statusNames(map.onStart)[0];
    if (move && target && source.caps.move) await step("move", `moved to "${target}"`, () => source.move(ticket.key, target));
    if (assign && source.caps.assign) await step("assign", "assigned to you", () => source.assign(ticket.key));
  }
  await step("link", "branch linked to the ticket", () => links.change(all => ({ ...all, [repo.key]: linkBranch(all[repo.key] ?? {}, branch, conn.id, ticket.key) })));
  return { steps, ok: Boolean(started), path };
}
