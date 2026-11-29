import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { home, readTextFile, knownAgents, exec, window, shared, setShared, openOverlay } from "herdr";

// Plan usage left for each agent account, drawn inside the status bar.
// Claude Code and Codex are asked live with the login each agent saved on this
// computer; tokens are sent only to that agent's own service. An agent you
// haven't logged into is left out.

const REFRESH_MS = 5 * 60 * 1000;   // usage changes slowly; the servers don't like polling
const CLOCK_MS = 60 * 1000;         // reset countdowns show minutes
const MANUAL_MIN_MS = 60 * 1000;    // ↻ doesn't ask an agent checked less than this ago
const BACKOFF_MS = 5 * 60 * 1000;   // first wait after a 429, doubled each time it repeats
const BACKOFF_MAX_MS = 60 * 60 * 1000;
const LOW_LEFT = 20;                // % left: red below this
const MID_LEFT = 50;                // % left: yellow below this

// The status bar copy fetches and publishes here; the panel (this mod opened as
// a popup) reads it and asks for a refresh by bumping REFRESH_KEY.
const SNAPSHOT_KEY = "statusUsage.snapshot";
const REFRESH_KEY = "statusUsage.refresh";
// Set by the panel when a press outside closes it, so that same press on the
// usage chip closes the panel instead of opening it again.
const CLOSED_KEY = "statusUsage.panelClosedAt";
const PANEL_W = 340;

const WINDOW_NAMES = { 18000: "5h", 604800: "Week" };

async function readJson(path) {
  const text = await readTextFile(path);
  return text ? JSON.parse(text) : null;
}

// Thrown when an agent has no saved login here: that agent is left out of the bar.
class NoLogin extends Error {}

// HTTP 429: the service wants fewer checks. retryAt is when it said to try again, if it did.
class RateLimited extends Error {
  constructor(retryAt) { super("rate limited"); this.retryAt = retryAt; }
}

function retryAfter(res) {
  const v = res.headers?.get?.("retry-after");
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Date.now() + secs * 1000;
  return Date.parse(v) || null;
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers: { "User-Agent": "herdr-agent-usage", Accept: "application/json", ...headers } });
  if (res.status === 429) throw new RateLimited(retryAfter(res));
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "login expired" : `HTTP ${res.status}`);
  return res.json();
}

