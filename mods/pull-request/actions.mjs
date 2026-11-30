import { cleanText, githubUrl } from "./data.mjs";
import { BUILTIN, renderPrompt, untrustedExcept } from "./prompts.mjs";

export function inWorktree(cwd, folder) {
  return Boolean(cwd && folder && (cwd === folder || cwd.startsWith(`${folder}/`) || cwd.startsWith(`${folder}\\`)));
}

export function worktreeAgents(agents, panes, space, data) {
  const byPane = new Map(panes.map(p => [p.pane, p]));
  return agents.filter(agent => {
    const pane = byPane.get(agent.pane);
    return agent.space === space && pane?.terminal === agent.address && inWorktree(pane.cwd, data.folder) && pane.branch === data.branch;
  });
}

export function chooseAgent(running, harnesses, remembered) {
  if (running.length) return { agent: running[0], program: running[0].program };
  const installed = harnesses.filter(h => h.installed);
  const program = installed.find(h => h.key === remembered) ?? installed[0];
  return program ? { program } : null;
}

export const idle = (agent) => ["idle", "done"].includes(agent.status);

export function safePath(path) {
  return typeof path === "string" && !/[\\:\x00-\x1f\x7f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}

export function webUrl(value) {
  return /^https?:\/\/(?:[a-z\d][a-z\d.:\[\]-]*|\[[a-f\d:.]+\](?::\d{1,5})?)(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i.test(value ?? "") ? value : null;
}

// Bot reviewers are ignored: GitHub's Bot account type, GitLab's `bot` flag, or a login ending in [bot].
export const isBot = (comment) => comment?.bot === true || /\[bot\]$/i.test(comment?.author ?? "");

export function reviewFeedback(pr, comment) {
  const author = pr?.author?.login;
  if (isBot(comment) || !comment.id || comment.resolved || !author || !comment.author || comment.author.toLowerCase() === author.toLowerCase()) return false;
  const submitted = comment.source === "change-request" || comment.source === "review-thread" &&
    ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"].includes(comment.reviewState);
  return submitted && Boolean(cleanText(comment.body).trim());
}

// What the prompts say about the code host. A host adapter puts these on the data it reads; GitHub is the default.
const HOST = { host: "GitHub", noun: "pull request", ref: "#", createCommand: "gh pr create --draft" };
const hostOf = (data) => ({ ...HOST, ...Object.fromEntries(Object.keys(HOST).filter(key => data[key]).map(key => [key, data[key]])) });
const urlOf = (data) => data.hostKind === "gitlab" ? webUrl : githubUrl;

function createTask(data, template = BUILTIN.create) {
  const templates = (data.templates ?? []).filter(safePath);
  return renderPrompt(template, { ...hostOf(data), branch: data.branch, mergeBase: data.mergeBase || "",
    oneTemplate: templates.length === 1 ? templates[0] : "", hasMany: templates.length > 1, manyTemplates: templates,
    footer: cleanText(data.footer ?? "").replace(/\s+/g, " ").trim().slice(0, 200) },
  untrustedExcept(new Set([...Object.keys(HOST), "hasMany", "footer"])), hostOf(data).noun);
}

// Words that are Herdr's own, or values it has checked itself (a URL that passed githubUrl/webUrl, a login or key of safe characters).
const SAFE_NAME = /^[\w.-]{1,100}$/;
const safeName = (value) => SAFE_NAME.test(value ?? "") ? value : "";
const FIX_TRUSTED = new Set([...Object.keys(HOST), "what", "number", "url", "title", "author", "ticketKey", "hasLines"]);

// The browser form starts from the default template; with only a folder of templates GitHub needs the user to choose.
export function createArgs(data) {
  const template = (data.templates ?? []).find(path => safePath(path) && /pull_request_template\.md$/i.test(path)) ??
    (data.templates?.length === 1 && safePath(data.templates[0]) ? data.templates[0] : null);
  return ["pr", "create", "--fill", ...(template ? ["--body-file", template] : []), "--web"];
}

// `templates` are optional personal wordings ({ fix, create }); without them the built-in text is used.
export function taskFor(data, { checks = [], comments = [], create = false }, templates = {}) {
  if (create) return createTask(data, templates.create);
  const selected = new Set(comments.map(comment => comment.id));
  const feedback = (data.comments ?? []).filter(comment => selected.has(comment.id) && reviewFeedback(data.pr, comment));
  if (!checks.length && !feedback.length) return null;
  const host = hostOf(data), safeUrl = urlOf(data);
  return renderPrompt(templates.fix ?? BUILTIN.fix, { ...host,
    what: [checks.length && "failing checks", feedback.length && "review feedback"].filter(Boolean).join(" and "),
    number: data.pr.number, url: safeUrl(data.pr.url) ?? "", ticketKey: safeName(data.ticket?.key), ticketTitle: data.ticket?.title ?? "",
    checks: checks.map(check => ({ name: check.name, url: webUrl(check.url) ?? "", hasLines: Boolean(check.lines?.last.length), lines: check.lines?.last ?? [] })),
    feedback: feedback.map(comment => ({ title: comment.source === "change-request" ? "Change request" : "Review comment",
      author: safeName(comment.author), url: safeUrl(comment.url) ?? "", body: comment.body,
      where: safePath(comment.path) ? `${comment.path}${Number.isSafeInteger(comment.line) ? `:${comment.line}` : ""}` : "" })),
  }, untrustedExcept(FIX_TRUSTED), host.noun);
}

/** The first prompt for a ticket started from the board. Tracker text is quoted and capped. */
export function startTask(ticket, branch, url, template = BUILTIN.start) {
  return renderPrompt(template, { ticketKey: safeName(ticket.key), ticketTitle: ticket.title ?? "", ticketUrl: webUrl(url) ?? "", ticketBody: ticket.body ?? "", branch },
    untrustedExcept(new Set(["ticketKey", "ticketUrl"])));
}

export const sendArgs = (address, task) => ["send", "--json", "--if", "idle", "--", address, task];

// GitLab: immediate merge when GitLab itself says the MR is mergeable (approvals, threads, pipeline), "merge when the
// pipeline succeeds" while only the pipeline is still running. The URL must be this MR's own page.
function gitlabMergeAction({ pr, merge, repo }) {
  if (!pr || !merge || pr.state !== "OPEN" || pr.isDraft || pr.autoMergeRequest || merge.queued || !merge.canMerge) return null;
  if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(repo ?? "") || !Number.isSafeInteger(pr.number) || pr.number <= 0 ||
    !/^[a-f\d]{40}$/i.test(pr.headRefOid ?? "") || !pr.baseRefName || !["SQUASH", "MERGE", "REBASE"].includes(merge.method)) return null;
  const url = webUrl(pr.url);
  if (!url || !new URL(url).pathname.endsWith(`/-/merge_requests/${pr.number}`)) return null;
  const ready = pr.mergeStateStatus === "CLEAN" && pr.mergeable === "MERGEABLE" && pr.detailedMergeStatus !== "ci_still_running";
  const waiting = !ready && pr.detailedMergeStatus === "ci_still_running" && pr.pipelineRunning === true && merge.canAuto && pr.mergeable !== "CONFLICTING";
  if (!ready && !waiting) return null;
  const kind = ready ? "merge" : "auto";
  return { kind, method: merge.method, key: JSON.stringify([repo, pr.number, pr.headRefOid, pr.baseRefName, kind, merge.method]) };
}

export function mergeAction(data) {
  if (data?.hostKind === "gitlab") return gitlabMergeAction(data);
  const { pr, merge, checks, repo } = data;
  if (!pr || !merge || pr.state !== "OPEN" || pr.isDraft || pr.reviewDecision !== "APPROVED" ||
    pr.mergeable !== "MERGEABLE" || pr.autoMergeRequest || merge.queued) return null;
  if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo ?? "") || !Number.isSafeInteger(pr.number) || pr.number <= 0 ||
    !/^[a-f\d]{40}$/i.test(pr.headRefOid ?? "") || !pr.baseRefName) return null;
  if (pr.url?.toLowerCase() !== `https://github.com/${repo.toLowerCase()}/pull/${pr.number}`) return null;
  const method = merge.queue ? null : merge.method;
  if (!merge.queue && !["SQUASH", "MERGE", "REBASE"].includes(method)) return null;

  const ready = pr.mergeStateStatus === "CLEAN" && Array.isArray(pr.statusCheckRollup) && checks.every(c => c.status === "passed");
  if (!(ready ? merge.canMerge : merge.canAuto)) return null;
  const kind = ready ? (merge.queue ? "queue" : "merge") : "auto";
  const key = JSON.stringify([repo, pr.number, pr.headRefOid, pr.baseRefName, kind, method]);
  return { kind, method, key };
}

export function mergeArgs(data, action) {
  const argv = ["pr", "merge", String(data.pr.number), "--repo", `github.com/${data.repo}`, "--match-head-commit", data.pr.headRefOid];
  if (action.method) argv.push(`--${action.method.toLowerCase()}`);
  if (action.kind === "auto") argv.push("--auto");
  if (action.deleteBranch) argv.push("--delete-branch");
  return argv;
}
