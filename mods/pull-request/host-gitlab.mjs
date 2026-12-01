// GitLab merge requests through `glab`, returning the same data shapes as the GitHub reader in data.mjs (D2).
// Takes `exec` as a parameter and imports nothing from herdr.
import { cleanText, summary } from "./data.mjs";

export const GITLAB = { kind: "gitlab", name: "GitLab", noun: "merge request", ref: "!", createCommand: "glab mr create --draft" };

const DEFAULT_HOST = "gitlab.com";
const STATE = { opened: "OPEN", locked: "OPEN", merged: "MERGED", closed: "CLOSED" };
const MERGE_STATE = { mergeable: "CLEAN", conflict: "DIRTY", need_rebase: "BEHIND", draft_status: "DRAFT", checking: "UNKNOWN", unchecked: "UNKNOWN" };
const TEMPLATE_PATHSPEC = ":(icase,glob).gitlab/merge_request_templates/*.md";

export const noMergeRequest = (r) => r.code !== 0 && /no merge requests? (?:found|available)|merge request.*not found|404/i.test(`${r.stderr}\n${r.stdout}`);

export function glabFailure(r) {
  const text = `${r.stderr}\n${r.stdout}`;
  if (/\b401\b|not logged in|unauthenticated|invalid.*token|authentication/i.test(text)) return "auth";
  if (/\b429\b|rate limit/i.test(text)) return "rate";
  return "error";
}

function failed(r) {
  return Object.assign(new Error((r.stderr || r.stdout).trim() || `glab exited ${r.code}`), { kind: glabFailure(r) });
}

const iso = (value) => Date.parse(value) || null;

const JOB = { success: "passed", skipped: "passed", failed: "failed", canceled: "failed", running: "running", pending: "running",
  created: "running", preparing: "running", scheduled: "running", waiting_for_resource: "running", manual: "other" };

/** Pipeline jobs, shaped like checksOf() output. `runId` is the job id: it is what the log and retry calls need. */
export function jobChecks(jobs = []) {
  return (jobs ?? []).map((job) => {
    const status = job.status === "failed" && job.allow_failure ? "other" : JOB[job.status] ?? "other";
    return { name: job.name || "Job", workflow: job.stage || "", url: job.web_url, status, outcome: String(job.status ?? "").toUpperCase(),
      startedAt: iso(job.started_at), completedAt: iso(job.finished_at), key: JSON.stringify([job.stage ?? "", job.name ?? ""]),
      runId: job.id === undefined ? undefined : String(job.id), jobId: undefined };
  });
}

const RUNNING = ["running", "pending", "created", "waiting_for_resource", "preparing", "scheduled"];

/**
 * How this merge request may be merged: the project's squash and merge-method settings, whether the signed-in user
 * can merge (Developer or above), and whether "merge when the pipeline succeeds" is possible right now.
 */
export function mergeSettings(project, mr) {
  const access = Math.max(project?.permissions?.project_access?.access_level ?? 0, project?.permissions?.group_access?.access_level ?? 0);
  // "always" forces squash, "never" forbids it, and otherwise the MR's own choice decides (default_on only pre-ticks it).
  const squash = project?.squash_option === "always" || (project?.squash_option !== "never" && mr?.squash === true);
  return { method: project?.merge_method === "ff" ? "REBASE" : squash ? "SQUASH" : "MERGE", canMerge: access >= 30,
    canAuto: RUNNING.includes((mr?.head_pipeline ?? mr?.pipeline)?.status), queue: false, queued: false };
}

