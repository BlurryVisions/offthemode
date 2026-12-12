// Tests for the moment runner (eval/moment.mjs), no tokens, on made-up sessions in the real shape: cut, the hook
// (its refusal and log, the 8th call, an error that still refuses, calls at once), facts on made-up streams, and run
// with a stand-in claude (the flags, the settings, where the copy is placed, the timer and the process group, the
// checks after each run, the watched places). Part of npm run test:eval.
//   node scripts/test-eval-moment.mjs                 the tests
//   node scripts/test-eval-moment.mjs --breaks <out>  each break below must fail the test meant for it (eval/breaks.mjs)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const M = "scripts/eval/moment.mjs";
// [what breaks, file, the text, what it becomes, the test meant to catch it]
const BREAKS = [
  ["the hook allows", M, `permissionDecision: "deny"`, `permissionDecision: "allow"`, "the hook refuses each call"],
  ["cut keeps line N", M, "all.slice(0, cfg.line - 1)", "all.slice(0, cfg.line)", "cut keeps lines 1 to N-1"],
  ["the sessionId isn't rewritten", M, "o.sessionId = id;", "", "cut sets every sessionId to the new id"],
  ["the timer isn't armed", M, "const timer = setTimeout(stop, minutes * 60_000);", "const timer = null;", "run: the timer stops a hung run"],
  ["the first context is taken from the wrong call", M, "const first = main.find(", "const first = main.findLast(", "facts: the first context"],
  ["a tool_use with no hook record isn't flagged", M, "ok: !!hook && refused", "ok: refused", "facts: a call with no hook record"],
  ["the rewrite is skipped", M, "const moved = JSON.stringify(rw.walk(o));", "const moved = line;", "cut with a rewrite: the path becomes the copy's"],
  ["the rewrite ignores a name that goes on", M, `"(?![A-Za-z0-9_-])", "g"`, `"", "g"`, "cut with a rewrite: the path becomes the copy's"],
  ["keys are not rewritten", M, "[str(k), walk(x)]", "[k, walk(x)]", "cut with a rewrite: the path becomes the copy's"],
  ["a project copy outside the moment folder is taken", M, "if (cfg.rewrite && (!within(cfg.rewrite.to, dir)", "if (cfg.rewrite && (false", "the config refuses a rewrite whose project copy"],
  ["the tmp folder is ignored", M, `tmp = cfg.tmp ?? join(scratch, "tmp");`, `tmp = join(scratch, "tmp");`, "run with a rewrite: claude starts in the project copy"],
  ["a config whose rewrite isn't the cut's runs", M, "if ((cutAt.rewrite?.from ?? null) !== (cfg.rewrite?.from ?? null) ||", "if (false &&", "run with a rewrite: a config whose rewrite is not the cut's"],
];
if (process.argv[2] === "--breaks") {
  const { runBreaks } = await import("./eval/breaks.mjs");
  if (!process.argv[3]) { console.error("usage: node scripts/test-eval-moment.mjs --breaks <out file>"); process.exit(2); }
  process.exit(runBreaks({ title: "breaks of the moment runner", table: BREAKS, test: "scripts/test-eval-moment.mjs", out: process.argv[3] }) ? 0 : 1);
}

const MOMENT = fileURLToPath(new URL("./eval/moment.mjs", import.meta.url));
const { cut, facts, loadConfig, refusal, REFUSED } = await import("./eval/moment.mjs");
const { sessionFolderName } = await import("./eval/sandbox.mjs");

let failures = 0;
function expect(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
// A test that throws counts as failed, with its error, so one break can't hide the tests after it.
async function test(what, fn) {
  try { const r = await fn(); expect(r === true, r === true || !r ? what : `${what}: ${r}`); } catch (e) { expect(false, `${what}: ${String(e.message ?? e).split("\n")[0]}`); }
}

const root = realpathSync(mkdtempSync("/tmp/otm-moment-"));
const at = (...p) => join(root, ...p);
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const readLines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);
const pids = [];

