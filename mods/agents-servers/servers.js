import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, hc, run, appHome, home, terminals, spaces, panes, window, notify, focused } from "herdr";
import { place } from "./spaces.js";
import { slot, treeRow, carry, branch, tile, KIND_ICON } from "./ui.js";

// List servers and open their logs. The tree puts them under the worktree they run in.

const SCAN_MS = 4000;                 // ss + docker ps are cheap; servers come and go fast
const LOG_TAIL_LINES = "200";
const LOG_LABEL = "herdr.ports.logs";
const PEEK_WAIT_MS = 3000;
const EXIT_MISSES = 2;                // scans in a row a server must be missing before it counts as stopped

// "~/code/app", or "…/code/app" for a deep folder.
function shortPath(p) {
  if (!p) return "";
  const h = home();
  const tilde = p === h ? "~" : p.startsWith(`${h}/`) ? `~/${p.slice(h.length + 1)}` : p;
  const parts = tilde.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : tilde;
}

// What the process is, in a few words: "python3 http.server", "node vite", "uvicorn".
export function processLabel(p) {
  const args = p.argv.slice(1).filter((a) => !a.startsWith("-") && !/^\d+$/.test(a));
  const script = args[0] ? args[0].split("/").pop() : "";
  return script && script !== p.comm ? `${p.comm} ${script}` : p.comm;
}

// hc prints its error as JSON on stdout: {"error": {"message": ...}}.
function hcError(r) {
  try {
    const message = JSON.parse(r.stdout)?.error?.message;
    if (message) return message;
  } catch {}
  return r.stderr.trim().split("\n").pop() || `hc run exited ${r.code}`;
}

// What a server is, for its icon: from a process (comm, argv) or a Compose/Docker service (service, container).
export function serverKind(x) {
  const words = (x.argv ? [x.comm, ...x.argv.map((a) => a.split("/").pop())] : [x.service, x.container]).filter(Boolean).join(" ").toLowerCase();
  if (/postgres|mysql|maria|mongo|redis|valkey|memcache|sqlite|cassandra|clickhouse|\bdb\b|database|cache/.test(words)) return "db";
  if (!x.argv) return "docker";
  if (/vite|next|webpack|nuxt|astro|parcel|snowpack|esbuild|rollup|turbo|storybook|remix|svelte/.test(words)) return "dev";
  if (/uvicorn|gunicorn|hypercorn|fastapi|flask|django|express|rails|puma|sinatra|actix|axum|gin|fiber|graphql|api/.test(words)) return "api";
  if (/http\.server|http-server|nginx|caddy|apache|httpd|serve|live-server|simplehttp/.test(words)) return "web";
  return "process";
}

function hostLabel(hosts) {
  return hosts.every((h) => h === "127.0.0.1" || h === "::1" || h === "localhost") ? "local" : "network";
}

// The sidebar starts scanning and displays the server rows.
export class Servers {
  start(cx) {
    this.data = null;
    this.error = null;
    this.logsError = null;
    this.hovered = null;
    this.folded = new Set(); // Compose projects folded in the list
    this.scanning = false;
    this.opening = new Set();
    this.known = null;  // servers seen in earlier scans (watchExits)
    this.missed = new Map();
    if (checking()) return;
    cx.timer.every(SCAN_MS, (cx) => this.scan(cx));
    this.scan(cx);
  }

