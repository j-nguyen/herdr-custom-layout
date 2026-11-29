const INTERVAL = 300000;
const SPREAD = 30000;
const MAX_BACKOFF = 3600000;
const FIELDS = "number,url,state,reviewDecision,statusCheckRollup,latestReviews,comments";
const THREADS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50) {
        nodes { id comments(last: 1) { totalCount nodes { author { login } } } }
      }
    }
  }
}`;

// Keep GitHub classification and check normalization in sync with pull-request/data.mjs.
const githubRemote = (output) => output.split("\n").some((line) =>
  /^(?:https?:\/\/(?:[^/@]+@)?github\.com\/|ssh:\/\/(?:[^/@]+@)?github\.com(?::\d+)?\/|(?:[^/@]+@)?github\.com:)[^\s/]+\//i.test(line.split(/\s+/, 2)[1] ?? ""));
const noPullRequest = (r) => r.code === 1 && /no pull requests? found/i.test(r.stderr);
const rateLimited = (r) => r.code !== 4 && !/\b(?:HTTP[^\n]*401|401 Unauthorized)\b/i.test(r.stderr) && /rate limit/i.test(r.stderr);
export const prKey = (on, folder) => on ? JSON.stringify([on, folder]) : folder;

function checksOf(items) {
  return (items ?? []).map(check => {
    const run = check.__typename === "CheckRun" || Boolean(check.status);
    const outcome = run ? check.conclusion : check.state;
    const status = run && check.status !== "COMPLETED" || !run && ["PENDING", "EXPECTED"].includes(outcome) ? "running"
      : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(outcome) ? "passed"
      : ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED", "STARTUP_FAILURE", "STALE"].includes(outcome) ? "failed" : "other";
    return { status, key: JSON.stringify([check.workflowName || "", check.name || check.context || "Check"]) };
  });
}

export function statusFor(row, background, focused) {
  const folder = row.g?.folder, on = row.w.machine ?? null;
  if (!folder) return null;
  const key = prKey(on, folder);
  const expected = (value) => value && value.branch === row.g.branch && value.on === on;
  const old = expected(background[key]) ? background[key] : null;
  const fresh = expected(focused) && focused.key === key ? focused : null;
  return (fresh?.updatedAt > (old?.updatedAt ?? 0) ? fresh : old) ?? null;
}

export function badgeTone(status) {
  if (status.failed) return "ansi1";
  if (status.running || status.reviewDecision === "CHANGES_REQUESTED") return "ansi3";
  if (status.reviewDecision === "APPROVED" && status.passed === status.total) return "ansi2";
  return "muted";
}

const count = (total, word) => `${total} ${word}${total === 1 ? "" : "s"}`;

export function noticeFor(row, previous, current, terminal) {
  if (!previous || previous.identity !== current.identity) return null;
  const prior = new Set(previous.checks.filter(c => c.status === "failed").map(c => c.key));
  const failures = current.checks.filter(c => c.status === "failed" && !prior.has(c.key)).length;
  const parts = [];
  if (failures) parts.push(`${count(failures, "check")} failed`);
  if (current.reviewDecision === "CHANGES_REQUESTED" && previous.reviewDecision !== current.reviewDecision) parts.push("changes requested");
  else if (current.reviewDecision === "APPROVED" && previous.reviewDecision !== current.reviewDecision) parts.push("approved");
  else {
    const reviewKey = r => r.id ?? JSON.stringify([r.author?.login, r.submittedAt, r.state]);
    const reviews = new Set(previous.reviews.map(reviewKey));
    const fresh = current.reviews.filter(r => !reviews.has(reviewKey(r)) && r.state !== "PENDING");
    if (fresh.length) parts.push(count(fresh.length, "new review"));
  }
  if (current.login) {
    const before = new Map(previous.comments.map(c => [c.id, c.count]));
    const comments = current.comments.filter(c => c.id && c.author && c.author.toLowerCase() !== current.login)
      .reduce((n, c) => n + Math.max(0, c.count - (before.get(c.id) ?? 0)), 0);
    if (comments) parts.push(count(comments, "new comment"));
  }
  if (current.state === "MERGED" && previous.state !== current.state) parts.push("merged");
  if (!parts.length) return null;
  return { title: `#${current.number} · ${parts.join(", ")}`, body: row.branch,
    level: failures || current.reviewDecision === "CHANGES_REQUESTED" && previous.reviewDecision !== current.reviewDecision ? "warning"
      : parts.includes("approved") || parts.includes("merged") ? "success" : "info",
    action: { name: `agents-servers.pr-${encodeURIComponent(row.space)}`, args: terminal ? { terminal } : {} } };
}

export function commandSpace(command) {
  if (!command.startsWith("pr-")) return null;
  try { return decodeURIComponent(command.slice(3)) || null; }
  catch { return null; }
}

