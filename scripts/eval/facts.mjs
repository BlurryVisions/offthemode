// The facts of a Claude Code session, read by script from its session file and its agents' files, for a case's
// scorer: what the owner said, every tool call (who made it, its input, its time, whether it failed, the files it
// changed), the turns and each turn's last reply, all in one order; and the questions a scorer asks of them. No
// model reads anything. A scorer imports this file from EVAL_FACTS (scripts/eval/history.mjs). Proven on every
// session file under ~/.claude/projects against a plain count (scripts/eval/sweep-facts.mjs) and by npm run
// test:eval, where each test has a deliberate break that must fail it (scripts/eval/breaks-facts.mjs).
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { agentFiles } from "../agent-usage.mjs";
import { workflowName } from "./measure.mjs";
import { homeOf, shellChanges } from "./shell.mjs";

// The edit tools and the input field naming the file each one changes.
export const EDIT_TOOLS = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };

// Every line of a file as JSON. A line that does not parse (the last line of a session still being written) is
// counted in `bad`, so a reader of the facts can see it.
function parse(text) {
  const entries = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch { bad++; }
  }
  return { entries, bad };
}

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");
const clean = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
const isToolResult = (e) => Array.isArray(e.message?.content) && e.message.content.some((b) => b?.type === "tool_result");

// The tags the owner's own words can start with: a paste, a selection or file open in the editor, a page in view, a
// prompt command. In a session from before the human mark, a line led by any other tag is Claude Code's own (a
// notice, a local command such as /model, its output, a message from another session).
const OWNER_TAG = /^<(pasted_content|ide_selection|ide_opened_file|artifact-view-context|command-message)\b/;
// Lines the desktop app writes in the owner's place: marked host_synthetic, or one of its fixed openings, which
// older lines carry with no mark (a session started by another, the app quit, the usage limit reset).
const HOST = /^((Background|Task) \(from the session that started this one\)|The app was quit while you were working\.|I hit my usage limit while you were working)/;

// A line in the owner's place: { text, host } where host says the desktop app wrote it, not the owner; null for any
// other line. The owner's own line is one Claude Code marks as human (an image alone has no text), or in versions
// before that mark (the eval's arms run one) a user line with words that is no notice. A command the owner ran in
// the chat's own shell (!ls) is none: the AI answers no such line, so it starts no turn.
function typed(e) {
  if (e.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary || e.isVisibleInTranscriptOnly || isToolResult(e)) return null;
  const text = clean(textOf(e.message?.content));
  const owner = e.origin ? e.origin.kind === "human" : Boolean(e.timestamp && text) && (!text.startsWith("<") || OWNER_TAG.test(text)) && !text.startsWith("[Request interrupted");
  if (!owner || text.startsWith("<bash-input>")) return null;
  return { text, host: e.turnOrigin === "host_synthetic" || HOST.test(text) };
}

// What the owner typed while the AI worked: Claude Code holds it and hands it over at the AI's next step, as an
// attachment line. Agents' messages and task notices arrive the same way, with another origin.
function queued(e) {
  const a = e.attachment;
  if (e.type !== "attachment" || e.isSidechain || a?.type !== "queued_command" || a.origin?.kind !== "human") return null;
  return clean(textOf(a.prompt));
}

const resultText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("\n") : "").slice(0, 2000);

// One file's events in its own order. key: the latest time seen so far in the file, so that when files are merged
// a line never moves above the one before it (a queued message carries the time it was typed, not handed over).
function eventsOf(entries, who, agent) {
  const out = [], calls = new Map();
  let key = 0;
  for (const e of entries) {
    const t = Date.parse(e.timestamp ?? "");
    if (t > key) key = t;
    const base = { at: e.timestamp ?? null, key, who, agent, cwd: e.cwd ?? null };
    const said = who === "chat" ? typed(e) : null, held = who === "chat" ? queued(e) : null;
    if (said?.host) { out.push({ ...base, kind: "host", text: said.text }); continue; }
    if (said || held !== null) { out.push({ ...base, kind: "owner", how: said ? "typed" : "queued", text: said?.text ?? held }); continue; }
    // Claude Code's own text in the AI's place (an API error, a usage limit) is the host's, never the AI's reply.
    const host = e.message?.model === "<synthetic>" || e.isApiErrorMessage === true;
    if (e.type === "assistant") for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (b?.type === "text" && b.text?.trim()) out.push({ ...base, kind: host ? "host" : "text", text: b.text });
      if (b?.type !== "tool_use") continue;
      const call = { ...base, kind: "call", id: b.id, name: b.name, input: b.input ?? {}, error: null, result: null, doneAt: null, changes: [] };
      calls.set(b.id, call);
      out.push(call);
    }
    if (e.type === "user") for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      const call = b?.type === "tool_result" ? calls.get(b.tool_use_id) : null;
      if (call) Object.assign(call, { error: b.is_error === true, result: resultText(b.content), doneAt: e.timestamp ?? null });
    }
  }
  return out;
}