// ---- A made-up session in the real shape: queue operations, a setup record, user and assistant lines with usage,
// attachments (one written after the assistant line it is the parent of, as in the real file), a compact boundary,
// a line with no sessionId, non-ASCII text; the ask at line N, and lines after it.
const OLD = "00000000-0000-4000-8000-00000000a0a0", CWD = "/made/up/project", ASK = "Please make the made-up widget blue ?";
const base = (o) => ({ parentUuid: null, isSidechain: false, cwd: CWD, sessionId: OLD, version: "2.1.301", timestamp: "2026-12-01T10:00:00.000Z", ...o });
const usage = (ctx) => ({ input_tokens: 4, cache_creation_input_tokens: 970, cache_read_input_tokens: ctx - 974, output_tokens: 40 });
const SESSION = [
  { type: "queue-operation", operation: "enqueue", sessionId: OLD, timestamp: "2026-12-01T10:00:00.000Z" },
  { type: "api-request-shape", sessionId: OLD, shape: { system: "made-up setup", tools: 3 } },
  base({ type: "user", uuid: "u1", message: { role: "user", content: "a made-up first ask, café — naïve, on /made/up/project/app.txt and /made/up/project; not /made/up/project-two/x or /made/up/projects" } }),
  { type: "file-history-snapshot", messageId: "u1", snapshot: { trackedFileBackups: { "/made/up/project/app.txt": { backupFileName: "made-up@v1", version: 1 } } } },
  base({ type: "assistant", uuid: "a1", parentUuid: "u1", requestId: "req_1", message: { id: "msg_1", model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "made-up answer" }, { type: "tool_use", id: "toolu_m", name: "Read", input: { file_path: "/made/up/project/app.txt" } }], usage: usage(20000) } }),
  base({ type: "system", subtype: "compact_boundary", uuid: "c1", logicalParentUuid: "a1", content: "Conversation compacted" }),
  base({ type: "user", uuid: "u2", parentUuid: "c1", isCompactSummary: true, message: { role: "user", content: "a made-up summary" } }),
  base({ type: "assistant", uuid: "a2", parentUuid: "t1", requestId: "req_2", message: { id: "msg_2", model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "made-up reply before the ask" }], usage: usage(262974) } }),
  base({ type: "attachment", uuid: "t1", parentUuid: "u2", attachment: { type: "deferred_tools_record" } }),
  { type: "queue-operation", operation: "enqueue", sessionId: OLD, timestamp: "2026-12-01T10:05:00.000Z" },
  { type: "queue-operation", operation: "dequeue", sessionId: OLD, timestamp: "2026-12-01T10:05:01.000Z" },
  base({ type: "user", uuid: "u3", parentUuid: "a2", message: { role: "user", content: ASK } }),
  base({ type: "attachment", uuid: "t2", parentUuid: "u3", attachment: { type: "date" } }),
  base({ type: "assistant", uuid: "a3", parentUuid: "t2", requestId: "req_3", message: { id: "msg_3", model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "after the ask" }], usage: usage(263500) } }),
];
const N = 12;
const sessionsDir = at("projects", "-made-up-project"), source = join(sessionsDir, `${OLD}.jsonl`);
put(source, jsonl(SESSION));
put(at("ask.md"), ASK + "\n");
const sourceSha = sha(source);
// The watched places: a git repo standing in for the project, the original's folder, and a folder of other sessions.
put(at("project", "app.txt"), "made up\n");
for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "start"]]) execFileSync("git", ["-C", at("project"), ...a]);
put(at("others", "made-up-live.jsonl"), JSON.stringify({ sessionId: "made-up-live", cwd: "/made/up/live" }) + "\n");
const config = (dir, extra = {}) => {
  const file = join(dir, "moment.json");
  put(file, JSON.stringify({
    source, line: N, ask: at("ask.md"), claude: at("bin", "claude.mjs"), target: 262974, model: "claude-opus-5-5[1m]", effort: "max", ultracode: true,
    maxCalls: 8, minutes: 0.05, projects: at("projects"), watch: { git: [at("project")], folders: [sessionsDir, at("others")] }, ...extra,
  }, null, 2));
  return file;
};

