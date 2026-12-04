// Background worktree removal in the sidebar: the confirm dialog, the runner that starts jobs from
// render, and the status shown on a row. The logic is removal.mjs (no Herdr imports, tested with
// node --test); this file wires it to Herdr.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, spaces, panes, terminals, exec, notify, shared, setShared } from "herdr";
import { REMOVING_KEY, gitOver, lockOf, makeRunner, makeSerial, newJob, readRisk, repoOf, runRemoval, unionConsent } from "./removal.mjs";

export const RUN_REMOVALS = "run-removals";
const wakeSidebar = () => run(`agents-servers.${RUN_REMOVALS}`);

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  if (!s) return null;
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

const stored = () => {
  const jobs = shared(REMOVING_KEY);
  return jobs && typeof jobs === "object" && !Array.isArray(jobs) ? jobs : {};
};

// What a running phase says on its row.
const LABEL = { queued: "checking", checking: "checking", closing: "closing terminals", trashing: "removing", pruning: "removing", deleting: "cleaning up" };
export const waiting = (job) => job.phase === "error" || job.phase === "confirm";

export class Removals {
  constructor() {
    this.serial = makeSerial();
    this.notified = new Set();
    this.runner = makeRunner({
      jobs: () => stored(),
      start: (job, cx) => runRemoval(job, this.ops(cx), (next, options) => this.save(next, options)),
    });
  }

  jobs() {
    return stored();
  }

  // Start after the current render so Herdr can finish closing or replacing views first.
  ensure(cx) {
    this.runner.ensure((body) => {
      cx.timer.after(0, (cx) => {
        cx.spawn(async (cx) => {
          try { await body(cx); } finally { cx.notify(); }
        });
      });
    });
  }

  // One synchronous read and write, so another copy's save can't fall between them.
  save(job, options) {
    const jobs = { ...stored() };
    if (options?.remove) delete jobs[job.id];
    else if (job.id in jobs) jobs[job.id] = job; // a job someone dismissed stays gone
    else return;
    setShared(REMOVING_KEY, jobs);
  }

  patch(id, change) {
    const jobs = stored();
    if (jobs[id]) setShared(REMOVING_KEY, { ...jobs, [id]: change(jobs[id]) });
  }

  // Try the failed phase again (queued..trashing start over at checking, see resumePhase).
  retry(job) {
    this.patch(job.id, (j) => ({ ...j, phase: j.failed ?? "checking", error: null, failed: null }));
  }

  // The user agrees to the new risk: it joins the consent and the job starts over.
  confirm(job) {
    this.patch(job.id, (j) => {
      const { risk, ...rest } = j;
      return { ...rest, consent: unionConsent(j.consent, risk ?? { dirty: false, unpushed: [] }), phase: "queued", error: null, failed: null };
    });
  }

  // Cancel, or × on an error row: the job goes. An error leaves its trash folder for the next start's clean-up.
  cancel(job) {
    const jobs = { ...stored() };
    delete jobs[job.id];
    setShared(REMOVING_KEY, jobs);
  }

  ops(cx) {
    return {
      exec,
      // A host with no `test` is taken to have the path, so git decides (as the shipped mod did).
      exists: async (path, on) => {
        try { return (await exec("test", ["-e", path], { on })).code === 0; } catch { return true; }
      },
      spaceOpen: (id) => spaces().some((s) => s.id === id),
      closeSpace: async (job) => {
        const space = spaces().find((s) => s.id === job.space);
        if (!space) return [];
        const tabs = new Set(space.tabs.map((tab) => tab.id));
        const addresses = panes().filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal);
        run("space.close", { id: space.id, confirmed: true });
        return addresses;
      },
      live: (addresses) => {
        const closing = new Set(addresses);
        return terminals().some((t) => t.state === "live" && closing.has(t.address));
      },
      sleep: (ms) => cx.sleep(ms),
      serial: this.serial,
    };
  }

  // D8: one error toast per failed or changed job, only when its row isn't on screen (the space is
  // folded, the sidebar is the rail): an unseen failure leaves a hidden trash folder behind.
  notices(jobs, drawn, cx) {
    for (const job of Object.values(jobs)) {
      if (!waiting(job)) continue;
      const key = `${job.id}:${job.phase}:${job.failed ?? ""}`;
      if (this.notified.has(key)) continue;
      this.notified.add(key);
      if (drawn.has(job.id)) continue;
      const what = job.name || job.branch || job.top;
      cx.spawn(async () => notify({
        level: "error",
        title: job.phase === "confirm" ? `Removing ${what} needs your OK` : `Couldn't remove ${what}`,
        body: (job.error ?? "").split("\n")[0],
      }));
    }
  }
}

