// The sidebar's data, with no drawing: spaces -> worktrees -> agents and servers.

const noServers = () => ({ ports: [], projects: [] });
const serversIn = (s) => s.ports.length + s.projects.reduce((n, g) => n + g.services.length, 0);

// `ordered`: SpaceGit.ordered() (top-level spaces, each followed by the linked worktrees nested under it).
// `agents`: { address, space, blocked, working, ... } entries (the pinned ones left out: they have their own group).
// `placed`: Servers.placed(). Nodes are top-level spaces:
//   { w, i, g, worktrees: [{ w, i, g, main, agents, servers }] | null, agents, servers }
// A repo's agents and servers hang off the worktree whose space they belong to; a space that isn't
// a repo has no worktree rows, so its groups hang off the node. `tree.stray`: agents of no known space.
// `jobs`: removal jobs by id (shared("worktrees.removing")), or a list. See attachRemovals.
export function buildTree(ordered, agents, placed, jobs) {
  const nodes = [];
  for (const r of ordered) {
    const last = nodes.at(-1);
    if (r.tree && last?.g?.repo === r.g?.repo) last.rows.push(r);
    else nodes.push({ ...r, rows: [r] });
  }
  const agentsOf = new Map();
  for (const a of agents) {
    if (!agentsOf.has(a.space)) agentsOf.set(a.space, []);
    agentsOf.get(a.space).push(a);
  }
  const known = new Set();
  const take = (id) => {
    known.add(id);
    return agentsOf.get(id) ?? [];
  };
  const serversOf = (id) => placed?.bySpace?.get(id) ?? noServers();
  const tree = nodes.map(({ rows, ...node }) => {
    if (!node.g) return { ...node, worktrees: null, agents: take(node.w.id), servers: serversOf(node.w.id) };
    const worktrees = rows.map((r) => ({
      w: r.w, i: r.i, g: r.g, pr: r.pr, main: !r.g.linked, agents: take(r.w.id), servers: serversOf(r.w.id),
    }));
    return { ...node, worktrees, agents: [], servers: noServers() };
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
export function filterTree(tree, filter) {
  if (filter === "all") return tree;
  // A removal's row stays under every chip: it says what is happening to a worktree.
  const removing = (x) => Boolean(x.removal) || (x.removing?.length ?? 0) > 0;
  if (filter === "prs") {
    const rows = tree.flatMap(node => {
      const worktrees = node.worktrees?.filter(row => row.pr?.number || row.removal);
      return worktrees?.length || removing(node) ? [{ ...node, worktrees }] : [];
    });
    rows.stray = [];
    rows.removing = tree.removing ?? [];
    return rows;
  }
  const keep = (x) => {
    const agents = filter === "servers" ? [] : filter === "needs" ? x.agents.filter((a) => a.blocked) : x.agents;
    const servers = filter === "servers" ? x.servers : noServers();
    return { ...x, agents, servers };
  };
  const filled = (x) => x.agents.length > 0 || serversIn(x.servers) > 0 || Boolean(x.removal);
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
  out.stray = filter === "servers" ? [] : filter === "needs" ? tree.stray.filter((a) => a.blocked) : tree.stray;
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

// What a folded space says: how many agents need you, how many work, how many agents and servers it holds.
export function summary(node) {
  const groups = node.worktrees ?? [node];
  let blocked = 0, working = 0, agents = 0, servers = 0;
  for (const x of groups) {
    agents += x.agents.length;
    blocked += x.agents.filter((a) => a.blocked).length;
    working += x.agents.filter((a) => a.working).length;
    servers += serversIn(x.servers);
  }
  return { blocked, working, agents, servers };
}