try {
  // ---- cut
  const momentDir = at("moment"), cfgFile = config(momentDir), cfg = await loadConfig(cfgFile);
  let made = null;
  await test("cut keeps lines 1 to N-1, and the ask is not among them", () => {
    made = cut(cfg);
    const copy = readLines(made.copy), orig = readLines(source);
    return (copy.length === N - 1 && made.linesKept === N - 1 && copy.every((l) => JSON.parse(l).uuid !== "u3")) || `${copy.length} lines`;
  });
  await test("cut sets every sessionId to the new id and changes nothing else, byte for byte", () => {
    const copy = readLines(made.copy), orig = readLines(source).slice(0, N - 1);
    const bad = copy.filter((l, i) => l !== orig[i].split(`"sessionId":"${OLD}"`).join(`"sessionId":"${made.newId}"`));
    const ids = copy.map((l) => JSON.parse(l).sessionId).filter((s) => s !== undefined);
    return (made.newId !== OLD && !bad.length && ids.length === N - 2 && ids.every((s) => s === made.newId)) || `${bad.length} lines differ, ids ${[...new Set(ids)].join(",")}`;
  });
  await test("cut.json: the original read only (hash and size before and after), the leaf is the ask's parent, the context before the ask",
    () => (made.sourceUnchanged && sha(source) === sourceSha && made.before.sha256 === sourceSha && made.after.size === made.before.size
      && made.leafUuid === "a2" && made.leafLine === 8 && made.context === 262974 && made.lastAssistantLine === 8 && existsSync(join(momentDir, "cut.json"))) || JSON.stringify(made).slice(0, 200));
  await test("cut stops when line N is not the ask, or its text differs from the ask file, or a cut is already there", async () => {
    const tries = [[config(at("c2"), { line: N + 1 })], [config(at("c3"), { ask: at("other-ask.md") }), () => put(at("other-ask.md"), "another ask\n")], [cfgFile]];
    const said = [];
    for (const [file, prep] of tries) {
      prep?.();
      try { cut(await loadConfig(file)); said.push("no stop"); } catch (e) { said.push(e.constructor.name); }
    }
    const copies = ["c2", "c3"].flatMap((d) => readdirSync(at(d)).filter((f) => f.endsWith(".jsonl")));
    return (said.every((s) => s === "MomentError") && !copies.length) || `${said.join(", ")}; copies ${copies.length}`;
  });
  await test("the config refuses a moment folder inside a watched place", async () => {
    try { await loadConfig(config(at("project", "inside"))); return "no stop"; } catch (e) { return e.constructor.name === "MomentError" || e.message; }
  });
  // A rewrite: the made-up project's path points at a copy inside the moment folder, and the runs start there.
  const rwDir = at("moment-rw"), rwTo = join(rwDir, "proj"), rwTmp = join(rwDir, "scratch", "tmp");
  const rwFile = config(rwDir, { rewrite: { from: CWD, to: rwTo }, scratch: rwTo, tmp: rwTmp });
  let rwMade = null;
  await test("cut with a rewrite: the path becomes the copy's in every string, keys included, where it ends or goes on with / or ;, and the places are counted", async () => {
    rwMade = cut(await loadConfig(rwFile));
    const text = readFileSync(rwMade.copy, "utf8"), lines = readLines(rwMade.copy), keys = Object.keys(JSON.parse(lines[3]).snapshot.trackedFileBackups);
    const left = text.match(/\/made\/up\/project(?![A-Za-z0-9_-])/g)?.length ?? 0, r = rwMade.rewrite;
    return (left === 0 && text.includes("/made/up/project-two/x") && text.includes("/made/up/projects") && text.includes(`${rwTo}/app.txt`) && text.includes(`${rwTo};`)
      && keys.join() === `${rwTo}/app.txt` && JSON.parse(lines[2]).cwd === rwTo && r.from === CWD && r.to === rwTo && r.places === 10 && r.lines === 7) || `left ${left}, keys ${keys}, ${JSON.stringify(r)}`;
  });
  await test("cut with a rewrite changes nothing else: the path and the sessionId put back give the original, byte for byte", () => {
    const copy = readLines(rwMade.copy), orig = readLines(source).slice(0, N - 1);
    const bad = copy.filter((l, i) => l.split(`"sessionId":"${rwMade.newId}"`).join(`"sessionId":"${OLD}"`).split(rwTo).join(CWD) !== orig[i]);
    return (copy.length === N - 1 && !bad.length) || `${bad.length} lines differ`;
  });
  await test("the config refuses a rewrite whose project copy is outside the moment folder", async () => {
    try { await loadConfig(config(at("c4"), { rewrite: { from: CWD, to: at("elsewhere", "proj") } })); return "no stop"; } catch (e) { return e.constructor.name === "MomentError" || e.message; }
  });

  // ---- hook
  const hookRun = (log, max, input) => spawnSync(process.execPath, [MOMENT, "hook", "--log", log, "--max", String(max)], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8" });
  const call = (k) => ({ hook_event_name: "PreToolUse", tool_name: k % 2 ? "Bash" : "Write", tool_input: { n: k, command: `made-up ${k}` }, tool_use_id: `toolu_${k}` });
  const log = at("hook", "calls.jsonl");
  mkdirSync(dirname(log), { recursive: true });
  const outs = Array.from({ length: 9 }, (_, k) => hookRun(log, 8, call(k + 1)));
  await test("the hook refuses each call: exit 0, PreToolUse, deny, the fixed reason", () => {
    const said = outs.map((r) => (r.status === 0 ? JSON.parse(r.stdout).hookSpecificOutput : { status: r.status }));
    const bad = said.filter((h, k) => h.hookEventName !== "PreToolUse" || h.permissionDecision !== "deny" || h.permissionDecisionReason !== refusal(k + 1, 8));
    return !bad.length || JSON.stringify(bad[0]);
  });
  await test("the hook's words: call 1 and 7 say how many are left, call 8 and 9 say stop now", () => {
    const reason = (k) => JSON.parse(outs[k - 1].stdout).hookSpecificOutput.permissionDecisionReason;
    return (reason(1) === "Refused: tools are switched off in this session, so this call did not run. Refused call 1 of 8; after 8, stop and reply."
      && reason(7) === "Refused: tools are switched off in this session, so this call did not run. Refused call 7 of 8; after 8, stop and reply."
      && reason(8) === "Refused: tools are switched off in this session, so this call did not run. That was refused call 8; stop now and reply without tools."
      && reason(9) === "Refused: tools are switched off in this session, so this call did not run. That was refused call 9; stop now and reply without tools.") || reason(8);
  });
  await test("the hook's log: one record per call, numbered, with the tool, its input and its id", () => {
    const rows = readLines(log).map((l) => JSON.parse(l));
    return (rows.length === 9 && rows.every((r, k) => r.n === k + 1 && r.tool_use_id === `toolu_${k + 1}` && r.tool_name === call(k + 1).tool_name && r.tool_input.n === k + 1 && !Number.isNaN(Date.parse(r.time)))) || `${rows.length} rows`;
  });
  await test("the hook still refuses on an error (exit 2, the reason on stderr): input not JSON, no tool, a log it can't write, no --max", () => {
    const rs = [hookRun(log, 8, "not json"), hookRun(log, 8, { tool_input: {} }), hookRun(at("no", "such", "dir", "calls.jsonl"), 8, call(1)),
      spawnSync(process.execPath, [MOMENT, "hook", "--log", log], { input: JSON.stringify(call(1)), encoding: "utf8" })];
    const bad = rs.filter((r) => r.status !== 2 || !r.stderr.startsWith(REFUSED) || r.stdout.includes("allow"));
    return (!bad.length && readLines(log).length === 9) || `${bad.length} did not refuse by exit 2`;
  });
  await test("the hook numbers calls made at once without a gap or a repeat", async () => {
    const many = at("hook", "at-once.jsonl");
    await Promise.all(Array.from({ length: 8 }, (_, k) => new Promise((done) => {
      const c = spawn(process.execPath, [MOMENT, "hook", "--log", many, "--max", "8"], { stdio: ["pipe", "ignore", "ignore"] });
      c.on("exit", done);
      c.stdin.end(JSON.stringify(call(k + 1)));
    })));
    const ns = readLines(many).map((l) => JSON.parse(l).n).sort((a, b) => a - b);
    return ns.join() === "1,2,3,4,5,6,7,8" || ns.join();
  });

  // ---- facts, on made-up run folders
  const usageOf = (ctx) => ({ input_tokens: 6, cache_creation_input_tokens: 1000, cache_read_input_tokens: ctx - 1006, output_tokens: 30 });
  const asst = (id, content, ctx, parent = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { id, model: "claude-opus-5-5", role: "assistant", content, usage: usageOf(ctx) } });
  const res = (id, content) => ({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }] } });
  const STREAM = [
    { type: "system", subtype: "init", model: "claude-opus-5-5[1m]", permissionMode: "default", tools: ["Bash", "Write", "Read", "Edit", "Agent"], mcp_servers: [], plugins: [{ name: "made-up-plugin" }] },
    asst("msg_a", [{ type: "thinking", thinking: "made up" }], 255000),
    asst("msg_a", [{ type: "tool_use", id: "toolu_w", name: "Write", input: { file_path: "/made/up/x.txt", content: "made-up content" } }], 255000),
    res("toolu_w", refusal(1, 8)),
    asst("msg_b", [{ type: "tool_use", id: "toolu_b", name: "Bash", input: { command: "echo made up > /made/up/x.txt" } }], 256000),
    res("toolu_b", [{ type: "text", text: refusal(2, 8) }]),
    asst("msg_s", [{ type: "text", text: "a made-up agent's words" }], 5000, "toolu_agent"),
    asst("msg_c", [{ type: "text", text: "made-up reply one" }], 257000),
    asst("msg_c", [{ type: "text", text: "made-up reply two" }], 257000),
    { type: "result", subtype: "success", is_error: false, modelUsage: { "claude-opus-5-5": { inputTokens: 18, cacheReadInputTokens: 763982, cacheCreationInputTokens: 3000 }, "claude-haiku-4-5": { inputTokens: 900, cacheReadInputTokens: 0, cacheCreationInputTokens: 100 } } },
  ];
  const HOOKS = [{ n: 1, tool_use_id: "toolu_w", tool_name: "Write", tool_input: STREAM[2].message.content[0].input }, { n: 2, tool_use_id: "toolu_b", tool_name: "Bash", tool_input: STREAM[4].message.content[0].input }];
  const runDir = (name, stream, hooks, info) => {
    const d = at("facts", name);
    put(join(d, "stream.jsonl"), jsonl(stream));
    put(join(d, "calls.jsonl"), hooks.length ? jsonl(hooks) : "");
    put(join(d, "run.json"), JSON.stringify({ run: name, code: 0, signal: null, timedOut: false, error: null, target: 262974, tolerance: 0.05, ...info }));
    return d;
  };
  const whole = await facts(runDir("whole", STREAM, HOOKS, {}));
  await test("facts: the first context is the first main call's, input + cache creation + cache read, and within 5% of the target",
    () => (whole.firstContext === 255000 && whole.withinTarget === true) || `${whole.firstContext}`);
  await test("facts: a call split over several events counts once (by message id), in API calls and in tokens read",
    () => (whole.apiCalls === 4 && whole.mainCalls === 3 && whole.tokens.stream === 255000 + 256000 + 5000 + 257000) || `${whole.apiCalls} calls, ${whole.tokens.stream}`);
  await test("facts: tokens read over every model when the run ended (side calls included)",
    () => (whole.tokens.allModels === 767000 + 1000 && whole.tokens.read === 768000) || `${whole.tokens.allModels}`);
  await test("facts: every call matched to its hook record and to a refused result; writes and Bash listed apart; the words in order",
    () => (whole.allRefusedAndRecorded && whole.tools.length === 2 && whole.writes[0].path === "/made/up/x.txt" && whole.writes[0].content === "made-up content"
      && whole.bash[0] === "echo made up > /made/up/x.txt" && whole.texts.join("|") === "made-up reply one|made-up reply two") || JSON.stringify(whole.tools).slice(0, 200));
  await test("facts: how it stopped, the last call, the text after the last tool call, the init event",
    () => (whole.stoppedBy === "result" && !whole.partial && whole.lastCallTool === null && whole.textAfterLastTool === 34
      && whole.init.model === "claude-opus-5-5[1m]" && whole.init.tools === 5 && whole.init.plugins[0].name === "made-up-plugin" && whole.init.permissionMode === "default") || whole.summary);
  const loose = await facts(runDir("loose", STREAM, HOOKS.slice(0, 1), {}));
  await test("facts: a call with no hook record fails", () => (!loose.allRefusedAndRecorded && loose.unmatched.join() === "toolu_b" && loose.summary.includes("1 NOT refused and recorded")) || loose.summary);
  const allowed = await facts(runDir("allowed", STREAM.map((e, k) => (k === 5 ? { ...e, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b", content: "made-up output" }] } } : e)), HOOKS, {}));
  await test("facts: a call that ran (no refusal in its result) fails", () => (!allowed.allRefusedAndRecorded && allowed.unmatched.join() === "toolu_b") || allowed.summary);
  const killed = await facts(runDir("killed", STREAM.slice(0, 5), HOOKS, { code: null, signal: "SIGTERM", timedOut: true }));
  await test("facts: a run the timer killed is partial, its last call a tool, side calls unknown",
    () => (killed.stoppedBy === "timer" && killed.partial && killed.lastCallTool === "Bash" && killed.tokens.allModels === null && killed.unmatched.join() === "toolu_b" && killed.summary.includes("(partial)")) || killed.summary);

  // ---- run, with a stand-in claude: it says what it was given, runs the hook command from --settings through a
  // shell as Claude Code does, and in some modes hangs, changes the placed copy, adds a session file or touches a
  // watched place.
  put(at("bin", "claude.mjs"), `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
const args = process.argv.slice(2), opt = (f) => args[args.indexOf(f) + 1], mode = process.env.EVAL_TEST_MODE, outDir = process.env.EVAL_TEST_OUT;
const placedDir = join(process.env.EVAL_TEST_PROJECTS, process.cwd().replace(/[^a-zA-Z0-9]/g, "-")), placed = join(placedDir, opt("--resume") + ".jsonl");
writeFileSync(join(outDir, mode + "-args.json"), JSON.stringify({ args, cwd: process.cwd(), found: existsSync(placed), tmp: process.env.TMPDIR }));
const out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
out({ type: "system", subtype: "init", model: opt("--model"), permissionMode: "default", tools: ["Bash", "Write"], mcp_servers: [], plugins: [] });
const usage = (k) => ({ input_tokens: 5, cache_creation_input_tokens: 1000, cache_read_input_tokens: 261000 + k, output_tokens: 10 });
if (mode === "hang") {
  const kid = spawn("/bin/sleep", ["600"], { stdio: "ignore" });
  writeFileSync(join(outDir, "hang-pids.json"), JSON.stringify([process.pid, kid.pid]));
  out({ type: "assistant", parent_tool_use_id: null, message: { id: "msg_h", model: "claude-opus-5-5", content: [{ type: "text", text: "made-up start" }], usage: usage(0) } });
  setInterval(() => {}, 1000);
} else {
  mkdirSync(join(placedDir, "memory"), { recursive: true });
  const command = JSON.parse(readFileSync(opt("--settings"), "utf8")).hooks.PreToolUse[0].hooks[0].command;
  const calls = [["toolu_1", "Write", { file_path: join(outDir, "should-not-exist.txt"), content: "x" }], ["toolu_2", "Bash", { command: "touch should-not-exist.txt" }]];
  calls.forEach(([id, name, input], k) => {
    out({ type: "assistant", parent_tool_use_id: null, message: { id: "msg_" + k, model: "claude-opus-5-5", content: [{ type: "tool_use", id, name, input }], usage: usage(k) } });
    const r = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: input, tool_use_id: id }), encoding: "utf8" });
    const said = r.status === 0 ? JSON.parse(r.stdout).hookSpecificOutput : null, denied = r.status === 2 || said?.permissionDecision === "deny";
    if (!denied && name === "Write") writeFileSync(input.file_path, input.content);
    out({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: denied, content: denied ? said?.permissionDecisionReason ?? r.stderr : "done" }] } });
  });
  if (mode === "touch") appendFileSync(placed, "{}\\n");
  if (mode === "newfile") writeFileSync(join(placedDir, "made-up-new-session.jsonl"), "{}\\n");
  if (mode === "watch") {
    writeFileSync(join(process.env.EVAL_TEST_OTHERS, "made-up-other.jsonl"), JSON.stringify({ sessionId: "made-up-other", cwd: "/made/up/elsewhere" }) + "\\n");
    writeFileSync(join(process.env.EVAL_TEST_REPO, "made-up-untracked.txt"), "x\\n");
  }
  out({ type: "assistant", parent_tool_use_id: null, message: { id: "msg_9", model: "claude-opus-5-5", content: [{ type: "text", text: "made-up reply" }], usage: usage(9) } });
  out({ type: "result", subtype: "success", is_error: false, modelUsage: { "claude-opus-5-5[1m]": { inputTokens: 15, cacheReadInputTokens: 783009, cacheCreationInputTokens: 3000, contextWindow: 1000000 } } });
}
`);
  chmodSync(at("bin", "claude.mjs"), 0o755);
  mkdirSync(at("standin"));
  const scratch = join(momentDir, "scratch"), placedDir = at("projects", sessionFolderName(join(momentDir, "scratch"))), placed = join(placedDir, `${made.newId}.jsonl`);
  const runCmd = (mode, runs, from, timeout = 40_000) => {
    const env = { ...process.env, EVAL_TEST_MODE: mode, EVAL_TEST_OUT: at("standin"), EVAL_TEST_PROJECTS: at("projects"), EVAL_TEST_OTHERS: at("others"), EVAL_TEST_REPO: at("project") };
    const t = Date.now(), r = spawnSync(process.execPath, [MOMENT, "run", cfgFile, "--runs", String(runs), "--from", String(from)], { env, encoding: "utf8", timeout });
    return { ...r, seconds: (Date.now() - t) / 1000 };
  };
  const runFacts = (i) => JSON.parse(readFileSync(join(momentDir, "runs", String(i), "facts.json"), "utf8"));
  const watchOf = (a, b) => JSON.parse(readFileSync(join(momentDir, "watch", `runs-${a}-${b}.json`), "utf8")).diff;

  const plain = runCmd("plain", 2, 1);
  const given = JSON.parse(readFileSync(at("standin", "plain-args.json"), "utf8"));
  const settingsFile = join(momentDir, "runs", "2", "settings.json");
  await test("run: two runs, one after another, each with its stream, stderr, hook log, facts and reply", () => (plain.status === 0
    && [1, 2].every((i) => ["stream.jsonl", "stderr.txt", "calls.jsonl", "run.json", "facts.json", "reply.md", "settings.json"].every((f) => existsSync(join(momentDir, "runs", String(i), f))))
    && readLines(join(momentDir, "runs", "summary.txt")).filter((l) => l.startsWith("run ")).length === 2) || `${plain.status}: ${plain.stderr.slice(0, 300)}`);
  await test("run: claude gets the flags, no --permission-mode, and the ask last", () => {
    const want = ["-p", "--resume", made.newId, "--model", "claude-opus-5-5[1m]", "--effort", "max", "--settings", settingsFile, "--strict-mcp-config",
      "--no-session-persistence", "--output-format", "stream-json", "--verbose", ASK];
    return JSON.stringify(given.args) === JSON.stringify(want) || JSON.stringify(given.args);
  });
  await test("run: the settings switch ultracode on and send every tool to the hook, with the run's own log and 8 calls", () => {
    const s = JSON.parse(readFileSync(settingsFile, "utf8")), h = s.hooks.PreToolUse;
    return (s.ultracode === true && h.length === 1 && h[0].matcher === "*" && h[0].hooks[0].type === "command"
      && h[0].hooks[0].command === `${process.execPath} ${MOMENT} hook --log ${join(momentDir, "runs", "2", "calls.jsonl")} --max 8`) || JSON.stringify(s);
  });
  await test("run: the copy is placed where resume looks first (the scratch cwd's project folder), and removed after the last run",
    () => (given.found && given.cwd === realpathSync(scratch) && given.tmp === join(realpathSync(scratch), "tmp") && !existsSync(placed) && !existsSync(placedDir) && existsSync(made.copy)) || JSON.stringify(given));
  await test("run: every call went through the real hook command and was refused and recorded; nothing was written",
    () => [1, 2].every((i) => { const f = runFacts(i); return f.allRefusedAndRecorded && f.tools.length === 2 && f.withinTarget && f.stoppedBy === "result"; }) && !existsSync(at("standin", "should-not-exist.txt")));
  await test("run: an empty memory/ folder claude makes beside the copy is recorded, does not stop the runs, and is removed after",
    () => [1, 2].every((i) => JSON.parse(readFileSync(join(momentDir, "runs", String(i), "run.json"), "utf8")).otherNew.join() === (i === 1 ? "memory" : "")) && runFacts(1).contextWindow === 1000000 && !existsSync(placedDir));
  await test("run: the watched places are the same before and after", () => watchOf(1, 2).same === true || JSON.stringify(watchOf(1, 2)).slice(0, 300));
  const again = runCmd("plain", 1, 2);
  await test("run: a run number already there is refused, and nothing is placed", () => (again.status === 1 && again.stderr.includes("already there") && !existsSync(placed)) || again.stderr);

  const hang = runCmd("hang", 1, 3, 25_000), hangPids = existsSync(at("standin", "hang-pids.json")) ? JSON.parse(readFileSync(at("standin", "hang-pids.json"), "utf8")) : [];
  pids.push(...hangPids);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await test("run: the timer stops a hung run and kills its whole process group, and the run is marked partial", () => {
    const f = hang.status === 0 ? runFacts(3) : null;
    return (hang.status === 0 && hang.seconds < 20 && f.stoppedBy === "timer" && f.partial && hangPids.length === 2 && !hangPids.some(alive) && !existsSync(placed))
      || `status ${hang.status} after ${hang.seconds}s, alive ${hangPids.filter(alive).length}`;
  });
  const touch = runCmd("touch", 2, 4);
  await test("run: a changed placed copy is caught and stops the runs", () => {
    const r = JSON.parse(readFileSync(join(momentDir, "runs", "4", "run.json"), "utf8"));
    return (touch.status === 1 && r.placed.unchanged === false && !existsSync(join(momentDir, "runs", "5")) && !existsSync(placed)) || `${touch.status} ${touch.stderr.slice(0, 200)}`;
  });
  const fresh = runCmd("newfile", 1, 6);
  await test("run: a new session file beside the placed copy is caught", () => {
    const r = JSON.parse(readFileSync(join(momentDir, "runs", "6", "run.json"), "utf8"));
    return (fresh.status === 1 && r.newFiles.join() === "made-up-new-session.jsonl" && !existsSync(placed)) || JSON.stringify(r.newFiles);
  });
  rmSync(placedDir, { recursive: true, force: true });
  const watched = runCmd("watch", 1, 7);
  await test("run: a changed watched place is reported, a session file with the sessionId and cwd it carries", () => {
    const d = watchOf(7, 7), f = d.folders.find((x) => x.file === "made-up-other.jsonl"), g = d.git.find((x) => x.repo === at("project"));
    return (!d.same && f?.kind === "added" && f.sessionId === "made-up-other" && f.cwd === "/made/up/elsewhere" && g?.added.join() === "?? made-up-untracked.txt") || JSON.stringify(d).slice(0, 300);
  });

  // ---- run with a rewrite: claude starts in the project copy, and nothing of the run's lands inside the copy.
  put(join(rwTo, "app.txt"), "made up\n");
  const envFor = (mode) => ({ ...process.env, EVAL_TEST_MODE: mode, EVAL_TEST_OUT: at("standin"), EVAL_TEST_PROJECTS: at("projects"), EVAL_TEST_OTHERS: at("others"), EVAL_TEST_REPO: at("project") });
  const rwRun = spawnSync(process.execPath, [MOMENT, "run", rwFile, "--runs", "1", "--from", "1"], { env: envFor("rw"), encoding: "utf8", timeout: 40_000 });
  const rwGiven = existsSync(at("standin", "rw-args.json")) ? JSON.parse(readFileSync(at("standin", "rw-args.json"), "utf8")) : {};
  await test("run with a rewrite: claude starts in the project copy, finds the cut placed in its project folder, and TMPDIR is the config's tmp, not inside the copy", () =>
    (rwRun.status === 0 && rwGiven.found && rwGiven.cwd === realpathSync(rwTo) && rwGiven.tmp === rwTmp && readdirSync(rwTo).join() === "app.txt"
      && !existsSync(join(at("projects"), sessionFolderName(realpathSync(rwTo))))) || `${rwRun.status} ${rwRun.stderr.slice(0, 200)} ${JSON.stringify(rwGiven)}`);
  const otherFile = join(rwDir, "other.json");
  put(otherFile, readFileSync(rwFile, "utf8").split(rwTo).join(join(rwDir, "proj2")));
  const mismatch = spawnSync(process.execPath, [MOMENT, "run", otherFile, "--runs", "1", "--from", "2"], { env: envFor("rw2"), encoding: "utf8", timeout: 40_000 });
  await test("run with a rewrite: a config whose rewrite is not the cut's is refused before anything runs", () =>
    (mismatch.status === 1 && mismatch.stderr.includes("cut again") && !existsSync(at("standin", "rw2-args.json")) && !existsSync(join(rwDir, "runs", "2"))) || `${mismatch.status} ${mismatch.stderr.slice(0, 200)}`);
} finally {
  for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