// The right end of a row with a removal: what it is doing, or, when it stopped (error, or risk found
// after Enter), a short warning. Clicking the warning opens `RemovalPopup` at the pointer with the
// full text and big buttons; a popup, not a modal, so the rest of the sidebar stays usable.
export function removalTail(t, job) {
  if (waiting(job)) {
    const text = job.phase === "confirm" ? (job.error ?? "").split(":")[0] || "Needs your OK" : "Failed";
    return h_flex().id(`rm-tail-${job.id}`).flex_none().max_w(170).gap(4).items_center().px(5).h(20).rounded(4)
      .text_size(11).text_color(t.blocked).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip("Click for details, Retry or Dismiss")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "agents-servers", kind: "popup", at: "pointer", width: 380, height: 200, props: { removalJob: job.id } });
      })
      .child(svg("mods/agents-servers/alert.svg").size(11).flex_none())
      .child(div().min_w(0).truncate().child(text));
  }
  return h_flex().flex_none().gap(5).items_center().text_size(11).text_color(t.dim)
    .child(svg("mods/agents-servers/loader.svg").size(12).flex_none().text_color(t.working).spin(900))
    .child(LABEL[job.phase] ?? "removing");
}

// Absolute paths in an error, as their last folder name: the popup is small and the folders are known.
const shortPaths = (text) => text.replace(/(?:[A-Za-z]:)?(?:[\\/][^\s'"\\/:]+)+[\\/]?/g, (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path);

// A stopped removal's details (props { removalJob: id }): the full error and the leftover folder, with
// Retry / Dismiss (error) or Remove anyway / Cancel (risk found after Enter). Either button closes it at
// once; the sidebar runs the job again in the background with the others.
export class RemovalPopup {
  constructor(cx) {
    this.id = props().removalJob;
    this.removals = new Removals(); // only its shared-state actions; the sidebar's copy runs jobs
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  job() {
    return stored()[this.id];
  }

  close() {
    closeOverlay(props().overlay);
  }

  act(primary) {
    const job = this.job();
    if (job) {
      if (job.phase === "confirm") primary ? this.removals.confirm(job) : this.removals.cancel(job);
      else if (job.phase === "error") primary ? this.removals.retry(job) : this.removals.cancel(job);
    }
    this.close();
    if (primary && job && waiting(job)) wakeSidebar();
  }

  render(cx) {
    const t = theme();
    const job = this.job();
    const button = (id, label, primary, onClick) => div().id(id).flex_none().h(28).px(12).rounded(6)
      .flex().items_center().text_size(12.5).cursor_pointer()
      .when(primary, (el) => el.bg(t.accent).text_color(t.background).hover((s) => s.opacity(0.9)))
      .when(!primary, (el) => el.border(1).border_color(t.input).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click(() => onClick())
      .child(label);
    const root = v_flex().id("removal-popup").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.act(true);
      })
      .size_full().p(14).gap(8).bg(t.popover).text_size(12.5);
    // It finished or was dismissed elsewhere meanwhile.
    if (!job || !waiting(job)) return root.child(div().text_color(t.muted).child("This removal isn't waiting any more.")).child(div().flex_1())
      .child(h_flex().justify_end().child(button("rm-close", "Close", true, () => this.close())));
    const asking = job.phase === "confirm";
    const what = job.name || job.branch || job.top;
    return root
      .child(div().flex_none().font_semibold().text_color(t.foreground).child(asking ? `Remove ${what} anyway?` : `Couldn't remove ${what}`))
      // The message scrolls; the buttons below always show.
      .child(v_flex().id("rm-error").flex_1().min_h(0).overflow_y_scroll().gap(6)
        .child(div().text_color(t.blocked).child(shortPaths(job.error ?? "Failed")))
        .when(!asking && job.failed === "deleting" && Boolean(job.trash), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().tooltip(job.trash).child(`Leftover: ${job.trash}`))))
      .child(h_flex().flex_none().justify_end().gap(8)
        .child(button("rm-secondary", asking ? "Cancel" : "Dismiss", false, () => this.act(false)))
        .child(button("rm-primary", asking ? "Remove anyway ↵" : "Retry ↵", true, () => this.act(true))));
  }
}

// The confirm dialog (D3): reads what the shipped one read, then Enter stores a queued job and closes
// in the same handler, so the user is never stuck in it. The sidebar's `Removals` does the rest.
export class RemoveDialog {
  constructor(cx) {
    this.spaceId = props().removeWorktree?.space;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.repo = undefined; // undefined: looking, null: not in git
    this.risk = { dirty: false, mods: [], unpushed: [] };
    this.lock = null;
    this.error = "";
    const space = this.space();
    this.on = space?.machine ?? null;
    cx.spawn(async (cx) => {
      try {
        const git = gitOver(exec, this.on);
        const folder = place(space);
        const repo = folder ? await repoOf(git, folder, this.on) : null;
        if (repo?.linked) {
          this.risk = await readRisk(git, repo.top);
          const list = await git(repo.main, ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"]);
          if (!list.ok) throw new Error(list.err || "git worktree list failed.");
          this.lock = lockOf(list.out, repo.top);
          this.branch = (await git(repo.top, ["symbolic-ref", "-q", "--short", "HEAD"])).out;
        }
        // The repo is set last: Enter does nothing until the warnings it consents to are known.
        this.repo = repo;
      } catch (error) {
        this.repo = null;
        this.error = String(error?.message ?? error);
      }
      this.handle.focus();
      cx.notify();
    });
  }

  space() {
    return spaces().find((s) => s.id === this.spaceId);
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Why it can't be removed, or null.
  blocked() {
    const r = this.repo;
    if (r === undefined) return "…";
    if (r === null) return this.error || "This folder is not in a git repository.";
    if (!this.space()) return "This space is gone.";
    if (!r.linked) return "This is the repository's main checkout, not a worktree.";
    if (this.lock) return this.lock;
    if (Object.values(stored()).some((j) => j.space === this.spaceId || (j.top === r.top && (j.on ?? null) === this.on))) return "It is already being removed.";
    return null;
  }

  // No `await` here: the job is stored and the dialog closes in one go.
  confirm() {
    const space = this.space();
    if (this.blocked() || !space) return;
    const r = this.repo;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const job = newJob({
      on: this.on, top: r.top, main: r.main, repo: r.repo, branch: this.branch ?? "", space: space.id, name: space.name,
      consent: { dirty: this.risk.dirty, unpushed: this.risk.unpushed },
    }, id);
    setShared(REMOVING_KEY, { ...stored(), [id]: job });
    this.close();
    wakeSidebar();
  }

  render(cx) {
    const t = theme();
    const s = this.space();
    const r = this.repo;
    const reason = this.blocked();
    return v_flex()
      .id("remove-worktree")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.confirm();
      })
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(`Remove worktree ${s?.name ?? ""}?`))
      .child(div().text_color(t.muted).child(r?.linked ? `Closes the space and deletes ${r.top}. The branch stays. It runs in the background.` : (reason ?? "")))
      .when(r?.linked && this.risk.dirty, (el) => el.child(div().text_color(t.blocked).child("It has uncommitted changes: they will be lost.")))
      .when(r?.linked && this.risk.unpushed.length > 0, (el) => el.child(div().text_color(t.blocked).child(`Submodule ${this.risk.unpushed.join(", ")} has commits that aren't pushed anywhere: they will be lost.`)))
      .when(Boolean(r?.linked && reason), (el) => el.child(div().text_color(t.blocked).child(reason)))
      .child(div().flex_1())
      .child(h_flex().justify_end().text_size(11).text_color(t.dim)
        .child(reason ? "esc close" : "↵ remove · esc cancel"));
  }
}
