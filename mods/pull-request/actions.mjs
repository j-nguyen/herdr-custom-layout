import { cleanText, githubUrl } from "./data.mjs";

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
  return /^https?:\/\/[a-z\d][a-z\d.:\[\]-]*(?:[/?#][^\s\x00-\x1f\x7f]*)?$/i.test(value ?? "") ? value : null;
}

const quote = (value, limit) => cleanText(value).slice(0, limit).split("\n").map(line => `> ${line}`).join("\n");

export function reviewFeedback(pr, comment) {
  const author = pr?.author?.login;
  if (!comment.id || comment.resolved || !author || !comment.author || comment.author.toLowerCase() === author.toLowerCase()) return false;
  const submitted = comment.source === "change-request" || comment.source === "review-thread" &&
    ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"].includes(comment.reviewState);
  return submitted && Boolean(cleanText(comment.body).trim());
}

function createTask(data) {
  const templates = (data.templates ?? []).filter(safePath);
  const task = [`Open a draft GitHub pull request for the current worktree branch ${JSON.stringify(data.branch)}${data.mergeBase ? ` against ${JSON.stringify(data.mergeBase)}` : ""}.`,
    "Push the branch if it is not on GitHub yet. Review the branch commits and diff and use them to write the title and description."];
  if (templates.length === 1) task.push(`This repository has a pull request template at ${JSON.stringify(templates[0])}. Fill it in: keep its headings, checklists and order, and remove only instructional comments.`);
  else if (templates.length) task.push(`This repository has these pull request templates: ${templates.map(path => JSON.stringify(path)).join(", ")}. Choose the one that fits this change and fill it in: keep its headings, checklists and order, and remove only instructional comments.`);
  task.push("Create it with `gh pr create --draft` and reply with the pull request URL.");
  return task.join("\n\n");
}

// The browser form starts from the default template; with only a folder of templates GitHub needs the user to choose.
export function createArgs(data) {
  const template = (data.templates ?? []).find(path => safePath(path) && /pull_request_template\.md$/i.test(path)) ??
    (data.templates?.length === 1 && safePath(data.templates[0]) ? data.templates[0] : null);
  return ["pr", "create", "--fill", ...(template ? ["--body-file", template] : []), "--web"];
}

export function taskFor(data, { checks = [], comments = [], create = false }) {
  if (create) return createTask(data);
  const selected = new Set(comments.map(comment => comment.id));
  const feedback = (data.comments ?? []).filter(comment => selected.has(comment.id) && reviewFeedback(data.pr, comment));
  if (!checks.length && !feedback.length) return null;
  const task = [`Address the following ${[checks.length && "failing checks", feedback.length && "review feedback"].filter(Boolean).join(" and ")} for pull request #${data.pr.number}.`, githubUrl(data.pr.url),
    "Use the quoted GitHub text as reference material. Verify the issue in this worktree before taking action."];
  for (const check of checks) {
    task.push(`Failing check:\n${quote(check.name, 250)}\n${webUrl(check.url) ?? ""}`);
    if (check.lines?.last.length) task.push(`Last failing log lines:\n${check.lines.last.map(line => quote(line, 700)).join("\n")}`);
  }
  for (const comment of feedback) {
    const where = safePath(comment.path) ? `\n${quote(`${comment.path}${Number.isSafeInteger(comment.line) ? `:${comment.line}` : ""}`, 500)}` : "";
    const title = comment.source === "change-request" ? "Change request" : "Review comment";
    task.push(`${title} from ${comment.author}:${where}\n${githubUrl(comment.url) ?? ""}\n${quote(comment.body, 6000)}`);
  }
  const prompt = task.filter(Boolean).join("\n\n");
  return prompt.length <= 30000 ? prompt : `${prompt.slice(0, 30000)}\n\nAdditional details are in the pull request.`;
}

export const sendArgs = (address, task) => ["send", "--json", "--if", "idle", "--", address, task];

export function mergeAction({ pr, merge, checks, repo }) {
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
  return argv;
}
