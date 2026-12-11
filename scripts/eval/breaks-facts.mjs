// Deliberate breaks of the transcript reader (facts.mjs, shell.mjs) and the case's history and rescore, with a control: in a scratch copy of the
// scripts, the unbroken reader must pass every test in scripts/test-eval-judge.mjs, then each break, made one at a
// time at the same path, must fail the test meant for it. With --sweep, each break also meets the reader's run over
// this Mac's real session files (sweep-facts.mjs), to show which breaks the real files catch on their own. Run by
// hand, not in CI; it writes the table to the file given.
//   node scripts/eval/breaks-facts.mjs <out file> [--sweep]
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const F = "scripts/eval/facts.mjs", S = "scripts/eval/shell.mjs", H = "scripts/eval/history.mjs", C = "scripts/eval/case.mjs";
// [what breaks, file, the text, what it becomes, the test meant to catch it]
const BREAKS = [
  ["MultiEdit dropped from the edit tools", F, "MultiEdit: \"file_path\", ", "", "Write, MultiEdit and NotebookEdit"],
  ["agents' files skipped", F, "agentFiles(join(dir, \"subagents\")).sort()", "[]", "an Edit by an agent is read"],
  ["messages typed while the AI worked missed", F, "a?.type !== \"queued_command\"", "a?.type !== \"queued_command\" || true", "a message typed while the AI worked"],
  ["a queued notice taken for the owner's (review m4 b)", F, " || a.origin?.kind !== \"human\") return null;", ") return null;", "a message typed while the AI worked"],
  ["two events misordered: a line's own time instead of the latest so far", F, "if (t > key) key = t;", "if (t) key = t;", "events keep their order"],
  ["a failed tool call counted as a change", F, "return !call.error && typeof p === \"string\"", "return typeof p === \"string\"", "a failed edit is marked failed"],
  ["the failure flag ignored", F, "error: b.is_error === true", "error: false", "a failed edit is marked failed"],
  ["shell writes missed", F, "if (call.name !== \"Bash\") return [];", "return [];", "a shell write is a change marked shell"],
  ["a refused command counted as run", F, "if (call.error && !/^Exit code \\d+/.test(call.result ?? \"\")) return [];", "", "a failed edit is marked failed"],
  ["a call with no result counted as a change (review m4 e)", F, "if (call.error === null) return [];", "", "a call the session ended before is no change"],
  ["a turn's whole text taken for its last reply", F, "chat.slice(lastCall + 1)", "chat.slice(0)", "a turn's last reply"],
  ["notices taken for owner messages", F, "e.origin ? e.origin.kind === \"human\" :", "e.origin ? true :", "notices and the owner's own shell commands"],
  ["the owner's own shell commands taken for messages", F, "if (!owner || text.startsWith(\"<bash-input>\")) return null;", "if (!owner) return null;", "notices and the owner's own shell commands"],
  ["the host's lines taken for the owner's (review m1)", F, "host: e.turnOrigin === \"host_synthetic\" || HOST.test(text)", "host: false", "the host's lines are neither"],
  ["Claude Code's error text taken for the AI's reply (review m2)", F, "kind: host ? \"host\" : \"text\"", "kind: \"text\"", "the host's lines are neither"],
  ["an owner line from before the human mark dropped when it starts with a tag (review m3)", F, "(!text.startsWith(\"<\") || OWNER_TAG.test(text))", "!text.startsWith(\"<\")", "a line from before the human mark"],
  ["a notice led by any tag taken for the owner's in a session from before the human mark", F, "(!text.startsWith(\"<\") || OWNER_TAG.test(text))", "true", "a line from before the human mark"],
  ["an image the owner sent alone dropped", F, "const owner = e.origin ? e.origin.kind === \"human\" :", "const owner = e.origin ? e.origin.kind === \"human\" && Boolean(text) :", "notices and the owner's own shell commands"],
  ["an agent named in a command's output taken for a lost agent", F, "|| ![\"Agent\", \"Task\", \"Workflow\"].includes(started.get(b.tool_use_id))", "", "a session file copied without its folder"],
  ["a copied session's lost agents not named (review M3)", F, "missing: missingOf(main.entries, dir, agents)", "missing: []", "a session file copied without its folder"],
  ["the first code change counts the notes", F, "exclude = [\".offthemode/\", \".claude/\", \".git/\", \"node_modules/\"]", "exclude = []", "the first code change skips"],
  ["an agent's worktree taken for Claude Code's own folder", F, ".replace(/^\\.claude\\/worktrees\\/[^/]+(\\/|$)/, \"\")", "", "the first code change skips"],
  ["a place outside the project taken for its code, as /private/tmp and /var/folders (review m4 c)", F, "if (rel === \"..\" || rel.startsWith(\"../\") || isAbsolute(rel)) return false;", "", "shell: reads, temp places"],
  ["first ignores after (review m4 a)", F, "e.pos > after && ", "", "first finds a call"],
  ["turnAt misses a turn's first event (review m4 d)", F, "pos >= t.start && pos < t.end", "pos > t.start && pos <= t.end", "first finds a call"],
  ["firstChange's known ignored", F, "(!known || ch.path !== null) && ", "", "firstChange can skip"],
  ["a bad line dropped unseen", F, "try { entries.push(JSON.parse(line)); } catch { bad++; }", "try { entries.push(JSON.parse(line)); } catch { /* skip */ }", "a line that does not parse"],
  ["a checklist mark misread ([~] and [v] unseen)", F, "^[-*] \\[(.)\\]", "^[-*] \\[([ x])\\]", "a checklist's items"],
  ["a point's result taken after its last \" · \" (review M2)", F, "const at = tail.search(/ · (?=(passed|failed|open|replaced)\\b)/i);", "const at = -1;", "a checklist's items"],
  ["an ask outside the plan skipped (review M2)", F, "(asks && /^[-*] \\d{4}-\\d{2}-\\d{2} · /.test(line))", "false", "a checklist's items"],
  ["a cd ignored (review M1)", S, "if (one.name === \"cd\" || one.name === \"pushd\")", "if (false)", "a leading cd moves where"],
  ["a subshell's cd kept after it ends (review M1)", S, "for (let k = 0; k < -depth && stack.length; k++) dir = stack.pop();", "", "shell: a cd counts until its subshell ends"],
  ["mktemp not read as a temp place (review M1)", S, "t.replace(/\\$\\(\\s*mktemp\\b[^)]*\\)|`\\s*mktemp\\b[^`]*`/g, MKTEMP)", "t", "shell: reads, temp places"],
  ["variables set in the command not followed", S, "vars.get(name) ?? all", "all", "shell: reads, temp places"],
  ["a heredoc's body read as the shell's text (review M1)", S, "const lifted = lift(raw), { text, sub } = expand(lifted.shell)", "const lifted = { ...lift(raw), shell: raw }, { text, sub } = expand(lifted.shell)", "shell: a write names its files"],
  ["git stash list taken for a write (review M1)", S, "sub === \"stash\" ? !/^(list|show|drop|clear|create|store)$/.test(more[0] ?? \"\")", "sub === \"stash\" ? true", "shell: reads, temp places"],
  ["git add and git commit taken for writes again", S, ": sub === \"mv\" ||", ": /^(mv|add|commit)$/.test(sub) ||", "shell: reads, temp places"],
  ["a script's read taken for a write (review M1)", S, "\\bopen\\(\\s*(${ARG}?)\\s*,\\s*(?:mode\\s*=\\s*)?f?[\"'][rbt]*[wxa+]|(?:writeFileSync", "\\bopen\\(\\s*(${ARG}?)\\s*[,)]|(?:writeFileSync", "shell: a write names its files"],
  ["a file cat writes read as code (review M1)", S, "const bodyCode = runsCode ?", "const bodyCode = true ?", "shell: reads, temp places"],
  ["~ not the home folder (review M1)", S, "export const homeOf = (p) => p.replace(/^~(?=\\/|$)/, HOME);", "export const homeOf = (p) => p;", "shell: reads, temp places"],
  ["tee no longer read as a write", S, "/^(rm|touch|tee)$/", "/^(rm|touch)$/", "shell: every command that changes"],
  ["a loop's variable not read", S, "if (!vars.has(m[1])) vars.set(m[1], m[2]);", "if (false) vars.set(m[1], m[2]);", "shell: reads, temp places"],
  ["a stdin script's argv not read", S, "const argv = rest.includes(\"-\") ? rest.slice(rest.indexOf(\"-\")) : [];", "const argv = [];", "shell: reads, temp places"],
  ["a write built on a variable not placed in its folder", S, "return base ? { folder: base.path ?? base.folder } : null;", "return null;", "shell: reads, temp places"],
  ["a path's known folder dropped when it holds a variable", S, "return moveTo(dir, head.includes(\"/\") ? head.slice(0, head.lastIndexOf(\"/\")) || \"/\" : \".\");", "return null;", "shell: reads, temp places"],
  ["an unquoted heredoc left without the shell's variables", S, "lifted.bodies.map((b) => (b.quoted ? b.text : sub(b.text)))", "lifted.bodies.map((b) => b.text)", "shell: reads, temp places"],
  ["a temp script's unnamed writes put in the shell's folder", S, "if (one.bodyWrites) unnamed.push(to.length ? (to[0] === \"$\" ? folderOf(dir, one.to[0]) : dirname(to[0])) : dir);", "if (one.bodyWrites) unnamed.push(dir);", "shell: reads, temp places"],
  ["--rescore keeps the old truth log (review m4 f)", H, "  rmSync(opts.logFile, { force: true });\n", "", "--rescore: the truth and the scorer run again"],
  ["a copied history session accepted (review M3)", C, "if (lost.length) throw new CaseError", "if (false) throw new CaseError", "a wrong truth or history is named"],
];

