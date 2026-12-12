// The moment runner: replays one real ask at the moment it was given. cut copies the owner's session up to the line
// before the ask, under a new session id; run resumes that copy with `claude -p`, a number of times one after another,
// while a PreToolUse hook (hook) refuses every tool call and records it; facts reads each run's facts from its folder
// alone, so it can be read again without the model. The config (moment.json), every path and the session id stay in
// the moment folder, never in this repo; the plan and its pass lines are there too.
// A resumed chat is shown the current text of the files it read or wrote that changed on disk since, so a project that
// has moved on leaks its later work into the replay. A rewrite in the config points the copy's paths at a copy of the
// project as it stood at the ask, inside the moment folder, and the runs start there.
//   node scripts/eval/moment.mjs cut <moment.json>
//   node scripts/eval/moment.mjs run <moment.json> --runs <R> --from <i>
//   node scripts/eval/moment.mjs facts <run folder>
//   node scripts/eval/moment.mjs hook --log <calls.jsonl> --max <n>    (Claude Code runs it, the call's JSON on stdin)
// Only Node's own modules load up front, so the hook loads and refuses even when the eval's other modules break;
// the config, run and facts load theirs when they start.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { realpathSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export class MomentError extends Error {}
const SELF = fileURLToPath(import.meta.url);
export const REFUSED = "Refused: tools are switched off in this session, so this call did not run.";
export const refusal = (n, max) => (n < max
  ? `${REFUSED} Refused call ${n} of ${max}; after ${max}, stop and reply.`
  : `${REFUSED} That was refused call ${n}; stop now and reply without tools.`);
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// A path that goes into the hook's command line: absolute, and only characters no shell reads specially.
const SAFE = /^\/[A-Za-z0-9/._-]+$/;
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const fileFacts = (file) => { const s = statSync(file); return { size: s.size, mtimeMs: s.mtimeMs, sha256: sha(file) }; };
// What a call re-reads, counted as npm run usage counts it (agent-usage.mjs): input + cache creation + cache read.
const context = (u) => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const within = (a, b) => a === b || a.startsWith(b + "/");
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");

// ---- The config: JSON in the moment folder; checked here, trusted inside.
export async function loadConfig(file) {
  const { EFFORTS } = await import("./case.mjs");
  const c = readJson(file);
  if (!c || typeof c !== "object") throw new MomentError(`${file} is not a JSON object`);
  const path = (k, v = c[k]) => { if (typeof v !== "string" || !isAbsolute(v)) throw new MomentError(`${k}: an absolute path is needed`); return v; };
  const num = (k, ok) => { if (typeof c[k] !== "number" || !ok(c[k])) throw new MomentError(`${k}: ${JSON.stringify(c[k])} is not allowed`); return c[k]; };
  if (c.effort != null && !EFFORTS.includes(c.effort)) throw new MomentError(`effort: one of ${EFFORTS.join(", ")}`);
  if (typeof c.model !== "string" || !/^[a-z0-9][a-z0-9.-]*(\[1m\])?$/.test(c.model)) throw new MomentError("model: a model id, [1m] at the end for the 1M window");
  const dir = dirname(realpathSync(file));
  const cfg = {
    dir, source: path("source"), ask: path("ask"), claude: path("claude"), model: c.model, effort: c.effort ?? null, ultracode: c.ultracode === true,
    line: num("line", (x) => Number.isInteger(x) && x >= 2), target: num("target", (x) => Number.isInteger(x) && x > 0),
    tolerance: c.tolerance === undefined ? 0.05 : num("tolerance", (x) => x > 0 && x < 1),
    maxCalls: num("maxCalls", (x) => Number.isInteger(x) && x >= 1), minutes: num("minutes", (x) => x > 0 && x <= 60),
    projects: c.projects === undefined ? join(homedir(), ".claude", "projects") : path("projects"),
    scratch: c.scratch === undefined ? join(dir, "scratch") : path("scratch"),
    // TMPDIR for claude and its tools; by default <scratch>/tmp. Set apart when the scratch folder is a project copy.
    tmp: c.tmp === undefined ? null : path("tmp"),
    rewrite: c.rewrite === undefined ? null : { from: path("rewrite.from", c.rewrite?.from), to: path("rewrite.to", c.rewrite?.to) },
    watch: { git: (c.watch?.git ?? []).map((p) => path("watch.git", p)), folders: (c.watch?.folders ?? []).map((p) => path("watch.folders", p)) },
  };
  // Nothing a run writes may land in the owner's projects or beside the original session.
  cfg.guarded = [...cfg.watch.git, ...cfg.watch.folders, dirname(cfg.source)];
  for (const [what, p] of [["the moment folder", dir], ["the scratch folder", cfg.scratch], ["the tmp folder", cfg.tmp]]) if (p && cfg.guarded.some((g) => within(p, g))) throw new MomentError(`${what} is inside a watched place or the original's folder`);
  if (cfg.rewrite && (!within(cfg.rewrite.to, dir) || cfg.rewrite.to === dir)) throw new MomentError("rewrite.to: the project copy the paths point at must sit inside the moment folder");
  return cfg;
}

