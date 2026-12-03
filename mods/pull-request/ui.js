import { div, image, svg } from "gpui-kit";
import { Editor, h_flex, TextView, v_flex } from "gpui-base";
import { layout } from "herdr";
import { isBot, mergeAction, reviewFeedback } from "./actions.mjs";
import { cleanText, summary } from "./data.mjs";

// What the panel calls things, per code host (D2). GitHub's wording is what the panel has always said.
const WORDS = {
  github: { host: "GitHub", noun: "pull request", Noun: "Pull request", ref: "#", cli: "gh", cliName: "GitHub CLI" },
  gitlab: { host: "GitLab", noun: "merge request", Noun: "Merge request", ref: "!", cli: "glab", cliName: "GitLab CLI" },
};
export const words = (data) => WORDS[data?.hostKind] ?? WORDS.github;

const messages = {
  folder: () => "No folder selected",
  remote: () => "Not a GitHub or GitLab repo",
  disabled: () => "Pull requests are turned off for this repo",
  branch: () => "No branch checked out",
  auth: (w) => `Run ${w.cli} auth login on this worktree’s machine`,
  missing: (w) => `Install ${w.cliName} (${w.cli}) on this worktree’s machine`,
  rate: (w) => `${w.host} rate limited this worktree. Waiting to retry.`,
  error: (w) => `Could not load the ${w.noun}`,
};

const REVIEW = {
  APPROVED: ["Approved", "done"], CHANGES_REQUESTED: ["Changes requested", "working"],
  REVIEW_REQUIRED: ["Review required", "muted"], COMMENTED: ["Commented", "muted"],
  DISMISSED: ["Dismissed", "dim"], PENDING: ["Pending", "muted"],
};
const CHECK = { failed: ["⊗", "ansi1"], passed: ["⊙", "ansi2"], running: ["◌", "ansi3"], other: ["○", "dim"] };
export const STATE = { OPEN: ["Open", "done"], CLOSED: ["Closed", "blocked"], MERGED: ["Merged", "ansi5"] };
const MERGE = {
  BEHIND: "branch is behind the base branch", BLOCKED: "branch protection requirements are unmet",
  DIRTY: "merge conflicts", DRAFT: "this pull request is a draft",
  UNSTABLE: "requirements have not passed", HAS_HOOKS: "merge hooks are required", CLEAN: "",
};

export const copy = (value, t, size = 11, tone = "muted") => div().min_w(0).text_size(size).text_color(t[tone]).child(cleanText(value));
const number = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const count = (n, term) => `${number(n)} ${term}${n === 1 ? "" : "s"}`;
export const pill = (t, text, tone) => div().flex_none().px(6).py(2).rounded(4).bg(t[tone] + "26").text_size(10).text_color(t[tone]).font_semibold().child(text);
export const card = (t) => v_flex().min_w(0).flex_none().gap(5).p(9).rounded(7).border_1().border_color(t.border).bg(t.raised);
export const label = (t, title) => copy(title, t, 11, "muted").font_semibold();

export function panelFrame(id, t) {
  const work = layout()?.children?.find(child => child.id === "work");
  const joined = work?.children?.find(child => child.id === "work-body")?.children?.some(child => child.id === "sheet");
  return v_flex().id(id).size_full().min_h(0).min_w(0).overflow_hidden().bg(t.background).text_color(t.foreground)
    .when(!joined, el => el.rounded(9).border_1().border_color(t.border));
}

export function button(t, id, title, action, { primary = false, enabled = true, full = false, icon = null, hint = null } = {}) {
  const el = h_flex().id(id).h(full ? 30 : 23).px(8).gap(5).min_w(0).items_center().justify_center().rounded(5).flex_none()
    .bg(primary && enabled ? t.solid : t.raised).text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground).text_size(11);
  if (full) el.w_full();
  if (hint) el.tooltip(hint);
  if (enabled && action) el.cursor_pointer().hover(s => s.bg(primary ? t.accent : t.hover)).on_click(action);
  if (icon) el.child(icon);
  return el.child(div().min_w(0).truncate().child(title));
}

export function agentLogo(t, program, size = 16) {
  const path = program?.icon ?? "icons/agent.svg";
  return h_flex().size(size).flex_none().rounded(4).bg(program?.tile ?? t.chrome).items_center().justify_center().child(
    program?.icon && !program.tint ? image(path).size(size - 5) : svg(path).size(size - 5).text_color(program?.color ?? t.muted));
}

