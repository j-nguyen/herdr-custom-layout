import { validCredentialPath } from "./integrations.mjs";

const MESSAGES = {
  auth: "Tracker authentication failed. Check the local credential file and token.",
  permission: "The tracker denied permission for this operation.",
  missing: "The tracker could not find the requested item.",
  rate: "Tracker rate limit reached. Try again later.",
  validation: "The tracker rejected the request. Check the connection settings or required fields.",
  network: "The tracker request failed. Check the connection and that Python 3 is installed locally.",
  "invalid-response": "The tracker returned an invalid response.",
};

export function trackerError(kind, message = MESSAGES[kind]) {
  return Object.assign(new Error(message), { kind });
}

export function createTrackerHttp({ exec, appHome }) {
  return async (connection, { method, route, body, operation }) => {
    if (!validCredentialPath(connection.credentialPath)) {
      throw trackerError("validation", "Enter the absolute path to a local credential JSON file.");
    }
    const provider = connection.kind === "jira" ? `jira:${connection.edition}` : connection.kind;
    const request = JSON.stringify({ credentialPath: connection.credentialPath, provider, method, route, body, operation });
    const networkError = () => trackerError("network", operation === "write"
      ? "The tracker request failed and the update outcome is unknown. Refresh the ticket before retrying."
      : MESSAGES.network);
    let result;
    try {
      result = await exec("python3", ["-I", `${appHome()}/mods/pull-request/tracker-http.py`, request], { on: null, timeout: 20000 });
    } catch { throw networkError(); }
    if (result?.code !== 0) throw networkError();
    let response;
    try { response = JSON.parse(result.stdout); } catch { throw trackerError("invalid-response"); }
    if (response?.ok === true && Number.isInteger(response.status) && response.status >= 200 && response.status < 300 && "data" in response) {
      return { data: response.data, siteUrl: response.siteUrl };
    }
    if (response?.ok === false && Object.hasOwn(MESSAGES, response.kind)) {
      if (response.kind === "network") throw networkError();
      throw trackerError(response.kind);
    }
    throw trackerError("invalid-response");
  };
}
