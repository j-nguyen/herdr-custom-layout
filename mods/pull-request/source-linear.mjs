import { validLinearId } from "./integrations.mjs";
import { trackerError } from "./source-http.mjs";
import { ALL_CAPS, MAX_DISCOVERY, MAX_TICKETS, PAGE_SIZE, normalizeTicket, trackerPages, trackerScope } from "./sources.mjs";

const KEY = "^[A-Z][A-Z0-9_]*-[1-9][0-9]*$";
const ITEM = "identifier title description url team { id } project { id } state { name type } assignee { name } labels(first: 10) { nodes { name } }";
const ATTACHMENTS = "attachments(first: 5) { nodes { url metadata } }";
const PAGE = "pageInfo { hasNextPage endCursor }";
const linearUrl = url => typeof url === "string" && /^https:\/\/(?:[A-Za-z0-9-]+\.)*linear\.app\/(?!\/)[^\s\\\x00-\x1f\x7f]*$/.test(url) ? url : null;
const named = (items) => items.filter(item => validLinearId(item?.id) && typeof item.name === "string").map(({ id, name }) => ({ id, name }));
const PR_STATES = { draft: "OPEN", open: "OPEN", opened: "OPEN", merged: "MERGED", closed: "CLOSED" };

function attachedPullRequest(attachment) {
  const { branch, status } = attachment?.metadata ?? {};
  const url = attachment?.url;
  const match = typeof url === "string" && /^https:\/\/([a-z\d.-]+)\/([\w.-]+(?:\/[\w.-]+)+)\/(pull|-\/merge_requests)\/([1-9]\d{0,15})\/?$/i.exec(url);
  const number = Number(match?.[4]);
  if (!match || !Number.isSafeInteger(number)) return null;
  return { number, url, repository: `${match[1]}/${match[2]}`.toLowerCase(), ref: match[3] === "pull" ? "#" : "!",
    branch: typeof branch === "string" && /^(?!-)[^\s\\\x00-\x1f\x7f]{1,255}$/.test(branch) ? branch : null,
    state: Object.hasOwn(PR_STATES, status) ? PR_STATES[status] : null, fromTracker: true };
}

function pageOf(connection) {
  if (typeof connection?.pageInfo?.hasNextPage !== "boolean") throw trackerError("invalid-response");
  const next = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  if (connection.pageInfo.hasNextPage && (typeof next !== "string" || !next || next.length > 2048)) throw trackerError("invalid-response");
  return { values: connection.nodes, next };
}