  scan(cx) {
    if (this.scanning) return;
    this.scanning = true;
    cx.spawn(async (cx) => {
      try {
        if (window()?.platform === "windows") throw new Error("Servers works on Linux and macOS");
        const r = await exec("python3", ["-I", `${appHome()}/mods/agents-servers/scan.py`], { timeout: 15000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `scan exited ${r.code}`);
        const prev = this.data;
        this.data = JSON.parse(r.stdout);
        this.error = null;
        this.watchExits(prev, this.data);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.scanning = false;
      cx.notify();
    });
  }

  // Tell the person when a server they had running goes away (D6). Called after every successful scan with
  // the scan before it (null on the first, which only records what runs). A server counts as stopped after
  // it is missing from EXIT_MISSES scans in a row, so a reload that restarts the process (new pid) passes.
  watchExits(prevData, nextData) {
    const now = new Map();
    for (const p of nextData.ports ?? []) now.set(`port:${p.terminal}:${p.port}`, { port: p });
    for (const s of nextData.compose ?? []) now.set(`svc:${s.project}/${s.service}`, { service: s });
    if (!prevData || !this.known) {
      this.known = now;
      this.missed = new Map();
      return;
    }
    for (const [key, item] of now) {
      this.known.set(key, item);
      this.missed.delete(key);
    }
    for (const [key, item] of [...this.known]) {
      if (now.has(key)) continue;
      // Without Docker's answer a Compose service isn't known to be gone, only unlisted.
      if (item.service && nextData.docker_error) continue;
      const n = (this.missed.get(key) ?? 0) + 1;
      if (n < EXIT_MISSES) {
        this.missed.set(key, n);
        continue;
      }
      this.known.delete(key);
      this.missed.delete(key);
      this.notifyExit(item);
    }
  }

  // One notice for a stopped server, unless the person is looking at its terminal or the terminal is gone.
  notifyExit(item) {
    this.snapshot();
    const terminal = item.port ? item.port.terminal : item.service.project_terminal;
    if (terminal && (terminal === focused()?.terminal || !this.terms.has(terminal))) return;
    if (!terminal && !item.service) return;
    if (item.port) {
      const p = item.port;
      const where = this.placeOf(terminal);
      notify({
        title: `Server stopped · :${p.port}`,
        body: `${processLabel(p)} · ${where.name} / ${where.tab}`,
        level: "warning",
        action: { name: this.places.has(terminal) ? "pane.focus" : "terminal.peek", args: { terminal } },
      });
      return;
    }
    const s = item.service;
    let body = s.project;
    let action;
    if (terminal) {
      const where = this.placeOf(terminal);
      body = `${s.project} · ${where.name} / ${where.tab}`;
      action = { name: this.places.has(terminal) ? "pane.focus" : "terminal.peek", args: { terminal } };
    } else {
      const space = this.spaceList.find((sp) => s.workdir && place(sp, this.paneList) === s.workdir);
      if (space) {
        body = `${s.project} · ${space.name}`;
        action = { name: "space.select", args: { id: space.id } };
      }
    }
    notify({ title: `Compose service stopped · ${s.service}`, body, level: "warning", action });
  }

  // Read the host lists once per render: every host read copies the whole list into JS.
  snapshot() {
    this.terms = new Map(terminals().map((t) => [t.address, t]));
    this.spaceList = spaces();
    this.paneList = panes();
    const tabs = new Map();
    for (const s of this.spaceList) for (const tab of s.tabs) tabs.set(tab.id, { space: s, tab });
    this.places = new Map();
    for (const p of this.paneList) if (p.terminal && tabs.has(p.tab)) this.places.set(p.terminal, tabs.get(p.tab));
  }

  where(address) {
    const term = this.terms.get(address);
    if (!term) return address;
    const where = term.where ?? term.labels?.where;
    if (where) return where;
    const space = this.spaceList.find((s) => s.id === term.labels?.["herdr.space"]);
    return space?.name ?? address;
  }

  // The space a terminal is in, and its tab. A terminal with no pane (one started with
  // `hc run --bg`) has only its space label, so its tab falls back to where().
  placeOf(address) {
    const known = this.places.get(address);
    if (known) return { id: known.space.id, name: known.space.name, order: known.space.index, tab: known.tab.name };
    const space = this.spaceList.find((s) => s.id === this.terms.get(address)?.labels?.["herdr.space"]);
    if (space) return { id: space.id, name: space.name, order: space.index, tab: this.where(address) };
    return { id: "", name: "Unassigned", order: Infinity, tab: this.where(address) };
  }

  openBrowser(port) {
    const url = `http://localhost:${port}`;
    const platform = window()?.platform;
    const [cmd, args] = platform === "macos" ? ["open", [url]] : platform === "windows" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
    exec(cmd, args).catch(() => {});
  }

  showPort(p, cx) {
    this.snapshot();
    this.go(this.portTarget(p), cx);
  }

  showService(s, cx) {
    this.snapshot();
    this.go(this.serviceTarget(s), cx);
  }

  // Every service of the project together: the terminal running `docker compose up`,
  // else a `docker compose logs -f` terminal of our own.
  showProject(s, cx) {
    if (s.project_terminal && terminals().some((t) => t.address === s.project_terminal && t.state === "live")) {
      this.logsError = null;
      run("terminal.peek", { terminal: s.project_terminal });
      cx.notify();
      return;
    }
    const command = ["docker", "compose", "-p", s.project, "logs", "-f", "--tail", LOG_TAIL_LINES];
    this.followLogs(s.project, command, cx, s.workdir_exists ? s.workdir : null);
  }

  followLogs(key, command, cx, cwd = null) {
    if (this.opening.has(key)) return;
    this.opening.add(key);
    this.logsError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await openLogs(key, command, cwd, cx);
      } catch (e) {
        this.logsError = `Couldn't open logs: ${e?.message ?? e}`;
        cx.notify();
      } finally {
        this.opening.delete(key);
      }
    });
  }

  // Where a click on a server takes you (also what Jump does with it): the pane its terminal is in,
  // else its logs. { run: { name, args } } | { logs: { key, command, cwd } } | { error }.
  portTarget(p) {
    if (this.places.has(p.terminal)) return { run: { name: "pane.focus", args: { terminal: p.terminal } } };
    return this.portLogs(p);
  }

  portLogs(p) {
    if (p.log_files.length) {
      return { logs: { key: `file:${JSON.stringify(p.log_files)}`, command: ["tail", "-n", LOG_TAIL_LINES, "-F", "--", ...p.log_files], cwd: null } };
    }
    if (p.terminal_output && this.terms.get(p.terminal)?.state === "live") return { run: { name: "terminal.peek", args: { terminal: p.terminal } } };
    return { error: "No log file or live terminal output was found for this server" };
  }

  // A Compose service: the pane running `docker compose up` for it, else its container's logs.
  serviceTarget(s) {
    if (s.project_terminal && this.places.has(s.project_terminal)) return { run: { name: "pane.focus", args: { terminal: s.project_terminal } } };
    return this.serviceLogs(s);
  }

  serviceLogs(s) {
    return { logs: { key: `container:${s.container_id}`, command: ["docker", "logs", "--follow", "--tail", LOG_TAIL_LINES, s.container_id], cwd: null } };
  }

  go(target, cx) {
    this.logsError = null;
    if (target.run) run(target.run.name, target.run.args);
    else if (target.logs) return this.followLogs(target.logs.key, target.logs.command, cx, target.logs.cwd);
    else this.logsError = `Couldn't open logs: ${target.error}`;
    cx.notify();
  }

  hover(id) {
    return (on, cx) => {
      if (on) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  textButton(id, label, tip, t, onClick) {
    return div().id(id).flex_none().px(5).h(20).rounded(5).flex().items_center()
      .text_size(11).text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  browserButton(id, port, t) {
    return div().id(id).flex_none().px(5).h(20).rounded(5).flex().items_center()
      .text_size(11).text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(`Open http://localhost:${port}`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.openBrowser(port); })
      .child(`:${port} ↗`);
  }

  // One row of the tree: its lines (`marks`), a 20px tile, the text, and what shows on hover.
  line(id, marks, t) {
    return slot(marks, 28).id(id)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_hover(this.hover(id));
  }

  portRow(p, place, t, marks) {
    const id = `srv-port-${p.port}-${p.pid}`;
    const files = p.log_files.map(shortPath);
    const hasTerminal = p.terminal_output && this.terms.get(p.terminal)?.state === "live";
    const available = files.length > 0 || hasTerminal;
    const source = files.length ? files.map((path) => path.split("/").pop()).join(", ") : place.tab;
    return treeRow(t, marks, 28, this.line(id, marks, t)
      .tooltip([p.argv.join(" "), p.cwd, ...files, `${source} · ${hostLabel(p.hosts)}`,
        this.places.has(p.terminal) ? "Click to go to its terminal" : available ? "Click to open logs" : "Logs unavailable"].filter(Boolean).join("\n"))
      .on_click((_e, cx) => this.showPort(p, cx))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(tile(t, KIND_ICON[serverKind(p)]))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(`:${p.port}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(processLabel(p))))
      .when(this.hovered === id && files.length > 0 && this.places.has(p.terminal), (el) => el.child(this.textButton(`${id}-logs`, "logs", `Follow ${files.join(", ")}`, t, (cx) => this.go(this.portLogs(p), cx))))
      .when(this.hovered === id, (el) => el.child(this.browserButton(`${id}-open`, p.port, t))));
  }

  serviceRow(s, t, marks) {
    const id = `srv-svc-${s.container}`;
    const dot = s.health === "unhealthy" ? t.blocked : s.state === "running" ? (s.health === "healthy" || !s.health ? t.ansi2 : t.ansi3) : t.dim;
    const health = s.health ? ` · ${s.health}` : "";
    const ports = s.ports.map((p) => `:${p.host}`).join(" ");
    return treeRow(t, marks, 28, this.line(id, marks, t)
      .tooltip(`${s.container}: ${s.status}\n${s.project_terminal && this.places.has(s.project_terminal) ? "Click to go to its terminal" : "Click to open logs"}`)
      .on_click((_e, cx) => this.showService(s, cx))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(tile(t, KIND_ICON[serverKind(s)]))
        .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(s.service))
        .when(Boolean(ports), (el) => el.child(div().flex_none().text_color(t.muted).child(ports)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${s.state}${health}`)))
      .child(div().size(7).mx(3).rounded(4).flex_none().bg(dot))
      .when(this.hovered === id && Boolean(s.project_terminal) && this.places.has(s.project_terminal), (el) => el.child(this.textButton(`${id}-logs`, "logs", `Follow ${s.container}'s logs`, t, (cx) => this.go(this.serviceLogs(s), cx))))
      .when(this.hovered === id && s.ports.length > 0, (el) => el.child(this.browserButton(`${id}-open`, s.ports[0].host, t))));
  }

  logsButton(id, s, t) {
    return div().id(id).flex_none().px(5).h(18).rounded(5).flex().items_center()
      .text_size(11).font_normal().text_color(t.muted).hover((st) => st.bg(t.raised).text_color(t.foreground))
      .tooltip(`Follow all ${s.project} services' logs`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.showProject(s, cx); })
      .child("logs");
  }

  // A Compose project: its services under it; it folds them. Folded, it says how many, and a
  // red dot when a service in it is unhealthy. Hover shows "logs" for every service together.
  projectRow(g, t, marks) {
    const open = !this.folded.has(g.id);
    const unhealthy = g.services.some((s) => s.health === "unhealthy");
    return treeRow(t, marks, 28, this.line(g.id, marks, t)
      .tooltip(g.tip)
      .on_click((_e, cx) => {
        open ? this.folded.add(g.id) : this.folded.delete(g.id);
        cx.notify();
      })
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(tile(t, KIND_ICON.docker))
        .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(g.label))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(String(g.services.length))))
      .when(this.hovered === g.id, (el) => el.child(this.logsButton(`${g.id}-logs`, g.services[0], t)))
      .when(!open && unhealthy, (el) => el.child(div().size(7).mx(3).rounded(4).flex_none().bg(t.blocked)))
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim)));
  }

  count() {
    const { ports = [], compose = [], containers = [] } = this.data ?? {};
    return ports.length + compose.length + containers.length;
  }

  // What the scan or a log click wants to say, if anything.
  note() {
    return this.error ?? this.logsError ?? this.data?.docker_error ?? null;
  }

  // Compose services by project, and the containers with no project apart.
  split(services) {
    const projects = new Map();
    const loose = [];
    for (const s of services) {
      if (!s.project) {
        loose.push(s);
        continue;
      }
      if (!projects.has(s.project)) {
        const tip = s.workdir ? `${s.project}  ${shortPath(s.workdir)}` : s.project;
        projects.set(s.project, { id: `srv-docker-${s.project}`, label: s.project, tip, project: s.project, services: [] });
      }
      projects.get(s.project).services.push(s);
    }
    return { projects: [...projects.values()], loose };
  }

  // Where every server goes (D2): a port under the space of its terminal, Compose under the space of its
  // `docker compose up` terminal, else of the space whose place is its working folder. A port with no space
  // is `unassigned`; a Compose project with no space and the standalone containers are `docker`.
  // `bySpace`: space id -> { ports: [{ p, place }], projects: [{ id, label, tip, project, services }] }.
  placed() {
    this.snapshot();
    const folders = new Map();
    for (const s of this.spaceList) {
      const folder = place(s, this.paneList);
      if (folder && !folders.has(folder)) folders.set(folder, s.id);
    }
    const bySpace = new Map();
    const at = (id) => {
      if (!bySpace.has(id)) bySpace.set(id, { ports: [], projects: [] });
      return bySpace.get(id);
    };
    const unassigned = [];
    for (const p of this.data?.ports ?? []) {
      const where = this.placeOf(p.terminal);
      (where.id ? at(where.id).ports : unassigned).push({ p, place: where });
    }
    const { projects, loose } = this.split([...(this.data?.compose ?? []), ...(this.data?.containers ?? [])]);
    const docker = [...loose];
    for (const g of projects) {
      const first = g.services[0];
      const space = (first.project_terminal && this.placeOf(first.project_terminal).id) || folders.get(first.workdir);
      if (space) at(space).projects.push(g);
      else docker.push(...g.services);
    }
    return { bySpace, unassigned, docker };
  }

  // The rows of some servers (ports first, then Compose projects with their services; `loose`
  // are containers that belong to no project), under a parent whose own marks are `prefix`.
  // `skip`: how many siblings (the worktree's agents) come before them under that parent.
  rowsOf({ ports = [], projects = [], loose = [] }, t, prefix, skip = 0) {
    const n = skip + ports.length + projects.length + loose.length;
    const out = [];
    let i = skip;
    for (const m of ports) out.push(this.portRow(m.p, m.place, t, branch(prefix, i++, n)));
    for (const g of projects) {
      out.push(this.projectRow(g, t, branch(prefix, i, n)));
      if (!this.folded.has(g.id)) {
        const inside = carry(prefix, i, n);
        g.services.forEach((s, k) => out.push(this.serviceRow(s, t, branch(inside, k, g.services.length))));
      }
      i++;
    }
    for (const s of loose) out.push(this.serviceRow(s, t, branch(prefix, i++, n)));
    return out;
  }
}

