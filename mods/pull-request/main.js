import { View } from "gpui-kit";
import { EditorState, InputState } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, focused, hc, home, knownAgents, layout, notify, openOverlay, panes, pickFolder, props, readTextFile, run, setShared, settings, shared, spaces, terminals, theme, window, writeTextFile } from "herdr";
import { backoff, cleanText, commentSnapshot, newComments, nextPoll, statusKey, summary } from "./data.mjs";
import { draw, drawPicker, drawPromptPreview, splitSend, words } from "./ui.js";
import { chooseAgent, idle, mergeAction, safePath, sendArgs, taskFor, webUrl, worktreeAgents } from "./actions.mjs";
import { authStatus, createHosts, createReviewReader, loginCommand, matchHost, parseRemotes } from "./hosts.mjs";
import { BUILTIN, MAX_SEND, TEMPLATE_IDS, createPromptStore, repoHash } from "./prompts.mjs";
import { API_TRACKERS, createIntegrationsStore, defaultIntegrations, detectRepo, repoKeyOf, setConnection, settingsFor, statusNames, validJiraProject, validJiraType, validLinearId } from "./integrations.mjs";
import { POLL as BOARD_POLL, canStartTicket, createLinksStore, linksFor, loadBoard, pendingWritebacks, shareable, updateLinkedTicket, writeBacks } from "./board.mjs";
import { createSources, keyOk } from "./sources.mjs";
import { createTrackerHttp } from "./source-http.mjs";
import { drawSettings } from "./settings.js";
import { drawBoard } from "./board.js";
import { drawStart } from "./start.js";
import { branchName, startTicket } from "./start.mjs";
import { startTask } from "./actions.mjs";
import { drawTicket } from "./ticket.js";
import { drawAutomations } from "./automations-ui.js";
import { drawScheduler } from "./scheduler.js";
import { TICK, createAutomationStore, dueBetween, nextRuns, normalizeAutomation, overlapDecision, placeFor, readRunLog, runCommand, runPrompt } from "./automations.mjs";

// Everything this mod keeps for the user lives in one folder under the app's data folder (D15).
export const dataDir = () => `${appHome()}/data/pull-request-integrations`;
const TEMPLATE_REFRESH = 30000;
const HOST_URLS = { github: "github.com", gitlab: "gitlab.com" };
const POLL_FALLBACK = 60000;
const ticketSources = () => createSources({ exec, read: path => readTextFile(path), write: writeTextFile,
  trackerHttp: createTrackerHttp({ exec, appHome }) });
const credentialsOf = c => JSON.stringify([c?.kind, c?.host, c?.edition, c?.credentialPath]);
const selectionOf = c => JSON.stringify([c?.teamId, c?.projectId, c?.projectKey, c?.issueTypeId]);
const sameTracker = (a, b) => Boolean(b) && credentialsOf(a) === credentialsOf(b) && selectionOf(a) === selectionOf(b);
const TRACKER_SELECTIONS = { teamId: validLinearId, projectId: validLinearId, projectKey: validJiraProject, issueTypeId: validJiraType };
const WRITEBACK_ACTIVE = "tickets.writeback.active";
// A Linear move can do up to twelve 20-second helper calls. An interrupted view's reservation expires.
const WRITEBACK_WINDOW = 300000;

export function location() {
  const f = focused(), space = spaces().find(s => s.id === f?.space) ?? spaces().find(s => s.active);
  const pane = f?.pane && panes().find(p => p.pane === f.pane);
  const terminal = f?.shown ?? f?.terminal;
  const peek = f?.pane === null && terminal;
  const on = peek ? (terminal.includes("/") ? terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: f?.cwd || pane?.cwd || space?.folder, on, space: space?.id,
    branch: !peek && !f?.shown ? pane?.branch ?? space?.branch : null };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Whether the right panel is open on one of this mod's stack children ("pull-request", "ticket" or "automations").
function shown(id = "pull-request") {
  if (checking() || !window()?.visible) return false;
  const tree = layout(), panel = find(tree, "panel"), stack = find(tree, "panel-body");
  return Boolean(panel && !panel.hidden && stack?.active === id);
}

function seed(loc) {
  const entries = shared("pr.status") ?? {};
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.on !== loc.on || (loc.branch && loc.branch !== entry.branch) || !entry.number) continue;
    const root = entry.folder ?? key;
    if (loc.cwd === root || loc.cwd?.startsWith(`${root}/`)) return entry;
  }
  return null;
}

export default class PullRequest extends View {
  init(_props, cx) {
    const prompt = props()?.promptPreview;
    if (typeof prompt === "string") {
      this.promptPreview = prompt;
      this.promptId = props()?.promptId;
      this.promptReadonly = props()?.promptReadonly === true;
      this.promptTemplate = props()?.promptTemplate;
      this.promptTitle = props()?.promptTitle;
      this.promptEditor = EditorState.new({ value: prompt, readonly: this.promptReadonly, soft_wrap: true, line_numbers: false, folding: false });
      return;
    }
    this.hosts = createHosts(exec);
    this.store = createPromptStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    this.initIntegrations(cx);
    this.read = createReviewReader(exec, { hosts: this.hosts, settings: loc => this.repoSettings(loc) });
    this.mode = props()?.view ?? null;
    if (this.mode === "settings") { this.initSettings(cx); return; }
    if (this.mode === "board") { this.initBoard(cx); return; }
    if (this.mode === "start") { this.initStart(cx); return; }
    if (this.mode === "automations") { this.initAutomations(cx); return; }
    if (this.mode === "scheduler") { this.initScheduler(cx); return; }
    this.templates = new Map();
    this.previews = new Map();
    this.previewCount = 0;
    this.sent = new Map();
    cx.spawn(async () => {
      try {
        for (const [subject, entries] of Object.entries(await this.store.loadSent())) if (!this.sent.has(subject)) this.sent.set(subject, entries);
      } catch { /* The log is only for "View sent prompt"; sending still works without it. */ }
    });
    this.entries = new Map();
    this.rate = new Map();
    this.harnesses = new Map();
    this.pending = new Map();
    this.delivered = new Map();
    try { this.seen = new Map(JSON.parse(localStorage.getItem("pr.seen") ?? "[]")); }
    catch { this.seen = new Map(); }
    try { this.picks = new Map(JSON.parse(localStorage.getItem("pr.agent") ?? "[]")); }
    catch { this.picks = new Map(); }
    if (this.mode === "ticket") this.initTicket(cx);
    if (!checking()) cx.timer.every(1000, (cx) => {
      if (this.mode === "ticket") this.syncTicket(cx);
      else if (shown()) this.sync(cx);
      else this.viewing = null;
      this.collectOutbox(cx);
      this.checkConfig(cx);
      this.drain(cx);
    });
  }