// Claude Code keeps its login in a file, or in the Keychain on macOS.
async function claudeCredentials() {
  const file = await readJson(`${home()}/.claude/.credentials.json`);
  if (file) return file;
  if (window()?.platform !== "macos") return null;
  try {
    const r = await exec("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
    return r.code === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}

async function claudeUsage() {
  const oauth = (await claudeCredentials())?.claudeAiOauth;
  if (!oauth?.accessToken) throw new NoLogin();
  if (oauth.expiresAt && oauth.expiresAt < Date.now()) throw new Error("login expired: start claude");
  const u = await getJson("https://api.anthropic.com/api/oauth/usage", {
    Authorization: `Bearer ${oauth.accessToken}`,
    "anthropic-beta": "oauth-2025-04-20",
  });
  const meters = [];
  if (Array.isArray(u.limits) && u.limits.length) {
    for (const l of u.limits) {
      const name = l.kind === "session" ? "5h"
        : l.kind === "weekly_all" ? "Week"
        : l.scope?.model?.display_name ? `${l.scope.model.display_name} wk` : l.kind;
      meters.push({ name, used: l.percent ?? 0, resetsAt: Date.parse(l.resets_at) || null });
    }
  } else {
    for (const [key, name] of [["five_hour", "5h"], ["seven_day", "Week"], ["seven_day_opus", "Opus wk"], ["seven_day_sonnet", "Sonnet wk"]]) {
      const w = u[key];
      if (w) meters.push({ name, used: w.utilization ?? 0, resetsAt: Date.parse(w.resets_at) || null });
    }
  }
  return { plan: oauth.subscriptionType ?? null, meters };
}

async function codexUsage() {
  const auth = await readJson(`${home()}/.codex/auth.json`);
  const tokens = auth?.tokens;
  if (!tokens?.access_token) throw new NoLogin();
  const u = await getJson("https://chatgpt.com/backend-api/wham/usage", {
    Authorization: `Bearer ${tokens.access_token}`,
    "ChatGPT-Account-Id": tokens.account_id,
  });
  const meters = [];
  for (const w of [u.rate_limit?.primary_window, u.rate_limit?.secondary_window]) {
    if (!w) continue;
    const name = WINDOW_NAMES[w.limit_window_seconds] ?? `${Math.round(w.limit_window_seconds / 3600)}h`;
    meters.push({ name, used: w.used_percent ?? 0, resetsAt: w.reset_at ? w.reset_at * 1000 : null });
  }
  return { plan: u.plan_type ?? null, meters };
}

const PROVIDERS = [
  { id: "claude", label: "Claude", program: "claude", load: claudeUsage },
  { id: "codex", label: "Codex", program: "codex", load: codexUsage },
];

function untilText(ms) {
  if (ms == null) return "";
  const mins = Math.max(0, Math.round((ms - Date.now()) / 60000));
  if (mins >= 1440) return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  if (mins >= 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${mins}m`;
}

function leftOf(m) {
  return Math.max(0, Math.min(100, Math.round(100 - m.used)));
}

function colorFor(left, t) {
  return left < LOW_LEFT ? t.ansi1 : left < MID_LEFT ? t.ansi3 : t.ansi2;
}

function checkedText(at) {
  if (!at) return "";
  const ago = Math.floor((Date.now() - at) / 60000);
  return ago < 1 ? "checked just now" : `checked ${ago}m ago`;
}

// The tightest limit: what runs out first.
function tightest(meters) {
  return meters.reduce((a, m) => (a == null || leftOf(m) < leftOf(a) ? m : a), null);
}

function visible(state) {
  return PROVIDERS.filter((p) => !state?.[p.id]?.absent);
}

// Height of the panel for the current state, so the popup fits it exactly.
function panelHeight(state) {
  let h = 44 + 8;                                // header, bottom padding
  for (const p of visible(state)) {
    const s = state?.[p.id];
    h += 34 + (s?.meters?.length ? s.meters.length * 40 : 22) + (s?.limited && s?.meters ? 22 : 0) + 6;
  }
  return h;
}

class Icons {
  constructor(cx) {
    this.byProgram = {};
    cx.spawn(async (cx) => {
      try {
        for (const p of await knownAgents()) this.byProgram[p.key] = p;
      } catch { /* icons are optional */ }
      cx.notify();
    });
  }

  render(p, t, size = 13) {
    const prog = this.byProgram[p.program];
    const path = prog?.icon ?? `icons/${p.program}.svg`;
    return prog && !prog.tint ? image(path).w(size).h(size).flex_none()
      : svg(path).size(size).flex_none().text_color(t.foreground);
  }
}

// Owned by the status bar view: call start(cx) from its init, render(t, mode) from its render.
// The bar shows each agent's tightest limit; a click opens UsagePanel above it.
export class Usage {
  start(cx) {
    // provider id -> { plan, meters, at } | { error, at } | { absent }, where a
    // rate-limited one keeps its last numbers and adds { limited, retryAt, backoff }.
    // Saved numbers younger than REFRESH_MS are reused, so a restart, reload or
    // layout switch doesn't ask the services again.
    const saved = shared(SNAPSHOT_KEY);
    this.state = saved?.state && typeof saved.state === "object" ? saved.state : {};
    this.icons = new Icons(cx);
    this.busy = new Set();
    this.refreshSeen = shared(REFRESH_KEY);
    cx.timer.every(CLOCK_MS, (cx) => { this.refresh(cx, false); cx.notify(); });
    // The panel asks for a refresh through a shared value.
    cx.timer.every(1000, (cx) => {
      const asked = shared(REFRESH_KEY);
      if (asked !== this.refreshSeen) { this.refreshSeen = asked; this.refresh(cx, true); }
    });
    this.refresh(cx, false);
  }

  get loading() { return this.busy.size > 0; }

  get checkedAt() {
    const times = PROVIDERS.map((p) => this.state[p.id]?.at).filter(Boolean);
    return times.length ? Math.max(...times) : null;
  }

  publish() {
    setShared(SNAPSHOT_KEY, { state: this.state, checkedAt: this.checkedAt, loading: this.loading });
  }

  // Whether to ask this agent now. Automatic checks wait REFRESH_MS and pause
  // while the window is hidden; ↻ waits MANUAL_MIN_MS. Neither asks before a
  // rate limit's retry time.
  due(p, manual) {
    const s = this.state[p.id];
    if (this.busy.has(p.id)) return false;
    if (!s) return true;
    if (s.limited && s.retryAt > Date.now()) return false;
    if (!manual && window()?.visible === false) return false;
    return Date.now() - (s.at ?? 0) >= (manual ? MANUAL_MIN_MS : REFRESH_MS);
  }

  refresh(cx, manual) {
    const due = PROVIDERS.filter((p) => this.due(p, manual));
    if (!due.length) return;
    for (const p of due) this.busy.add(p.id);
    this.publish();
    cx.notify();
    cx.spawn(async (cx) => {
      await Promise.all(due.map(async (p) => {
        const prev = this.state[p.id];
        try {
          this.state[p.id] = { ...(await p.load()), at: Date.now() };
        } catch (e) {
          if (e instanceof NoLogin) this.state[p.id] = { absent: true };
          else if (e instanceof RateLimited) {
            const backoff = Math.min(BACKOFF_MAX_MS, prev?.limited ? (prev.backoff ?? BACKOFF_MS) * 2 : BACKOFF_MS);
            const retryAt = Math.max(e.retryAt ?? 0, Date.now() + backoff);
            // Keep the last numbers; `at` stays the time they were fetched.
            const last = prev?.meters ? { plan: prev.plan, meters: prev.meters, at: prev.at } : { at: Date.now() };
            this.state[p.id] = { ...last, limited: true, retryAt, backoff };
          } else {
            this.state[p.id] = { error: String(e?.message ?? e), at: Date.now() };
          }
        }
        this.busy.delete(p.id);
      }));
      this.publish();
      cx.notify();
    });
  }

  openPanel(e) {
    // Window position of the usage group: the press point minus where it fell inside it.
    const height = panelHeight(this.state);
    const lp = e.local_position, b = e.bounds;
    const at = lp && b
      ? { x: Math.max(8, e.position.x - lp.x + b.width - PANEL_W), y: Math.max(8, e.position.y - lp.y - height - 6) }
      : "pointer";
    openOverlay({ mod: "status-usage", kind: "popup", width: PANEL_W, height, at, props: { usagePanel: true } });
  }

  // One agent: icon (and name when there's room), then its tightest limit.
  provider(p, t, mode) {
    const s = this.state?.[p.id];
    const row = h_flex().gap(5).items_center().flex_none().child(this.icons.render(p, t))
      .when(mode === "full", (el) => el.child(div().text_color(t.foreground).child(p.label)));
    if (!s) return row.child(div().text_color(t.dim).child("…"));
    if (s.error) return row.child(div().text_color(t.blocked).child("!"));
    const m = tightest(s.meters ?? []);
    if (!m) return row.child(div().text_color(t.dim).child(s.limited ? "wait" : "–"));
    const left = leftOf(m);
    // Rate limited: the last numbers, dimmed.
    return row.child(div().text_color(s.limited ? t.dim : colorFor(left, t)).child(`${left}%`));
  }

  summary() {
    return visible(this.state).map((p) => {
      const s = this.state[p.id];
      if (!s) return `${p.label}: checking`;
      if (s.error) return `${p.label}: ${s.error}`;
      const m = tightest(s.meters ?? []);
      const limited = s.limited ? ` (rate limited, retrying in ${untilText(s.retryAt)})` : "";
      return (m ? `${p.label}: ${leftOf(m)}% left (${m.name})` : `${p.label}: no numbers yet`) + limited;
    }).join(" · ");
  }

  render(t, mode) {
    const parts = visible(this.state).map((p) => this.provider(p, t, mode));
    if (!parts.length) return div();
    return h_flex().id("usage").gap(10).items_center().flex_none()
      .h(20).px(8).rounded(4).bg(t.raised).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`${this.summary()}. Click for details`)
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        // This press just closed the panel (see UsagePanel): leave it closed.
        if (Date.now() - (Number(shared(CLOSED_KEY)) || 0) < 500) return;
        this.openPanel(e);
      })
      .child(div().text_color(t.dim).child("Left"))
      .children(parts);
  }
}

// This mod opened as a popup: every limit for each agent, read from the
// status bar's snapshot.
export class UsagePanel {
  start(cx) {
    this.icons = new Icons(cx);
    cx.timer.every(CLOCK_MS, (cx) => cx.notify());
  }

  meter(m, t) {
    const left = leftOf(m);
    const color = colorFor(left, t);
    const reset = untilText(m.resetsAt);
    return v_flex().gap(5).h(40).justify_center()
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_color(t.foreground).child(m.name))
        .child(div().text_color(color).child(`${left}% left`))
        .child(div().w(84).flex_none().text_color(t.dim).text_right().child(reset ? `resets ${reset}` : "")))
      .child(div().h(4).w_full().rounded(2).bg(t.surface)
        .child(div().h_full().rounded(2).bg(color).w(`${left}%`)));
  }

  provider(p, s, t) {
    const head = h_flex().h(34).items_center().gap(8)
      .child(this.icons.render(p, t, 15))
      .child(div().text_color(t.foreground).text_size(12.5).child(p.label))
      .child(div().flex_1())
      .when(!!s?.plan, (el) => el.child(div().px(6).rounded(4).bg(t.raised).text_color(t.muted).text_size(11).child(String(s.plan))));
    const limited = s?.limited
      ? div().h(22).text_color(t.ansi3).child(`Rate limited · retrying in ${untilText(s.retryAt)}${s.meters ? ` · ${checkedText(s.at).replace("checked", "from")}` : ""}`)
      : null;
    const body = !s ? div().h(22).text_color(t.dim).child("Checking…")
      : s.error ? div().h(22).text_color(t.blocked).child(s.error)
      : !s.meters ? div()
      : !s.meters.length ? div().h(22).text_color(t.dim).child("No limits")
      : v_flex().children(s.meters.map((m) => this.meter(m, t)));
    return v_flex().pb(6).child(head).when(!!limited, (el) => el.child(limited)).child(body);
  }

  render(t) {
    const snap = shared(SNAPSHOT_KEY) ?? {};
    const state = snap.state ?? {};
    return v_flex().id("usage-panel").size_full().px(14).pb(8).text_size(11.8).text_color(t.muted)
      .on_mouse_down_out((_e, _cx) => setShared(CLOSED_KEY, Date.now()))
      .child(h_flex().h(44).items_center().gap(8).border_b(1).border_color(t.border).mb(4)
        .child(div().text_color(t.foreground).text_size(13).child("Plan usage"))
        .child(div().flex_1())
        .child(div().text_color(t.dim).child(snap.loading ? "checking…" : checkedText(snap.checkedAt)))
        .child(div().id("usage-panel-refresh").px(4).text_color(t.dim).cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .tooltip("Check now")
          .on_click(() => setShared(REFRESH_KEY, Date.now()))
          .child("↻")))
      .children(visible(state).map((p) => this.provider(p, state[p.id], t)));
  }
}