function readJson(result) {
  if (result.code !== 0) throw Object.assign(new Error("Could not refresh GitHub pull request"), { rate: rateLimited(result) });
  return JSON.parse(result.stdout);
}

export function createBackgroundReader(exec) {
  const identities = new Map(), logins = new Map();
  return async function refresh({ on, folder, repo }) {
    const options = { cwd: folder, on, timeout: 20000 };
    const remotes = await exec("git", ["remote", "-v"], options);
    if (remotes.code !== 0) throw new Error("Could not read git remotes");
    if (!githubRemote(remotes.stdout)) return null;
    const gh = (argv) => exec("gh", argv, options);
    const result = await gh(["pr", "view", "--json", FIELDS]);
    if (noPullRequest(result)) return null;
    const pr = readJson(result);
    if (!Number.isSafeInteger(pr.number) || pr.number < 1) throw new Error("GitHub returned an invalid pull request number");
    const urlRepo = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+\b/i.exec(pr.url ?? "");
    const key = JSON.stringify([on, repo, remotes.stdout]);
    let identity = identities.get(key);
    if (!urlRepo && !identity) {
      const info = readJson(await gh(["repo", "view", "--json", "owner,name"]));
      identity = [info.owner.login, info.name];
      identities.set(key, identity);
    }
    const [owner, name] = urlRepo ? urlRepo.slice(1) : identity;
    let login = logins.get(on);
    if (!login) {
      const r = await gh(["api", "user", "-q", ".login"]);
      if (r.code !== 0) throw Object.assign(new Error("Could not identify the GitHub user"), { rate: rateLimited(r) });
      login = r.stdout.trim().toLowerCase();
      logins.set(on, login);
    }
    const inline = readJson(await gh(["api", "graphql", "-f", `query=${THREADS}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${pr.number}`]));
    const threads = inline.data?.repository?.pullRequest?.reviewThreads?.nodes;
    if (!threads) throw new Error("GitHub did not return review threads");
    const comments = [...threads.map(t => ({ id: t.id, count: t.comments?.totalCount ?? 0, author: t.comments?.nodes?.[0]?.author?.login })),
      ...(pr.comments ?? []).map(c => ({ id: c.id ?? c.url, count: 1, author: c.author?.login }))];
    const checks = checksOf(pr.statusCheckRollup);
    return { identity: JSON.stringify([owner, name, pr.number]), number: pr.number, state: pr.state,
      reviewDecision: pr.reviewDecision, checks, reviews: pr.latestReviews ?? [], comments, login,
      failed: checks.filter(c => c.status === "failed").length, running: checks.filter(c => c.status === "running").length,
      passed: checks.filter(c => c.status === "passed").length, total: checks.length };
  };
}

export class PullRequestPoll {
  constructor(read, publish, change) {
    this.read = read;
    this.publish = publish;
    this.change = change;
    this.items = new Map();
    this.limits = new Map();
    this.startedAt = -SPREAD;
  }

  async tick(rows, now = Date.now()) {
    const active = new Map(rows.map(row => [prKey(row.on, row.folder), row]));
    for (const [key, item] of this.items) if (!active.has(key) || item.branch !== active.get(key).branch) this.items.delete(key);
    if (this.busy || now - this.startedAt < SPREAD) return;
    const due = [...active.entries()].filter(([, row]) => now >= (this.limits.get(row.on)?.until ?? 0))
      .map(([key, row]) => [key, row, this.items.get(key)])
      .filter(([, , item]) => !item || now - item.startedAt >= INTERVAL)
      .sort((a, b) => (a[2]?.startedAt ?? -Infinity) - (b[2]?.startedAt ?? -Infinity));
    if (!due.length) return;
    const [key, row, previous] = due[0];
    const current = { branch: row.branch, startedAt: now, snapshot: previous?.snapshot };
    this.items.set(key, current);
    this.startedAt = now;
    this.busy = true;
    try {
      const result = await this.read(row);
      if (this.items.get(key) !== current) return;
      this.limits.delete(row.on);
      current.snapshot = result;
      const { number, state, reviewDecision, failed, running, passed, total } = result ?? {};
      this.publish(key, { number: number ?? null, state, reviewDecision, failed, running, passed, total, stale: false,
        updatedAt: Date.now(), folder: row.folder, on: row.on, branch: row.branch });
      if (previous && previous.snapshot !== undefined && result) this.change?.(row, previous.snapshot, result);
    } catch (error) {
      if (error.rate) {
        const delay = Math.min(MAX_BACKOFF, Math.max(INTERVAL, (this.limits.get(row.on)?.delay ?? 0) * 2));
        this.limits.set(row.on, { delay, until: Date.now() + delay });
        if (this.items.get(key) === current) this.publish(key, { stale: true });
      }
    } finally { this.busy = false; }
  }
}
