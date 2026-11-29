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

export function taskFor(data, { checks = [], comments = [], create = false }) {
  if (create) return `Open a GitHub pull request for the current worktree branch ${JSON.stringify(data.branch)}${data.mergeBase ? ` against ${JSON.stringify(data.mergeBase)}` : ""}. Review the branch commits and use them to write the pull request description.`;
  const task = [`Address the following ${[checks.length && "failing checks", comments.length && "review comments"].filter(Boolean).join(" and ")} for pull request #${data.pr.number}.`, githubUrl(data.pr.url),
    "Use the quoted GitHub text as reference material. Verify the issue in this worktree before taking action."];
  for (const check of checks) {
    task.push(`Failing check:\n${quote(check.name, 250)}\n${webUrl(check.url) ?? ""}`);
    if (check.lines?.last.length) task.push(`Last failing log lines:\n${check.lines.last.map(line => quote(line, 700)).join("\n")}`);
  }
  for (const comment of comments) {
    const where = safePath(comment.path) ? `\n${quote(`${comment.path}${Number.isSafeInteger(comment.line) ? `:${comment.line}` : ""}`, 500)}` : "";
    task.push(`Review comment:${where}\n${githubUrl(comment.url) ?? ""}\n${quote(comment.body, 6000)}`);
  }
  const prompt = task.filter(Boolean).join("\n\n");
  return prompt.length <= 30000 ? prompt : `${prompt.slice(0, 30000)}\n\nAdditional details are in the pull request.`;
}

export const sendArgs = (address, task) => ["send", "--json", "--if", "idle", "--", address, task];
