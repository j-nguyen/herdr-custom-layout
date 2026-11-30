// The Integrations tab (D6): draws the settings and calls PullRequest methods. It never runs a program.
import { div } from "gpui-kit";
import { Editor, h_flex, Input, v_flex } from "gpui-base";
import { button, card, copy, label, pill } from "./ui.js";
import { API_TRACKERS, HOST_KINDS, JIRA_EDITIONS, KINDS, addConnection, removeConnection, setBranch, setConnection, setRepo, setStatus, toggleRepoTracker } from "./integrations.mjs";
import { cleanText } from "./data.mjs";
import { TEMPLATE_IDS } from "./prompts.mjs";

export const SECTIONS = [["connections", "Connections"], ["repos", "Repos"], ["status", "Status mapping"], ["branch", "Branch & PR"], ["prompts", "Prompts"]];

// A text box is made outside drawing (see PullRequest.materialize); until it exists the frame is empty.
const field = (t, view, id, value, apply, placeholder) => {
  const state = view.field(id, value ?? "", apply, placeholder);
  return div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).bg(t.background).h(30).child(state ? Input.new(state).h(24).w_full().text_size(12) : div());
};
const row = (t, name, control) => h_flex().gap(8).items_center().min_w(0).child(copy(name, t, 11).w(120).flex_none()).child(control);
const toggle = (t, id, text, on, action, options = {}) => button(t, id, `${on ? "☑" : "☐"} ${text}`, action, options);
const choice = (t, id, text, on, action, options = {}) => button(t, id, `${on ? "●" : "○"} ${text}`, action, { primary: on, ...options });
const hint = (t, text) => copy(text, t, 10, "dim").whitespace_normal();

const AUTH_TONE = { ok: "done", out: "working", missing: "blocked", error: "blocked" };

function trackerSelector(view, t, connection, { title, name, options, optional }) {
  const id = `${connection.id}.select.${name}`;
  const busy = view.trackerPending.has(connection.id);
  const selected = options.find(item => item.id === connection[name]);
  const input = view.field(id, "", data => data, options.length ? "Filter or enter ID" : "Enter ID");
  const query = input?.value().trim() ?? "";
  const matching = options.filter(item => `${item.name} ${item.id}`.toLowerCase().includes(query.toLowerCase()));
  const pick = value => (_e, cx) => view.chooseTrackerValue(connection, name, value, cx);
  return v_flex().gap(6).min_w(0)
    .child(row(t, title, hint(t, cleanText(selected?.name ?? connection[name] ?? (optional ? "All projects" : "Choose one")))))
    .child(h_flex().gap(5).flex_wrap()
      .when(optional, el => el.child(choice(t, `${id}-empty`, "All projects", !connection[name], pick(""), { enabled: !busy })))
      .children(matching.slice(0, 12).map(item => choice(t, `${id}-${item.id}`, cleanText(item.name).slice(0, 80), connection[name] === item.id,
        pick(item.id), { enabled: !busy, hint: item.id }))))
    .child(row(t, "", h_flex().flex_1().min_w(0).gap(6)
      .child(div().flex_1().min_w(0).px(6).py(2).rounded(5).border_1().border_color(t.border).bg(t.background).h(30)
        .child(input ? Input.new(input).h(24).w_full().text_size(12) : div()))
      .child(button(t, `${id}-manual`, "Use ID", pick(query), { enabled: !busy && Boolean(query) }))));
}

function apiTracker(view, t, c, auth) {
  const discovery = view.discovery.get(c.id);
  const linear = c.kind === "linear";
  return v_flex().gap(8).min_w(0)
    .when(!linear, el => el.child(row(t, "Jira edition", h_flex().flex_wrap().gap(6).children(
      Object.entries(JIRA_EDITIONS).map(([edition, title]) =>
        choice(t, `${c.id}-${edition}`, title, c.edition === edition, (_e, cx) => view.edit(cx, data => setConnection(data, c.id, { edition }))))))))
    .child(row(t, "Credential file", field(t, view, `${c.id}.credentialPath`, c.credentialPath,
      (data, value) => setConnection(data, c.id, { credentialPath: value }), "/path/to/credentials.json")))
    .child(hint(t, "Use a local plaintext JSON file with user-only permissions. Enter its absolute path."))
    .child(h_flex().gap(6).items_center().flex_wrap()
      .child(button(t, `${c.id}-check`, "Check sign-in", (_e, cx) => view.checkAuth(c, cx), { enabled: Boolean(c.credentialPath) && !view.trackerPending.has(c.id) }))
      .when(Boolean(auth), el => el.child(copy(auth.message, t, 11, AUTH_TONE[auth.state] ?? "muted")))
      .when(Boolean(auth?.siteUrl), el => el.child(button(t, `${c.id}-site`, "Open Jira ↗", (_e, cx) => view.openUrl(auth.siteUrl, cx))
        .max_w(180)).child(hint(t, auth.siteUrl))))
    .when(Boolean(discovery?.truncated), el => el.child(hint(t, "Discovery reached its limit. Enter an ID to check an item outside the results.")))
    .when(Boolean(c.credentialPath && linear), el => el.child(trackerSelector(view, t, c, { title: "Team", name: "teamId", options: discovery?.teams ?? [] })))
    .when(Boolean(c.credentialPath && linear && c.teamId), el => el.child(trackerSelector(view, t, c, { title: "Project", name: "projectId", options: discovery?.projects ?? [], optional: true })))
    .when(Boolean(c.credentialPath && !linear), el => el.child(trackerSelector(view, t, c, { title: "Project", name: "projectKey", options: discovery?.projects ?? [] })))
    .when(Boolean(c.credentialPath && !linear && c.projectKey), el => el.child(trackerSelector(view, t, c, { title: "Issue type for New", name: "issueTypeId", options: discovery?.issueTypes ?? [] })));
}

