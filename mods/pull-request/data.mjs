export const POLL = 60000;
export const RUNNING_POLL = 15000;
const MIN_BACKOFF = 300000;
const MAX_BACKOFF = 3600000;
const MERGE_FIELDS = "number,url,state,isDraft,baseRefName,headRefOid,reviewDecision,mergeStateStatus,mergeable,statusCheckRollup,autoMergeRequest";
const PR_FIELDS = `${MERGE_FIELDS},title,author,headRefName,additions,deletions,changedFiles,updatedAt,latestReviews,reviewRequests`;
const pullRequestQuery = (fields) => `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    viewerPermission viewerDefaultMergeMethod squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      headRefOid baseRefName viewerCanEnableAutoMerge isMergeQueueEnabled isInMergeQueue
      ${fields}
    }
  }
}`;
const THREADS = pullRequestQuery(`reviewThreads(first: 50) {
  totalCount
  nodes {
    id isResolved path line
    first: comments(first: 1) { nodes { author { login __typename } body url pullRequestReview { state } } }
    last: comments(last: 1) { totalCount nodes { author { login } createdAt } }
  }
}`);
const MERGE_SETTINGS = pullRequestQuery("");
const pullRequestQueryArgs = (query, owner, name, number) => ["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${number}`];

function mergeSettings(repository, pr) {
  const details = repository?.pullRequest;
  if (!details || details.headRefOid !== pr.headRefOid || details.baseRefName !== pr.baseRefName) return null;
  const allowed = { SQUASH: repository.squashMergeAllowed, MERGE: repository.mergeCommitAllowed, REBASE: repository.rebaseMergeAllowed };
  return {
    method: [repository.viewerDefaultMergeMethod, "SQUASH", "MERGE", "REBASE"].find(method => allowed[method] === true),
    canMerge: ["ADMIN", "MAINTAIN", "WRITE"].includes(repository.viewerPermission),
    canAuto: details.viewerCanEnableAutoMerge === true,
    queue: details.isMergeQueueEnabled === true,
    queued: details.isInMergeQueue === true,
  };
}

export async function readMergeState(exec, data) {
  const [owner, name] = data.repo.split("/");
  const opts = { cwd: data.folder, on: data.on, timeout: 20000 };
  const read = async (argv) => {
    const result = await exec("gh", argv, opts);
    if (result.code !== 0) throw failed(result);
    return JSON.parse(result.stdout);
  };
  const number = data.pr.number;
  const [pr, settings] = await Promise.all([
    read(["pr", "view", String(number), "--repo", `github.com/${data.repo}`, "--json", MERGE_FIELDS]),
    read(pullRequestQueryArgs(MERGE_SETTINGS, owner, name, number)),
  ]);
  return { ...data, pr, checks: checksOf(pr.statusCheckRollup), merge: mergeSettings(settings.data?.repository, pr) };
}

// Keep GitHub classification and check normalization in sync with agents-servers/pr.mjs.
function githubRemotes(output) {
  const names = new Set();
  for (const line of output.split("\n")) {
    const [name, url] = line.split(/\s+/, 2);
    if (/^(?:https?:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/(?:[^/@]+@)?github\.com(?::\d+)?\/|(?:[^/@]+@)?github\.com:)[^\s/]+\//i.test(url ?? "")) names.add(name);
  }
  return [...names];
}
export const githubRemote = (output) => githubRemotes(output).length > 0;
export const noPullRequest = (r) => r.code === 1 && /no pull requests? found/i.test(r.stderr);
export const backoff = (previous = 0) => Math.min(MAX_BACKOFF, Math.max(MIN_BACKOFF, previous * 2));
export const githubUrl = (value) => /^https:\/\/github\.com\//i.test(value ?? "") ? value : null;

export function ghFailure(r) {
  if (r.code === 4 || /\b(?:HTTP[^\n]*401|401 Unauthorized)\b/i.test(r.stderr)) return "auth";
  if (/rate limit/i.test(r.stderr)) return "rate";
  return "error";
}

function failed(r) {
  return Object.assign(new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`), { kind: ghFailure(r) });
}

export function checksOf(items = []) {
  return (items ?? []).map((check) => {
    const run = check.__typename === "CheckRun" || Boolean(check.status);
    const outcome = run ? check.conclusion : check.state;
    const status = run && check.status !== "COMPLETED" || !run && ["PENDING", "EXPECTED"].includes(outcome) ? "running"
      : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(outcome) ? "passed"
      : ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED", "STARTUP_FAILURE", "STALE"].includes(outcome) ? "failed" : "other";
    const url = run ? check.detailsUrl : check.targetUrl;
    const name = check.name || check.context || "Check";
    const workflow = check.workflowName || "";
    const actionUrl = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/(\d+)(?:\/jobs?\/(\d+))?(?:[/?#]|$)/i.exec(url ?? "");
    const start = Date.parse(check.startedAt), end = Date.parse(check.completedAt);
    return { name, workflow, url, status, outcome, startedAt: start || null, completedAt: end || null,
      key: JSON.stringify([workflow, name]), runId: actionUrl?.[1], jobId: actionUrl?.[2] };
  });
}

export function summary(pr, checks = checksOf(pr.statusCheckRollup)) {
  return { number: pr.number, state: pr.state, reviewDecision: pr.reviewDecision,
    failed: checks.filter(c => c.status === "failed").length,
    running: checks.filter(c => c.status === "running").length,
    passed: checks.filter(c => c.status === "passed").length, total: checks.length };
}

export function cleanText(value) {
  // Remove terminal control codes from details passed to agents and displayed in the panel.
  return String(value ?? "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

export function commentsOf(threads, conversation, reviews = []) {
  const inline = (threads.nodes ?? []).flatMap((thread) => {
    const first = thread.first?.nodes?.[0], last = thread.last?.nodes?.[0];
    return first ? [{ id: thread.id, source: "review-thread", reviewState: first.pullRequestReview?.state,
      resolved: thread.isResolved, path: thread.path, line: thread.line,
      author: first.author?.login, bot: first.author?.__typename === "Bot", body: first.body, url: first.url,
      replyAuthor: last?.author?.login, count: thread.last?.totalCount ?? 1, createdAt: last?.createdAt }] : [];
  });
  const changes = (reviews ?? []).filter(review => review.state === "CHANGES_REQUESTED" && review.body?.trim())
    .map(review => ({ id: review.id, source: "change-request", author: review.author?.login, bot: review.author?.is_bot === true, replyAuthor: review.author?.login,
      body: review.body, url: review.url, count: 1, createdAt: review.submittedAt }));
  const discussion = (conversation ?? []).map(c => ({ id: c.id ?? c.url, source: "conversation",
    author: c.author?.login, bot: c.author?.is_bot === true, replyAuthor: c.author?.login, body: c.body, url: c.url, count: 1, createdAt: c.createdAt }));
  return [...inline, ...changes, ...discussion];
}

export function commentSnapshot(comments) {
  return Object.fromEntries(comments.filter(c => c.id).map(c => [c.id, c.count]));
}

export function newComments(comments, previous, login) {
  if (!previous || !login) return 0;
  return comments.filter(c => c.id && c.replyAuthor && c.replyAuthor.toLowerCase() !== login.toLowerCase())
    .reduce((n, c) => n + Math.max(0, c.count - (previous[c.id] ?? 0)), 0);
}

export function nextPoll(data, delay) {
  if (delay) return delay;
  const mergePending = data?.pr?.state === "OPEN" && (data.pr.mergeStateStatus === "UNKNOWN" || data.pr.autoMergeRequest || data.merge?.queued);
  return (mergePending || data?.checks?.some(c => c.status === "running") || data?.rows?.some(row => row.running)) ? RUNNING_POLL : POLL;
}

export function statusKey(on, folder) {
  return on ? JSON.stringify([on, folder]) : folder;
}

const TEMPLATE_DIRS = ["", ".github/", "docs/"];
export const TEMPLATE_PATHSPECS = TEMPLATE_DIRS.flatMap(dir => [`:(icase,glob)${dir}pull_request_template.md`, `:(icase,glob)${dir}pull_request_template/*.md`]);

// GitHub's order: .github/, then the root, then docs/. A single default file wins over a PULL_REQUEST_TEMPLATE/ folder.
export function prTemplates(stdout) {
  const rank = (path) => {
    const dir = [".github/", "", "docs/"].findIndex(prefix => path.toLowerCase().startsWith(`${prefix}pull_request_template`));
    return dir * 2 + (/pull_request_template\.md$/i.test(path) ? 0 : 1);
  };
  return [...new Set(stdout.split("\0").filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function createReader(exec) {
  const repos = new Map(), logins = new Map();
  return async function read(location) {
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
    const remoteNames = githubRemotes(remotes.stdout);
    if (!remoteNames.length) return { kind: "remote", folder };
    const branch = head.stdout.trim();
    if (!branch) return { kind: "branch", folder };
    const base = { folder, on, branch, commonDir: common.code === 0 ? common.stdout.trim() : folder };
    const gh = async (argv) => {
      try { return await exec("gh", argv, args); }
      catch (e) {
        if (/not found|no such file/i.test(String(e))) throw Object.assign(new Error("Install GitHub CLI (gh)"), { kind: "missing" });
        throw e;
      }
    };
    const json = async (argv) => {
      const result = await gh(argv);
      if (result.code !== 0) throw failed(result);
      return JSON.parse(result.stdout);
    };
    try {
      const key = JSON.stringify([on, common.code === 0 ? common.stdout : folder, remotes.stdout]);
      let repo = repos.get(key);
      if (!repo) {
        repo = await json(["repo", "view", "--json", "owner,name,defaultBranchRef"]);
        repos.set(key, repo);
      }
      const defaultBranch = repo.defaultBranchRef?.name;
      if (branch === defaultBranch) {
        const rows = await json(["pr", "list", "--author", "@me", "--json", "number,title,url,headRefName,state,reviewDecision,statusCheckRollup"]);
        return { ...base, kind: "default", rows: rows.map(pr => ({ ...summary(pr), title: pr.title, url: pr.url, branch: pr.headRefName })) };
      }
      const result = await gh(["pr", "view", "--json", PR_FIELDS]);
      if (noPullRequest(result)) {
        const [configured, remote, dirty, push, fallback, templates] = await Promise.all([
          git(["config", "--get", `branch.${branch}.gh-merge-base`]), git(["config", "--get", `branch.${branch}.remote`]),
          git(["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames"]),
          git(["config", "--get", `branch.${branch}.pushRemote`]), git(["config", "--get", "remote.pushDefault"]),
          git(["ls-files", "-z", "--", ...TEMPLATE_PATHSPECS]),
        ]);
        const mergeBase = configured.stdout.trim() || defaultBranch;
        const pushRemote = [push.stdout.trim(), fallback.stdout.trim(), remote.stdout.trim(), "origin", ...remoteNames].find(name => remoteNames.includes(name));
        const pushed = await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${pushRemote}/${branch}`]);
        let ahead = null;
        if (mergeBase) {
          for (const ref of [...new Set(["upstream", pushRemote, ...remoteNames])].filter(name => remoteNames.includes(name))
            .map(name => `refs/remotes/${name}/${mergeBase}`).concat(`refs/heads/${mergeBase}`)) {
            const count = await git(["rev-list", "--count", `HEAD`, `^${ref}`, "--"]);
            if (count.code === 0) { ahead = Number(count.stdout.trim()); break; }
          }
        }
        return { ...base, kind: "empty", mergeBase, ahead, pushed: pushed.code === 0, remote: pushRemote,
          dirty: dirty.code === 0 ? dirty.stdout.split("\0").filter(Boolean).length : null,
          templates: templates.code === 0 ? prTemplates(templates.stdout) : [] };
      }
      if (result.code !== 0) throw failed(result);
      const pr = JSON.parse(result.stdout);
      const prRepo = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+\b/i.exec(pr.url ?? "");
      const owner = prRepo?.[1] ?? repo.owner.login, name = prRepo?.[2] ?? repo.name;
      const machine = on ?? null;
      const prRepository = `${owner}/${name}`;
      const loadComments = async () => {
        const login = logins.has(machine) ? Promise.resolve(logins.get(machine)) : gh(["api", "user", "-q", ".login"]).then(result => {
          if (result.code !== 0) throw failed(result);
          const name = result.stdout.trim();
          logins.set(machine, name);
          return name;
        });
        const [inline, conversation, viewer] = await Promise.allSettled([
          json(pullRequestQueryArgs(THREADS, owner, name, pr.number)),
          json(["pr", "view", String(pr.number), "--repo", prRepository, "--json", "comments"]), login,
        ]);
        const repository = inline.value?.data?.repository;
        const threads = repository?.pullRequest?.reviewThreads;
        const hasThreads = Array.isArray(threads?.nodes);
        const hasConversation = Array.isArray(conversation.value?.comments);
        return {
          comments: commentsOf(hasThreads ? threads : {}, hasConversation ? conversation.value.comments : [], pr.latestReviews),
          merge: mergeSettings(repository, pr),
          commentsError: !hasThreads || !hasConversation,
          login: viewer.value,
          limited: hasThreads && threads.totalCount > threads.nodes.length,
          rateLimited: [inline, conversation, viewer].some(result => result.reason?.kind === "rate"),
        };
      };
      return { ...base, kind: "pr", pr, repo: prRepository, checks: checksOf(pr.statusCheckRollup), loadComments };
    } catch (error) {
      const kind = error.kind ?? "error";
      if (kind === "auth") logins.delete(on ?? null);
      if (kind === "error") {
        const status = await gh(["auth", "status", "--hostname", "github.com"]).catch(() => null);
        if (status && status.code !== 0) return { ...base, kind: "auth" };
      }
      return { ...base, kind, message: error.message };
    }
  };
}

export function failureLines(output) {
  return cleanText(output).split("\n").map(line => line.replace(/^.*?\t.*?\t(?:\d{4}-\d\d-\d\dT\S+\s)?/, "").trimEnd()).filter(Boolean);
}
