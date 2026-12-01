// Code hosts behind one interface (D2). `github` wraps today's data.mjs/actions.mjs functions; `gitlab` is host-gitlab.mjs.
// Only this file and host-gitlab.mjs run gh/glab for pull requests. Takes `exec` as a parameter; imports nothing from herdr.
import { createReader, failureLines, ghFailure, noPullRequest, readMergeState } from "./data.mjs";
import { createArgs, mergeArgs } from "./actions.mjs";
import { GITLAB, createGitlab, remoteHostOf } from "./host-gitlab.mjs";

export const GITHUB = { kind: "github", name: "GitHub", noun: "pull request", ref: "#", createCommand: "gh pr create --draft" };
export const HOSTS = { github: GITHUB, gitlab: GITLAB };
const DEFAULTS = [["github.com", "github"], ["gitlab.com", "gitlab"]];

/** Returns the host and repository for each Git remote. */
export function parseRemotes(output) {
  const seen = new Set();
  const remotes = [];
  for (const line of String(output ?? "").split("\n")) {
    const [name, url] = line.split(/\s+/, 2);
    const host = remoteHostOf(url);
    if (!name || !host) continue;
    const path = /^(?:[a-z][\w+.-]*:\/\/(?:[^/@]+@)?[^/\s]+\/|[^/@\s]+@[^/:\s]+:)([\w.-]+(?:\/[\w.-]+)+)\/?$/i.exec(url)?.[1];
    const repository = path ? `${host}/${path.replace(/\.git$/i, "")}`.toLowerCase() : null;
    const key = `${name} ${host} ${repository}`;
    if (!seen.has(key)) { seen.add(key); remotes.push({ name, host, repository }); }
  }
  return remotes;
}

/**
 * Which host serves this repository, and on which host name: the repo's setting, then a connection that
 * matches a remote, then github.com, then gitlab.com. `{ host: "none" }` turns pull request features off.
 */
export function matchHost(remotes, repoSettings, connections = [], registry = HOSTS) {
  const hostConnections = connections.filter(c => registry[c.kind]);
  const hosts = (remotes ?? []).map(remote => remote.host);
  const setting = repoSettings?.host;
  if (setting === "none") return null;
  const chosen = setting && hostConnections.find(c => c.id === setting);
  if (chosen) return { host: registry[chosen.kind], hostname: chosen.host?.toLowerCase() || DEFAULTS.find(([, kind]) => kind === chosen.kind)[0] };
  const matching = hostConnections.find(c => c.host && hosts.includes(c.host.toLowerCase()));
  if (matching) return { host: registry[matching.kind], hostname: matching.host.toLowerCase() };
  const fallback = DEFAULTS.find(([name]) => hosts.includes(name));
  return fallback ? { host: registry[fallback[1]], hostname: fallback[0] } : null;
}

export const hostFor = (remotes, repoSettings, connections, registry = HOSTS) => matchHost(remotes, repoSettings, connections, registry)?.host ?? null;