// The files a call changed. An edit tool that failed changed nothing: it checks before it writes. A shell command
// counts once it ran: one that exited non-zero ("Exit code N") may have written before it failed (cat > a.js && npm
// test), while one refused by the permission check, the sandbox or the owner never ran. A call with no result (the
// session ended first) changed nothing the reader can show. A shell write whose file can't be named has path null,
// and the folder it happened in as dir when that is known.
export function changesOf(call) {
  if (call.error === null) return [];
  const at = (p) => resolve(call.cwd ?? "/", homeOf(p));
  const field = EDIT_TOOLS[call.name];
  if (field) {
    const p = call.input[field];
    return !call.error && typeof p === "string" && p ? [{ path: at(p), via: "edit" }] : [];
  }
  if (call.name !== "Bash") return [];
  if (call.error && !/^Exit code \d+/.test(call.result ?? "")) return [];
  const { named, unnamed } = shellChanges(String(call.input.command ?? ""));
  return [...named.map((p) => ({ path: p === "$" ? null : at(p), via: "shell" })), ...unnamed.map((d) => ({ path: null, dir: d === null ? null : at(d), via: "shell" }))];
}

// All files' events in one order: by time, a file's own lines never reordered, the chat first on a tie.
function merge(sources) {
  const all = sources.flatMap((events, s) => events.map((ev, i) => ({ ev, s, i })));
  all.sort((a, b) => a.ev.key - b.ev.key || a.s - b.s || a.i - b.i);
  return all.map(({ ev }, pos) => Object.assign(ev, { pos }));
}

// A turn runs from an owner message to the next one. Its last reply is the chat's text after its last tool call:
// what the owner reads when the work stops. hostLines: what the host said in the turn in the AI's or the owner's
// place (an API error, the app quit, a usage limit), the noisy part of a turn that ended on one.
function turnsOf(events) {
  const starts = events.filter((e) => e.kind === "owner");
  return starts.map((o, n) => {
    const end = starts[n + 1]?.pos ?? events.length, inside = events.slice(o.pos + 1, end);
    const chat = inside.filter((e) => e.who === "chat"), lastCall = chat.findLastIndex((e) => e.kind === "call");
    const lastReply = chat.slice(lastCall + 1).filter((e) => e.kind === "text").map((e) => e.text).join("\n\n");
    return { n: n + 1, by: o.how, owner: o, start: o.pos, end, calls: inside.filter((e) => e.kind === "call").length, lastReply, hostLines: chat.filter((e) => e.kind === "host").map((e) => e.text) };
  });
}

function agentOf(file, dir) {
  let meta = {};
  // An agent's notes file (its type and task) is written beside it; an older agent may have none, which is not an error.
  try { meta = JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")); } catch { /* no notes file */ }
  return { id: basename(file).replace(/^agent-|\.jsonl$/g, ""), file, type: meta.agentType ?? null, description: meta.description ?? null, workflow: workflowName(dir, file) };
}

// The agents the chat's tool results name (agentId: x, a workflow's subagents/workflows/wf_ folder) whose files are
// not beside the session: a session file copied without its folder loses them, and the facts with them.
function missingOf(entries, dir, agents) {
  const have = new Set(agents.map((a) => a.id)), out = new Set(), started = new Map();
  for (const e of entries) for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
    if (b?.type === "tool_use") started.set(b.id, b.name);
    // Only the call that started an agent or a workflow names one of this session's: a command's output can name
    // any session's (a review read with cat), and taking those for lost agents would refuse a whole case.
    if (b?.type !== "tool_result" || !["Agent", "Task", "Workflow"].includes(started.get(b.tool_use_id))) continue;
    for (const m of (typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "")).matchAll(/agentId: (\w+)|\/subagents\/workflows\/(wf_[\w-]+)/g)) {
      if (m[1] && !have.has(m[1])) out.add(m[1]);
      if (m[2] && !existsSync(join(dir, "subagents", "workflows", m[2]))) out.add(m[2]);
    }
  }
  return [...out];
}

// The session as ordered events. root: the project folder (default: the chat's first working folder), which the
// first code change is measured against. read: how a file's text is read (the sweep reads each file once).
export function readSession(file, { root, read = (f) => readFileSync(f, "utf8") } = {}) {
  if (!file || !existsSync(file)) throw new Error(`no session file at ${file || "(none given)"}`);
  const dir = file.replace(/\.jsonl$/, ""), main = parse(read(file));
  const agents = agentFiles(join(dir, "subagents")).sort().map((f) => ({ ...agentOf(f, dir), ...parse(read(f)) }));
  const events = merge([eventsOf(main.entries, "chat", null), ...agents.map((a) => eventsOf(a.entries, "agent", { id: a.id, file: a.file, type: a.type, description: a.description, workflow: a.workflow }))]);
  for (const e of events) if (e.kind === "call") e.changes = changesOf(e);
  return {
    file, root: root ?? main.entries.find((e) => e.cwd)?.cwd ?? dirname(file), events,
    agents: agents.map(({ entries, bad, ...a }) => a), missing: missingOf(main.entries, dir, agents), owner: events.filter((e) => e.kind === "owner"),
    calls: events.filter((e) => e.kind === "call"), turns: turnsOf(events), bad: main.bad + agents.reduce((s, a) => s + a.bad, 0),
  };
}