export function linearSource(connection, { trackerHttp }) {
  const { teamId, projectId } = connection;
  const graph = async (query, variables = {}, operation = "read") => {
    const { data } = await trackerHttp(connection, { method: "POST", route: "/graphql", body: { query, variables }, operation });
    if (data?.errors != null && (!Array.isArray(data.errors) || data.errors.length)) {
      const codes = Array.isArray(data.errors) ? data.errors.map(error => error?.extensions?.code) : [];
      if (codes.includes("RATELIMITED") || codes.includes("RATE_LIMITED")) throw trackerError("rate");
      if (codes.includes("UNAUTHENTICATED") || codes.includes("AUTHENTICATION_ERROR")) throw trackerError("auth");
      if (codes.includes("FORBIDDEN")) throw trackerError("permission");
      throw trackerError("validation", "Linear rejected the request. Check the team, project, or ticket settings.");
    }
    if (!data?.data || typeof data.data !== "object" || Array.isArray(data.data)) throw trackerError("invalid-response");
    return data.data;
  };
  const viewer = async () => {
    const result = (await graph("query Viewer { viewer { id name } }")).viewer;
    if (!validLinearId(result?.id)) throw trackerError("invalid-response");
    return { id: result.id, name: result.name || "" };
  };
  const selectedTeam = () => {
    if (!validLinearId(teamId)) throw trackerError("validation", "Choose a Linear team in Integrations.");
    if (projectId && !validLinearId(projectId)) throw trackerError("validation", "Choose a valid Linear project in Integrations.");
  };
  const teamItems = (field, limit) => trackerPages(async after => {
    const { team } = await graph(`query TeamItems($teamId: String!, $first: Int!, $after: String) {
      team(id: $teamId) { id ${field}(first: $first, after: $after) { nodes { id name } ${PAGE} } }
    }`, { teamId, first: PAGE_SIZE, after });
    if (team?.id !== teamId) throw trackerError("validation", "Linear could not find the selected team.");
    return pageOf(team[field]);
  }, limit);
  const project = async () => {
    const { team } = await graph(`query TeamProject($teamId: String!, $projectId: ID!) {
      team(id: $teamId) { id projects(first: 1, filter: { id: { eq: $projectId } }) { nodes { id name } } }
    }`, { teamId, projectId });
    const found = team?.id === teamId && named(team.projects?.nodes ?? []).find(item => item.id === projectId);
    if (!found) throw trackerError("validation", "Linear could not find the project in the selected team.");
    return found;
  };
  const inSelection = issue => issue?.team?.id === teamId && (!projectId || issue.project?.id === projectId);
  const ticketOf = issue => ({ key: issue.identifier, title: issue.title, status: issue.state?.name, statusType: issue.state?.type, url: linearUrl(issue.url),
    body: issue.description, assignee: issue.assignee?.name, labels: issue.labels?.nodes?.map(label => label.name) });
  const checkedIssue = (issue, key) => {
    if (!inSelection(issue) || issue.identifier !== key) throw trackerError("missing", "The ticket is outside the selected Linear team or project.");
    if (typeof issue.state?.name !== "string" || !issue.state.name.trim()) throw trackerError("invalid-response");
    return issue;
  };
  const lookup = async key => {
    selectedTeam();
    const { issue } = await graph(`query Ticket($key: String!) { issue(id: $key) { id ${ITEM} } }`, { key });
    return checkedIssue(issue, key);
  };
  const update = async (issue, input) => {
    if (!validLinearId(issue.id)) throw trackerError("invalid-response");
    const { issueUpdate } = await graph(`mutation UpdateTicket($id: String!, $input: IssueUpdateInput!) {
      issueUpdate(id: $id, input: $input) { success }
    }`, { id: issue.id, input }, "write");
    if (issueUpdate?.success !== true) throw trackerError("validation", "Linear did not update the ticket.");
  };
  return {
    caps: ALL_CAPS,
    keyPattern: KEY,
    checkAuth: viewer,
    async metadata() {
      const teams = await trackerPages(async after => pageOf((await graph(`query Teams($first: Int!, $after: String) {
        teams(first: $first, after: $after) { nodes { id name } ${PAGE} }
      }`, { first: PAGE_SIZE, after })).teams), MAX_DISCOVERY);
      if (!teamId) return { teams: named(teams.items), projects: [], statuses: [], truncated: teams.truncated };
      selectedTeam();
      const [{ team }, projects, states, selectedProject] = await Promise.all([
        graph("query SelectedTeam($teamId: String!) { team(id: $teamId) { id name } }", { teamId }),
        teamItems("projects", MAX_DISCOVERY), teamItems("states", MAX_DISCOVERY), projectId ? project() : null,
      ]);
      if (team?.id !== teamId) throw trackerError("validation", "Linear could not find the selected team.");
      const allTeams = named(teams.items), allProjects = named(projects.items);
      if (!allTeams.some(item => item.id === teamId)) allTeams.push({ id: team.id, name: team.name });
      if (selectedProject && !allProjects.some(item => item.id === projectId)) allProjects.push(selectedProject);
      return { teams: allTeams, projects: allProjects, statuses: named(states.items).map(item => item.name),
        truncated: teams.truncated || projects.truncated || states.truncated };
    },
    async list({ scope = "mine" } = {}) {
      selectedTeam();
      const filter = { team: { id: { eq: teamId } } };
      if (projectId) filter.project = { id: { eq: projectId } };
      if (trackerScope(scope) === "mine") filter.assignee = { id: { eq: (await viewer()).id } };
      const { items } = await trackerPages(async after => pageOf((await graph(`query Tickets($filter: IssueFilter!, $first: Int!, $after: String) {
        issues(filter: $filter, first: $first, after: $after) { nodes { ${ITEM} ${ATTACHMENTS} } ${PAGE} }
      }`, { filter, first: PAGE_SIZE, after })).issues), MAX_TICKETS);
      return items.filter(inSelection).flatMap(issue => {
        const ticket = normalizeTicket(ticketOf(issue), { pattern: KEY });
        if (!ticket) return [];
        const attachments = issue.attachments?.nodes;
        const pullRequests = Array.isArray(attachments) ? attachments.slice(0, 5).map(attachedPullRequest).filter(Boolean) : [];
        return [pullRequests.length ? { ...ticket, pullRequests } : ticket];
      });
    },
    async get(key) { return normalizeTicket(ticketOf(await lookup(key)), { pattern: KEY }); },
    async details(key, after) {
      selectedTeam();
      const { issue } = await graph(`query TicketDetails($key: String!, $after: String) {
        issue(id: $key) { ${ITEM} comments(first: 20, after: $after) { nodes { id body createdAt user { name } } ${PAGE} } }
      }`, { key, after });
      const ticket = normalizeTicket(ticketOf(checkedIssue(issue, key)), { pattern: KEY, bodyLimit: 32000 });
      const page = pageOf(issue.comments);
      if (!Array.isArray(page.values) || page.values.length > 20 || (page.next !== null && (!page.values.length || page.next === after))) {
        throw trackerError("invalid-response");
      }
      return { ticket, comments: page.values.filter(comment => validLinearId(comment?.id) && typeof comment.body === "string")
        .map(({ id, body, createdAt, user }) => ({ id, body, createdAt, author: user?.name })), next: page.next };
    },
    async create({ title, body = "" }) {
      selectedTeam();
      if (projectId) await project();
      const input = { teamId, title, description: body, ...(projectId && { projectId }) };
      const { issueCreate } = await graph(`mutation CreateTicket($input: IssueCreateInput!) {
        issueCreate(input: $input) { success issue { identifier url } }
      }`, { input }, "write");
      if (issueCreate?.success !== true) throw trackerError("validation", "Linear did not create the ticket.");
      const { identifier, url } = issueCreate.issue ?? {};
      if (!new RegExp(KEY).test(identifier ?? "") || !linearUrl(url)) throw trackerError("invalid-response");
      return { key: identifier, url };
    },
    async move(key, status) {
      const issue = await lookup(key);
      if (issue.state?.name === status) return;
      const { items } = await teamItems("states", MAX_DISCOVERY);
      const matches = named(items).filter(state => state.name === status);
      if (matches.length !== 1) throw trackerError("validation", "Choose an unambiguous Linear status from the selected team.");
      await update(issue, { stateId: matches[0].id });
    },
    async assign(key) {
      const issue = await lookup(key);
      await update(issue, { assigneeId: (await viewer()).id });
    },
  };
}
