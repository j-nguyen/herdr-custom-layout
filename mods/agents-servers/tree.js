// The sidebar groups terminals, agents and servers by worktree.

const noServers = () => ({ ports: [], projects: [] });
export const serverCount = (s) => s.ports.length + s.projects.reduce((n, g) => n + g.services.length, 0);

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const id = item[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

// A split tab can have an agent's name. Use the program for its other panes.
function paneName(p, tab) {
  return p.name || (tab.named && tab.panes === 1 ? tab.name : p.program?.name) || "Terminal";
}

// Before a status arrives, Herdr can identify the program but leave its agent flag off.
// Use the current program because the shell can retain the previous agent's app name.
export function sidebarAgents(reported, panes, spaces, programs) {
  const reports = new Map(reported.map(a => [a.address, a]));
  const byTab = groupBy(panes, "tab");
  const rows = [];
  for (const space of spaces) {
    for (const tab of space.tabs) {
      for (const p of byTab.get(tab.id) ?? []) {
        if (!p.terminal) continue;
        const agent = reports.get(p.terminal);
        const program = programs.get(p.program?.key) ?? programs.get(p.program?.name);
        if (agent) {
          const fallback = programs.get(agent.app) ?? program;
          rows.push(fallback && (!agent.program?.icon || agent.program.key === "agent")
            ? { ...agent, program: fallback } : agent);
          reports.delete(p.terminal);
        } else if (!p.program?.shell && (program || p.program?.agent)) {
          rows.push({
            address: p.terminal, pane: p.pane, focused: p.focused, program: program ?? p.program,
            space: space.id, space_name: space.name, tab: tab.id, tab_index: tab.index,
            title: p.title, pane_name: p.name, status: null,
          });
        }
      }
    }
  }
  // Keep agents whose spaces are still loading.
  return rows.concat([...reports.values()]);
}

// SpaceGit.ordered() lists each space before its linked worktrees.
// A space outside a repo has its own rows. Repos put them under each checkout.
// Pinned agents have their own group. `tree.stray` holds agents with no known space.
export function buildTree(ordered, agents, placed, jobs, terminalPanes = []) {
  const nodes = [];
  for (const r of ordered) {
    const last = nodes.at(-1);
    if (r.tree && last?.g?.repo === r.g?.repo) last.rows.push(r);
    else nodes.push({ ...r, rows: [r] });
  }
  const agentsOf = groupBy(agents, "space");
  const byTab = groupBy(terminalPanes, "tab");
  const known = new Set();
  const contents = (w) => {
    known.add(w.id);
    const terminals = (w.tabs ?? []).flatMap(tab => {
      const panes = byTab.get(tab.id) ?? [];
      return panes.map((p, i) => ({
        pane: p,
        name: paneName(p, tab),
        location: `Tab ${tab.index}${panes.length > 1 ? ` · ${i + 1}` : ""}`,
        tab,
      }));
    });
    return { agents: agentsOf.get(w.id) ?? [], terminals, servers: placed?.bySpace?.get(w.id) ?? noServers() };
  };
  const tree = nodes.map(({ rows, ...node }) => {
    if (!node.g) return { ...node, worktrees: null, ...contents(node.w) };
    const worktrees = rows.map((r) => ({
      w: r.w, i: r.i, g: r.g, pr: r.pr, main: !r.g.linked, ...contents(r.w),
    }));
    return { ...node, worktrees, agents: [], terminals: [], servers: noServers() };
  });
  tree.stray = agents.filter((a) => !known.has(a.space));
  attachRemovals(tree, jobs);
  return tree;
}

// A removal job (removal.mjs) goes where its space is drawn: on its worktree (`wt.removal`), on the
// node of a single checkout or a space that isn't a repo (`node.removal`). Once the space is gone it
// is a ghost on its repo's node (`node.removing`), else `tree.removing`, above the tree.
function attachRemovals(tree, jobs) {
  tree.removing = [];
  for (const job of Array.isArray(jobs) ? jobs : Object.values(jobs ?? {})) {
    let placed = false;
    for (const node of tree) {
      if (node.worktrees) {
        const wt = node.worktrees.find((x) => x.w.id === job.space);
        if (!wt) continue;
        if (node.worktrees.length === 1) node.removal = job;
        else wt.removal = job;
        placed = true;
        break;
      }
      if (node.w.id === job.space) {
        node.removal = job;
        placed = true;
        break;
      }
    }
    if (placed) continue;
    const home = tree.find((node) => node.g?.repo === job.repo || node.worktrees?.some((x) => x.g?.repo === job.repo));
    if (home) (home.removing ??= []).push(job);
    else tree.removing.push(job);
  }
}

// The tree for a chip (D4): "all" is as it is; the others drop what they hide, then the worktrees
// and spaces left empty. Bottom groups (Unassigned, Docker) are the caller's: they follow `showsServers`.
export const showsServers = (filter) => filter === "all" || filter === "servers";
export const showsAgents = (filter) => filter === "all" || filter === "agents" || filter === "needs";
export function filterTree(tree, filter) {
  if (filter === "all") return tree;
  // A removal's row stays under every chip: it says what is happening to a worktree.
  const removing = (x) => Boolean(x.removal) || (x.removing?.length ?? 0) > 0;
  if (filter === "prs") {
    const rows = tree.flatMap(node => {
      const worktrees = node.worktrees?.filter(row => row.pr?.number || row.removal)
        .map(row => ({ ...row, terminals: [] }));
      return worktrees?.length || removing(node) ? [{ ...node, worktrees, terminals: [] }] : [];
    });
    rows.stray = [];
    rows.removing = tree.removing ?? [];
    return rows;
  }
  const keep = (x) => {
    const agents = !showsAgents(filter) ? [] : filter === "needs" ? x.agents.filter((a) => a.blocked) : x.agents;
    const terminals = filter === "terminals" ? x.terminals : [];
    const servers = filter === "servers" ? x.servers : noServers();
    return { ...x, agents, terminals, servers };
  };
  const filled = (x) => x.agents.length > 0 || x.terminals.length > 0 || serverCount(x.servers) > 0 || Boolean(x.removal);
  const out = [];
  for (const node of tree) {
    if (node.worktrees) {
      const worktrees = node.worktrees.map(keep).filter(filled);
      if (worktrees.length || removing(node)) out.push({ ...node, worktrees });
    } else {
      const kept = keep(node);
      if (filled(kept) || removing(kept)) out.push(kept);
    }
  }
  out.removing = tree.removing ?? [];
  out.stray = !showsAgents(filter) ? [] : filter === "needs" ? tree.stray.filter((a) => a.blocked) : tree.stray;
  return out;
}

// Visit pinned agents first, then the agents in tree order.
export function agentOrder(pinned, tree) {
  const out = pinned.map((a) => a.address);
  for (const node of tree) {
    for (const a of node.agents) out.push(a.address);
    for (const w of node.worktrees ?? []) for (const a of w.agents) out.push(a.address);
  }
  for (const a of tree.stray ?? []) out.push(a.address);
  return out;
}

// Totals for a folded space or a rail cell.
export function summary(node) {
  const groups = node.worktrees ?? [node];
  let blocked = 0, working = 0, agents = 0, terminals = 0, servers = 0;
  for (const x of groups) {
    agents += x.agents.length;
    terminals += x.terminals.length;
    blocked += x.agents.filter((a) => a.blocked).length;
    working += x.agents.filter((a) => a.working).length;
    servers += serverCount(x.servers);
  }
  return { blocked, working, agents, terminals, servers };
}