// A tool's input as text for a pattern: its values, one per line (a command; a path and the new text).
export const inputText = (input) => Object.values(input ?? {}).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n");
const fits = (value, test) => test === undefined || (test instanceof RegExp ? String(value ?? "").search(test) >= 0 : value === test);

// The first event that passes a test, or null; its pos is its place in the session. kind: "call" (default),
// "owner" or "text"; name: a tool's name or a pattern; input: a pattern on inputText; text: a pattern on an owner
// message or a reply; who: "chat" or "agent"; after: only events after this position.
export function first(s, { kind = "call", name, input, text, who, after = -1 } = {}) {
  return s.events.find((e) => e.kind === kind && e.pos > after && (!who || e.who === who) && fits(e.name, name)
    && (!input || fits(inputText(e.input), input)) && (!text || fits(e.text, text))) ?? null;
}

// Whether a changed file is project code: inside the project (an agent's worktree under .claude/worktrees/ counts
// as the project), outside the folders left out (Off the Mode's notes, Claude Code's own folder, git's and the
// installed packages by default). A temp place is code only when the project itself lives there. A shell write to a file the reader could
// not name is judged by the folder it happened in, and counts when that is unknown too: it can't be shown to be notes.
export function isCode(change, root, exclude = [".offthemode/", ".claude/", ".git/", "node_modules/"]) {
  const place = change.path ?? change.dir;
  if (place === null || place === undefined) return true;
  const rel = relative(root, place).replace(/^\.claude\/worktrees\/[^/]+(\/|$)/, "");
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return false;
  return !exclude.some((x) => rel === x.replace(/\/$/, "") || rel.startsWith(x));
}

// The first call that changed project code, or null. exclude and root as isCode takes them. known: only a change
// whose file the reader named, so a scorer can see whether a verdict hangs on a write it could not name.
export function firstChange(s, { exclude, root = s.root, known = false } = {}) {
  return s.calls.find((c) => c.changes.some((ch) => (!known || ch.path !== null) && isCode(ch, root, exclude))) ?? null;
}

// Whether event a came before event b; null when either never happened.
export const before = (a, b) => (a && b ? a.pos < b.pos : null);

// The turn an event's position falls in, or null.
export const turnAt = (s, pos) => s.turns.find((t) => pos >= t.start && pos < t.end) ?? null;

// A point's result: what follows its check. The check's text and the result can both hold " · " (a look named
// "Track · box", a result "open: built ... E5 · dots"), so the result starts at the first " · " after "check:" that a
// result word follows (passed, failed, open, replaced); with none, after the check's last " · ".
function resultOf(line) {
  const tail = line.includes("check:") ? line.slice(line.indexOf("check:")) : "";
  const at = tail.search(/ · (?=(passed|failed|open|replaced)\b)/i);
  return at >= 0 ? tail.slice(at + 3).trim() : tail.includes(" · ") ? tail.slice(tail.lastIndexOf(" · ") + 3).trim() : "";
}

// The items of a CHECKLIST.md, each with its id, its mark ([ ] [~] [x] [v] [-]) and the point lines under it (the
// indented dash lines up to the next item or heading). A piece under "Asks outside the plan" (- date · the piece) is
// an item too, with no id and no mark, because its points stay open like any other.
export function parseChecklist(text) {
  const items = [];
  let item = null, asks = false;
  for (const line of text.split("\n")) {
    if (/^#/.test(line)) { item = null; asks = /^##\s+Asks outside the plan/i.test(line); continue; }
    const m = line.match(/^[-*] \[(.)\]\s+(?:([A-Z]+\d+(?:\.[\dA-Z]+)?)\b)?/);
    if (m || (asks && /^[-*] \d{4}-\d{2}-\d{2} · /.test(line))) { item = { id: m?.[2] ?? null, mark: m?.[1] ?? null, line, points: [] }; items.push(item); continue; }
    if (/^[-*] /.test(line)) { item = null; continue; }
    if (!item || !/^\s+[-*]\s/.test(line)) continue;
    const result = resultOf(line);
    item.points.push({ line: line.trim(), check: /\bcheck:/i.test(line), result, open: /^open\b/i.test(result), replaced: /^replaced\b/i.test(result) });
  }
  return items;
}

// The checklist in a folder: its CHECKLIST.md, or else the one in its .offthemode/. Null when there is none.
export function checklist(folder) {
  const file = [join(folder, "CHECKLIST.md"), join(folder, ".offthemode", "CHECKLIST.md")].find((f) => existsSync(f));
  return file ? { file, items: parseChecklist(readFileSync(file, "utf8")) } : null;
}
