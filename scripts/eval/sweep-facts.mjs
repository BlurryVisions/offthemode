// The transcript reader (facts.mjs) on the real files it reads: every session file under ~/.claude/projects and
// its agents' files, against a plain count made here with nothing but JSON.parse, one line at a time. Not run by CI
// or npm test: it reads this Mac's own sessions. Each file is read once and both counts use that text, so a session
// still being written can't make them differ. It writes counts only (no words from any session) to the file given.
//   node scripts/eval/sweep-facts.mjs <out file> [projects folder]
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { readSession } from "./facts.mjs";

const EDITS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];

// The plain count of one file: tool_use blocks in assistant lines, failed results, edit-tool calls whose result is
// not a failure, and in the chat's own file, typed owner lines (not a command run in the chat's shell, !ls, nor a
// line the desktop app wrote in the owner's place) and messages typed while the AI worked.
function plainCount(text, chat) {
  const n = { calls: 0, failed: 0, edits: 0, typed: 0, queued: 0, ids: [] }, edits = new Set(), ok = new Set();
  for (const line of text.split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant") for (const b of content) if (b?.type === "tool_use") { n.calls++; n.ids.push(b.id); if (EDITS.includes(b.name)) edits.add(b.id); }
    const results = e.type === "user" ? content.filter((b) => b?.type === "tool_result") : [];
    for (const b of results) { if (b.is_error === true) n.failed++; else ok.add(b.tool_use_id); }
    if (!chat || e.isSidechain) continue;
    if (e.type === "attachment" && e.attachment?.type === "queued_command" && e.attachment.origin?.kind === "human") { n.queued++; n.ids.push("queued"); }
    if (e.type !== "user" || results.length || e.isMeta || e.isCompactSummary || e.isVisibleInTranscriptOnly) continue;
    const c = e.message?.content;
    const words = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "";
    const said = words.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
    const notice = (said.startsWith("<") && !/^<(pasted_content|ide_selection|ide_opened_file|artifact-view-context|command-message)\b/.test(said)) || said.startsWith("[Request interrupted");
    const host = e.turnOrigin === "host_synthetic" || /^((Background|Task) \(from the session that started this one\)|The app was quit while you were working\.|I hit my usage limit while you were working)/.test(said);
    const human = !host && (e.origin ? e.origin.kind === "human" : Boolean(e.timestamp && said) && !notice);
    if (human && !said.startsWith("<bash-input>")) { n.typed++; n.ids.push("typed"); }
  }
  n.edits = [...edits].filter((id) => ok.has(id)).length;
  return n;
}

const add = (a, b) => { for (const k of Object.keys(b)) if (typeof b[k] === "number") a[k] = (a[k] ?? 0) + b[k]; return a; };

// One session: the reader's counts and the plain ones, and whatever differs.
function sweepOne(file) {
  const texts = new Map(), read = (f) => { if (!texts.has(f)) texts.set(f, readFileSync(f, "utf8")); return texts.get(f); };
  const s = readSession(file, { read });
  const sub = join(file.slice(0, -".jsonl".length), "subagents");
  let agentFiles = [];
  try { agentFiles = readdirSync(sub, { recursive: true }).filter((p) => /^agent-.+\.jsonl$/.test(basename(p))).map((p) => join(sub, p)); } catch { /* no agents */ }
  const plain = plainCount(read(file), true), perAgent = agentFiles.map((f) => [f, plainCount(read(f), false)]);
  const agents = perAgent.reduce((t, [, c]) => add(t, c), { calls: 0, failed: 0, edits: 0 });
  const calls = (who) => s.calls.filter((c) => c.who === who);
  const reader = {
    calls: s.calls.length, chatCalls: calls("chat").length, agentCalls: calls("agent").length, failed: s.calls.filter((c) => c.error === true).length,
    edits: s.calls.filter((c) => c.changes.some((ch) => ch.via === "edit")).length, typed: s.owner.filter((o) => o.how === "typed").length,
    queued: s.owner.filter((o) => o.how === "queued").length, agents: s.agents.length,
  };
  const want = { calls: plain.calls + agents.calls, chatCalls: plain.calls, agentCalls: agents.calls, failed: plain.failed + agents.failed, edits: plain.edits + agents.edits, typed: plain.typed, queued: plain.queued, agents: agentFiles.length };
  const differ = Object.keys(want).filter((k) => reader[k] !== want[k]);
  // The order and who made each call: each file's tool calls (and in the chat's file, the owner's messages), in the
  // reader's order, are what the file holds in its own order; positions run 0..n-1; a turn starts at each message.
  const ids = (f) => s.events.filter((e) => (e.agent?.file ?? null) === f && (e.kind === "call" || e.kind === "owner")).map((e) => (e.kind === "call" ? e.id : e.how)).join();
  if (ids(null) !== plain.ids.join()) differ.push("the chat's calls and messages in file order");
  if (perAgent.some(([f, c]) => ids(f) !== c.ids.join())) differ.push("an agent's calls in file order");
  if (s.events.some((e, i) => e.pos !== i)) differ.push("positions");
  if (s.turns.length !== s.owner.length) differ.push("turns");
  return { reader, want, differ: [...new Set(differ)], bad: s.bad };
}

const [out, root = join(homedir(), ".claude", "projects")] = process.argv.slice(2);
if (!out) { console.error("usage: node scripts/eval/sweep-facts.mjs <out file> [projects folder]"); process.exit(2); }
const started = Date.now(), files = [];
for (const folder of readdirSync(root)) {
  const dir = join(root, folder);
  if (!statSync(dir).isDirectory()) continue;
  for (const f of readdirSync(dir)) if (f.endsWith(".jsonl")) files.push(join(dir, f));
}
const total = { reader: {}, want: {} }, bad = [], failed = [], differing = [];
let badLines = 0;
for (const file of files) {
  try {
    const r = sweepOne(file);
    add(total.reader, r.reader);
    add(total.want, r.want);
    badLines += r.bad;
    if (r.bad) bad.push(`${basename(file, ".jsonl")} (${r.bad})`);
    if (r.differ.length) differing.push(`${basename(file, ".jsonl")}: ${r.differ.join(", ")}`);
  } catch (e) {
    failed.push(`${basename(file, ".jsonl")}: ${String(e.message ?? e).slice(0, 160)}`);
  }
}
const rows = Object.keys(total.want).map((k) => `${k.padEnd(11)} reader ${String(total.reader[k]).padStart(7)} · plain ${String(total.want[k]).padStart(7)}${total.reader[k] === total.want[k] ? "" : "  DIFFER"}`);
const text = [
  `reader sweep · ${new Date().toISOString().slice(0, 16)} · ${files.length} session files under ${root} · ${Math.round((Date.now() - started) / 1000)} s`,
  "Counts only. reader: scripts/eval/facts.mjs; plain: this script's own count, JSON.parse and nothing else.",
  ...rows,
  `sessions where a count differs: ${differing.length}${differing.length ? `\n  ${differing.join("\n  ")}` : ""}`,
  `sessions the reader could not read: ${failed.length}${failed.length ? `\n  ${failed.join("\n  ")}` : ""}`,
  `lines that did not parse: ${badLines} in ${bad.length} sessions${bad.length ? ` (${bad.join(", ")})` : ""}`,
].join("\n") + "\n";
writeFileSync(out, text);
console.log(text);
process.exit(differing.length || failed.length ? 1 : 0);
