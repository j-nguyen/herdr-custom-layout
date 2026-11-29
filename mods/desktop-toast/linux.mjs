// Quote each argument once per shell. No values from a notification are shell source.
export function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const URGENCY = { error: "critical", warning: "normal", success: "low", info: "normal" };

export function linuxScript(bins, { title, body, level }, steps) {
  const message = body || title || "Herdr";
  const notice = [bins.notifier, "--app-name=Herdr", `--urgency=${URGENCY[level] ?? "normal"}`, "--action=default=Open", "--wait", "--", title || "Herdr", message].map(shq).join(" ");
  const actions = steps.map(step => [bins.herdr, "do", step.name, JSON.stringify(step.args ?? {})].map(shq).join(" "));
  return [`${notice} | grep -qx default || exit 0`, ...actions].join("; ");
}

export function linuxLauncher(script) {
  return `command -v setsid >/dev/null 2>&1 || exit 1; setsid sh -c ${shq(script)} >/dev/null 2>&1 &`;
}