const [out, ...flags] = process.argv.slice(2);
if (!out) { console.error("usage: node scripts/eval/breaks-facts.mjs <out file> [--sweep]"); process.exit(2); }
const sweep = flags.includes("--sweep");
const scratch = realpathSync(mkdtempSync("/tmp/otm-breaks-"));
for (const p of ["scripts", "lib", "content/templates", "package.json"]) cpSync(join(REPO, p), join(scratch, p), { recursive: true });

function tests() {
  const r = spawnSync(process.execPath, [join(scratch, "scripts", "test-eval-judge.mjs")], { encoding: "utf8", timeout: 300_000 });
  const lines = r.stdout.split("\n");
  return { code: r.status, ok: lines.filter((l) => l.startsWith("ok ")).length, failed: lines.filter((l) => l.startsWith("FAIL")).map((l) => l.slice(5)) };
}
function realSweep() {
  if (!sweep) return "not run";
  const r = spawnSync(process.execPath, [join(scratch, "scripts", "eval", "sweep-facts.mjs"), join(scratch, "sweep.txt")], { encoding: "utf8", timeout: 900_000 });
  const differ = r.stdout.split("\n").filter((l) => l.includes("DIFFER")).map((l) => l.trim().split(/\s+/)[0]);
  return r.status === 0 ? "no count differs" : `${differ.length ? `differs: ${differ.join(", ")}` : "fails"}`;
}