  // ---- the Integrations file (D6): every view reads it, the settings tab writes it ----
  initIntegrations(cx) {
    this.config = defaultIntegrations();
    this.repoKeys = new Map();
    this.seenRev = shared("integrations.rev") ?? 0;
    this.integrations = createIntegrationsStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile, onSaved: () => {
      this.ownRev = (shared("integrations.rev") ?? 0) + 1;
      setShared("integrations.rev", this.ownRev);
    } });
    this.configReady = new Promise(done => {
      cx.spawn(async cx => {
        try { this.config = await this.integrations.load(); } catch { /* No file, or unreadable: today's behaviour. */ }
        this.materialize();
        done();
        cx.notify();
      });
    });
  }

  // Another copy saved the file: read it again. Our own saves are already in `this.config`.
  checkConfig(cx) {
    const rev = shared("integrations.rev") ?? 0;
    if (rev === this.seenRev) return;
    this.seenRev = rev;
    if (rev === this.ownRev) return;
    cx.spawn(async cx => {
      try {
        const before = this.config;
        this.config = await this.integrations.load();
        this.refreshConnectionState(before);
        this.releaseFields?.();
        this.materialize();
      } catch { /* Keep what we have. */ }
      cx.notify();
    });
  }

  repoSettings(loc) {
    return settingsFor(this.config, this.repoKeys.get(loc.cwd));
  }

  // ---- Integrations tab (view: "settings") ----
  initSettings(cx) {
    this.section = props()?.section ?? "connections";
    this.fields = new Map();
    this.auth = new Map();
    this.discovery = new Map();
    this.trackerPending = new Map();
    this.sourceFor = ticketSources();
    this.pendingEdits = [];
    this.settingsNote = null;
    const id = TEMPLATE_IDS.includes(props()?.template) ? props().template : "fix";
    this.promptEdit = { id, scope: "all", editor: null, source: "", note: null, agentKey: "", agentPrefix: "" };
    this.loadRepoNow(cx);
    this.selectTemplate(id, "all", cx);
    if (!checking()) cx.timer.every(1000, cx => {
      this.checkConfig(cx);
      if (this.fieldsDirty) { this.materialize(); cx.notify(); }
    });
  }

  releaseFields() {
    for (const state of this.fields?.values() ?? []) state.release?.();
    this.fields?.clear();
    this.fieldsDirty = true;
  }

  refreshConnectionState(before) {
    if (!this.auth) return;
    for (const c of before.connections) {
      const current = this.config.connections.find(item => item.id === c.id);
      const newCredentials = credentialsOf(c) !== credentialsOf(current);
      if (newCredentials || !sameTracker(c, current)) {
        this.discovery.delete(c.id);
        this.trackerPending.delete(c.id);
        if (newCredentials || this.auth.get(c.id)?.state === "checking") this.auth.delete(c.id);
      }
      for (const key of this.fields.keys()) {
        if (!key.startsWith(`${c.id}.`)) continue;
        if (!current || (c.edition !== current.edition && key.endsWith(".credentialPath")) ||
          (!sameTracker(c, current) && key.startsWith(`${c.id}.select.`))) {
          this.fields.get(key).release?.();
          this.fields.delete(key);
        }
      }
    }
  }

  // A text box keeps its own state. `apply(data, text)` returns the new settings (or `data` itself for no change).
  // While drawing it only hands out a box that exists; a missing one is made soon after by `materialize()`.
  field(id, value, apply, placeholder) {
    let state = this.fields.get(id);
    if (!state) {
      if (this.rendering) { this.fieldsDirty = true; return null; }
      state = InputState.new({ placeholder, value: String(value ?? "") });
      this.fields.set(id, state);
      state.on("change", (_event, cx) => {
        const text = state.value();
        if (apply(this.config, text) !== this.config) this.edit(cx, data => apply(data, text));
        else cx.notify();
      });
    }
    return state;
  }

  // Settings save themselves: the change shows at once, and the file is written 300 ms after the last change.
  edit(cx, change) {
    const before = this.config;
    this.config = change(this.config);
    this.refreshConnectionState(before);
    this.pendingEdits.push(change);
    this.settingsNote = "Saving…";
    this.saveTimer?.cancel?.();
    this.saveTimer = cx.timer.after(300, cx => this.flush(cx));
    this.materialize();
    cx.notify();
  }

  async flush(cx) {
    const edits = this.pendingEdits.splice(0);
    this.saveTimer = null;
    if (!edits.length) return;
    try {
      await this.integrations.change(data => edits.reduce((current, change) => change(current), data));
      this.settingsNote = null;
    } catch (error) { this.settingsNote = `Could not save: ${error.message ?? error}`; }
    cx.notify();
  }

  openSection(id, cx) {
    this.section = id;
    this.materialize();
    cx.notify();
  }

  loadRepoNow(cx) {
    cx.spawn(async cx => {
      try {
        const loc = location();
        const top = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: loc.cwd, on: loc.on, timeout: 15000 });
        if (top.code !== 0) { this.repoNote = "This space is not in a git repository."; return; }
        const [folder, common] = top.stdout.split("\n").map(line => line.trim());
        const remotes = await exec("git", ["remote", "-v"], { cwd: folder, on: loc.on, timeout: 15000 });
        const key = repoKeyOf(loc.on, common);
        this.repoNow = { key, folder, on: loc.on, hash: repoHash(key), detect: detectRepo(remotes.stdout, this.config.connections, this.config.repos[key]) };
      } catch (error) { this.repoNote = String(error.message ?? error); }
      this.materialize();
      cx.notify();
    });
  }

  // The Prompts section: the editor shows what a send would use for this template and scope.
  selectTemplate(id, scope, cx) {
    const old = this.promptEdit.editor;
    this.promptEdit = { ...this.promptEdit, id, scope: scope === "repo" && this.repoNow ? "repo" : "all", editor: null, source: "", note: null };
    old?.release();
    const state = this.promptEdit;
    cx.spawn(async cx => {
      try {
        const edit = await this.store.editOf(id, { repoHash: state.scope === "repo" ? this.repoNow.hash : undefined });
        if (this.promptEdit !== state) return;
        state.source = edit ? (edit.repo ? "this repo's wording" : "the shared wording") : "the built-in wording";
        state.editor = EditorState.new({ value: edit?.text ?? BUILTIN[id], language: "markdown", soft_wrap: true, line_numbers: false, folding: false });
      } catch (error) { state.note = `Could not read the template: ${error.message ?? error}`; }
      cx.notify();
    });
    cx.notify();
  }

  bumpRev() {
    this.ownRev = (shared("integrations.rev") ?? 0) + 1;
    setShared("integrations.rev", this.ownRev);
  }

  saveTemplate(cx) {
    const { id, scope, editor } = this.promptEdit;
    if (!editor) return;
    cx.spawn(async cx => {
      try {
        await this.store.saveTemplate(id, editor.value(), { repoHash: scope === "repo" ? this.repoNow.hash : undefined });
        this.promptEdit.note = "Saved";
        this.bumpRev();
      } catch (error) { this.promptEdit.note = `Could not save: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  resetTemplate(cx) {
    const { id, scope } = this.promptEdit;
    cx.spawn(async cx => {
      try {
        await this.store.resetTemplate(id, { repoHash: scope === "repo" ? this.repoNow.hash : undefined });
        this.bumpRev();
        this.selectTemplate(id, scope, cx);
        this.promptEdit.note = "Back to the built-in wording";
      } catch (error) { this.promptEdit.note = `Could not reset: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  saveAgentPrefix(cx) {
    const { agentKey, agentPrefix } = this.promptEdit;
    cx.spawn(async cx => {
      try {
        await this.store.saveAgentPrefix(String(agentKey ?? "").trim(), agentPrefix ?? "");
        this.promptEdit.note = "Agent prefix saved";
        this.bumpRev();
      } catch (error) { this.promptEdit.note = `Could not save: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  checkAuth(connection, cx) {
    const id = connection.id;
    if (this.trackerPending.has(id)) return;
    const pending = {};
    this.trackerPending.set(id, pending);
    this.auth.set(id, { state: "checking", message: "Checking…" });
    cx.spawn(async cx => {
      const current = () => this.trackerPending.get(id) === pending && sameTracker(connection, this.config.connections.find(c => c.id === id));
      try {
        if (API_TRACKERS.includes(connection.kind)) {
          const source = this.sourceFor(connection);
          const viewer = await source.checkAuth();
          if (!current()) return;
          const metadata = await source.metadata();
          if (!current()) return;
          this.discovery.set(id, metadata);
          this.auth.set(id, { state: "ok", message: viewer.name ? `Signed in as ${cleanText(viewer.name).slice(0, 80)}` : "Signed in", siteUrl: viewer.siteUrl });
          this.materialize();
        } else {
          const status = await authStatus(exec, connection.kind, connection.host, { cwd: this.repoNow?.folder, on: null });
          if (current()) this.auth.set(id, status);
        }
      } catch (error) {
        if (current()) this.auth.set(id, { state: "error", message: error.message });
      } finally {
        if (this.trackerPending.get(id) === pending) this.trackerPending.delete(id);
      }
      cx.notify();
    });
    cx.notify();
  }

  chooseTrackerValue(connection, name, input, cx) {
    const id = connection.id, value = input.trim();
    if (this.trackerPending.has(id) || !sameTracker(connection, this.config.connections.find(c => c.id === id))) return;
    if (!(name === "projectId" && !value) && !TRACKER_SELECTIONS[name]?.(value)) {
      this.settingsNote = "Enter a valid team ID, project key or ID, or issue type ID.";
      cx.notify();
      return;
    }
    const patch = data => setConnection(data, id, { [name]: value || undefined });
    const candidate = patch(this.config).connections.find(c => c.id === id);
    const pending = {};
    this.trackerPending.set(id, pending);
    this.settingsNote = "Checking selection…";
    cx.spawn(async cx => {
      const current = () => this.trackerPending.get(id) === pending && sameTracker(connection, this.config.connections.find(c => c.id === id));
      try {
        const source = this.sourceFor(candidate);
        const metadata = await source.metadata();
        if (!current()) return;
        this.edit(cx, data => sameTracker(connection, data.connections.find(c => c.id === id)) ? patch(data) : data);
        this.discovery.set(id, metadata);
        this.materialize();
      } catch (error) {
        if (current()) this.settingsNote = error.message;
      } finally {
        if (this.trackerPending.get(id) === pending) this.trackerPending.delete(id);
      }
      cx.notify();
    });
    cx.notify();
  }

  // Sign-in is the CLI's own, in a terminal the person can see; no token passes through this mod.
  signIn(connection, cx) {
    const command = loginCommand(connection.kind, connection.host);
    if (!command) return;
    cx.spawn(async cx => {
      try {
        const cwd = this.repoNow?.folder;
        const result = checked(await hc(["run", "--bg", "--no-parent", "--json", ...cwd ? ["--cwd", cwd] : [], "--", ...command]));
        const address = JSON.parse(result.stdout).address;
        const deadline = Date.now() + 2000;
        while (!terminals().some(term => term.address === address) && Date.now() < deadline) await cx.sleep(100);
        run("terminal.peek", { terminal: address });
      } catch (error) { this.settingsNote = `Could not start sign-in: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  pickFolder(connection, cx) {
    cx.spawn(async cx => {
      const folder = await pickFolder({ prompt: "Choose" });
      if (folder) {
        this.fields.get(`${connection.id}.folder`)?.set_value(folder);
        this.edit(cx, data => ({ ...data, connections: data.connections.map(c => c.id === connection.id ? { ...c, folder } : c) }));
      }
    });
  }

  // ---- Tickets board tab (view: "board") ----
  initBoard(cx) {
    this.sourceFor = ticketSources();
    this.links = createLinksStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    this.board = null;
    this.boardDue = 0;
    this.boardDelay = 0;
    this.updatePending = new Set();
    this.creatingTicket = false;
    this.creating = false;
    if (checking()) return;
    this.refreshSeen = shared("tickets.refresh") ?? 0;
    cx.timer.every(1000, cx => {
      this.checkConfig(cx);
      if (this.fieldsDirty) { this.materialize(); cx.notify(); }
      const refresh = shared("tickets.refresh") ?? 0;
      if (refresh !== this.refreshSeen) { this.refreshSeen = refresh; this.boardDue = 0; }
      // Only while the Tickets tab is the one showing. A load that fell due meanwhile happens when it is shown again.
      if (this.boardShown() && Date.now() >= this.boardDue) this.loadBoardNow(cx);
    });
    this.loadBoardNow(cx);
  }

  boardShown() {
    if (!window()?.visible) return false;
    return spaces().find(space => space.active)?.tabs?.find(tab => tab.active)?.name === "Tickets";
  }

  // Reads the repo's trackers, branches and PRs. Every two minutes while the window shows; five minutes or more after a rate limit.
  loadBoardNow(cx, force = false) {
    if (this.boardLoading || (!force && Date.now() < this.boardDue)) return;
    this.boardLoading = true;
    cx.spawn(async cx => {
      try {
        await this.configReady; // The first load must see the saved trackers, not the defaults.
        const loc = location();
        const links = await this.links.load();
        const board = await loadBoard({ exec, sourceFor: this.sourceFor, hosts: this.hosts, config: this.config, links, ctx: { cwd: loc.cwd, on: loc.on } });
        const limited = board.errors?.some(error => /rate limit|\b429\b/i.test(error.message));
        const previousDelay = this.boardDelay;
        this.boardDelay = limited ? backoff(previousDelay) : 0;
        this.boardDue = Date.now() + (limited ? this.boardDelay : BOARD_POLL);
        this.board = board;
        this.boardCheckedAt = Date.now();
        this.boardNote = null;
        if (board.kind === "ok") {
          setShared("tickets.data", { ...(shared("tickets.data") ?? {}), [board.repoKey]: { at: Date.now(), entries: shareable(board.columns) } });
          await this.writeBack(board, links, loc, previousDelay);
        }
      } catch (error) {
        this.boardNote = String(error.message ?? error);
        this.boardDelay = backoff(this.boardDelay);
        this.boardDue = Date.now() + this.boardDelay;
      } finally { this.boardLoading = false; cx.notify(); }
    });
  }

  // F3: an uncertain update keeps its original target and is checked without issuing another move.
  async writeBack(board, links, loc, previousDelay = 0) {
    const existing = linksFor(links, board.repoKey);
    const review = pendingWritebacks(existing);
    board.updates = review;
    for (const [mode, items] of [["check", review], ["automatic", writeBacks(board.columns, this.config.statusMap, existing)]]) {
      for (const item of items) {
        const connection = this.config.connections.find(c => c.id === item.conn);
        if (!connection || board.errors?.some(error => error.name === connection.name && /rate limit|\b429\b/i.test(error.message))) continue;
        const source = this.sourceFor(connection, { cwd: board.folder, on: loc.on });
        try { await this.applyWriteback(board.repoKey, item, source, mode); }
        catch (error) {
          this.boardNote = `Could not ${mode === "check" ? "check" : "update"} ${item.key}: ${error.message ?? error}`;
          if (error.kind === "rate") {
            this.boardDelay = this.boardDelay || backoff(previousDelay);
            this.boardDue = Math.max(this.boardDue, Date.now() + this.boardDelay);
            break;
          }
        }
      }
    }
    board.updates = pendingWritebacks(linksFor(await this.links.load(), board.repoKey));
  }

  async applyWriteback(repoKey, item, source, mode) {
    const key = JSON.stringify([repoKey, item.branch]), now = Date.now();
    const active = Object.fromEntries(Object.entries(shared(WRITEBACK_ACTIVE) ?? {}).filter(([, entry]) => entry.until > now));
    if (active[key]) return "unchanged";
    const attempt = `${now.toString(36)}-${Math.random().toString(36).slice(2)}`;
    setShared(WRITEBACK_ACTIVE, { ...active, [key]: { attempt, until: now + WRITEBACK_WINDOW } });
    try { return await updateLinkedTicket({ store: this.links, repoKey, item, source, mode, attempt }); }
    finally {
      const current = shared(WRITEBACK_ACTIVE) ?? {};
      if (current[key]?.attempt === attempt) {
        delete current[key];
        setShared(WRITEBACK_ACTIVE, current);
      }
    }
  }

  reviewWriteback(item, retry, cx) {
    const board = this.board;
    if (board?.kind !== "ok" || this.boardLoading || this.updatePending.has(item.branch)) return;
    const connection = this.config.connections.find(c => c.id === item.conn);
    const loc = location();
    if (!connection) {
      this.boardNote = `The tracker connection for ${item.key} is unavailable.`;
      cx.notify();
      return;
    }
    this.updatePending.add(item.branch);
    cx.spawn(async cx => {
      try {
        const source = this.sourceFor(connection, { cwd: board.folder, on: loc.on });
        const result = await this.applyWriteback(board.repoKey, item, source, retry ? "retry" : "check");
        this.boardNote = result === "needs-review" ? `${item.key} has not reached ${item.status}.`
          : result === "unchanged" ? `No update was sent for ${item.key}.` : `${item.key} is up to date.`;
      } catch (error) {
        this.boardNote = `Could not ${retry ? "update" : "check"} ${item.key}: ${error.message ?? error}`;
      } finally {
        this.updatePending.delete(item.branch);
        try { board.updates = pendingWritebacks(linksFor(await this.links.load(), board.repoKey)); }
        catch { /* Keep the last observed claims. */ }
        cx.notify();
      }
    });
    cx.notify();
  }

  trackerUrl(connection) {
    if (connection.kind === "command") return webUrl(connection.urlTemplate?.replaceAll("{key}", ""));
    if (connection.kind === "linear") return "https://linear.app";
    if (connection.kind === "jira") {
      const url = Object.values(this.board?.columns ?? {}).flat().find(entry => entry.conn === connection.id && entry.ticket?.url)?.ticket.url;
      return webUrl(url?.replace(/\/browse\/[^/]+$/, ""));
    }
    return HOST_URLS[connection.kind] ? webUrl(`https://${connection.host || HOST_URLS[connection.kind]}`) : null;
  }

  // F1: a card click shows the ticket in the right panel; the ticket panel follows this shared value.
  selectTicket(entry, cx) {
    setShared("tickets.selected", { ...(shared("tickets.selected") ?? {}), [this.board.repoKey]: { conn: entry.conn, key: entry.ticket.key, branch: entry.branch } });
    this.selectedKey = `${entry.conn}:${entry.ticket.key}`;
    run("layout.select", { stack: "panel-body", child: "ticket" });
    run("layout.show", { id: "panel" });
    cx.notify();
  }

  // F2: the Start dialog is its own copy of this mod; it reports back through shared("tickets.refresh").
  startDialog(entry, cx) {
    const board = this.board;
    if (board?.kind !== "ok" || !canStartTicket(entry)) return;
    const loc = location();
    openOverlay({ mod: "pull-request", kind: "dialog", width: 520, height: 560, props: { view: "start", start: {
      ticket: { ...entry.ticket }, conn: entry.conn,
      repo: { folder: board.folder, on: loc.on, key: board.repoKey, name: board.repoName, commonDir: board.commonDir } } } });
    cx.notify();
  }

  newTicketField() {
    if (!this.newField) {
      if (this.rendering) { this.fieldsDirty = true; return null; }
      this.newField = InputState.new({ placeholder: "Ticket title" });
    }
    return this.newField;
  }

  toggleCreate(cx) {
    this.creating = !this.creating;
    this.materialize();
    cx.notify();
  }

  createTicket(cx) {
    const title = this.newField?.value().trim();
    const board = this.board;
    if (!title || board?.kind !== "ok" || this.creatingTicket) return;
    const loc = location();
    const source = board.trackers.map(c => this.sourceFor(c, { cwd: board.folder, on: loc.on })).find(s => s?.caps.create);
    if (!source) return;
    this.creatingTicket = true;
    cx.spawn(async cx => {
      try {
        await source.create({ title, body: "" });
        this.newField.set_value("");
        this.creating = false;
        this.boardNote = null;
        this.loadBoardNow(cx, true);
      } catch (error) { this.boardNote = `Could not create the ticket: ${error.message ?? error}`; }
      finally { this.creatingTicket = false; cx.notify(); }
    });
    cx.notify();
  }

  sync(cx, force = false) {
    if (!shown()) return;
    const loc = location(), key = JSON.stringify(loc);
    let item = this.entries.get(key);
    if (!item) {
      item = { loc, loading: false, due: 0, logs: new Map(), failed: new Set() };
      this.entries.set(key, item);
    }
    if (this.viewing !== item) {
      this.viewing = item;
      this.current = item;
      this.menu = null;
      this.mergeConfirmation = null;
      this.actionNote = null;
      this.resolved = false;
      this.showAllChecks = false;
      item.baseline = this.seen.get(item.identity);
      if (item.data?.kind === "pr") item.data.newComments = newComments(item.data.comments, item.baseline, item.data.login);
    }
    const rate = this.rate.get(loc.on);
    const now = Date.now();
    if (item.loading) return;
    if (now < (rate?.until ?? 0)) {
      if (!item.data) item.error = { kind: "rate" };
      return;
    }
    if (!force && (this.busy || now < item.due)) return;
    item.loading = true;
    if (!item.data) item.error = null;
    cx.spawn(async (cx) => {
      try {
        const { loadComments, ...value } = await this.read(loc);
        // A fetch from a previous pane can be cached, but it can't update the shown pane’s badge or read marker.
        const active = () => shown() && key === JSON.stringify(location());
        if (value.kind === "pr") {
          const identity = JSON.stringify([loc.on, value.repo, value.pr.number]);
          if (item.identity !== identity) {
            if (active()) this.showAllChecks = false;
            item.identity = identity;
            item.baseline = this.seen.get(identity);
            item.failed.clear();
            item.logs.clear();
          }
          if (loadComments) {
            const previous = item.data?.pr?.number === value.pr.number && item.data.repo === value.repo ? item.data : null;
            item.data = { ...previous, ...value, merge: null, comments: previous?.comments ?? [], commentsLoading: !previous };
            item.error = null;
            cx.notify();
            Object.assign(value, await loadComments());
          }
          if (!value.commentsError) {
            const snapshot = commentSnapshot(value.comments);
            item.baseline ??= snapshot;
            value.newComments = newComments(value.comments, item.baseline, value.login);
            if (active()) {
              this.seen.delete(identity);
              this.seen.set(identity, snapshot);
              localStorage.setItem("pr.seen", JSON.stringify([...this.seen].slice(-100)));
            }
          }
        }
        if (!["rate", "error"].includes(value.kind)) {
          item.data = value;
          if (value.commonDir) this.repoKeys.set(loc.cwd, repoKeyOf(loc.on, value.commonDir));
          if (active() && value.folder && value.branch) setShared("pr.focused", {
            ...value.kind === "pr" ? summary(value.pr, value.checks) : {},
            key: statusKey(loc.on, value.folder), folder: value.folder, on: loc.on, branch: value.branch, updatedAt: Date.now(),
          });
        }
        this.finish(item, value);
        if (value.kind === "pr" && !value.rateLimited && active()) {
          cx.notify();
          const kind = await this.logs(item, value, cx);
          if (kind === "rate") this.finish(item, { ...value, rateLimited: true });
        }
      } catch (error) {
        this.finish(item, { kind: "error", message: String(error.message ?? error) });
      } finally {
        item.loading = false;
        cx.notify();
      }
    });
  }

  finish(item, value) {
    const now = Date.now(), on = item.loc.on;
    if (value.kind === "rate" || value.rateLimited) {
      const delay = backoff(this.rate.get(on)?.delay);
      this.rate.set(on, { delay, until: now + delay });
      item.due = now + nextPoll(item.data, delay);
    } else {
      if (now >= (this.rate.get(on)?.until ?? 0)) this.rate.delete(on);
      item.due = now + nextPoll(item.data);
    }
    item.error = ["rate", "error"].includes(value.kind) ? value : null;
    // Keep which host asked for the sign-in, so the message names the right CLI.
    if (value.kind === "auth") item.data = { kind: "auth", hostKind: value.hostKind, noun: value.noun, host: value.host };
    item.checkedAt = now;
  }

  async logs(item, data, cx) {
    const { checks } = data;
    const failing = checks.filter(c => c.status === "failed" && c.runId);
    const keyOf = (c) => JSON.stringify([c.key, c.runId, c.jobId, c.completedAt]);
    const fresh = new Set(failing.map(keyOf));
    for (const key of item.logs.keys()) if (!fresh.has(key)) item.logs.delete(key);
    for (const check of failing) {
      if (!this.here() || this.current !== item) return null;
      const key = keyOf(check);
      check.lines = item.logs.get(key);
      if (check.lines) {
        if (check.lines.unavailable) check.logError = "Failed log unavailable";
        continue;
      }
      if (item.failed.has(key)) continue;
      try {
        const lines = await this.hostOf(data).logs(check, data);
        check.lines = { first: lines.slice(0, 3), last: lines.slice(-40) };
        item.logs.set(key, check.lines);
      } catch (error) {
        if (error?.kind === "rate" || error?.kind === "auth") return error.kind;
        check.logError = "Failed log unavailable";
      }
      finally {
        if (check.logError) item.logs.set(key, { first: [], last: [], unavailable: true });
        cx.notify();
      }
    }
    item.failed = fresh;
    return null;
  }

  targets(data) {
    const loc = this.current?.loc;
    const space = loc?.on === data.on ? loc?.space : null;
    const running = space ? worktreeAgents(agents(), panes(), space, data) : [];
    const harnesses = space ? this.harnesses.get(data.on)?.programs ?? [] : [];
    return { running, harnesses, space, pick: chooseAgent(running, harnesses, this.picks.get(space)) };
  }

  findHarnesses(on, cx) {
    const old = this.harnesses.get(on);
    if (old && Date.now() - old.at < 60000) return;
    this.harnesses.set(on, { programs: old?.programs, at: Date.now() });
    cx.spawn(async cx => {
      try { this.harnesses.set(on, { programs: await knownAgents({ on }), at: Date.now() }); }
      catch { /* A remote machine may be disconnected. The picker still offers Copy. */ }
      cx.notify();
    });
  }

  sendButton(t, data, id, selection, options) {
    const { pick } = this.targets(data);
    return splitSend(this, t, data, id, selection, pick, options);
  }

  picker(t, data) {
    if (!data || !this.menu) return null;
    return drawPicker(this, t, data, this.targets(data));
  }

  isCurrent(data) {
    const current = this.current?.data;
    // The ticket panel shows the ticket's own worktree, wherever the keyboard is.
    const where = this.mode === "ticket" ? true : JSON.stringify(this.current?.loc) === JSON.stringify(location());
    return current?.kind === data.kind && current.folder === data.folder && current.on === data.on && current.branch === data.branch &&
      current.pr?.number === data.pr?.number && where;
  }

  hostOf(data) {
    return data?.hostKind === "gitlab" ? this.hosts.gitlab : this.hosts.github;
  }

  // Personal wording is read from the data folder ahead of time, because sending and previewing are synchronous.
  // Until it has loaded (or when it can't be read) the built-in wording is used.
  templateKey(data, agent) {
    return JSON.stringify([repoHash(JSON.stringify([data.on ?? null, data.commonDir ?? data.folder])), agent ?? null]);
  }

  templatesFor(data, agent) {
    return this.templates.get(this.templateKey(data, agent))?.texts ?? {};
  }

  prime(data, agent, cx) {
    const key = this.templateKey(data, agent), entry = this.templates.get(key), rev = shared("integrations.rev") ?? 0;
    if (entry && (entry.loading || (entry.rev === rev && Date.now() - entry.at < TEMPLATE_REFRESH))) return;
    this.templates.set(key, { ...entry, loading: true, at: entry?.at ?? 0 });
    const [repo] = JSON.parse(key);
    cx.spawn(async cx => {
      const texts = {};
      try {
        for (const id of TEMPLATE_IDS) texts[id] = await this.store.loadTemplate(id, { repoHash: repo, agent });
        this.templates.set(key, { texts, at: Date.now(), rev });
      } catch (error) {
        this.templates.set(key, { texts: {}, at: Date.now(), rev, error: String(error.message ?? error) });
      }
      cx.notify();
    });
  }

  preparePrompt(data, selection, cx, agent = null) {
    if (!this.isCurrent(data)) return null;
    this.menu = null;
    let task;
    const subject = selection.create ? { ...this.current.data, footer: this.footerFor(this.current.data) } : this.current.data;
    try { task = taskFor(subject, selection, this.templatesFor(data, agent)); }
    catch (error) {
      task = taskFor(subject, selection);
      if (task) this.actionNote = `Your prompt template could not be used (${error.message ?? error}). Using the built-in wording.`;
    }
    if (!task) {
      this.actionNote = "No open review feedback or failed checks to send";
      cx.notify();
    }
    return task;
  }

  // The PR footer from Integrations ("Closes {key}") when this branch is linked to a ticket. The agent is asked to write it;
  // Herdr never posts anything to the host itself.
  footerFor(data) {
    const footer = String(this.config?.branch?.footer ?? "").trim();
    const entry = footer ? shared("tickets.data")?.[repoKeyOf(data.on, data.commonDir)]?.entries?.find(item => item.branch === data.branch) : null;
    return entry && keyOk(entry.key) ? footer.replaceAll("{key}", entry.key) : "";
  }

  previewPrompt(data, selection, cx) {
    const task = this.preparePrompt(data, selection, cx, this.targets(data).pick?.program.key);
    if (!task) return;
    this.openPreview({ promptPreview: task, promptId: `preview-${Date.now()}-${++this.previewCount}`, promptTemplate: selection.create ? "create" : "fix" }, { data, selection });
    cx.notify();
  }

  openPreview(props, request) {
    if (request) {
      this.previews.set(props.promptId, request);
      for (const id of [...this.previews.keys()].slice(0, -10)) this.previews.delete(id);
    }
    openOverlay({ mod: "pull-request", kind: "dialog", width: 640, height: 460, props });
  }

  // "View sent prompt": the newest prompt sent for this pull request (the file keeps the last 20).
  sentKey(data) {
    return JSON.stringify([data.on ?? null, data.repo ?? data.folder, data.pr?.number ?? data.branch]);
  }

  lastSent(data) {
    return this.sent.get(this.sentKey(data))?.at(-1) ?? null;
  }

  viewSent(data, cx) {
    const entry = this.lastSent(data);
    if (!entry) return;
    this.menu = null;
    this.openPreview({ promptPreview: entry.text, promptReadonly: true });
    cx.notify();
  }

  recordSent(data, text, how, agent, cx) {
    const subject = this.sentKey(data), entry = { at: Date.now(), how, agent: agent ?? null, text };
    this.sent.set(subject, [...(this.sent.get(subject) ?? []), entry].slice(-20));
    // One write at a time, so quick sends do not race on the file's snapshot.
    const job = (this.logging ?? Promise.resolve()).then(() => this.store.logSent(subject, entry))
      .catch(() => { /* The prompt was already delivered; a failed log must not undo that. */ });
    this.logging = job;
    cx.spawn(() => job);
  }

  // The editable preview lives in its own dialog copy, which can't reach this copy's agent queue.
  // It leaves the final text in shared("prompt.outbox"); this copy sends it through the same path as the Send button.
  collectOutbox(cx) {
    const box = shared("prompt.outbox");
    const request = typeof box?.id === "string" ? this.previews.get(box.id) : null;
    if (!request) return;
    this.previews.delete(box.id);
    setShared("prompt.outbox", null);
    const text = typeof box.text === "string" ? box.text : "";
    if (!text.trim()) this.actionNote = "The prompt was empty, so nothing was sent";
    else if (text.length > MAX_SEND) this.actionNote = `The prompt is longer than ${MAX_SEND} characters, so nothing was sent`;
    else if (!this.isCurrent(request.data)) this.actionNote = "The view changed before the prompt was sent. Open the preview again.";
    else {
      this.menu = null;
      this.deliver(request.data, text, this.targets(request.data).pick, cx);
      return;
    }
    cx.notify();
  }

  copyPreview(cx) {
    cx.write_to_clipboard(this.promptEditor.value());
    this.previewCopied = true;
    cx.notify();
  }

  resetPreview(cx) {
    this.promptEditor.set_value(this.promptPreview);
    this.previewCopied = false;
    cx.notify();
  }

  sendPreview(cx) {
    setShared("prompt.outbox", { id: this.promptId, text: this.promptEditor.value() });
    this.closePreview();
    cx.notify();
  }

  closePreview() {
    closeOverlay(props().overlay);
  }

  // "Edit template ›": the Integrations tab, on the Prompts section for this template.
  editTemplate(cx) {
    this.openSettings({ section: "prompts", template: this.promptTemplate }, cx);
    this.closePreview();
  }

  openSettings(options, cx) {
    run("tab.new", { name: "Integrations", mod: "pull-request", props: { view: "settings", ...options } });
    cx?.notify();
  }

  close() {
    this.promptEditor?.release();
    this.promptEdit?.editor?.release();
    this.releaseFields?.();
  }

  send(data, selection, pick, cx) {
    const task = this.preparePrompt(data, selection, cx, pick?.program.key);
    if (task) this.deliver(data, task, pick, cx);
  }

  deliver(data, task, pick, cx) {
    const { running, space } = this.targets(data);
    if (!pick) {
      cx.write_to_clipboard(task);
      this.actionNote = "Prompt copied";
      this.recordSent(data, task, "copied", null, cx);
    } else if (space) {
      this.picks.set(space, pick.program.key);
      localStorage.setItem("pr.agent", JSON.stringify([...this.picks]));
      if (pick.agent) {
        const agent = running.find(a => a.address === pick.agent.address);
        if (!agent) {
          this.actionNote = "That agent has left this worktree";
        } else {
          const items = this.pending.get(agent.address) ?? [];
          items.push({ data, space, task, name: pick.program.name });
          this.pending.set(agent.address, items);
          this.actionNote = idle(agent) ? `Sending to ${pick.program.name}…` : `Queued for ${pick.program.name} until idle`;
          this.drain(cx);
        }
      } else if (pick.program.installed && pick.program.run?.length) {
        try {
          run("tab.new", { space, folder: data.folder, argv: pick.program.run, task, focus: false });
          this.actionNote = `Starting ${pick.program.name}`;
          this.recordSent(data, task, "started", pick.program.name, cx);
        } catch (e) { this.actionNote = `Could not start ${pick.program.name}: ${e.message ?? e}`; }
      }
    }
    cx.notify();
  }

  drain(cx) {
    if (this.draining || !this.pending.size) return;
    this.draining = true;
    cx.spawn(async cx => {
      try {
        for (const [address, items] of this.pending) {
          const { data, space, task, name } = items[0];
          const current = () => worktreeAgents(agents(), panes(), space, data).find(a => a.address === address);
          const agent = current();
          if (agent && (!idle(agent) || this.delivered.get(address) === agent.seq)) continue;
          let note;
          try {
            if (!agent) throw new Error("the agent left this worktree");
            const pane = panes().find(p => p.pane === agent.pane);
            const root = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: pane.cwd, on: data.on });
            const ready = current();
            if (!ready) throw new Error("the agent left this worktree");
            if (!idle(ready)) continue;
            if (root.code !== 0 || root.stdout.replace(/\r?\n$/, "") !== data.folder) throw new Error("the agent is in another repository");
            const result = checked(await hc(sendArgs(address, task)));
            let delivery;
            try { delivery = JSON.parse(result.stdout); } catch {}
            if (delivery?.skipped || delivery?.sent === false) continue;
            this.delivered.set(address, ready.seq);
            this.recordSent(data, task, "sent", name, cx);
            note = `Sent to ${name}`;
          } catch (e) {
            const live = current();
            if (live && !idle(live)) continue;
            note = `Could not send to ${name}: ${e.message ?? e}`;
            if (!this.isCurrent(data) || !this.here()) notify({ title: "Pull request task was not sent", body: note, level: "warning" });
          }
          items.shift();
          if (!items.length) {
            this.pending.delete(address);
            this.delivered.delete(address);
          }
          if (this.isCurrent(data)) this.actionNote = note;
        }
      } finally { this.draining = false; cx.notify(); }
    });
  }

  act(data, cx, task) {
    if ((data && !this.isCurrent(data)) || this.busy) return;
    this.busy = true;
    this.actionNote = null;
    const item = this.current;
    cx.spawn(async cx => {
      try {
        const note = await task(cx);
        if (this.current === item) this.actionNote = note;
      } catch (e) {
        const message = String(e.message ?? e);
        if (this.current === item) this.actionNote = message;
        else notify({ title: "Pull request action failed", body: message, level: "warning" });
      } finally { this.busy = false; cx.notify(); }
    });
    cx.notify();
  }

  openUrl(raw, cx) {
    const url = webUrl(raw);
    if (!url) return;
    this.act(null, cx, async () => {
      const platform = window()?.platform;
      const argv = platform === "macos" ? ["open", "--", url] : platform === "windows" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
      checked(await exec(argv[0], argv.slice(1), { timeout: 10000 }));
    });
  }

  canOpenFile(data, comment) {
    return !data.on && window()?.platform !== "windows" && safePath(comment.path);
  }

  openFile(data, comment) {
    if (!this.isCurrent(data) || !this.canOpenFile(data, comment)) return;
    const line = Number.isSafeInteger(comment.line) && comment.line > 0 ? comment.line : undefined;
    openOverlay({ mod: "open-with", kind: "popup", width: 240, props: { path: `${data.folder}/${comment.path}`, root: data.folder, dir: false, line } });
  }

  openLog(data, check, cx) {
    if (!this.isCurrent(data)) return;
    if (!check.runId || data.hostKind === "gitlab") { this.openUrl(check.url, cx); return; }
    this.act(data, cx, async cx => {
      const args = ["run", "--bg", "--no-parent", "--json", "--cwd", data.folder];
      if (data.on) args.push("--on", data.on);
      const command = ["gh", "run", "view", check.runId, "--repo", data.repo, "--log-failed"];
      if (check.jobId) command.push("--job", check.jobId);
      const result = checked(await hc([...args, "--", ...command]));
      const address = JSON.parse(result.stdout).address;
      const deadline = Date.now() + 2000;
      while (!terminals().some(term => term.address === address) && Date.now() < deadline) await cx.sleep(100);
      if (this.isCurrent(data)) run("terminal.peek", { terminal: address });
    });
  }

  rerun(data, failing, cx) {
    this.act(data, cx, async cx => {
      const count = await this.hostOf(data).rerun(data, failing);
      if (this.isCurrent(data)) this.refresh(cx);
      return count === 1 ? "Requested a rerun of failed jobs" : `Requested reruns of ${count} workflows`;
    });
  }

  merge(data, action, cx) {
    if (this.busy || !this.here() || !this.isCurrent(data) || this.current.loading || this.current.error ||
      this.mergeConfirmation !== action.key || mergeAction(this.current.data)?.key !== action.key) return;
    const item = this.current;
    this.mergeConfirmation = null;
    // F5 (ticket panel only): delete the branch, move the ticket to Done, offer to remove the worktree.
    const extras = this.mode === "ticket" ? this.mergeOptions : {};
    this.act(data, cx, async cx => {
      try {
        const w = words(data);
        const output = await this.hostOf(data).merge(data, { ...action, deleteBranch: extras.deleteBranch === true }, fresh => {
          if (!this.here() || !this.isCurrent(data) || mergeAction(fresh)?.key !== action.key) {
            throw new Error(`The ${w.noun} changed. Review its current status and try again.`);
          }
        });
        const request = { merge: "Merge requested", queue: "Merge queue requested", auto: "Auto-merge requested" };
        const note = cleanText(output).trim() || `${request[action.kind]} for ${w.ref}${data.pr.number}`;
        return (await this.afterMerge(data, extras, action)) ?? note;
      } finally {
        item.data = { ...item.data, merge: null };
        item.due = 0;
        if (this.here() && this.isCurrent(data)) this.refresh(cx);
      }
    });
  }

  refresh(cx) {
    if (this.mode === "ticket") this.ticketDue = 0;
    else this.sync(cx, true);
  }

  // Only a merge that really happened (not auto-merge or a queue) moves the ticket on.
  async afterMerge(data, extras, action) {
    if (this.mode !== "ticket" || !this.ticketItem) return null;
    // Auto-merge and the merge queue only ask; the board moves the ticket when it sees the PR merged.
    if (action.kind !== "merge") return extras.moveDone ? "Will move to Done when it merges" : null;
    const notes = [];
    if (extras.moveDone) {
      const { conn, key } = this.ticketItem.selected;
      const branch = this.ticketItem.selected.branch ?? data.branch ?? data.pr?.branch;
      const connection = this.config.connections.find(c => c.id === conn);
      const status = statusNames(this.config.statusMap[conn]?.onMerge)[0] ?? "done";
      const repoKey = this.ticketRepoKey ?? (data.commonDir && repoKeyOf(data.on, data.commonDir));
      try {
        const source = this.sourceFor(connection, { cwd: data.folder, on: data.on });
        if (!branch || !repoKey) throw new Error("Could not identify the linked branch.");
        const item = { conn, key, branch, status, column: "done" };
        const current = await source.get(key);
        if (!current) throw new Error("Could not read the current ticket status.");
        const result = current.status === status ? "current" : await this.applyWriteback(repoKey, item, source, "automatic");
        notes.push(result === "unchanged" ? `Check the Tickets board for the update to ${key}`
          : result === "current" ? `${key} is already in ${status}` : `${key} moved to ${status}`);
      }
      catch (error) { notes.push(`Could not move ${key}: ${error.message ?? error}`); }
    }
    if (extras.removeWorktree && this.current?.loc.space) {
      openOverlay({ mod: "agents-servers", kind: "dialog", width: 440, height: 260, props: { removeWorktree: { space: this.current.loc.space } } });
    }
    return notes.length ? notes.join(". ") : null;
  }

  // The panel this copy draws is the one the shown stack child belongs to.
  here() { return shown(this.mode === "ticket" ? "ticket" : this.mode === "automations" ? "automations" : "pull-request"); }

  create(data, cx) {
    this.act(data, cx, async () => {
      await this.hostOf(data).create(data);
      return `Opened the ${words(data).noun} form`;
    });
  }

  // ---- Automations: the panel (view: "automations") asks, the scheduler (view: "scheduler") is the only one that runs (C17) ----
  initAutomations(cx) {
    this.autoStore = createAutomationStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    this.autoList = [];
    this.autoRuns = {};
    this.autoSel = null;
    this.autoDraft = null;
    this.autoFields = new Map();
    this.autoNote = null;
    this.autoCount = 0;
    this.autoSeen = shared("automations.rev") ?? 0;
    this.loadAutomations(cx);
    if (!checking()) cx.timer.every(2000, cx => {
      const rev = shared("automations.rev") ?? 0;
      if (rev !== this.autoSeen) { this.autoSeen = rev; this.loadAutomations(cx); }
      if (this.fieldsDirty) this.materialize();
      cx.notify();
    });
  }

  loadAutomations(cx) {
    cx.spawn(async cx => {
      try {
        this.autoList = await this.autoStore.load();
        this.autoRuns = await this.autoStore.loadRuns();
      } catch (error) { this.autoNote = `Could not read automations: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  bumpAutomations() {
    this.autoSeen = (shared("automations.rev") ?? 0) + 1;
    setShared("automations.rev", this.autoSeen);
  }

  autoField(id, value, apply, placeholder) {
    let state = this.autoFields.get(id);
    if (!state) {
      if (this.rendering) { this.fieldsDirty = true; return null; }
      state = InputState.new({ placeholder, value: String(value ?? "") });
      this.autoFields.set(id, state);
      state.on("change", () => apply(this.autoDraft, state.value()));
    }
    return state;
  }

  selectAuto(id, cx) {
    this.autoSel = id;
    this.autoDraft = null;
    cx.notify();
  }

  // The editor works on a copy; Save writes it. A new one starts in the repo of the focused pane.
  editAuto(automation, cx) {
    for (const state of this.autoFields.values()) state.release?.();
    this.autoFields.clear();
    this.autoPrompt?.release();
    this.autoDraft = { ...automation, trigger: automation.trigger?.cron ? { cron: automation.trigger.cron } : "manual" };
    this.autoPrompt = EditorState.new({ value: automation.prompt ?? "", soft_wrap: true, line_numbers: false, folding: false });
    this.autoNote = null;
    this.materialize();
    cx.notify();
  }

  newAuto(cx) {
    cx.spawn(async cx => {
      const loc = location();
      const top = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: loc.cwd, on: loc.on, timeout: 15000 });
      const [folder, common] = top.code === 0 ? top.stdout.split("\n").map(line => line.trim()) : ["", ""];
      this.editAuto({ id: `a${Date.now().toString(36)}`, name: "New automation", kind: "prompt", agent: "", prompt: "", command: "", repo: common ? repoKeyOf(loc.on, common) : "",
        folder, on: loc.on, where: "space", trigger: "manual", overlap: "skip", closeOnSuccess: false, notify: true }, cx);
      this.autoSel = null;
    });
  }

  saveAuto(cx) {
    const draft = { ...this.autoDraft, prompt: this.autoPrompt?.value() ?? this.autoDraft.prompt, note: undefined };
    const clean = normalizeAutomation(draft);
    if (!clean) { this.autoNote = "Choose a name and what to run"; cx.notify(); return; }
    if (draft.trigger?.cron && !clean.trigger?.cron) { this.autoNote = "That schedule is not valid: use minute hour day month weekday"; cx.notify(); return; }
    if (clean.kind === "prompt" ? !clean.prompt.trim() : !clean.command.trim()) { this.autoNote = clean.kind === "prompt" ? "Write the prompt to send" : "Write the command to run"; cx.notify(); return; }
    cx.spawn(async cx => {
      try {
        this.autoList = await this.autoStore.save(list => list.some(item => item.id === clean.id) ? list.map(item => item.id === clean.id ? clean : item) : [...list, clean]);
        this.autoDraft = null;
        this.autoSel = clean.id;
        this.bumpAutomations();
      } catch (error) { this.autoNote = `Could not save: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  deleteAuto(id, cx) {
    cx.spawn(async cx => {
      try { this.autoList = await this.autoStore.save(list => list.filter(item => item.id !== id)); this.autoSel = null; this.bumpAutomations(); }
      catch (error) { this.autoNote = `Could not delete: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  pauseAuto(automation, cx) {
    cx.spawn(async cx => {
      try { this.autoList = await this.autoStore.save(list => list.map(item => item.id === automation.id ? { ...item, paused: item.paused ? undefined : true, note: undefined } : item)); this.bumpAutomations(); }
      catch (error) { this.autoNote = `Could not save: ${error.message ?? error}`; }
      cx.notify();
    });
  }

  // A run by hand, a retry, or a missed run the person chose to run: all go to the scheduler's queue.
  queueRun(id, trigger, cx) {
    const queue = [...(shared("automations.queue") ?? []), { key: `${Date.now()}-${++this.autoCount}`, id, trigger }].slice(-20);
    setShared("automations.queue", queue);
    this.autoNote = trigger === "skip" ? null : "Queued. The scheduler starts it within 30 seconds.";
    cx?.notify();
  }

  viewRunLog(run, cx) {
    if (!run.log) return;
    cx.spawn(async cx => {
      const body = await this.autoStore.readLog(run.log);
      openOverlay({ mod: "pull-request", kind: "dialog", width: 640, height: 460, props: { promptPreview: body ?? "(no log)", promptReadonly: true, promptTitle: `Run ${run.n}` } });
      cx.notify();
    });
  }

  initScheduler(cx) {
    this.autoStore = createAutomationStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    this.autoList = [];
    this.running = new Map();
    this.queuedRuns = new Set();
    this.missed = [];
    this.lastTick = Date.now();
    this.lastSaved = this.lastTick;
    this.loadedAt = 0;
    this.autoSeen = shared("automations.rev") ?? 0;
    this.status = { at: 0, scheduled: 0, running: [], missed: [], next: {} };
    this.schedulerReady = false;
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        this.autoList = await this.autoStore.load();
        const runs = await this.autoStore.loadRuns();
        this.autoRunsCache = runs;
        // Runs that fell due while Herdr was closed are offered once each and never run on their own (Q1).
        if (typeof runs._tick === "number") this.missed = dueBetween(this.autoList, runs._tick, Date.now());
        this.loadedAt = Date.now();
      } catch { /* No file yet: nothing is scheduled. */ }
      this.schedulerReady = true;
      this.publishStatus();
      cx.notify();
    });
    cx.timer.every(TICK, cx => this.schedulerTick(cx));
  }

  sharedStatus() {
    return shared("automations.status");
  }

  showAutomations() {
    run("layout.select", { stack: "panel-body", child: "automations" });
    run("layout.show", { id: "panel" });
  }

  publishStatus() {
    const scheduled = this.autoList.filter(item => !item.paused && item.trigger?.cron);
    this.status = { at: Date.now(), scheduled: scheduled.length, running: [...this.running].map(([id, info]) => ({ id, n: info.n })), missed: this.missed, next: nextRuns(this.autoList, Date.now()) };
    setShared("automations.status", this.status);
  }

  schedulerTick(cx) {
    if (!this.schedulerReady) return;
    const now = Date.now();
    const rev = shared("automations.rev") ?? 0;
    const reload = rev !== this.autoSeen || now - this.loadedAt > 60000;
    cx.spawn(async cx => {
      if (reload) {
        this.autoSeen = rev;
        this.loadedAt = now;
        try { this.autoList = await this.autoStore.load(); } catch { /* keep the last list */ }
      }
      const due = dueBetween(this.autoList, this.lastTick, now);
      this.lastTick = now;
      for (const id of due) this.startRun(id, "schedule", cx);
      const consumed = new Set(shared("automations.consumed") ?? []);
      for (const entry of shared("automations.queue") ?? []) {
        if (consumed.has(entry.key)) continue;
        consumed.add(entry.key);
        if (entry.trigger === "skip") this.missed = this.missed.filter(id => id !== entry.id);
        else { this.missed = this.missed.filter(id => id !== entry.id); this.startRun(entry.id, entry.trigger === "missed" ? "missed" : "manual", cx); }
      }
      setShared("automations.consumed", [...consumed].slice(-60));
      if (now - this.lastSaved > 120000 || due.length) { this.lastSaved = now; try { await this.autoStore.setTick(now); } catch { /* retried next time */ } }
      this.publishStatus();
      cx.notify();
    });
  }

  startRun(id, trigger, cx) {
    const automation = this.autoList.find(item => item.id === id);
    if (!automation) return;
    const decision = overlapDecision(automation, { running: this.running.has(id), queued: this.queuedRuns.has(id) });
    if (decision === "queue") { this.queuedRuns.add(id); return; }
    if (decision !== "start") { if (decision === "skip") this.recordRun(automation, { trigger, status: "skipped", note: "A run was still going", ms: 0 }); return; }
    const history = this.autoRunsCache?.[id] ?? [];
    const n = (this.runCounter?.[id] ?? history.at(-1)?.n ?? 0) + 1;
    this.runCounter = { ...this.runCounter, [id]: n };
    this.running.set(id, { n, since: Date.now() });
    cx.spawn(async cx => {
      const begun = Date.now();
      let result;
      try {
        const directory = String(settings().worktrees?.directory ?? `${home()}/.herdr/worktrees`).replace(/^~(?=\/|$)/, home());
        const repoName = automation.folder.split("/").filter(Boolean).pop() ?? "repo";
        if (automation.kind === "command") {
          const place = await placeFor({ automation, n, exec, directory, repoName });
          result = await runCommand({ automation, folder: place.folder, n, hc, run, sleep: (ms) => cx.sleep(ms), known: (address) => terminals().some(term => term.address === address) });
        } else {
          const harnesses = (await knownAgents({ on: automation.on })).filter(program => program.installed && program.run?.length);
          result = await runPrompt({ automation, n, hc, run, exec, spaces: spaces(), panes: panes(), agents: agents(), harnesses, directory, repoName });
        }
      } catch (error) {
        result = { status: "failed", note: String(error.message ?? error), ms: Date.now() - begun, terminal: null };
        // A worktree that is gone would fail on every fire: pause the automation once and say why.
        if (error.gone) {
          result.note = "Worktree gone: pick another";
          try {
            this.autoList = await this.autoStore.save(list => list.map(item => item.id === id ? { ...item, paused: true, note: "Worktree gone: pick another" } : item));
            this.bumpAutomations();
          } catch { /* the failure is still recorded */ }
        }
      }
      let log = null;
      if (result.terminal && automation.kind === "command") {
        try { log = await this.autoStore.writeLog(id, n, await readRunLog(hc, result.terminal)); } catch { /* the run still counts */ }
      }
      await this.recordRun(automation, { n, trigger, log, ...result });
      this.running.delete(id);
      if (automation.notify && !["sent", "started"].includes(result.status)) notify({ title: `${automation.name}: ${result.status}`, body: result.note || `Run ${n} finished`, level: result.status === "ok" ? "info" : "warning" });
      if (result.status === "ok" && automation.closeOnSuccess && result.terminal) { try { await hc(["rm", result.terminal]); } catch { /* it stays open */ } }
      if (this.queuedRuns.delete(id)) this.startRun(id, "queued", cx);
      this.publishStatus();
      cx.notify();
    });
  }

  async recordRun(automation, run) {
    const entry = { n: run.n ?? 0, at: Date.now() - (run.ms ?? 0), trigger: run.trigger, status: run.status, ms: run.ms ?? 0, terminal: run.terminal ?? null, note: String(run.note ?? "").slice(0, 300), log: run.log ?? null };
    try { await this.autoStore.addRun(automation.id, entry); this.bumpAutomations(); } catch { /* history is best effort */ }
  }

  // ---- Ticket panel (view: "ticket", F1, F4, F5) ----
  initTicket() {
    this.sourceFor = ticketSources();
    this.links = createLinksStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    this.mergeOptions = { deleteBranch: true, moveDone: true, removeWorktree: false };
    this.ticketItem = null;
    this.ticketDetails = null;
    this.ticketPrLookup = null;
    this.ticketDue = 0;
    this.ticketDelay = 0;
  }

  toggleMerge(name, cx) {
    this.mergeOptions[name] = !this.mergeOptions[name];
    cx.notify();
  }

  loadTicketDetails(cx, more = false) {
    const selected = this.ticketItem?.selected;
    const details = this.ticketDetails ?? { ticket: null, comments: null, next: null, visited: new Set() };
    if (!selected || details.loading || (more && !details.next)) return;
    const here = location(), after = more ? details.next : null;
    this.ticketDetails = details;
    details.loading = true;
    details.error = null;
    cx.spawn(async cx => {
      try {
        await this.configReady;
        const connection = this.config.connections.find(c => c.id === selected.conn);
        const source = this.sourceFor(connection, { cwd: here.cwd, on: here.on });
        if (!source) throw new Error("The tracker connection is unavailable.");
        const page = await source.details(selected.key, after);
        if (!page.ticket) throw new Error("The tracker did not return the ticket.");
        if (page.next && details.visited.has(page.next)) throw new Error("The tracker returned a repeated comment page.");
        details.visited.add(after);
        details.ticket = page.ticket;
        const existing = more ? details.comments : [];
        const seen = new Set(existing?.map(comment => comment.id));
        details.comments = page.comments && [...(existing ?? []), ...page.comments.filter(comment => !seen.has(comment.id))];
        details.next = page.next;
      } catch (error) { details.error = String(error.message ?? error); }
      finally {
        details.loading = false;
        if (this.ticketDetails === details) cx.notify();
      }
    });
    cx.notify();
  }

  findTicketPullRequest(branch, here, cx) {
    const repoKey = this.ticketRepoKey;
    const repo = this.config.repos[repoKey];
    if (repo?.host === "none" || this.ticketPrLookup?.branch === branch) return;
    const lookup = this.ticketPrLookup = { branch, loading: true };
    cx.spawn(async cx => {
      try {
        const opts = { cwd: here.cwd, on: here.on };
        const remotes = await exec("git", ["remote", "-v"], { ...opts, timeout: 15000 });
        if (remotes.code !== 0) throw new Error("Could not read the repository's remotes.");
        if (this.ticketPrLookup !== lookup) return;
        const match = matchHost(parseRemotes(remotes.stdout), repo, this.config.connections);
        lookup.pr = match ? await this.hosts[match.host.kind].branchPr(opts, branch) : null;
      } catch (error) { lookup.error = cleanText(error.message ?? error).slice(0, 300); }
      finally {
        lookup.loading = false;
        if (this.ticketPrLookup === lookup) cx.notify();
      }
    });
  }

  // The panel follows shared("tickets.selected")[repoKey], which the board sets; the PR is read in the ticket's own worktree.
  syncTicket(cx) {
    if (!shown("ticket")) return;
    // The repo is the focused pane's; it is worked out again whenever that pane's folder or machine changes.
    const here = location(), hereKey = JSON.stringify([here.cwd, here.on]);
    if (hereKey !== this.ticketHere && !this.ticketResolving) {
      this.ticketResolving = true;
      cx.spawn(async cx => {
        let key = null;
        // A folder that is gone or a machine that is unreachable makes git fail: that is "no repo", not a stuck panel.
        try {
          const top = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: here.cwd, on: here.on, timeout: 15000 });
          key = top.code === 0 ? repoKeyOf(here.on, top.stdout.trim()) : null;
        } catch { key = null; }
        finally {
          this.ticketHere = hereKey;
          this.ticketResolving = false;
        }
        if (key !== this.ticketRepoKey) {
          this.ticketRepoKey = key;
          this.current = null;
          this.ticketItem = null;
          this.ticketDetails = null;
          this.ticketPrLookup = null;
          this.ticketDue = 0;
          this.ticketNote = null;
          this.menu = null;
        }
        cx.notify();
      });
      return;
    }
    if (!this.ticketRepoKey) return;
    const selected = shared("tickets.selected")?.[this.ticketRepoKey];
    const entry = selected ? shared("tickets.data")?.[this.ticketRepoKey]?.entries?.find(item => item.conn === selected.conn && item.key === selected.key) : null;
    const changed = this.ticketItem?.selected?.key !== selected?.key || this.ticketItem?.selected?.conn !== selected?.conn;
    const branchChanged = this.ticketItem?.entry?.branch !== entry?.branch;
    this.ticketItem = selected ? { selected, entry, merged: entry?.pr?.state === "MERGED" } : null;
    if (changed) this.ticketDetails = null;
    if (changed || branchChanged) { this.current = null; this.ticketPrLookup = null; this.ticketDue = 0; this.menu = null; this.mergeConfirmation = null; this.actionNote = null; this.ticketNote = null; }
    if (selected && !this.ticketDetails) this.loadTicketDetails(cx);
    // Several repositories can have a space on a branch of this name: the one whose repository matches is used.
    const candidates = entry?.branch ? spaces().filter(item => item.branch === entry.branch && item.folder) : [];
    const known = candidates.find(item => item.id === this.ticketSpace);
    const ordered = known ? [known, ...candidates.filter(item => item !== known)] : candidates;
    this.ticketSpace = ordered[0]?.id ?? null;
    if (!ordered.length) {
      this.current = null;
      if (entry?.branch && !entry.pr) this.findTicketPullRequest(entry.branch, here, cx);
      return;
    }
    if (this.ticketLoading || Date.now() < this.ticketDue) return;
    this.ticketLoading = true;
    const ticketRepoKey = this.ticketRepoKey;
    const stillSelected = () => ticketRepoKey === this.ticketRepoKey && this.ticketItem?.selected.conn === selected.conn &&
      this.ticketItem?.selected.key === selected.key && this.ticketItem?.entry?.branch === entry.branch;
    cx.spawn(async cx => {
      try {
        let loc, value, loadComments, foreign = 0;
        for (const space of ordered) {
          loc = { cwd: space.folder, on: space.machine ?? null, space: space.id, branch: entry.branch };
          ({ loadComments, ...value } = await this.read(loc));
          if (!stillSelected()) return;
          if (!value.commonDir || repoKeyOf(loc.on, value.commonDir) === this.ticketRepoKey) { this.ticketSpace = space.id; break; }
          foreign++;
          value = null;
        }
        if (value?.kind === "pr" && loadComments) Object.assign(value, await loadComments());
        if (!stillSelected()) return;
        if (value) value.ticket = { key: entry.key, title: entry.title, url: entry.url };
        if (!value) {
          this.current = null;
          this.ticketNote = foreign ? "That worktree belongs to another repository." : null;
          this.ticketDue = Date.now() + POLL_FALLBACK;
        } else if (["rate", "error"].includes(value.kind)) {
          this.ticketDelay = value.kind === "rate" ? backoff(this.ticketDelay) : 0;
          this.ticketNote = value.kind === "rate" ? "Rate limited. Waiting to retry." : value.message ?? "Could not read the pull request";
          this.ticketDue = Date.now() + (this.ticketDelay || POLL_FALLBACK);
        } else {
          this.ticketNote = null;
          this.ticketDelay = 0;
          const item = { loc, data: value, loading: false, logs: this.current?.logs ?? new Map(), failed: this.current?.failed ?? new Set() };
          this.current = item;
          this.ticketDue = Date.now() + nextPoll(value);
          if (value.kind === "pr" && this.here()) await this.logs(item, value, cx);
        }
      } catch (error) {
        if (stillSelected()) { this.ticketNote = String(error.message ?? error); this.ticketDue = Date.now() + POLL_FALLBACK; }
      } finally { this.ticketLoading = false; cx.notify(); }
    });
  }

  goToWorktree(cx) {
    if (this.ticketSpace) run("space.select", { id: this.ticketSpace });
    cx.notify();
  }

  openPrPanel(cx) {
    run("layout.select", { stack: "panel-body", child: "pull-request" });
    cx.notify();
  }

  // ---- Start dialog (view: "start", F2) ----
  initStart(cx) {
    this.startProps = props().start;
    this.sourceFor = ticketSources();
    this.links = createLinksStore({ dir: dataDir(), read: path => readTextFile(path), write: writeTextFile });
    const s = this.startState = { ready: false, steps: [], running: false, finished: false, harnesses: [], agentKey: null, move: false, assign: false,
      canMove: false, canAssign: false, moveTo: "", error: null };
    cx.spawn(async cx => {
      await this.configReady;
      const { ticket, conn, repo } = this.startProps;
      const connection = this.config.connections.find(c => c.id === conn);
      const source = connection ? this.sourceFor(connection, { cwd: repo.folder, on: repo.on }) : null;
      s.moveTo = statusNames(this.config.statusMap[conn]?.onStart)[0] ?? "";
      s.canMove = Boolean(source?.caps.move && s.moveTo);
      s.canAssign = Boolean(source?.caps.assign);
      s.move = s.canMove;
      s.assign = s.canAssign;
      let base = this.config.branch.base;
      if (!base) {
        const head = await exec("git", ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], { cwd: repo.folder, on: repo.on, timeout: 10000 });
        base = head.code === 0 && head.stdout.trim() ? head.stdout.trim() : "HEAD";
      }
      const branch = branchName(this.config.branch.name, ticket.key, ticket.title);
      this.startBranch = InputState.new({ value: branch });
      this.startBase = InputState.new({ value: base });
      try { s.harnesses = (await knownAgents({ on: repo.on })).filter(program => program.installed && program.run?.length); } catch { /* "None" still works. */ }
      s.agentKey = s.harnesses.find(program => program.key === this.config.branch.agent)?.key ?? s.harnesses[0]?.key ?? null;
      let template;
      try { template = await this.store.loadTemplate("start", { repoHash: repoHash(repo.key), agent: s.agentKey }); } catch { /* built-in wording */ }
      let text;
      try { text = startTask(ticket, branch, ticket.url, template); } catch { text = startTask(ticket, branch, ticket.url); }
      this.startEditor = EditorState.new({ value: text, soft_wrap: true, line_numbers: false, folding: false });
      s.ready = true;
      cx.notify();
    });
  }

  pickStartAgent(key, cx) {
    this.startState.agentKey = key;
    cx.notify();
  }

  toggleStart(name, cx) {
    this.startState[name] = !this.startState[name];
    cx.notify();
  }

  closeStart() {
    closeOverlay(props().overlay);
  }

  beginStart(cx) {
    const s = this.startState;
    if (s.running || s.finished) return;
    const { ticket, conn, repo } = this.startProps;
    const connection = this.config.connections.find(c => c.id === conn);
    const program = s.harnesses.find(item => item.key === s.agentKey);
    const directory = String(settings().worktrees?.directory ?? `${home()}/.herdr/worktrees`).replace(/^~(?=\/|$)/, home());
    s.running = true;
    s.error = null;
    s.steps = [];
    cx.spawn(async cx => {
      try {
        const result = await startTicket({ exec, run, source: connection ? this.sourceFor(connection, { cwd: repo.folder, on: repo.on }) : null, links: this.links,
          config: this.config, ticket, conn: { id: conn }, repo, branch: this.startBranch.value().trim(), base: this.startBase.value().trim(), directory,
          agent: program ? { name: program.name, run: program.run } : null, task: this.startEditor.value(), move: s.move, assign: s.assign });
        s.steps = result.steps;
        s.finished = result.steps.some(step => step.ok) && result.ok;
        setShared("tickets.refresh", Date.now());
        if (result.ok && result.steps.every(step => step.ok)) cx.timer.after(900, () => this.closeStart());
      } catch (error) { s.error = String(error.message ?? error); }
      s.running = false;
      cx.notify();
    });
    cx.notify();
  }

  // Herdr forbids creating text-box state while drawing. Text boxes are made by `materialize()` (from event handlers
  // and a timer) and kept on the view; drawing only reads them, and notes when one is missing.
  render(cx) {
    this.rendering = true;
    try { return this.paint(cx); } finally { this.rendering = false; }
  }

  // Runs the draw code outside of a render so the text boxes it asks for get created. The element tree is thrown away.
  materialize() {
    this.fieldsDirty = false;
    try {
      const t = theme();
      if (this.mode === "settings") drawSettings(this, t);
      else if (this.mode === "automations") drawAutomations(this, t);
      else if (this.mode === "board") drawBoard(this, t);
    } catch { this.fieldsDirty = true; }
  }

  paint(cx) {
    if (this.promptEditor) return drawPromptPreview(this, theme());
    if (this.mode === "start") return drawStart(this, theme());
    if (this.mode === "ticket") {
      const loc = this.current?.loc;
      if (shown("ticket") && loc?.space) { this.findHarnesses(loc.on, cx); this.prime(this.current.data, this.targets(this.current.data).pick?.program.key, cx); }
      return drawTicket(this, theme());
    }
    if (this.mode === "automations") return drawAutomations(this, theme());
    if (this.mode === "scheduler") return drawScheduler(this, theme());
    if (this.mode === "settings") return drawSettings(this, theme());
    if (this.mode === "board") return drawBoard(this, theme());
    this.sync(cx);
    const item = this.current;
    if (shown() && item?.loc.space) this.findHarnesses(item.loc.on, cx);
    if (shown() && item?.data?.folder) this.prime(item.data, this.targets(item.data).pick?.program.key, cx);
    return draw(this, theme(), item, !item?.data && item && seed(item.loc));
  }
}

function checked(result) {
  if (result.code === 0) return result;
  let reason;
  try { reason = JSON.parse(result.stdout).error?.message; } catch {}
  throw new Error((reason || result.stderr || result.stdout || `Process exited ${result.code}`).trim());
}
