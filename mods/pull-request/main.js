import { View } from "gpui-kit";
import { EditorState } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, hc, knownAgents, layout, notify, openOverlay, panes, props, run, setShared, shared, spaces, terminals, theme, window } from "herdr";
import { backoff, cleanText, commentSnapshot, createReader, failureLines, ghFailure, newComments, nextPoll, readMergeState, statusKey, summary } from "./data.mjs";
import { draw, drawPicker, drawPromptPreview, splitSend } from "./ui.js";
import { chooseAgent, createArgs, idle, mergeAction, mergeArgs, safePath, sendArgs, taskFor, webUrl, worktreeAgents } from "./actions.mjs";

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

function shown() {
  if (checking() || !window()?.visible) return false;
  const tree = layout(), panel = find(tree, "panel"), stack = find(tree, "panel-body");
  return Boolean(panel && !panel.hidden && stack?.active === "pull-request");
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
      this.promptEditor = EditorState.new({ value: prompt, readonly: true, soft_wrap: true, line_numbers: false, folding: false });
      return;
    }
    this.read = createReader(exec);
    this.entries = new Map();
    this.rate = new Map();
    this.harnesses = new Map();
    this.pending = new Map();
    this.delivered = new Map();
    try { this.seen = new Map(JSON.parse(localStorage.getItem("pr.seen") ?? "[]")); }
    catch { this.seen = new Map(); }
    try { this.picks = new Map(JSON.parse(localStorage.getItem("pr.agent") ?? "[]")); }
    catch { this.picks = new Map(); }
    if (!checking()) cx.timer.every(1000, (cx) => {
      if (shown()) this.sync(cx);
      else this.viewing = null;
      this.drain(cx);
    });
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
    if (value.kind === "auth") item.data = { kind: "auth" };
    item.checkedAt = now;
  }

  async logs(item, data, cx) {
    const { folder, on, repo, checks } = data;
    const failing = checks.filter(c => c.status === "failed" && c.runId);
    const keyOf = (c) => JSON.stringify([c.key, c.runId, c.jobId, c.completedAt]);
    const fresh = new Set(failing.map(keyOf));
    for (const key of item.logs.keys()) if (!fresh.has(key)) item.logs.delete(key);
    for (const check of failing) {
      if (!shown() || this.current !== item) return null;
      const key = keyOf(check);
      check.lines = item.logs.get(key);
      if (check.lines) {
        if (check.lines.unavailable) check.logError = "Failed log unavailable";
        continue;
      }
      if (item.failed.has(key)) continue;
      const args = ["run", "view", check.runId, "--repo", repo, "--log-failed"];
      if (check.jobId) args.push("--job", check.jobId);
      try {
        const result = await exec("gh", args, { cwd: folder, on, timeout: 20000 });
        if (result.code !== 0) {
          const kind = ghFailure(result);
          if (kind === "rate" || kind === "auth") return kind;
          check.logError = "Failed log unavailable";
        } else {
          const lines = failureLines(result.stdout);
          check.lines = { first: lines.slice(0, 3), last: lines.slice(-40) };
          item.logs.set(key, check.lines);
        }
      } catch { check.logError = "Failed log unavailable"; }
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
    return current?.kind === data.kind && current.folder === data.folder && current.on === data.on && current.branch === data.branch &&
      current.pr?.number === data.pr?.number && JSON.stringify(this.current.loc) === JSON.stringify(location());
  }

  preparePrompt(data, selection, cx) {
    if (!this.isCurrent(data)) return null;
    this.menu = null;
    const task = taskFor(this.current.data, selection);
    if (!task) {
      this.actionNote = "No open review feedback or failed checks to send";
      cx.notify();
    }
    return task;
  }

  previewPrompt(data, selection, cx) {
    const task = this.preparePrompt(data, selection, cx);
    if (!task) return;
    openOverlay({ mod: "pull-request", kind: "dialog", width: 640, height: 460, props: { promptPreview: task } });
    cx.notify();
  }

  copyPreview(cx) {
    cx.write_to_clipboard(this.promptPreview);
    this.previewCopied = true;
    cx.notify();
  }

  closePreview() {
    closeOverlay(props().overlay);
  }

  close() {
    this.promptEditor?.release();
  }

  send(data, selection, pick, cx) {
    const task = this.preparePrompt(data, selection, cx);
    if (!task) return;
    const { running, space } = this.targets(data);
    if (!pick) {
      cx.write_to_clipboard(task);
      this.actionNote = "Prompt copied";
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
            note = `Sent to ${name}`;
          } catch (e) {
            const live = current();
            if (live && !idle(live)) continue;
            note = `Could not send to ${name}: ${e.message ?? e}`;
            if (!this.isCurrent(data) || !shown()) notify({ title: "Pull request task was not sent", body: note, level: "warning" });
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
    if (!check.runId) { this.openUrl(check.url, cx); return; }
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
      const ids = [...new Set(failing.map(c => c.runId).filter(Boolean))];
      for (const id of ids) checked(await exec("gh", ["run", "rerun", id, "--repo", data.repo, "--failed"], { cwd: data.folder, on: data.on }));
      if (this.isCurrent(data)) this.sync(cx, true);
      return ids.length === 1 ? "Requested a rerun of failed jobs" : `Requested reruns of ${ids.length} workflows`;
    });
  }

  merge(data, action, cx) {
    if (this.busy || !shown() || !this.isCurrent(data) || this.current.loading || this.current.error ||
      this.mergeConfirmation !== action.key || mergeAction(this.current.data)?.key !== action.key) return;
    const item = this.current;
    this.mergeConfirmation = null;
    this.act(data, cx, async cx => {
      try {
        const fresh = await readMergeState(exec, data);
        if (!shown() || !this.isCurrent(data) || mergeAction(fresh)?.key !== action.key) {
          throw new Error("The pull request changed. Review its current status and try again.");
        }
        const opts = { cwd: data.folder, on: data.on, timeout: 20000 };
        const result = checked(await exec("gh", mergeArgs(fresh, action), opts));
        const request = { merge: "Merge requested", queue: "Merge queue requested", auto: "Auto-merge requested" };
        return cleanText(result.stdout).trim() || `${request[action.kind]} for #${data.pr.number}`;
      } finally {
        item.data = { ...item.data, merge: null };
        item.due = 0;
        if (shown() && this.isCurrent(data)) this.sync(cx, true);
      }
    });
  }

  create(data, cx) {
    this.act(data, cx, async () => {
      const opts = { cwd: data.folder, on: data.on, timeout: 60000 };
      const head = checked(await exec("git", ["symbolic-ref", "-q", "--short", "HEAD"], opts));
      if (head.stdout.trim() !== data.branch) throw new Error("The current branch has changed. Refresh and try again.");
      checked(await exec("git", ["push", "-u", "--", data.remote, data.branch], opts));
      checked(await exec("gh", createArgs(data), opts));
      return "Opened the pull request form";
    });
  }

  render(cx) {
    if (this.promptEditor) return drawPromptPreview(this, theme());
    this.sync(cx);
    const item = this.current;
    if (shown() && item?.loc.space) this.findHarnesses(item.loc.on, cx);
    return draw(this, theme(), item, !item?.data && item && seed(item.loc));
  }
}

function checked(result) {
  if (result.code === 0) return result;
  let reason;
  try { reason = JSON.parse(result.stdout).error?.message; } catch {}
  throw new Error((reason || result.stderr || result.stdout || `Process exited ${result.code}`).trim());
}