export function createGithub(exec) {
  const read = createReader(exec);
  const opts = (data) => ({ cwd: data.folder, on: data.on, timeout: 20000 });
  const checked = (result) => {
    if (result.code === 0) return result;
    let reason;
    try { reason = JSON.parse(result.stdout).error?.message; } catch {}
    throw new Error((reason || result.stderr || result.stdout || `Process exited ${result.code}`).trim());
  };
  return {
    ...GITHUB,
    read,
    async branchPr(location, branch) {
      const result = await exec("gh", ["pr", "view", "--json", "number,url,headRefName,state", "--", branch], { ...location, timeout: 20000 });
      if (noPullRequest(result)) return null;
      checked(result);
      const pr = JSON.parse(result.stdout);
      return pr.headRefName === branch ? { number: pr.number, url: pr.url, state: pr.state, ref: "#" } : null;
    },
    async list(location) {
      const result = await exec("gh", ["pr", "list", "--author", "@me", "--state", "all", "--limit", "50", "--json", "number,title,url,headRefName,state"], { ...location, timeout: 20000 });
      checked(result);
      return JSON.parse(result.stdout).map(pr => ({ number: pr.number, branch: pr.headRefName, state: pr.state, url: pr.url, title: pr.title, summary: pr }));
    },
    /** The failing log lines of one check, or throws an error with `kind` "rate" or "auth". */
    async logs(check, data) {
      const args = ["run", "view", check.runId, "--repo", data.repo, "--log-failed"];
      if (check.jobId) args.push("--job", check.jobId);
      const result = await exec("gh", args, opts(data));
      if (result.code !== 0) throw Object.assign(new Error("Failed log unavailable"), { kind: ghFailure(result) });
      return failureLines(result.stdout);
    },
    async rerun(data, checks) {
      const ids = [...new Set(checks.map(c => c.runId).filter(Boolean))];
      for (const id of ids) checked(await exec("gh", ["run", "rerun", id, "--repo", data.repo, "--failed"], { cwd: data.folder, on: data.on }));
      return ids.length;
    },
    /** Re-reads the merge state, lets `verify(fresh)` refuse it, then merges. Returns gh's output. */
    async merge(data, action, verify = () => {}) {
      const fresh = await readMergeState(exec, data);
      verify(fresh);
      return checked(await exec("gh", mergeArgs(fresh, action), opts(data))).stdout;
    },
    async create(data) {
      const o = { cwd: data.folder, on: data.on, timeout: 60000 };
      const head = checked(await exec("git", ["symbolic-ref", "-q", "--short", "HEAD"], o));
      if (head.stdout.trim() !== data.branch) throw new Error("The current branch has changed. Refresh and try again.");
      checked(await exec("git", ["push", "-u", "--", data.remote, data.branch], o));
      checked(await exec("gh", createArgs(data), o));
    },
  };
}

export function createHosts(exec) {
  return { github: createGithub(exec), gitlab: createGitlab(exec) };
}

/**
 * Reads the pull or merge request for a location through whichever host serves the repository.
 * GitHub is tried first, as before, so GitHub repositories cost no extra calls; a remote it does not own
 * falls to `hostFor`. `settings(loc)` returns `{ repo, connections }` (the integrations file; none is today's behaviour).
 */
export function createReviewReader(exec, { settings = () => ({}), hosts = createHosts(exec) } = {}) {
  return async function read(location) {
    const { repo, connections = [] } = settings(location) ?? {};
    if (repo?.host === "none") return location.cwd ? { kind: "disabled" } : { kind: "folder" };
    const chosen = repo?.host ? matchHost([], repo, connections) : null;
    if (chosen?.host.kind === "gitlab") return hosts.gitlab.read(location, { hostname: chosen.hostname });
    const first = await hosts.github.read(location);
    if (first.kind !== "remote" || !first.folder) return first;
    const remotes = await exec("git", ["remote", "-v"], { cwd: first.folder, on: location.on, timeout: 20000 });
    if (remotes.code !== 0) return first;
    const match = matchHost(parseRemotes(remotes.stdout), repo, connections);
    return match?.host.kind === "gitlab" ? hosts.gitlab.read(location, { hostname: match.hostname }) : first;
  };
}

const CLI = { github: "gh", gitlab: "glab" };
const DEFAULT_NAME = { github: "github.com", gitlab: "gitlab.com" };

/** Whether `gh`/`glab` is signed in for a host. Sign-in itself happens in the CLI; no token passes through here. */
export async function authStatus(exec, kind, hostname, options = {}) {
  const cli = CLI[kind];
  if (!cli) return { state: "none", message: "" };
  try {
    const result = await exec(cli, ["auth", "status", "--hostname", hostname || DEFAULT_NAME[kind]], { ...options, timeout: 15000 });
    return result.code === 0 ? { state: "ok", message: "Signed in" } : { state: "out", message: `Not signed in. Run ${cli} auth login.` };
  } catch (error) {
    return /not found|no such file/i.test(String(error)) ? { state: "missing", message: `Install ${cli}` } : { state: "error", message: String(error.message ?? error).slice(0, 120) };
  }
}

export const loginCommand = (kind, hostname) => CLI[kind] ? [CLI[kind], "auth", "login", "--hostname", hostname || DEFAULT_NAME[kind]] : null;