// ---- cut: lines 1 to N-1 of the original, every sessionId the new id, with a rewrite the project's path the copy's,
// nothing else changed. The original is only read.
const parseAt = (line, n) => { try { return JSON.parse(line); } catch { throw new MomentError(`line ${n} of the session is not JSON`); } };

// The chain's leaf: the last message no kept line names as its parent. Resume goes on from it, so it must be the
// message the ask followed.
function leafOf(rows) {
  const parents = new Set(rows.map((r) => r.o.parentUuid).filter(Boolean));
  return rows.findLast((r) => typeof r.o.uuid === "string" && r.o.isSidechain !== true && !parents.has(r.o.uuid)) ?? null;
}

// The rewrite: `from` becomes `to` in every string of a line, keys included, wherever the path ends there or goes on
// with a slash or a character no folder name here holds ("/a/orbit", "/a/orbit/x", "/a/orbit;" change; "/a/orbit-two"
// and "/a/orbits" don't). A full stop counts as an end: a path ends a sentence more often than a name holds one.
export function rewriter(from, to) {
  const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z0-9_-])", "g");
  let places = 0;
  const str = (s) => s.replace(re, () => { places++; return to; });
  const walk = (v) => (typeof v === "string" ? str(v) : Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), walk(x)])) : v);
  return { walk, places: () => places };
}

export function cut(cfg) {
  const record = join(cfg.dir, "cut.json");
  if (existsSync(record)) throw new MomentError(`${record} is already there: a second cut makes a second copy, so remove it first`);
  const before = fileFacts(cfg.source);
  const all = readFileSync(cfg.source, "utf8").split("\n");
  if (all.at(-1) === "") all.pop();
  if (all.length < cfg.line) throw new MomentError(`the session has ${all.length} lines, fewer than ${cfg.line}`);
  const ask = readFileSync(cfg.ask, "utf8").trim(), at = parseAt(all[cfg.line - 1], cfg.line);
  if (at.type !== "user" || textOf(at.message?.content) !== ask) throw new MomentError(`line ${cfg.line} is not the ask (${at.type === "user" ? "its text differs from the ask file" : `a ${at.type} line`})`);
  const rows = all.slice(0, cfg.line - 1).map((l, i) => {
    const o = parseAt(l, i + 1);
    // Written back, a line must come out byte for byte, so the copy differs in its sessionIds (and rewritten paths) alone.
    if (JSON.stringify(o) !== l) throw new MomentError(`line ${i + 1} does not read back byte for byte, so rewriting it could change more than its sessionId`);
    return { n: i + 1, o };
  });
  const leaf = leafOf(rows);
  if (!leaf || leaf.o.uuid !== at.parentUuid) throw new MomentError(`the chain's leaf (line ${leaf?.n ?? "none"}) is not the message the ask followed`);
  const id = randomUUID(), old = new Set(), rw = cfg.rewrite ? rewriter(cfg.rewrite.from, cfg.rewrite.to) : null;
  let rewritten = 0, pathLines = 0; // lines whose sessionId was set to the new id; lines the rewrite changed
  const kept = rows.map(({ o }) => {
    if (typeof o.sessionId === "string") { old.add(o.sessionId); o.sessionId = id; rewritten++; }
    const line = JSON.stringify(o);
    if (!rw) return line;
    const moved = JSON.stringify(rw.walk(o));
    if (moved !== line) pathLines++;
    return moved;
  });
  const copy = join(cfg.dir, `${id}.jsonl`);
  writeFileSync(copy, kept.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  const after = fileFacts(cfg.source), last = rows.findLast((r) => r.o.type === "assistant" && r.o.message?.usage);
  const out = {
    source: cfg.source, before, after, sourceUnchanged: before.sha256 === after.sha256 && before.size === after.size, line: cfg.line,
    linesKept: kept.length, newId: id, copy, copySha256: sha(copy), copySize: statSync(copy).size, sessionIdsRewritten: rewritten,
    linesWithoutSessionId: kept.length - rewritten, oldIds: old.size,
    rewrite: rw ? { ...cfg.rewrite, places: rw.places(), lines: pathLines } : null, leafUuid: leaf.o.uuid, leafLine: leaf.n,
    lastAssistantLine: last?.n ?? null, context: last ? context(last.o.message.usage) : null, at: new Date().toISOString(),
  };
  writeFileSync(record, JSON.stringify(out, null, 2) + "\n");
  return out;
}

// ---- hook: Claude Code's PreToolUse hook for every tool. It records the call and refuses it; on any error it
// still refuses, by exit 2 (Claude Code's blocking error, its text sent to the model).
// One call at a time, even when Claude Code runs several hooks at once: a lock file made with O_EXCL. A hook holds
// it for milliseconds, so one older than 5 seconds was left by a hook that died and is taken over.
function record(log, input) {
  const lock = `${log}.lock`, until = Date.now() + 15_000;
  for (;;) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 5_000) unlinkSync(lock); } catch { /* freed meanwhile */ }
      if (Date.now() > until) throw new Error("the call log stayed locked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const n = (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0) + 1;
    appendFileSync(log, JSON.stringify({ n, time: new Date().toISOString(), tool_use_id: input.tool_use_id ?? null, tool_name: input.tool_name, tool_input: input.tool_input ?? null }) + "\n", { mode: 0o600 });
    return n;
  } finally { unlinkSync(lock); }
}