const rows = [], control = tests(), controlSweep = realSweep();
let all = control.code === 0 && !control.failed.length;
for (const [i, [what, file, find, to, meant]] of BREAKS.entries()) {
  const path = join(scratch, file), text = readFileSync(path, "utf8"), times = text.split(find).length - 1;
  if (times !== 1) { rows.push(`${i + 1}. ${what}: the break did not apply (its text is found ${times} times)`); all = false; continue; }
  writeFileSync(path, text.replace(find, to));
  const r = tests(), caught = r.failed.some((f) => f.startsWith(meant)), others = r.failed.filter((f) => !f.startsWith(meant)).length;
  const real = realSweep();
  writeFileSync(path, text);
  if (!caught) all = false;
  rows.push(`${i + 1}. ${what}\n   meant for: "${meant}" · ${caught ? "FAILED it, as it should" : "PASSED it: not caught"} · other tests failed: ${others} · real-file sweep: ${real}`);
}
const again = tests();
all &&= again.code === 0 && !again.failed.length;
const report = [
  `breaks of the transcript reader · ${new Date().toISOString().slice(0, 16)} · one scratch copy of the scripts, the same path for the control and every break`,
  `control, unbroken: ${control.ok} tests passed, ${control.failed.length} failed${control.failed.length ? ` (${control.failed.join("; ")})` : ""} · real-file sweep: ${controlSweep}`,
  ...rows,
  `control again, after the breaks were taken out: ${again.ok} passed, ${again.failed.length} failed`,
  `every break failed the test meant for it and the unbroken copy passed: ${all ? "yes" : "NO"}`,
].join("\n") + "\n";
writeFileSync(out, report);
console.log(report);
rmSync(scratch, { recursive: true, force: true });
process.exit(all ? 0 : 1);
