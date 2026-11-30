import { validJiraProject, validJiraType } from "./integrations.mjs";
import { trackerError } from "./source-http.mjs";
import { ALL_CAPS, MAX_DISCOVERY, MAX_TICKETS, PAGE_SIZE, keyOk, normalizeList, normalizeTicket, trackerList, trackerPages, trackerScope } from "./sources.mjs";

const KEY = "^[A-Z][A-Z0-9_]{1,63}-[1-9][0-9]{0,30}$";
const FIELDS = ["summary", "status", "description", "assignee", "labels", "project"];
const projectOptions = projects => projects.filter(project => validJiraProject(project?.key))
  .map(project => ({ id: project.key, name: typeof project.name === "string" ? project.name : project.key }));
const typeOptions = types => types.filter(type => validJiraType(type?.id) && !type.subtask)
  .map(type => ({ id: type.id, name: typeof type.name === "string" ? type.name : type.id }));

function offsetPage(data, field, startAt) {
  const values = trackerList(data?.[field]);
  if (data.startAt !== startAt || !Number.isSafeInteger(data.total) || data.total < 0) throw trackerError("invalid-response");
  const end = startAt + values.length;
  return { values, next: data.isLast === true || !values.length || end >= data.total ? null : end };
}

function tokenPage(data) {
  const values = trackerList(data?.issues);
  const token = data.nextPageToken;
  if (data.isLast === true) return { values, next: null };
  if (typeof token === "string" && token && token.length <= 2048) return { values, next: token };
  if (data.isLast === false || token != null) throw trackerError("invalid-response");
  return { values, next: null };
}

function adfOf(body) {
  return { type: "doc", version: 1, content: body.split(/\r\n|\n|\r/).map(line => ({
    type: "paragraph", content: line ? [{ type: "text", text: line }] : [],
  })) };
}

function plainAdf(doc) {
  if (doc?.type !== "doc" || !Array.isArray(doc.content)) return "";
  const paragraphs = [];
  const walk = (node, depth) => {
    if (typeof node?.text === "string" && node.type === "text") return node.text;
    if (node?.type === "hardBreak") return "\n";
    if (depth >= 20 || !Array.isArray(node?.content)) return "";
    if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") {
      paragraphs.push(node.content.map(child => walk(child, depth + 1)).join(""));
    } else {
      for (const child of node.content) walk(child, depth + 1);
    }
    return "";
  };
  walk(doc, 0);
  return paragraphs.join("\n");
}