function connection(view, t, c) {
  const auth = view.auth.get(c.id);
  const hostOn = c.role !== "tracker", trackerOn = c.role !== "host";
  // At least one of the two stays on.
  const role = (host, tracker) => host && tracker ? "both" : host ? "host" : tracker ? "tracker" : c.role;
  return card(t).gap(10).p(12).id(`conn-${c.id}`)
    .child(h_flex().gap(6).items_center().child(pill(t, KINDS[c.kind], "muted"))
      .child(field(t, view, `${c.id}.name`, c.name, (data, value) => setConnection(data, c.id, { name: value })))
      .child(button(t, `${c.id}-remove`, "Remove", (_e, cx) => view.edit(cx,data => removeConnection(data, c.id)), { hint: "Remove this connection" })))
    .when(API_TRACKERS.includes(c.kind), el => el.child(apiTracker(view, t, c, auth)))
    .when(HOST_KINDS.includes(c.kind), el => el.child(row(t, "Host name", field(t, view, `${c.id}.host`, c.host, (data, value) => setConnection(data, c.id, { host: value }), c.kind === "github" ? "github.com" : "gitlab.com")))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(toggle(t, `${c.id}-host`, "Pull requests", hostOn, (_e, cx) => view.edit(cx,data => setConnection(data, c.id, { role: role(!hostOn, trackerOn) })), { enabled: trackerOn, hint: trackerOn ? null : "Enable Tickets before turning off Pull requests; a connection needs at least one role." }))
        .child(toggle(t, `${c.id}-tracker`, "Tickets", trackerOn, (_e, cx) => view.edit(cx,data => setConnection(data, c.id, { role: role(hostOn, !trackerOn) })), { enabled: hostOn, hint: hostOn ? null : "Enable Pull requests before turning off Tickets; a connection needs at least one role." }))
        .child(copy("Keep at least one role enabled", t, 10, "dim"))
        .child(button(t, `${c.id}-check`, "Check sign-in", (_e, cx) => view.checkAuth(c, cx), { enabled: auth?.state !== "checking" }))
        .child(button(t, `${c.id}-login`, "Sign in…", (_e, cx) => view.signIn(c, cx), { hint: "Opens the CLI's own sign-in in a terminal" }))
        .when(Boolean(auth), r => r.child(copy(auth.message, t, 11, AUTH_TONE[auth.state] ?? "muted")))))
    .when(c.kind === "local", el => el.child(row(t, "Folder", h_flex().flex_1().min_w(0).gap(6)
        .child(field(t, view, `${c.id}.folder`, c.folder, (data, value) => setConnection(data, c.id, { folder: value }), "/path/to/tickets"))
        .child(button(t, `${c.id}-pick`, "Pick…", (_e, cx) => view.pickFolder(c, cx))))
      ).child(row(t, "Key prefix", field(t, view, `${c.id}.prefix`, c.prefix, (data, value) => setConnection(data, c.id, { prefix: value }), "T").max_w(160)))
      .child(hint(t, "One KEY.md per ticket, with title, status, assignee and labels as front matter.")))
    .when(c.kind === "command", el => el.child(row(t, "Command", field(t, view, `${c.id}.command`, c.command, (data, value) => setConnection(data, c.id, { command: value }), "/path/to/tracker --profile work")))
      .child(row(t, "Key pattern", field(t, view, `${c.id}.keyPattern`, c.keyPattern, (data, value) => setConnection(data, c.id, { keyPattern: value }), "^[A-Z]+-\\d+$")))
      .child(row(t, "Ticket URL", field(t, view, `${c.id}.urlTemplate`, c.urlTemplate, (data, value) => setConnection(data, c.id, { urlTemplate: value }), "https://tracker.example/{key}")))
      .child(toggle(t, `${c.id}-create`, "Can create tickets", c.canCreate === true, (_e, cx) => view.edit(cx,data => setConnection(data, c.id, { canCreate: c.canCreate !== true }))))
      .child(hint(t, "Run without a shell as: list --scope mine|team, get KEY, move KEY STATUS, create --title T --body B. Exit 0 means success.")));
}