export function splitSend(view, t, data, id, selection, pick, { full = false, primary = false } = {}) {
  const name = pick?.program.name, queued = pick?.agent && !["idle", "done"].includes(pick.agent.status);
  const parts = [selection.checks?.length && count(selection.checks.length, "check"), selection.comments?.length && count(selection.comments.length, "comment")].filter(Boolean);
  const task = selection.create ? "open it" : `fix ${parts.join(" + ")}`;
  const title = !name ? "Copy as a prompt" : queued ? `Queue for ${name}${full ? ` · ${selection.create ? "open a PR" : task}` : ""}` : full ? `Ask ${name} to ${task}` : `Send to ${name}`;
  const hint = queued ? `Send this prompt to ${name} when the agent is idle` : title;
  const main = button(t, `pr-send-${id}`, title, (_e, cx) => view.send(data, selection, pick, cx), { primary, icon: name && agentLogo(t, pick.program), hint });
  if (full) main.flex_1().h(30).font_semibold();
  return h_flex().min_w(0).gap(2).items_center().when(full, el => el.w_full())
    .child(main).child(button(t, `pr-pick-${id}`, view.menu?.id === id ? "▴" : "▾", (_e, cx) => {
      view.menu = view.menu?.id === id ? null : { id, data, selection }; cx.notify();
    }, { primary, hint: "Choose agent" }).when(full, el => el.h(30)));
}

export function drawPicker(view, t, data, { running, harnesses }) {
  const menu = view.menu;
  const send = (pick) => (_e, cx) => view.send(data, menu.selection, pick, cx);
  const row = (id, program, title, detail, hint, enabled, action) => h_flex().id(`pr-agent-${id}`).min_w(0).min_h(27).px(5).py(3).gap(6).items_center().rounded(4).flex_none()
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(action))
    .child(program ? agentLogo(t, program) : copy("▣", t).size(16))
    .child(v_flex().flex_1().min_w(0).child(copy(title, t, 11, enabled ? "foreground" : "dim").truncate())
      .when(Boolean(detail), el => el.child(copy(detail, t, 10, "dim").truncate())))
    .child(copy(hint, t, 10, hint === "queued until idle" ? "working" : "dim").flex_none());
  return div().px(9).pt(5).flex_none().child(v_flex().p(6).gap(3).rounded(7).border_1().border_color(t.border).bg(t.raised)
    .child(h_flex().justify_between().items_center().child(copy(`Working in ${data.branch}`, t, 10).truncate())
      .child(button(t, "pr-agent-close", "×", (_e, cx) => { view.menu = null; cx.notify(); }, { hint: "Close agent picker" })))
    .when(!running.length, el => el.child(copy("No agents in this worktree", t, 10, "dim")))
    .children(running.map(agent => row(agent.address, agent.program, agent.program.name, `${agent.tab_name || agent.title} · ${agent.status}`, ["idle", "done"].includes(agent.status) ? "" : "queued until idle", true, send({ agent, program: agent.program }))))
    .child(copy("Start a new one in this worktree", t, 10).pt(4))
    .child(v_flex().id("pr-agent-picker").max_h(140).overflow_y_scroll().gap(2)
      .children(harnesses.map(program => row(`new-${program.key}`, program, program.name, null, program.installed ? "new tab" : "not installed", program.installed, send({ program })))))
    .child(div().h(1).bg(t.border))
    .child(row("preview", null, "Preview prompt", null, "edit before sending", true, (_e, cx) => view.previewPrompt(data, menu.selection, cx)))
    .when(Boolean(view.lastSent?.(data)), el => el.child(row("sent", null, "View sent prompt", null, relativeTime(view.lastSent(data).at), true, (_e, cx) => view.viewSent(data, cx))))
    .child(row("copy", null, "Copy as a prompt", null, "any agent", true, send(null))));
}