export function jiraSource(connection, { trackerHttp }) {
  const { edition, projectKey, issueTypeId } = connection;
  const cloud = edition === "cloud";
  const prefix = cloud ? "/rest/api/3" : "/rest/api/2";
  let siteUrl = null;
  const api = async (method, path, body, operation = "read") => {
    if (!cloud && edition !== "data-center") throw trackerError("validation", "Choose a Jira edition in Integrations.");
    const result = await trackerHttp(connection, { method, route: prefix + path, body, operation });
    siteUrl = result.siteUrl;
    return result.data;
  };
  const browserUrl = key => siteUrl && keyOk(key, KEY) ? `${siteUrl}/browse/${key}` : null;
  const selectedProject = () => {
    if (!validJiraProject(projectKey)) throw trackerError("validation", "Choose a Jira project in Integrations.");
  };
  const viewer = async () => {
    const user = await api("GET", "/myself");
    const id = cloud ? user?.accountId : user?.name;
    if (typeof id !== "string" || !id.trim()) throw trackerError("invalid-response");
    return { id, name: user.displayName || id, siteUrl };
  };
  const inProject = issue => issue?.fields?.project?.key === projectKey;
  const ticketOf = ({ key, fields }) => ({ key, title: fields.summary, status: fields.status?.name, url: browserUrl(key),
    body: cloud ? plainAdf(fields.description) : fields.description, assignee: fields.assignee?.displayName, labels: fields.labels });
  const lookup = async key => {
    selectedProject();
    const issue = await api("GET", `/issue/${key}?fields=${FIELDS.join(",")}`);
    if (!inProject(issue) || issue.key !== key) throw trackerError("missing", "The ticket is outside the selected Jira project.");
    if (typeof issue.fields.status?.name !== "string" || !issue.fields.status.name.trim()) throw trackerError("invalid-response");
    return issue;
  };
  const projectData = async () => {
    selectedProject();
    const project = await api("GET", `/project/${projectKey}`);
    if (project?.key !== projectKey) throw trackerError("validation", "Jira could not find the selected project.");
    return project;
  };
  const projectTypes = () => trackerPages(async startAt => offsetPage(
    await api("GET", `/issue/createmeta/${projectKey}/issuetypes?startAt=${startAt}&maxResults=${PAGE_SIZE}`), "issueTypes", startAt,
  ), MAX_DISCOVERY, 0);
  const statusesForProject = async () => {
    const statuses = new Set();
    const types = trackerList(await api("GET", `/project/${projectKey}/statuses`));
    for (const entry of types) {
      for (const status of trackerList(entry?.statuses)) {
        if (typeof status?.name === "string") statuses.add(status.name);
        if (statuses.size > MAX_DISCOVERY) return { statuses: [...statuses].slice(0, MAX_DISCOVERY), truncated: true };
      }
    }
    return { statuses: [...statuses], truncated: false };
  };
  return {
    caps: ALL_CAPS,
    keyPattern: KEY,
    url: browserUrl,
    checkAuth: viewer,
    async metadata() {
      const discovery = cloud
        ? await trackerPages(async startAt => offsetPage(
          await api("GET", `/project/search?startAt=${startAt}&maxResults=${PAGE_SIZE}`), "values", startAt,
        ), MAX_DISCOVERY, 0)
        : await api("GET", "/project").then(data => {
          const all = trackerList(data);
          return { items: all.slice(0, MAX_DISCOVERY), truncated: all.length > MAX_DISCOVERY };
        });
      const projects = projectOptions(discovery.items);
      if (!projectKey) return { projects, issueTypes: [], statuses: [], truncated: discovery.truncated };
      const project = await projectData();
      const [types, foundStatuses] = await Promise.all([
        cloud ? projectTypes() : { items: trackerList(project.issueTypes).slice(0, MAX_DISCOVERY), truncated: project.issueTypes.length > MAX_DISCOVERY },
        statusesForProject(),
      ]);
      if (!projects.some(item => item.id === projectKey)) projects.push(...projectOptions([project]));
      const issueTypes = typeOptions(types.items);
      if (issueTypeId && !issueTypes.some(item => item.id === issueTypeId)) {
        if (!validJiraType(issueTypeId)) throw trackerError("validation", "Enter a valid Jira issue type ID.");
        let additional = [];
        if (types.truncated && cloud) {
          const meta = await api("GET", `/issue/createmeta/${projectKey}/issuetypes/${issueTypeId}?startAt=0&maxResults=${PAGE_SIZE}`);
          if (Array.isArray(meta?.fields) && !meta.fields.some(field => field?.fieldId === "parent" && field.required)) {
            additional = [{ id: issueTypeId, name: issueTypeId }];
          }
        } else if (types.truncated) {
          additional = typeOptions(project.issueTypes.filter(type => type?.id === issueTypeId));
        }
        if (!additional.length) throw trackerError("validation", "Jira could not find a supported issue type in the selected project.");
        issueTypes.push(...additional);
      }
      return { projects, issueTypes, statuses: foundStatuses.statuses,
        truncated: discovery.truncated || types.truncated || foundStatuses.truncated };
    },
    async list({ scope = "mine" } = {}) {
      selectedProject();
      const jql = `project = "${projectKey}"${trackerScope(scope) === "mine" ? " AND assignee = currentUser()" : ""} ORDER BY updated DESC`;
      const body = { jql, maxResults: PAGE_SIZE, fields: FIELDS };
      const { items } = cloud
        ? await trackerPages(async token => tokenPage(await api("POST", "/search/jql", {
          ...body, ...(token !== null && { nextPageToken: token }),
        })), MAX_TICKETS)
        : await trackerPages(async startAt => offsetPage(
          await api("POST", "/search", { ...body, startAt }), "issues", startAt,
        ), MAX_TICKETS, 0);
      return normalizeList(items.filter(inProject).map(ticketOf), { pattern: KEY });
    },
    async get(key) { return normalizeTicket(ticketOf(await lookup(key)), { pattern: KEY }); },
    async create({ title, body = "" }) {
      selectedProject();
      if (!validJiraType(issueTypeId)) throw trackerError("validation", "Choose a Jira issue type in Integrations before creating tickets.");
      const fields = { project: { key: projectKey }, issuetype: { id: issueTypeId }, summary: title };
      if (body) fields.description = cloud ? adfOf(body) : body;
      const result = await api("POST", "/issue", { fields }, "write");
      const key = result?.key;
      if (!keyOk(key, KEY) || !key.startsWith(`${projectKey}-`) || !browserUrl(key)) throw trackerError("invalid-response");
      return { key, url: browserUrl(key) };
    },
    async move(key, status) {
      const issue = await lookup(key);
      if (issue.fields.status?.name === status) return;
      const path = `/issue/${key}/transitions`;
      const { transitions } = await api("GET", `${path}?expand=transitions.fields`) ?? {};
      const matches = trackerList(transitions).filter(tr => tr?.to?.name === status || tr?.name === status);
      if (matches.length !== 1 || !validJiraType(matches[0]?.id)) throw trackerError("validation", "Choose an unambiguous Jira transition available to this ticket.");
      if (Object.values(matches[0].fields ?? {}).some(field => field?.required === true && field.hasDefaultValue !== true)) {
        throw trackerError("validation", "This Jira transition requires more fields. Complete it in Jira.");
      }
      await api("POST", path, { transition: { id: matches[0].id } }, "write");
    },
    async assign(key) {
      await lookup(key);
      const user = await viewer();
      await api("PUT", `/issue/${key}/assignee`, { [cloud ? "accountId" : "name"]: user.id }, "write");
    },
  };
}