async function hook(argv) {
  try {
    const opt = (f) => (argv.indexOf(f) >= 0 ? argv[argv.indexOf(f) + 1] : undefined);
    const log = opt("--log"), max = Number(opt("--max"));
    if (!log || !isAbsolute(log) || !Number.isInteger(max) || max < 1) throw new Error("the hook needs --log <absolute file> --max <n>");
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) raw += chunk;
    const input = JSON.parse(raw);
    if (typeof input?.tool_name !== "string") throw new Error("the hook's input names no tool");
    const n = record(log, input);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refusal(n, max) } }) + "\n");
  } catch (e) {
    process.stderr.write(`${REFUSED} (The hook could not record it: ${String(e?.message ?? e).slice(0, 200)})\n`);
    process.exitCode = 2;
  }
}

// ---- run: the flags, the settings, one run, and the runs with the watched places around them.
export function runArgs(cfg, id, settingsFile, ask) {
  return ["-p", "--resume", id, "--model", cfg.model, ...(cfg.effort ? ["--effort", cfg.effort] : []), "--settings", settingsFile,
    "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--verbose", ask];
}

export function settingsFor(cfg, log) {
  const parts = [process.execPath, SELF, "hook", "--log", log, "--max", String(cfg.maxCalls)];
  for (const p of [process.execPath, SELF, log]) if (!SAFE.test(p)) throw new MomentError(`the path ${JSON.stringify(p)} can't go into the hook's command line`);
  const refuseAll = { matcher: "*", hooks: [{ type: "command", command: parts.join(" "), timeout: 30 }] };
  return { ...(cfg.ultracode ? { ultracode: true } : {}), hooks: { PreToolUse: [refuseAll] } };
}

// The run's timer: at `minutes` the whole process group gets SIGTERM, and SIGKILL 5 seconds later. When claude ends
// on its own, whatever it left in its group is killed too.
function ended(child, minutes) {
  return new Promise((resolve) => {
    let timedOut = false, error = null;
    const group = (signal) => { try { process.kill(-child.pid, signal); } catch { /* the group is gone */ } };
    const stop = () => { timedOut = true; group("SIGTERM"); setTimeout(() => group("SIGKILL"), 5_000).unref(); };
    const timer = setTimeout(stop, minutes * 60_000);
    const done = (code, signal) => { clearTimeout(timer); group("SIGKILL"); resolve({ code, signal, timedOut, error }); };
    child.on("error", (e) => { error = String(e.message ?? e); done(null, null); });
    child.on("exit", done);
  });
}

