// Deliberate breaks of the transcript reader (facts.mjs, shell.mjs), with a control: in a scratch copy of the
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
const F = "scripts/eval/facts.mjs", S = "scripts/eval/shell.mjs";
// [what breaks, file, the text, what it becomes, the test meant to catch it]
const BREAKS = [
  ["MultiEdit dropped from the edit tools", F, 'MultiEdit: "file_path", ', "", "Write, MultiEdit and NotebookEdit change the files they name"],
  ["agents' files skipped", F, 'agentFiles(join(dir, "subagents")).sort()', "[]", "an Edit by an agent is read"],
  ["messages typed while the AI worked missed", F, 'a?.type !== "queued_command"', 'a?.type !== "queued_command" || true', "a message typed while the AI worked is an owner message"],
  ["two events misordered: a line's own time instead of the latest so far", F, "if (t > key) key = t;", "if (t) key = t;", "events keep their order"],
  ["a failed tool call counted as a change", F, 'return !call.error && typeof p === "string"', 'return typeof p === "string"', "a failed edit is marked failed and changes nothing"],
  ["the failure flag ignored", F, "error: b.is_error === true", "error: false", "a failed edit is marked failed and changes nothing"],
  ["shell writes missed", F, 'if (call.name !== "Bash") return [];', "return [];", "a shell write is a change marked shell"],
  ["a refused command counted as run", F, '(call.error && !/^Exit code \\d+/.test(call.result ?? ""))', "false", "a failed edit is marked failed and changes nothing"],
  ["a turn's whole text taken for its last reply", F, "chat.slice(lastCall + 1)", "chat.slice(0)", "a turn's last reply is the text after its last tool call"],
  ["notices taken for owner messages", F, 'e.origin.kind === "human" ? clean', "true ? clean", "notices and the owner's own shell commands are no owner messages"],
  ["the owner's own shell commands taken for messages", F, 'said?.startsWith("<bash-input>") ? null : said', "said", "notices and the owner's own shell commands are no owner messages"],
  ["the first code change counts the notes", F, 'exclude = [".offthemode/", ".claude/"]', "exclude = []", "the first code change skips .offthemode/ and .claude/"],
  ["an agent's worktree taken for Claude Code's own folder", F, '.replace(/^\\.claude\\/worktrees\\/[^/]+\\//, "")', "", "the first code change skips .offthemode/ and .claude/"],
  ["a checklist mark misread ([~] and [v] unseen)", F, "^[-*] \\[(.)\\]", "^[-*] \\[([ x])\\]", "a checklist's items with their marks and point lines"],
  ["a leading cd ignored", F, 'at(join(from ?? ".", p))', "at(p)", "a leading cd moves where"],
  ["a bad line dropped unseen", F, "try { entries.push(JSON.parse(line)); } catch { bad++; }", "try { entries.push(JSON.parse(line)); } catch { /* skip */ }", "a line that does not parse is counted"],
  ["tee no longer read as a write", S, "for (const m of bare.matchAll(/(^|[\\s;&|(])tee\\s+", "for (const m of [] ?? bare.matchAll(/(^|[\\s;&|(])tee\\s+", "shell: every command that changes a file is seen"],
  ["variables set in the command not followed", S, "return vars.size ?", "return false ?", "shell: read-only commands, temp places, git add and commit are left alone"],
  ["git add and git commit taken for writes again", S, "\\bgit\\s+(apply|mv|rm|stash|restore|reset)\\b", "\\bgit\\s+(apply|commit|add|mv|rm|stash|restore|reset)\\b", "shell: read-only commands, temp places, git add and commit are left alone"],
  ["a heredoc's body read for targets", S, "const cmd = expand(raw), shell = heredocsOut(cmd);", "const cmd = expand(raw), shell = cmd;", "shell: a write names its files"],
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