/** A `glab mr view --output json` (or API) merge request in the shape the panel already draws. */
export function mergeRequestOf(mr) {
  const detail = mr.detailed_merge_status ?? "";
  const blocked = ["ci_still_running", "ci_must_pass", "not_approved", "discussions_not_resolved", "blocked_status", "external_status_checks", "jira_association_missing", "requested_changes", "approvals_syncing"];
  const approved = (mr.approved_by ?? []).map(entry => entry.user ?? entry);
  const reviewDecision = detail === "requested_changes" ? "CHANGES_REQUESTED"
    : mr.approved === true || (approved.length > 0 && detail !== "not_approved") ? "APPROVED" : detail === "not_approved" ? "REVIEW_REQUIRED" : "";
  return {
    number: mr.iid, url: mr.web_url, title: mr.title, state: STATE[mr.state] ?? "CLOSED",
    isDraft: Boolean(mr.draft ?? mr.work_in_progress), baseRefName: mr.target_branch, headRefName: mr.source_branch, headRefOid: mr.sha,
    reviewDecision,
    mergeStateStatus: MERGE_STATE[detail] ?? (blocked.includes(detail) ? "BLOCKED" : "UNKNOWN"),
    mergeable: mr.has_conflicts ? "CONFLICTING" : detail === "mergeable" ? "MERGEABLE" : "UNKNOWN",
    autoMergeRequest: mr.merge_when_pipeline_succeeds ? {} : null,
    detailedMergeStatus: detail, pipelineRunning: RUNNING.includes((mr.head_pipeline ?? mr.pipeline)?.status),
    author: { login: mr.author?.username }, changedFiles: Number(mr.changes_count) || 0, updatedAt: mr.updated_at,
    latestReviews: approved.map(user => ({ author: { login: user.username }, state: "APPROVED", submittedAt: mr.updated_at })),
    reviewRequests: (mr.reviewers ?? []).map(user => ({ login: user.username })),
    statusCheckRollup: [],
  };
}

/** Discussions from `projects/:id/merge_requests/:iid/discussions`, in the shape of commentsOf(). */
export function discussionComments(discussions, url) {
  return (discussions ?? []).flatMap((discussion) => {
    const notes = (discussion.notes ?? []).filter(note => !note.system);
    const first = notes[0], last = notes.at(-1);
    if (!first) return [];
    const thread = first.resolvable === true || first.type === "DiffNote";
    return [{ id: discussion.id, source: thread ? "review-thread" : "conversation", reviewState: thread ? "COMMENTED" : undefined,
      resolved: thread ? Boolean(first.resolved) : undefined, path: first.position?.new_path ?? first.position?.old_path,
      line: first.position?.new_line ?? undefined, author: first.author?.username, bot: first.author?.bot === true, body: first.body,
      url: url ? `${url}#note_${first.id}` : undefined, replyAuthor: last.author?.username, count: notes.length, createdAt: last.created_at }];
  });
}