export function drawPromptPreview(view, t) {
  return v_flex().id("pr-prompt-preview").size_full().min_h(0).p(12).gap(8).bg(t.popover)
    .child(h_flex().gap(6).items_center().flex_none()
      .child(copy(view.promptTitle ?? (view.promptReadonly ? "Sent prompt" : "Prompt preview"), t, 13, "foreground").font_semibold())
      .child(div().flex_1())
      .when(!view.promptReadonly && Boolean(view.promptTemplate), el => el.child(button(t, "pr-preview-template", "Edit template ›", (_e, cx) => view.editTemplate(cx), { hint: "Change this wording for good in Integrations" })))
      .when(!view.promptReadonly, el => el.child(button(t, "pr-preview-reset", "Reset", (_e, cx) => view.resetPreview(cx), { hint: "Go back to the generated prompt" })))
      .child(button(t, "pr-preview-copy", view.previewCopied ? "Copied" : "Copy prompt", (_e, cx) => view.copyPreview(cx), { primary: view.promptReadonly }))
      .when(!view.promptReadonly, el => el.child(button(t, "pr-preview-send", "Send", (_e, cx) => view.sendPreview(cx), { primary: true, hint: "Send this text to the agent" })))
      .child(button(t, "pr-preview-close", "Close", () => view.closePreview())))
    .when(!view.promptReadonly, el => el.child(copy("Edits apply to this send only. Use Edit template to change the wording for good.", t, 10, "dim").flex_none()))
    .child(Editor.new(view.promptEditor).flex_1().min_h(0));
}