function connections(view, t, config) {
  return v_flex().gap(12)
    .child(hint(t, "GitHub and GitLab use CLI sign-in. Linear and Jira read credentials from a local file."))
    .children(config.connections.map(c => connection(view, t, c)))
    .when(!config.connections.length, el => el.child(copy("No connections yet. Without any, the Pull Requests panel works as before.", t)))
    .child(h_flex().gap(6).flex_wrap().children(Object.entries(KINDS).map(([kind, name]) => button(t, `add-${kind}`, `+ ${name}`, (_e, cx) => view.edit(cx,data => addConnection(data, kind))))));
}

function repos(view, t, config) {
  const repo = view.repoNow;
  if (!repo) return copy(view.repoNote ?? "Open this tab from a space inside a git repository.", t);
  const settings = config.repos[repo.key] ?? { tickets: [], scope: {}, host: null };
  const hosts = config.connections.filter(c => HOST_KINDS.includes(c.kind) && c.role !== "tracker");
  const trackers = config.connections.filter(c => c.role !== "host");
  const choices = [["auto", "Automatic", null], ...hosts.map(c => [c.id, c.name, c.id]), ["none", "Off", "none"]];
  return v_flex().gap(12)
    .child(copy(repo.folder, t, 12, "foreground").truncate())
    .child(hint(t, `Detected: ${repo.detect.host ? `${KINDS[repo.detect.host]} (${repo.detect.hostname})` : "no GitHub or GitLab remote"}`))
    .child(label(t, "Pull requests"))
    .child(h_flex().gap(6).flex_wrap().children(choices.map(([id, name, value]) => choice(t, `repo-host-${id}`, name, (settings.host ?? null) === value, (_e, cx) => view.edit(cx,data => setRepo(data, repo.key, { host: value }))))))
    .child(label(t, "Tickets from"))
    .when(!trackers.length, el => el.child(copy("Add a tracker under Connections first.", t)))
    .children(trackers.map(c => h_flex().gap(8).items_center().min_w(0)
      .child(toggle(t, `repo-tracker-${c.id}`, c.name, settings.tickets.includes(c.id), (_e, cx) => view.edit(cx,data => toggleRepoTracker(data, repo.key, c.id))))
      .when(settings.tickets.includes(c.id), el => el.child(API_TRACKERS.includes(c.kind)
        ? h_flex().gap(6).flex_wrap().children([["mine", "Mine"], ["team", "Team"]].map(([scope, title]) =>
          choice(t, `${c.id}-scope-${scope}`, title, (settings.scope[c.id] || "mine") === scope,
            (_e, cx) => view.edit(cx, data => setRepo(data, repo.key, { scope: { ...(data.repos[repo.key]?.scope ?? {}), [c.id]: scope } })))))
        : field(t, view, `${repo.key}.scope.${c.id}`, settings.scope[c.id], (data, value) => setRepo(data, repo.key, { scope: { ...(data.repos[repo.key]?.scope ?? {}), [c.id]: value } }), "mine or team").max_w(240)))));
}

function status(view, t, config) {
  const trackers = config.connections.filter(c => c.role !== "host");
  if (!trackers.length) return copy("Add a tracker under Connections first.", t);
  const fields = [["todo", "To do"], ["progress", "In progress"], ["review", "In review"], ["done", "Done"], ["onStart", "On start, move to"], ["onPr", "On PR, move to"], ["onMerge", "On merge, move to"]];
  return v_flex().gap(12).child(hint(t, "Type the tracker's status names, separated by commas. The first name is used when moving a ticket."))
    .children(trackers.map(c => {
      const map = config.statusMap[c.id] ?? {};
      const names = view.discovery?.get(c.id)?.statuses ?? [];
      return card(t).child(copy(c.name, t, 12, "foreground").font_semibold())
        .when(names.length > 0, el => el.child(hint(t, `Available statuses: ${names.map(name => cleanText(name).slice(0, 200)).join(", ")}`)))
        .children(fields.map(([name, title]) => row(t, title, field(t, view, `${c.id}.status.${name}`, map[name], (data, value) => setStatus(data, c.id, { [name]: value })))))
        .child(h_flex().gap(6).flex_wrap()
          .child(toggle(t, `${c.id}-writeback`, "Update the tracker when a PR opens", map.writeBack === true, (_e, cx) => view.edit(cx,data => setStatus(data, c.id, { writeBack: map.writeBack !== true }))))
          .child(toggle(t, `${c.id}-onlystart`, "Only when starting from a ticket", map.onlyOnStart === true, (_e, cx) => view.edit(cx,data => setStatus(data, c.id, { onlyOnStart: map.onlyOnStart !== true })))));
    }));
}