export function createGitlab(exec) {
  const projects = new Map(), logins = new Map();
  const api = (hostname) => (path) => ["api", ...hostname === DEFAULT_HOST ? [] : ["--hostname", hostname], path];

  async function run(argv, opts) {
    try { return await exec("glab", argv, opts); }
    catch (e) {
      if (/not found|no such file/i.test(String(e))) throw Object.assign(new Error("Install GitLab CLI (glab)"), { kind: "missing" });
      throw e;
    }
  }

  async function read(location, { hostname = DEFAULT_HOST } = {}) {
    const { cwd, on } = location;
    if (!cwd) return { kind: "folder" };
    const args = { cwd, on, timeout: 20000 };
    const git = (argv) => exec("git", argv, args);
    const top = await git(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) return { kind: "remote" };
    const folder = top.stdout.replace(/\r?\n$/, "");
    args.cwd = folder;
    const [remotes, common, head] = await Promise.all([
      git(["remote", "-v"]), git(["rev-parse", "--path-format=absolute", "--git-common-dir"]), git(["symbolic-ref", "-q", "--short", "HEAD"]),
    ]);
    if (remotes.code !== 0) return { kind: "error", message: "Could not read git remotes" };
    const remoteNames = [...new Set(remotes.stdout.split("\n").map(line => line.split(/\s+/, 2)).filter(([, url]) => url && remoteHostOf(url) === hostname).map(([name]) => name))];
    if (!remoteNames.length) return { kind: "remote", folder };
    const branch = head.stdout.trim();
    if (!branch) return { kind: "branch", folder };
    const commonDir = common.code === 0 ? common.stdout.trim() : folder;
    const base = { folder, on, branch, commonDir, hostname, hostKind: "gitlab", host: GITLAB.name, noun: GITLAB.noun, ref: GITLAB.ref, createCommand: GITLAB.createCommand };
    const call = (path) => api(hostname)(path);
    const json = async (argv) => {
      const result = await run(argv, args);
      if (result.code !== 0) throw failed(result);
      return JSON.parse(result.stdout);
    };
    try {
      const key = JSON.stringify([on, commonDir, remotes.stdout, hostname]);
      let project = projects.get(key);
      if (!project) {
        project = await json(call("projects/:id"));
        projects.set(key, project);
      }
      const defaultBranch = project.default_branch;
      if (branch === defaultBranch) {
        const rows = await json(call("projects/:id/merge_requests?state=opened&scope=created_by_me&per_page=30"));
        return { ...base, kind: "default", rows: rows.map(mr => ({ ...summary({ number: mr.iid, state: STATE[mr.state] }, []), title: mr.title, url: mr.web_url, branch: mr.source_branch })) };
      }
      // glab works out the project and host from the repository it runs in, so no --repo (it would resolve against gitlab.com).
      const result = await run(["mr", "view", branch, "--output", "json"], args);
      if (noMergeRequest(result)) {
        const [dirty, push, fallback, templates] = await Promise.all([
          git(["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames"]),
          git(["config", "--get", `branch.${branch}.pushRemote`]), git(["config", "--get", "remote.pushDefault"]),
          git(["ls-files", "-z", "--", TEMPLATE_PATHSPEC]),
        ]);
        const pushRemote = [push.stdout.trim(), fallback.stdout.trim(), "origin", ...remoteNames].find(name => remoteNames.includes(name));
        const pushed = await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${pushRemote}/${branch}`]);
        let ahead = null;
        if (defaultBranch) {
          for (const ref of [`refs/remotes/${pushRemote}/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
            const count = await git(["rev-list", "--count", "HEAD", `^${ref}`, "--"]);
            if (count.code === 0) { ahead = Number(count.stdout.trim()); break; }
          }
        }
        return { ...base, kind: "empty", mergeBase: defaultBranch, ahead, pushed: pushed.code === 0, remote: pushRemote,
          dirty: dirty.code === 0 ? dirty.stdout.split("\0").filter(Boolean).length : null,
          templates: templates.code === 0 ? templates.stdout.split("\0").filter(Boolean).sort() : [] };
      }
      if (result.code !== 0) throw failed(result);
      const mr = JSON.parse(result.stdout);
      const pr = mergeRequestOf(mr);
      const repo = project.path_with_namespace;
      let checks = [];
      const pipeline = mr.head_pipeline ?? mr.pipeline;
      if (pipeline?.id) {
        try { checks = jobChecks(await json(call(`projects/:id/pipelines/${pipeline.id}/jobs?per_page=100`))); }
        catch (e) { if (e.kind === "rate" || e.kind === "auth") throw e; }
      }
      const loadComments = async () => {
        const login = logins.has(on ?? null) ? Promise.resolve(logins.get(on ?? null)) : json(call("user")).then(user => {
          logins.set(on ?? null, user.username);
          return user.username;
        });
        const [discussions, viewer] = await Promise.allSettled([json(call(`projects/:id/merge_requests/${pr.number}/discussions?per_page=100`)), login]);
        return { comments: discussions.status === "fulfilled" ? discussionComments(discussions.value, pr.url) : [], merge: mergeSettings(project, mr),
          commentsError: discussions.status !== "fulfilled", login: viewer.value, limited: false,
          rateLimited: [discussions, viewer].some(item => item.reason?.kind === "rate") };
      };
      return { ...base, kind: "pr", pr, repo, checks, loadComments };
    } catch (error) {
      const kind = error.kind ?? "error";
      if (kind === "auth") logins.delete(on ?? null);
      if (kind === "error") {
        const status = await run(["auth", "status", "--hostname", hostname], args).catch(() => null);
        if (status && status.code !== 0) return { ...base, kind: "auth" };
      }
      return { ...base, kind, message: error.message };
    }
  }

  return {
    ...GITLAB,
    read,
    async branchPr(location, branch) {
      const result = await run(["mr", "view", "--output", "json", "--", branch], { ...location, timeout: 20000 });
      if (noMergeRequest(result)) return null;
      if (result.code !== 0) throw failed(result);
      const mr = JSON.parse(result.stdout);
      return mr.source_branch === branch ? { number: mr.iid, url: mr.web_url, state: STATE[mr.state], ref: "!" } : null;
    },
    /** The signed-in user's recent merge requests, open, merged and closed. */
    async list(location, { hostname = DEFAULT_HOST } = {}) {
      // (state=all so the board can see a merge)
      const result = await run(api(hostname)("projects/:id/merge_requests?state=all&scope=created_by_me&order_by=updated_at&per_page=50"), { cwd: location.cwd, on: location.on, timeout: 20000 });
      if (result.code !== 0) throw failed(result);
      return JSON.parse(result.stdout).map(mr => ({ number: mr.iid, branch: mr.source_branch, state: STATE[mr.state] ?? "OPEN", url: mr.web_url, title: mr.title, summary: summary({ number: mr.iid, state: STATE[mr.state] }, []) }));
    },
    /** The lines of a failed job's log, or throws an error with `kind` "rate" or "auth". */
    async logs(check, data) {
      const result = await run([...api(data.hostname ?? DEFAULT_HOST)(`projects/:id/jobs/${check.runId}/trace`)], { cwd: data.folder, on: data.on, timeout: 20000 });
      if (result.code !== 0) throw Object.assign(new Error("Failed log unavailable"), { kind: glabFailure(result) });
      return cleanText(result.stdout).split("\n").map(line => line.trimEnd()).filter(Boolean);
    },
    async rerun(data, checks) {
      const ids = [...new Set(checks.map(check => check.runId).filter(Boolean))];
      for (const id of ids) {
        const result = await run(["api", ...data.hostname && data.hostname !== DEFAULT_HOST ? ["--hostname", data.hostname] : [], "-X", "POST", `projects/:id/jobs/${id}/retry`], { cwd: data.folder, on: data.on, timeout: 20000 });
        if (result.code !== 0) throw failed(result);
      }
      return ids.length;
    },
    /** Reads the merge request again, lets `verify(fresh)` refuse it, then merges that exact commit. */
    async merge(data, action, verify = () => {}) {
      const opts = { cwd: data.folder, on: data.on, timeout: 20000 };
      const view = await run(["mr", "view", String(data.pr.number), "--output", "json"], opts);
      if (view.code !== 0) throw failed(view);
      const mr = JSON.parse(view.stdout);
      const pr = mergeRequestOf(mr);
      const fresh = { ...data, pr, merge: { ...data.merge, canAuto: pr.pipelineRunning } };
      verify(fresh);
      const argv = ["mr", "merge", String(pr.number), "--yes", "--sha", pr.headRefOid];
      if (action?.method === "SQUASH") argv.push("--squash");
      // No --rebase for a fast-forward project: glab would call the rebase API first and may rewrite the head we are
      // guarding with --sha. GitLab's merge request itself fast-forwards as the project is set up.
      // glab turns on "merge when the pipeline succeeds" by default while a pipeline runs; only an auto request may.
      argv.push(action?.kind === "auto" ? "--auto-merge" : "--auto-merge=false");
      if (action?.deleteBranch) argv.push("--remove-source-branch");
      const result = await run(argv, opts);
      if (result.code !== 0) throw failed(result);
      return cleanText(result.stdout).trim();
    },
    async create(data) {
      const opts = { cwd: data.folder, on: data.on, timeout: 60000 };
      const head = await exec("git", ["symbolic-ref", "-q", "--short", "HEAD"], opts);
      if (head.code !== 0 || head.stdout.trim() !== data.branch) throw new Error("The current branch has changed. Refresh and try again.");
      const pushed = await exec("git", ["push", "-u", "--", data.remote, data.branch], opts);
      if (pushed.code !== 0) throw new Error((pushed.stderr || pushed.stdout || "git push failed").trim().slice(0, 200));
      const argv = ["mr", "create", "--fill", "--draft", "--yes", "--web", "--source-branch", data.branch, ...data.mergeBase ? ["--target-branch", data.mergeBase] : []];
      const result = await run(argv, opts);
      if (result.code !== 0) throw failed(result);
    },
  };
}

/** The host name of a git remote URL (https, ssh:// or user@host:path), lowercase. */
export function remoteHostOf(url) {
  const match = /^(?:[a-z][a-z\d+.-]*:\/\/(?:[^/@]+@)?|[^/@\s]+@)([^/:\s]+)/i.exec(url ?? "");
  return match ? match[1].toLowerCase() : null;
}