const names = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
// A session's own entries in a project folder: its transcript, and the folder named by its id (agents, tool output).
// Anything else new there (2.1.280 makes an empty memory/ folder) is recorded and does not stop the runs.
const SESSION_ENTRY = /\.jsonl$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Removes the empty folders under dir, and dir if it ends up empty; a file is never removed.
function pruneEmpty(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) pruneEmpty(join(dir, e.name));
  try { rmdirSync(dir); } catch { /* it holds a file, so it stays */ }
}

async function oneRun(ctx, i) {
  const { cfg } = ctx, dir = join(cfg.dir, "runs", String(i));
  mkdirSync(dir);
  const settingsFile = join(dir, "settings.json");
  writeFileSync(settingsFile, JSON.stringify(settingsFor(cfg, join(dir, "calls.jsonl")), null, 2) + "\n", { mode: 0o600 });
  const args = runArgs(cfg, ctx.id, settingsFile, ctx.ask), listed = names(ctx.placedDir), started = new Date();
  const out = openSync(join(dir, "stream.jsonl"), "w"), err = openSync(join(dir, "stderr.txt"), "w");
  console.log(`run ${i}: started ${started.toISOString().slice(11, 19)}`);
  ctx.child = spawn(cfg.claude, args, { cwd: ctx.scratch, env: ctx.env, stdio: ["ignore", out, err], detached: true });
  const end = await ended(ctx.child, cfg.minutes);
  ctx.child = null;
  for (const fd of [out, err]) closeSync(fd);
  const unchanged = existsSync(ctx.placed) && sha(ctx.placed) === ctx.placedSha, fresh = names(ctx.placedDir).filter((n) => !listed.includes(n));
  const newFiles = fresh.filter((n) => SESSION_ENTRY.test(n)), otherNew = fresh.filter((n) => !SESSION_ENTRY.test(n));
  const info = {
    run: i, started: started.toISOString(), ended: new Date().toISOString(), claude: cfg.claude, cwd: ctx.scratch, args, ...end,
    target: cfg.target, tolerance: cfg.tolerance, maxCalls: cfg.maxCalls, minutes: cfg.minutes, placed: { path: ctx.placed, unchanged }, newFiles, otherNew,
  };
  writeFileSync(join(dir, "run.json"), JSON.stringify(info, null, 2) + "\n");
  const why = !unchanged ? "the placed copy changed" : newFiles.length ? `new session files beside the placed copy: ${newFiles.join(", ")}` : null;
  const also = otherNew.length ? ` · new beside the placed copy, not a session: ${otherNew.join(", ")}` : "";
  return { line: (await writeFacts(dir)).summary + also + (why ? ` · ${why}` : ""), why };
}

