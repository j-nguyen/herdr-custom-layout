import { agents, spaces, terminals, run, shared } from "herdr";

// Names each tab from its agent's task label or terminal topic. Clearing a
// manual name hands the tab back to automatic naming.

const CHECK_MS = 3000;
const MAX_LENGTH = 40;
const STORE = "autotitles";       // tab id -> the name we gave it
export const AUTOTITLE_KEY = "agents.autotitle";

export const autotitleOn = () => shared(AUTOTITLE_KEY) !== false;

function shorten(text) {
  const characters = [...text];
  return characters.length > MAX_LENGTH ? `${characters.slice(0, MAX_LENGTH - 1).join("").trimEnd()}…` : text;
}

function taskTitle(terminal) {
  const label = terminal?.labels?.["task.title"];
  if (typeof label !== "string") return null;
  const text = label.trim().replace(/\s+/g, " ");
  return text ? shorten(text) : null;
}

// The agent's title as a tab name, or null when it says nothing about the work:
// empty, a folder, user@host, or just the program's name.
function topic(a) {
  const raw = (a.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
  if (!raw || /^[~/]|^[A-Za-z]:\\/.test(raw) || raw.includes("@")) return null;
  const words = raw.toLowerCase();
  const prog = a.program;
  if ([prog?.name, prog?.key, a.app].some((n) => n && n.toLowerCase() === words)) return null;
  if (/^(claude|claude code|codex|opencode|gemini|amp|copilot|cursor agent)$/.test(words)) return null;
  return shorten(raw);
}

export class AutoTitle {
  start(cx) {
    this.given = Object.create(null);
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        for (const [id, name] of Object.entries(saved)) {
          if (typeof name === "string") this.given[id] = name;
        }
      }
    } catch { /* storage may be unavailable */ }
    cx.timer.every(CHECK_MS, () => this.check());
    this.check();
  }

  save() {
    try { localStorage.setItem(STORE, JSON.stringify(this.given)); } catch { /* names just aren't remembered */ }
  }

  check() {
    if (!autotitleOn()) return;
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    let dirty = false;
    // A tab can be absent while its machine loads. Revoke ownership only when
    // a visible tab has a different manual name.
    for (const [id, tab] of tabs) {
      const ours = this.given[id];
      if (ours !== undefined && tab.named && tab.name !== ours) {
        delete this.given[id];
        dirty = true;
      }
    }
    const byAddress = new Map(terminals().map(terminal => [terminal.address, terminal]));
    const done = new Set();
    for (const a of agents()) {          // pane order: a tab's first agent names it
      if (done.has(a.tab)) continue;
      done.add(a.tab);
      const tab = tabs.get(a.tab);
      if (!tab || (tab.named && tab.name !== this.given[a.tab])) continue;
      const name = taskTitle(byAddress.get(a.address)) ?? topic(a);
      if (!name || (tab.named && tab.name === name)) continue;
      try { run("tab.rename", { id: a.tab, name }); }
      catch { continue; }
      this.given[a.tab] = name;
      dirty = true;
    }
    if (dirty) this.save();
  }
}