// How many rows a `placed()` entry starts at its own level (a Compose project is one, its services nest).
export function serverItems(x) {
  return (x.ports?.length ?? 0) + (x.projects?.length ?? 0) + (x.loose?.length ?? 0);
}

// Follow logs in a terminal of their own, labeled with `key` so a second click reuses the live one,
// and peek at it. Also used by the Jump popup, which has no Servers of its own.
export async function openLogs(key, command, cwd, cx) {
  let term = terminals().find((t) => t.labels?.[LOG_LABEL] === key && t.state === "live");
  if (!term) {
    const args = ["run", "--bg", "--no-parent", "--json", "--label", `${LOG_LABEL}=${key}`];
    if (cwd) args.push("--cwd", cwd);
    const r = await hc([...args, "--", ...command]);
    if (r.code !== 0) throw new Error(hcError(r));
    const address = JSON.parse(r.stdout).address;
    const deadline = Date.now() + PEEK_WAIT_MS;
    term = terminals().find((t) => t.address === address);
    while (!term && Date.now() < deadline) {
      await cx.sleep(100);
      term = terminals().find((t) => t.address === address);
    }
    if (!term) throw new Error(`Terminal ${address} didn't show up`);
  }
  run("terminal.peek", { terminal: term.address });
}

// How many servers a `placed()` entry holds.
export function serverCount(x) {
  return (x.ports?.length ?? 0) + (x.projects ?? []).reduce((n, g) => n + g.services.length, 0) + (x.loose?.length ?? 0);
}