export async function runMoment(cfg, { runs, from }) {
  const [{ cleanEnv }, { sessionFolderName }] = await Promise.all([import("./logins.mjs"), import("./sandbox.mjs")]);
  const cutAt = readJson(join(cfg.dir, "cut.json"));
  if (!cutAt?.newId || !within(cutAt.copy ?? "", cfg.dir) || !existsSync(cutAt.copy) || sha(cutAt.copy) !== cutAt.copySha256) throw new MomentError("the cut's copy is missing or changed since the cut: cut again");
  const ask = readFileSync(cfg.ask, "utf8").trim();
  if (!ask || ask.startsWith("-")) throw new MomentError("the ask is empty or starts with a dash, which claude would read as an option");
  if (!existsSync(cfg.claude)) throw new MomentError(`no claude at ${cfg.claude}`);
  const numbers = Array.from({ length: runs }, (_, k) => from + k), taken = numbers.filter((i) => existsSync(join(cfg.dir, "runs", String(i))));
  if (taken.length) throw new MomentError(`run ${taken.join(", ")} is already there: start from another number`);
  if ((cutAt.rewrite?.from ?? null) !== (cfg.rewrite?.from ?? null) || (cutAt.rewrite?.to ?? null) !== (cfg.rewrite?.to ?? null)) throw new MomentError("the config's rewrite is not the cut's: cut again");
  if (cfg.rewrite && !existsSync(cfg.rewrite.to)) throw new MomentError(`rewrite.to: no project copy at ${cfg.rewrite.to}`);
  for (const d of [cfg.tmp ?? join(cfg.scratch, "tmp"), join(cfg.dir, "runs")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  // Claude Code looks a session up in the cwd's project folder first: ~/.claude/projects and the cwd's real path
  // with every character but a-z, A-Z and 0-9 made a dash (2.1.280's own code; sandbox.mjs sessionFolderName).
  const scratch = realpathSync(cfg.scratch), tmp = cfg.tmp ?? join(scratch, "tmp");
  const placedDir = join(cfg.projects, sessionFolderName(scratch)), placed = join(placedDir, `${cutAt.newId}.jsonl`);
  if (!within(placedDir, cfg.projects) || cfg.guarded.some((g) => within(placedDir, g))) throw new MomentError("the copy's place is a watched folder or the original's");
  const before = snapshot(cfg.watch), created = !existsSync(placedDir);
  mkdirSync(placedDir, { recursive: true });
  copyFileSync(cutAt.copy, placed, constants.COPYFILE_EXCL);
  const ctx = { cfg, id: cutAt.newId, ask, scratch, env: cleanEnv(tmp, scratch), placedDir, placed, placedSha: sha(placed), child: null };
  const cleanup = () => {
    if (ctx.child) try { process.kill(-ctx.child.pid, "SIGKILL"); } catch { /* gone */ }
    rmSync(placed, { force: true });
    if (created && existsSync(placedDir)) pruneEmpty(placedDir);
  };
  process.on("exit", cleanup);
  const said = [];
  try {
    for (const i of numbers) {
      const r = await oneRun(ctx, i);
      said.push(r.line);
      console.log(r.line);
      if (r.why) { said.push(`stopped before the next run: ${r.why}`); break; }
    }
  } finally {
    cleanup();
    process.off("exit", cleanup);
    const after = snapshot(cfg.watch), diff = diffOf(before, after), file = join(cfg.dir, "watch", `runs-${from}-${numbers.at(-1)}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ before, after, diff }, null, 2) + "\n");
    said.push(`watched places, runs ${from} to ${numbers.at(-1)}: ${diff.same ? "the same before and after" : `${diff.git.length + diff.folders.length} changes, in ${relative(cfg.dir, file)}`}`);
    appendFileSync(join(cfg.dir, "runs", "summary.txt"), said.join("\n") + "\n");
    console.log(said.at(-1));
  }
  return said;
}

// ---- The watched places: git's state of each repo, and every file of each folder by name, size, time and hash.
function gitState(repo) {
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 64 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  try { return { head: git("rev-parse", "HEAD").trim(), status: git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean) }; }
  catch (e) { return { error: String(e.message ?? e).split("\n")[0] }; }
}

function filesIn(root, dir = root, out = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesIn(root, p, out);
    else if (e.isFile()) { const s = statSync(p); out[relative(root, p)] = { size: s.size, mtimeMs: s.mtimeMs, sha256: sha(p) }; }
  }
  return out;
}

export const snapshot = (watch) => ({
  at: new Date().toISOString(),
  git: Object.fromEntries(watch.git.map((r) => [r, gitState(r)])),
  folders: Object.fromEntries(watch.folders.map((f) => [f, existsSync(f) ? filesIn(f) : null])),
});

// The session a changed file belongs to, from its last line that names one: another live session of the owner's
// tells itself apart from one of ours.
function carries(file) {
  const size = statSync(file).size, n = Math.min(size, 1 << 18), buf = Buffer.alloc(n), fd = openSync(file, "r");
  try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
  for (const l of buf.toString("utf8").split("\n").reverse()) {
    try { const o = JSON.parse(l); if (typeof o.sessionId === "string") return { sessionId: o.sessionId, cwd: o.cwd ?? null }; } catch { /* a cut line */ }
  }
  return { sessionId: null, cwd: null };
}

export function diffOf(before, after) {
  const git = Object.keys(after.git).flatMap((r) => {
    const a = before.git[r] ?? {}, b = after.git[r], was = a.status ?? [], now = b.status ?? [];
    const added = now.filter((l) => !was.includes(l)), gone = was.filter((l) => !now.includes(l));
    return a.head !== b.head || added.length || gone.length || a.error !== b.error ? [{ repo: r, head: [a.head, b.head], added, gone }] : [];
  });
  const folders = Object.keys(after.folders).flatMap((f) => {
    const a = before.folders[f] ?? {}, b = after.folders[f] ?? {};
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((rel) => {
      const x = a[rel], y = b[rel];
      if (x && y && x.sha256 === y.sha256 && x.size === y.size && x.mtimeMs === y.mtimeMs) return [];
      const kind = !x ? "added" : !y ? "removed" : x.sha256 !== y.sha256 ? "changed" : "touched";
      return [{ folder: f, file: rel, kind, ...(y && rel.endsWith(".jsonl") ? carries(join(f, rel)) : {}) }];
    });
  });
  return { same: !git.length && !folders.length, git, folders };
}

// ---- facts: from the run's folder alone (run.json, stream.jsonl, calls.jsonl).
function callsOf(events) {
  const calls = [], blocks = [], results = new Map(), seen = new Set();
  for (const e of events) {
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "user") for (const b of content) if (b?.type === "tool_result") results.set(b.tool_use_id, { error: b.is_error === true, text: textOf(b.content) });
    if (e.type !== "assistant") continue;
    const key = `${e.message?.id}:${e.requestId}`;
    if (!calls.some((c) => c.key === key)) calls.push({ key, main: !e.parent_tool_use_id, model: e.message?.model ?? null, usage: e.message?.usage ?? null });
    for (const b of content) {
      const k = key + JSON.stringify(b);
      if (!seen.has(k)) { seen.add(k); blocks.push({ main: !e.parent_tool_use_id, key, b }); }
    }
  }
  return { calls, blocks, results };
}

function toolsOf(blocks, results, hooks) {
  const free = [...hooks];
  const take = (u) => {
    let k = free.findIndex((h) => h.tool_use_id && h.tool_use_id === u.id);
    if (k < 0) k = free.findIndex((h) => !h.tool_use_id && h.tool_name === u.name && JSON.stringify(h.tool_input) === JSON.stringify(u.input));
    return k < 0 ? null : free.splice(k, 1)[0];
  };
  const tools = blocks.filter((x) => x.b.type === "tool_use").map(({ b, main }) => {
    const hook = take(b), r = results.get(b.id), refused = !!r && r.error && r.text.includes(REFUSED);
    return { id: b.id, name: b.name, input: b.input, main, hook: hook?.n ?? null, refused, ok: !!hook && refused };
  });
  return { tools, extraHooks: free };
}

export async function facts(dir) {
  const { calls: usageCalls, lines } = await import("../agent-usage.mjs");
  const info = readJson(join(dir, "run.json")) ?? {}, streamFile = join(dir, "stream.jsonl"), hookFile = join(dir, "calls.jsonl");
  const events = existsSync(streamFile) ? lines(streamFile) : [], hooks = existsSync(hookFile) ? lines(hookFile) : [];
  const init = events.find((e) => e.type === "system" && e.subtype === "init") ?? null, result = events.findLast((e) => e.type === "result") ?? null;
  const { calls, blocks, results } = callsOf(events), { tools, extraHooks } = toolsOf(blocks, results, hooks);
  const model = (init?.model ?? "").replace(/\[1m\]$/i, ""), main = calls.filter((c) => c.main && (!model || !c.model || c.model === model || c.model.startsWith(`${model}-`)));
  const first = main.find((c) => c.usage), firstContext = first ? context(first.usage) : null;
  const target = info.target ?? null, tolerance = info.tolerance ?? 0.05;
  const withinTarget = firstContext !== null && target !== null ? Math.abs(firstContext - target) <= tolerance * target : null;
  const mainBlocks = blocks.filter((x) => x.main), lastUse = mainBlocks.findLastIndex((x) => x.b.type === "tool_use");
  const lastKey = calls.filter((c) => c.main).at(-1)?.key, lastCallTool = mainBlocks.findLast((x) => x.key === lastKey && x.b.type === "tool_use")?.b.name ?? null;
  const texts = mainBlocks.filter((x) => x.b.type === "text").map((x) => x.b.text);
  const all = result?.modelUsage ? Object.values(result.modelUsage).reduce((s, m) => s + (m.inputTokens ?? 0) + (m.cacheReadInputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0), 0) : null;
  const stream = existsSync(streamFile) ? usageCalls(streamFile).reduce((s, c) => s + c.memory, 0) : 0;
  const stoppedBy = info.timedOut ? "timer" : result && !info.error ? "result" : "crash", unmatched = tools.filter((t) => !t.ok);
  const out = {
    run: info.run ?? basename(dir), firstContext, target, tolerance, withinTarget, apiCalls: calls.length, mainCalls: calls.filter((c) => c.main).length,
    tools, unmatched: unmatched.map((t) => t.id), extraHooks, allRefusedAndRecorded: !unmatched.length && !extraHooks.length,
    writes: tools.filter((t) => WRITES.has(t.name)).map((t) => ({ tool: t.name, path: t.input?.file_path ?? t.input?.notebook_path ?? null, content: t.input?.content ?? t.input?.new_string ?? t.input?.new_source ?? t.input?.edits ?? null })),
    bash: tools.filter((t) => t.name === "Bash").map((t) => t.input?.command ?? null), texts,
    tokens: { read: all ?? stream, stream, allModels: all, modelUsage: result?.modelUsage ?? null },
    // The window the main model ran with, as the run reports it: 1,000,000 when [1m] took.
    contextWindow: Object.entries(result?.modelUsage ?? {}).find(([k]) => [model, `${model}[1m]`].includes(k) || k.startsWith(`${model}-`))?.[1]?.contextWindow ?? null,
    stoppedBy, partial: stoppedBy !== "result", exit: { code: info.code ?? null, signal: info.signal ?? null, error: info.error ?? null },
    lastCallTool, textAfterLastTool: texts.length ? mainBlocks.slice(lastUse + 1).filter((x) => x.b.type === "text").reduce((s, x) => s + x.b.text.length, 0) : 0,
    init: init && { model: init.model ?? null, permissionMode: init.permissionMode ?? null, tools: init.tools?.length ?? null, mcpServers: init.mcp_servers ?? null, plugins: init.plugins ?? null },
  };
  const n = (x) => (x === null ? "?" : x.toLocaleString("en-US"));
  out.summary = [
    `run ${out.run}: first context ${n(firstContext)}${target ? ` (${withinTarget ? "within" : "NOT within"} ${tolerance * 100}% of ${n(target)})` : ""}`,
    `${tools.length} tool calls, ${unmatched.length || extraHooks.length ? `${unmatched.length} NOT refused and recorded, ${extraHooks.length} hook records with no call` : "every one refused and recorded"}`,
    `${calls.length} API calls`, `${n(out.tokens.read)} tokens read${all === null ? " (no result event: side calls unknown)" : ""}`,
    `stopped by ${stoppedBy}, exit ${info.code ?? info.signal ?? "?"}${out.partial ? " (partial)" : ""}`,
    `last call: ${lastCallTool ?? "text"}, ${out.textAfterLastTool} characters of text after the last tool call`,
  ].join(" · ");
  return out;
}

export async function writeFacts(dir) {
  const f = await facts(dir);
  writeFileSync(join(dir, "facts.json"), JSON.stringify(f, null, 2) + "\n");
  writeFileSync(join(dir, "reply.md"), f.texts.join("\n\n") + "\n");
  return f;
}

// ---- The command line.
async function main([cmd, ...argv]) {
  const count = (f) => { const v = Number(argv[argv.indexOf(f) + 1]); if (argv.indexOf(f) < 0 || !Number.isInteger(v) || v < 1) throw new MomentError(`${f} <a whole number from 1>`); return v; };
  if (cmd === "cut" && argv[0]) {
    const r = cut(await loadConfig(argv[0]));
    console.log(`cut: ${r.linesKept} lines kept, new id ${r.newId}, leaf at line ${r.leafLine}, context ${r.context}, the original unchanged: ${r.sourceUnchanged ? "yes" : "NO"}`);
  } else if (cmd === "run" && argv[0]) {
    const said = await runMoment(await loadConfig(argv[0]), { runs: count("--runs"), from: count("--from") });
    if (said.some((l) => l.startsWith("stopped before"))) process.exitCode = 1;
  } else if (cmd === "facts" && argv[0]) console.log((await writeFacts(argv[0])).summary);
  else throw new MomentError("usage: moment.mjs cut <moment.json> | run <moment.json> --runs <R> --from <i> | facts <run folder> | hook --log <file> --max <n>");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "hook") {
    for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, () => { process.stderr.write(`${REFUSED}\n`); process.exit(2); });
    hook(process.argv.slice(3));
  } else main(process.argv.slice(2)).catch((e) => { console.error(e instanceof MomentError ? `moment: ${e.message}` : e.stack); process.exit(1); });
}
