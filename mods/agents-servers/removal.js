// Background worktree removal in the sidebar: the confirm dialog, the runner that starts jobs from
// render, and the status shown on a row. The logic is removal.mjs (no Herdr imports, tested with
// node --test); this file wires it to Herdr.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, terminals, exec, notify, shared, setShared } from "herdr";
import { REMOVING_KEY, gitOver, lockOf, makeRunner, makeSerial, newJob, readRisk, repoOf, runRemoval, unionConsent } from "./removal.mjs";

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
      spawn: (body) => this.cx.spawn(async (cx) => {
        try { await body(cx); } finally { cx.notify(); }
      }),
      start: (job, cx) => runRemoval(job, this.ops(cx), (next, options) => this.save(next, options)),
    });
  }

  jobs() {
    return stored();
  }

  // Called from render: starts the jobs this copy isn't running (the dialog's, or those a closed copy left).
  ensure(cx) {
    this.cx = cx;
    this.runner.ensure();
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

// The right end of a row with a removal: what it is doing, or what went wrong with Retry / ×
// (or, for risk found late, Remove anyway / Cancel).
export function removalTail(t, job, removals) {
  const button = (id, label, tip, onClick) => div().id(`rm-${id}-${job.id}`).flex_none().h(18).px(5).rounded(4)
    .flex().items_center().text_size(11).text_color(t.muted).cursor_pointer().tooltip(tip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(); cx.notify(); })
    .child(label);
  if (job.phase === "error") {
    return h_flex().flex_none().gap(2).items_center().text_size(11)
      .child(div().max_w(150).truncate().text_color(t.blocked).tooltip(`${job.error ?? ""}\n\nTrash: ${job.trash}`).child((job.error ?? "").split("\n")[0] || "Failed"))
      .child(button("retry", "Retry", "Try the failed step again", () => removals.retry(job)))
      .child(button("dismiss", "×", `Forget this removal. Anything left is at ${job.trash}`, () => removals.cancel(job)));
  }
  if (job.phase === "confirm") {
    return h_flex().flex_none().gap(2).items_center().text_size(11)
      .child(div().max_w(150).truncate().text_color(t.blocked).tooltip(job.error ?? "").child((job.error ?? "").split(":")[0] || "Needs your OK"))
      .child(button("anyway", "Remove anyway", "Remove it and lose these changes", () => removals.confirm(job)))
      .child(button("cancel", "Cancel", "Keep the worktree", () => removals.cancel(job)));
  }
  return h_flex().flex_none().gap(5).items_center().text_size(11).text_color(t.dim)
    .child(svg("mods/agents-servers/loader.svg").size(12).flex_none().text_color(t.working).spin(900))
    .child(LABEL[job.phase] ?? "removing");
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