function branch(view, t, config) {
  const b = config.branch;
  return v_flex().gap(12)
    .child(row(t, "Branch name", field(t, view, "branch.name", b.name, (data, value) => setBranch(data, { name: value }), "{key}-{slug}")))
    .child(row(t, "Base branch", field(t, view, "branch.base", b.base, (data, value) => setBranch(data, { base: value }), "the repository's default")))
    .child(row(t, "Agent", field(t, view, "branch.agent", b.agent, (data, value) => setBranch(data, { agent: value }), "claude, codex…")))
    .child(row(t, "PR footer", field(t, view, "branch.footer", b.footer, (data, value) => setBranch(data, { footer: value }), "Closes {key}")))
    .child(hint(t, "{key} is the ticket key and {slug} a short form of its title."));
}

const TITLES = { fix: "Fix checks and review feedback", create: "Open a pull request", start: "Start a ticket" };

function prompts(view, t) {
  const p = view.promptEdit;
  return v_flex().gap(12)
    .child(hint(t, "These wordings are used wherever Herdr hands work to an agent. {{name}} fills in a value; text from trackers and hosts is quoted and capped for you. A repo's own wording wins over the shared one."))
    .child(h_flex().gap(6).flex_wrap().children(TEMPLATE_IDS.map(id => choice(t, `tpl-${id}`, TITLES[id] ?? id, p.id === id, (_e, cx) => view.selectTemplate(id, p.scope, cx)))))
    .child(h_flex().gap(6).items_center()
      .child(choice(t, "tpl-everywhere", "All repos", p.scope === "all", (_e, cx) => view.selectTemplate(p.id, "all", cx)))
      .child(choice(t, "tpl-repo", "This repo only", p.scope === "repo", (_e, cx) => view.selectTemplate(p.id, "repo", cx), { enabled: Boolean(view.repoNow) }))
      .child(copy(p.source ? `Editing ${p.source}` : "", t, 10, "dim")))
    .child(div().h(260).flex_none().rounded(5).border_1().border_color(t.border).child(p.editor ? Editor.new(p.editor).size_full() : copy("Loading…", t).p(8)))
    .child(h_flex().gap(6).items_center()
      .child(button(t, "tpl-save", "Save", (_e, cx) => view.saveTemplate(cx), { primary: true, enabled: Boolean(p.editor) }))
      .child(button(t, "tpl-reset", "Reset to built-in", (_e, cx) => view.resetTemplate(cx), { enabled: Boolean(p.editor), hint: "Remove this edit" }))
      .child(copy(p.note ?? "", t, 11, "working")))
    .child(label(t, "Per-agent prefix"))
    .child(h_flex().gap(6).items_center()
      .child(field(t, view, "agent.key", p.agentKey, (data, value) => { view.promptEdit.agentKey = value; return data; }, "agent, e.g. claude"))
      .child(field(t, view, "agent.prefix", p.agentPrefix, (data, value) => { view.promptEdit.agentPrefix = value; return data; }, "text placed before the prompt"))
      .child(button(t, "agent-save", "Save", (_e, cx) => view.saveAgentPrefix(cx))));
}

export function drawSettings(view, t) {
  const config = view.config, section = view.section;
  const body = section === "connections" ? connections(view, t, config) : section === "repos" ? repos(view, t, config)
    : section === "status" ? status(view, t, config) : section === "branch" ? branch(view, t, config) : prompts(view, t);
  return v_flex().id("integrations").size_full().min_h(0).bg(t.background).text_color(t.foreground)
    .child(h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(copy("Integrations", t, 13, "foreground").font_semibold())
      .children(SECTIONS.map(([id, name]) => button(t, `section-${id}`, name, (_e, cx) => view.openSection(id, cx), { primary: section === id })))
      .child(div().flex_1())
      .child(copy(view.settingsNote ?? "Saved automatically", t, 10, view.settingsNote ? "working" : "dim")))
    .child(div().flex_1().min_h(0).relative().child(v_flex().id("integrations-scroll").absolute().inset_0().overflow_y_scroll().p(16).gap(12).child(body.w_full().max_w(820).flex_none())));
}