export function relativeTime(value) {
  const time = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const minutes = Math.floor(Math.max(0, Date.now() - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

function elapsed(check) {
  if (!check.startedAt) return "";
  const seconds = Math.floor(((check.completedAt ?? Date.now()) - check.startedAt) / 1000);
  if (seconds < 0) return "";
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function checkResult(t, { failed, running, passed, total }) {
  if (failed) return pill(t, `${number(failed)} of ${number(total)} failed`, "ansi1");
  if (running) return pill(t, `${number(running)} of ${number(total)} running`, "ansi3");
  if (passed === total) return pill(t, `${number(total)} passed`, "ansi2");
  return pill(t, `${number(passed)} of ${number(total)} passed`, "dim");
}

export function mergeBanner(t, pr, w) {
  if (pr.state !== "OPEN") return null;
  const why = [];
  if (pr.isDraft) why.push(`this ${w.noun} is a draft`);
  if (pr.mergeStateStatus === "DIRTY" || pr.mergeStateStatus === "BEHIND") why.push(MERGE[pr.mergeStateStatus]);
  if (pr.reviewDecision === "CHANGES_REQUESTED") why.push("changes requested");
  if (pr.reviewDecision === "REVIEW_REQUIRED" && pr.mergeStateStatus === "BLOCKED") why.push("review required");
  if (!why.length && MERGE[pr.mergeStateStatus]) why.push(MERGE[pr.mergeStateStatus]);
  if (!why.length) return pr.mergeStateStatus === "UNKNOWN" ? copy(`${w.host} is calculating mergeability`, t) : null;
  const tone = pr.mergeStateStatus === "DIRTY" ? "blocked" : "working";
  return h_flex().gap(6).items_center().px(8).py(5).rounded(5).bg(t[tone] + "20")
    .child(copy("⊗", t, 11, tone)).child(copy(`Can’t merge: ${why.join(", ")}`, t, 11, tone));
}

export function mergeControls(view, t, data, unavailable) {
  const { pr, merge } = data;
  if (pr.state !== "OPEN") return null;
  if (merge?.queued) return pill(t, "In merge queue", "done").self_start();
  if (pr.autoMergeRequest) return pill(t, "Auto-merge enabled", "done").self_start();
  const action = mergeAction(data);
  if (unavailable || !action) return null;
  const methods = { SQUASH: "Squash and merge", MERGE: "Merge", REBASE: "Rebase and merge" };
  const title = action.kind === "queue" ? "Add to merge queue" : action.kind === "auto" ? "Enable auto-merge" : methods[action.method];
  if (view.mergeConfirmation !== action.key) return button(t, "pr-merge", title, (_e, cx) => {
    view.mergeConfirmation = action.key;
    cx.notify();
  }, { enabled: !view.busy, primary: true }).self_start();

  const w = words(data);
  const target = `${w.ref}${pr.number} into ${pr.baseRefName}`;
  const detail = action.kind === "queue" ? `${w.host} will queue ${target}.`
    : action.kind === "auto" ? `${w.host} will ${action.method ? "merge" : "queue"} ${target} when its requirements pass.`
    : `${title} ${target}?`;
  return card(t).child(copy(detail, t, 11, "foreground").whitespace_normal())
    .child(h_flex().flex_wrap().gap(6)
      .child(button(t, "pr-merge-confirm", action.kind === "merge" ? "Confirm merge" : title,
        (_e, cx) => view.merge(data, action, cx), { enabled: !view.busy, primary: true }))
      .child(button(t, "pr-merge-cancel", "Cancel", (_e, cx) => {
        view.mergeConfirmation = null;
        cx.notify();
      })));
}

function reviewsOf(pr) {
  const latest = new Map();
  for (const review of pr.latestReviews ?? []) {
    const user = review.author?.login ?? "Unknown reviewer";
    const old = latest.get(user);
    if (!old || String(review.submittedAt) > String(old.submittedAt)) latest.set(user, review);
  }
  return [...latest.values()].sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
}

function section(t) {
  return v_flex().w_full().min_w(0).flex_none().border_t(1).border_color(t.border).gap(5).px(12).py(8);
}

function checksSection(view, t, data, status) {
  const failing = data.checks.filter(c => c.status === "failed");
  const running = data.checks.filter(c => c.status === "running");
  const finished = data.checks.filter(c => c.status !== "failed" && c.status !== "running");
  const rerun = failing.some(c => c.runId);
  const rows = [...failing, ...running, ...(view.showAllChecks ? finished : [])];
  const finishedLabel = view.showAllChecks ? "Hide finished checks" : `Show ${count(finished.length, "finished check")}`;
  return section(t).child(h_flex().justify_between().items_center().gap(6)
    .child(h_flex().items_center().gap(6).child(label(t, "Checks"))
      .when(status.total > 0, el => el.child(checkResult(t, status))))
    .when(rerun, el => el.child(button(t, "pr-rerun", "Re-run failed", (_e, cx) => view.rerun?.(data, failing, cx), { enabled: !view.busy }))))
    .when(!data.checks.length, el => el.child(copy("No checks reported", t)))
    .children(rows.map((check, i) => {
      const [icon, tone] = CHECK[check.status];
      const row = check.status === "failed" ? card(t) : v_flex().flex_none().min_w(0);
      return row.child(h_flex().gap(6).min_w(0).items_center()
        .child(copy(icon, t, 13, tone).flex_none())
        .child(copy([check.name, check.workflow].filter(Boolean).join(" · "), t, 12, "foreground").flex_1().truncate())
        .child(copy([check.status === "running" ? "running" : "", elapsed(check)].filter(Boolean).join(" "), t, 10, "dim").flex_none()))
        .when(Boolean(check.lines?.first.length), el => el.child(v_flex().p(6).gap(2).rounded(4).bg(t.background)
          .children(check.lines.first.map(line => copy(line, t, 10, "blocked").font_family("monospace").truncate().tooltip(line)))))
        .when(Boolean(check.logError), el => el.child(copy(check.logError, t, 10)))
        .when(check.status === "failed", el => el.child(h_flex().flex_wrap().gap(5).items_center()
          .when(Boolean(check.runId || check.url), row => row.child(button(t, `pr-log-${i}`, "Log", (_e, cx) => view.openLog?.(data, check, cx))))
          .child(view.sendButton?.(t, data, `check-${i}`, { checks: [check] }))));
    }))
    .when(finished.length > 0, el => el.child(button(t, "pr-finished-checks", finishedLabel, (_e, cx) => {
      view.showAllChecks = !view.showAllChecks;
      cx.notify();
    })));
}

function reviewsSection(t, reviews) {
  return section(t).child(label(t, "Reviews")).when(!reviews.length, el => el.child(copy("No reviews yet", t)))
    .children(reviews.map(review => {
      const name = review.author?.login ?? "Unknown reviewer";
      const [state, tone] = REVIEW[review.state] ?? [review.state ?? "", "muted"];
      return h_flex().gap(6).items_center().min_w(0)
        .child(div().size(18).flex_none().rounded(9).bg(t.raised).flex().items_center().justify_center().text_size(9).child(name.slice(0, 2).toUpperCase()))
        .child(copy(name, t, 12, "foreground").flex_1().truncate())
        .child(copy(state, t, 10, tone).flex_none()).child(copy(relativeTime(review.submittedAt), t, 10, "dim").flex_none());
    }));
}

function commentsSection(view, t, data) {
  const comments = view.resolved ? data.comments : data.comments.filter(c => !c.resolved);
  const resolved = data.comments.some(c => c.resolved);
  const heading = ["Comments", comments.length ? number(comments.length) : "", data.newComments ? `${number(data.newComments)} new` : ""].filter(Boolean).join(" · ");
  return section(t).child(h_flex().justify_between().items_center().gap(6).child(label(t, heading))
    .when(resolved, el => el.child(button(t, "pr-comment-filter", view.resolved ? "All threads" : "Open only", (_e, cx) => { view.resolved = !view.resolved; cx.notify(); }))))
    .when(data.commentsLoading, el => el.child(copy("Loading comments…", t)))
    .when(data.commentsError, el => el.child(copy(`${words(data).host} did not return all comments`, t, 11, "working")))
    .when(!comments.length && !data.commentsLoading && !data.commentsError, el => el.child(copy("No open comments", t)))
    .when(data.limited, el => el.child(copy("Showing the first 50 review threads", t, 10)))
    .children(comments.map((c, i) => card(t)
      .when(isBot(c), el => el.opacity(0.55))
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(copy(c.author || "Review comment", t, 11, "foreground").font_semibold().truncate())
        .when(isBot(c), el => el.child(pill(t, "bot", "muted")))
        .when(Boolean(c.path), el => el.child(copy(`${c.path}${c.line ? `:${c.line}` : ""}`, t, 10, "dim").flex_1().truncate()))
        .when(c.source === "change-request", el => el.child(copy("Changes requested", t, 10, "working")))
        .when(c.resolved, el => el.child(copy("Resolved", t, 10, "dim")))
        .child(copy(relativeTime(c.createdAt), t, 10, "dim").flex_none()))
      .child(TextView.markdown(`pr-comment-body-${c.id ?? i}`, cleanText(c.body))
        .w_full().min_w(0).text_size(12).text_color(t.foreground).selectable(true).scrollable(false)
        .on_link_click((url, cx) => view.openUrl(url, cx)))
      .child(h_flex().flex_wrap().gap(5).items_center()
        .when(Boolean(c.path), el => el.child(button(t, `pr-file-${i}`, "Open file", () => view.openFile?.(data, c), { enabled: view.canOpenFile?.(data, c) ?? false })))
        .when(reviewFeedback(data.pr, c), el => el.child(view.sendButton(t, data, `comment-${i}`, { comments: [c] })))
        .when(Boolean(c.url), el => el.child(button(t, `pr-reply-${i}`, "Reply", (_e, cx) => view.openUrl?.(c.url, cx)))))));
}

function prBody(view, t, data, mergeUnavailable) {
  const { pr } = data;
  const banner = mergeBanner(t, pr, words(data));
  const controls = mergeControls(view, t, data, mergeUnavailable);
  return v_flex().w_full().min_w(0)
    .child(v_flex().w_full().flex_none().min_w(0).px(12).py(9).gap(7)
      .child(copy(pr.title, t, 15, "foreground").font_semibold().whitespace_normal())
      .child(h_flex().gap(4).flex_wrap().items_center()
        .child(copy(`${pr.headRefName} → ${pr.baseRefName} ·`, t, 10).truncate())
        .child(copy(`+${number(pr.additions ?? 0)}`, t, 10, "done")).child(copy(`−${number(pr.deletions ?? 0)}`, t, 10, "blocked"))
        .child(copy(`· ${count(pr.changedFiles ?? 0, "file")} · ${relativeTime(pr.updatedAt)}`, t, 10, "dim")))
      .when(Boolean(banner), el => el.child(banner))
      .when(Boolean(controls), el => el.child(controls)))
    .child(checksSection(view, t, data, summary(pr, data.checks)))
    .child(reviewsSection(t, reviewsOf(pr))).child(commentsSection(view, t, data));
}

const stat = (t, name, value, tone = "foreground") => h_flex().justify_between().gap(5).items_center()
  .child(copy(name, t)).child(copy(value, t, 11, tone));

function emptyBody(view, t, data) {
  const w = words(data);
  return v_flex().w_full().px(12).py(11).gap(9)
    .child(v_flex().gap(3).child(copy(data.branch, t, 14, "foreground").font_semibold()).child(copy(`No ${w.noun} for this branch yet.`, t)))
    .child(card(t).child(stat(t, data.mergeBase ? `Ahead of ${data.mergeBase}` : "Commits ahead", data.ahead === null ? "Unknown" : `↑${number(data.ahead)}`, data.ahead > 0 ? "done" : "muted"))
      .child(stat(t, `On ${w.host}`, data.pushed ? "Pushed" : "Not pushed", data.pushed ? "done" : "working"))
      .when(data.dirty !== null, el => el.child(stat(t, "Uncommitted", count(data.dirty, "file"))))
      .when(Array.isArray(data.templates), el => el.child(stat(t, `${w.ref === "#" ? "PR" : "MR"} template`, data.templates.length === 0 ? "None" :
        data.templates.length === 1 ? data.templates[0].split("/").pop() : count(data.templates.length, "template"), data.templates.length ? "done" : "muted"))))
    .child(button(t, "pr-create", view.busy ? `Opening ${w.host}…` : `Push and open a ${w.noun}`, (_e, cx) => view.create?.(data, cx), { full: true, primary: true, enabled: !view.busy }))
    .child(view.sendButton?.(t, data, "create", { create: true }, { full: true }))
    .when(view.menu?.id === "create", el => el.child(view.picker?.(t, data)));
}

function defaultBody(view, t, data) {
  const w = words(data);
  return v_flex().w_full().px(12).py(11).gap(8)
    .child(copy(`On ${data.branch}`, t, 13, "foreground").font_semibold())
    .child(label(t, `Your open ${w.noun}s`))
    .when(!data.rows.length, el => el.child(copy(`No open ${w.noun}s`, t)))
    .children(data.rows.map(row => card(t).id(`pr-list-${row.number}`).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => view.openUrl?.(row.url, cx))
      .child(copy(`${w.ref}${row.number} · ${row.title}`, t, 12, "foreground").truncate())
      .child(h_flex().gap(6).items_center()
        .child(copy(`${row.branch ?? ""} · ${REVIEW[row.reviewDecision]?.[0] ?? "Awaiting review"}`, t, 10).flex_1().truncate())
        .when(row.total > 0, el => el.child(checkResult(t, row))))));
}

export function draw(view, t, item, cached) {
  const data = item?.data, pr = data?.pr, stale = item?.error, prNumber = pr?.number ?? cached?.number;
  const [state, tone] = pr?.isDraft ? ["Draft", "muted"] : STATE[pr?.state ?? cached?.state] ?? [];
  const w = words(data), issue = stale ?? (data && messages[data.kind] ? data : null);
  const footer = data?.kind === "pr" && pr.state === "OPEN" ? {
    checks: data.checks.filter(c => c.status === "failed"),
    comments: data.comments.filter(comment => reviewFeedback(pr, comment)),
  } : null;
  const footerVisible = footer && (footer.checks.length || footer.comments.length);
  const body = data?.kind === "pr" ? prBody(view, t, data, Boolean(stale || item.loading))
    : data?.kind === "empty" ? emptyBody(view, t, data) : data?.kind === "default" ? defaultBody(view, t, data) : null;
  const content = body ?? (!issue ? copy(`Loading ${w.noun}…`, t, 12).p(12) : null);
  return panelFrame("pull-request", t)
    .child(h_flex().h(38).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(copy(w.Noun, t, 13, "foreground").font_semibold())
      .when(Boolean(prNumber), el => el.child(copy(`${w.ref}${prNumber}`, t, 11, "dim")))
      .when(Boolean(state), el => el.child(pill(t, state, tone)))
      .child(div().flex_1())
      .child(button(t, "pr-refresh", item?.loading ? "…" : "↻", (_e, cx) => { view.sync(cx, true); cx.notify(); }, { enabled: !item?.loading && !view.busy, hint: `Refresh ${w.noun}` }))
      .when(Boolean(pr?.url), el => el.child(button(t, "pr-github", `${w.host} ↗`, (_e, cx) => view.openUrl?.(pr.url, cx)))))
    .when(Boolean(issue), el => el.child(v_flex().px(12).py(9).gap(3).flex_none()
      .child(copy(messages[issue.kind](issue.hostKind ? words(issue) : w), t, 12, issue.kind === "rate" ? "working" : "muted"))
      .when(issue.kind === "error" && Boolean(issue.message), row => row.child(copy(issue.message, t, 11).whitespace_normal()))))
    .when(Boolean(view.actionNote), el => el.child(copy(view.actionNote, t, 11, "working").px(12).py(5).flex_none()))
    .child(div().flex_1().min_h(0).min_w(0).relative().child(v_flex().id("pr-scroll").absolute().inset_0().overflow_y_scroll()
      .when(Boolean(stale), el => el.opacity(0.55))
      .when(Boolean(content), el => el.child(content))))
    .when(Boolean(view.menu && view.menu.id !== "create"), el => el.child(view.picker?.(t, data)))
    .when(Boolean(footerVisible), el => el.child(v_flex().flex_none().p(9).gap(5).border_t(1).border_color(t.border)
      .child(view.sendButton?.(t, data, "all", footer, { primary: true, full: true }))
      .child(copy(`Working in ${data.branch}${item.checkedAt ? ` · checked ${relativeTime(item.checkedAt)}` : ""}`, t, 10, "dim").text_center().truncate())));
}
