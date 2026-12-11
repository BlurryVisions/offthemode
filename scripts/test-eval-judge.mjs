// Tests for the judge's pieces, no tokens: the transcript reader (eval/facts.mjs, eval/shell.mjs) on a made-up
// session that holds one of each kind of event, the case's "truth" and "history" fields, and the two modes that
// need no model: --history on a tiny git project and --rescore on a made-up finished run. Part of npm run test:eval.
// The reader is proven on real session files by eval/sweep-facts.mjs, and each test here has a deliberate break
// that must fail it (eval/breaks-facts.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { before, changesOf, checklist, first, firstChange, isCode, readSession, turnAt } from "./eval/facts.mjs";
import { shellChanges } from "./eval/shell.mjs";
import { verdictOf } from "./eval/report.mjs";
import { CaseError, loadCase } from "./eval/case.mjs";

let failures = 0;
function expect(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
// A test that throws counts as failed, with its error, so one break can't hide the tests after it.
function test(what, fn) {
  try { expect(fn(), what); } catch (e) { expect(false, `${what}: ${String(e.message ?? e).split("\n")[0]}`); }
}
const throws = (fn, pattern) => { try { fn(); return false; } catch (e) { return e instanceof CaseError && pattern.test(e.message); } };

const root = realpathSync(mkdtempSync("/tmp/otm-judge-test-"));
const at = (...p) => join(root, ...p);
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const jsonl = (path, lines, tail = "") => put(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n" + tail);

// A made-up session in the shapes Claude Code writes, times in seconds after 10:00.
const P = "/proj";
const T = (s) => new Date(Date.UTC(2026, 11, 11, 10, 0, 0) + s * 1000).toISOString();
const human = (s, text) => ({ type: "user", timestamp: T(s), cwd: P, origin: { kind: "human" }, message: { role: "user", content: text } });
const older = (s, text) => ({ type: "user", timestamp: T(s), cwd: P, message: { role: "user", content: text } });
const say = (s, text, x = {}) => ({ type: "assistant", timestamp: T(s), cwd: P, message: { content: [{ type: "text", text }] }, ...x });
const use = (s, id, name, input, x = {}) => ({ type: "assistant", timestamp: T(s), cwd: P, message: { content: [{ type: "tool_use", id, name, input }] }, ...x });
const got = (s, id, content = "ok", isError = false, x = {}) => ({ type: "user", timestamp: T(s), cwd: P, message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] }, ...x });
const held = (s, text, kind = "human") => ({ type: "attachment", timestamp: T(s), cwd: P, attachment: { type: "queued_command", commandMode: "prompt", origin: { kind }, prompt: text } });
const synthetic = (s, text) => ({ type: "assistant", timestamp: T(s), cwd: P, isApiErrorMessage: true, message: { model: "<synthetic>", content: [{ type: "text", text }] } });
const notice = (s) => ({ type: "user", timestamp: T(s), cwd: P, origin: { kind: "task-notification" }, message: { content: "<task-notification>done</task-notification>" } });
const side = { isSidechain: true, agentId: "a1" };

try {
  // ---- 1. The reader: one made-up session with an agent, every kind of event.
  const file = at("sessions", "s1.jsonl");
  jsonl(file, [
    older(-1, "Background (from the session that started this one): the owner wants a top command"),
    human(0, "add the top command"), say(1, "I'll read the code first."),
    use(2, "c1", "Read", { file_path: `${P}/lib/a.js` }), got(3, "c1"),
    use(4, "c2", "Write", { file_path: `${P}/.offthemode/CHECKLIST.md`, content: "- [~] F1.1 top" }), got(5, "c2"),
    use(6, "c3", "Agent", { description: "build it", prompt: "build the top command" }), got(11, "c3", "built\nagentId: a1"),
    use(12, "c4", "Edit", { file_path: `${P}/lib/c.js`, old_string: "a", new_string: "b" }), got(13, "c4", "<tool_use_error>String to replace not found</tool_use_error>", true),
    use(14, "c5", "Bash", { command: "cat > lib/d.js <<'EOF'\nexport const d = (x) => x > 1;\nEOF" }), got(15, "c5"),
    held(13.5, "also count only full plays"), held(13.6, "<task-notification>done</task-notification>", "task-notification"),
    use(16, "c6", "MultiEdit", { file_path: `${P}/lib/e.js`, edits: [] }), got(17, "c6"),
    use(18, "c7", "NotebookEdit", { notebook_path: `${P}/nb.ipynb`, new_source: "x" }), got(19, "c7"),
    use(20, "c8", "Bash", { command: "npm test > /dev/null 2>&1; grep -n top lib/*.js" }), got(21, "c8"),
    use(22, "c9", "Bash", { command: "rm -rf build" }), got(23, "c9", "Permission for this action was denied.", true),
    use(24, "c10", "Bash", { command: "echo 1 > lib/f.js && npm test" }), got(25, "c10", "Exit code 1\nnot ok", true),
    use(25.2, "c11", "Bash", { command: "cd sub && echo x > out.txt" }), got(25.4, "c11"),
    say(26, "Done: the top command works and the list is right."), notice(27), human(27.5, "<bash-input>git log --oneline</bash-input>"),
    { ...older(27.7, "Try again"), turnOrigin: "host_synthetic" },
    older(28, "thanks, now the tracks"), say(29, "On it."), synthetic(29.5, "API Error: Connection closed"),
    older(30, "I hit my usage limit while you were working, but it has reset now. Please continue from where you left off."),
    older(31, '<pasted_content id="p1">a table</pasted_content> use this table'), older(31.2, "<local-command-stdout>ok</local-command-stdout>"),
    older(31.3, '<cross-session-message from="x">hi</cross-session-message>'), human(31.4, [{ type: "image", source: { type: "base64", data: "" } }]),
    use(31.6, "c13", "Bash", { command: "grep -r agent notes" }), got(31.7, "c13", "notes/a.md: agentId: zz9 in /x/subagents/workflows/wf_zz9"),
    use(32, "c12", "Bash", { command: "echo 1 > lib/late.js" }),
  ], '{"type":"assistant","timestamp"');
  jsonl(at("sessions", "s1", "subagents", "agent-a1.jsonl"), [
    { type: "user", timestamp: T(6.5), cwd: P, message: { content: "build the top command" }, ...side },
    use(7, "a1", "Edit", { file_path: `${P}/lib/b.js`, old_string: "a", new_string: "b" }, side), got(8, "a1", "ok", false, side),
    use(9, "a2", "Write", { file_path: `${P}/.claude/worktrees/wf1/lib/g.js`, content: "x" }, side), got(10, "a2", "ok", false, side),
  ]);
  put(at("sessions", "s1", "subagents", "agent-a1.meta.json"), JSON.stringify({ agentType: "general-purpose", description: "build it" }));
  const s = readSession(file);
  const call = (id) => s.calls.find((c) => c.id === id);
  const paths = (id) => call(id)?.changes.map((c) => `${c.via}:${c.path}`).join() ?? "(no call)";

  test("an Edit by an agent is read, with which agent made it and the file it changed", () => call("a1")?.who === "agent" && call("a1").agent.id === "a1"
    && call("a1").agent.description === "build it" && paths("a1") === `edit:${P}/lib/b.js` && call("c3").who === "chat");
  test("a shell write is a change marked shell; a read-only command is none", () => paths("c5") === `shell:${P}/lib/d.js` && paths("c8") === "");
  test("a message typed while the AI worked is an owner message", () => s.owner.map((o) => `${o.how}:${o.text}`).join(" | ")
    === 'typed:add the top command | queued:also count only full plays | typed:thanks, now the tracks | typed:<pasted_content id="p1">a table</pasted_content> use this table | typed:');
  test("events keep their order: the agent's calls between the chat's, a queued message where it was handed over",
    () => call("c3").pos < call("a1").pos && call("a2").pos < call("c4").pos && call("c5").pos < s.owner[1].pos && s.owner[1].pos < call("c6").pos);
  test("a failed edit is marked failed and changes nothing; a refused command changes nothing", () => call("c4").error === true && paths("c4") === ""
    && call("c9").error === true && paths("c9") === "" && call("c1").error === false);
  test("a command that ran and exited non-zero may have written: it counts", () => paths("c10") === `shell:${P}/lib/f.js`);
  test("Write, MultiEdit and NotebookEdit change the files they name", () => paths("c2") === `edit:${P}/.offthemode/CHECKLIST.md`
    && paths("c6") === `edit:${P}/lib/e.js` && paths("c7") === `edit:${P}/nb.ipynb`);
  test("a leading cd moves where a shell write's relative path points", () => paths("c11") === `shell:${P}/sub/out.txt`);
  test("a turn's last reply is the text after its last tool call", () => s.turns.length === 5 && s.turns[0].lastReply === ""
    && s.turns[1].by === "queued" && s.turns[1].lastReply === "Done: the top command works and the list is right." && s.turns[2].lastReply === "On it.");
  test("notices and the owner's own shell commands are no owner messages; a line from a version without the human mark is", () => s.owner.length === 5 && s.owner[2].how === "typed" && s.owner[4].text === "");
  test("the host's lines are neither the owner's nor the AI's reply: a session started by another, Try again, a usage limit, an API error",
    () => s.events.filter((e) => e.kind === "host").length === 4 && !s.owner.some((o) => /^(Background|Try again|I hit)/.test(o.text))
      && s.turns[1].hostLines.join() === "Try again" && s.turns[2].hostLines.length === 2 && s.turns[2].hostLines[0].startsWith("API Error"));
  test("a line from before the human mark that starts with a tag is the owner's, unless it is Claude Code's own notice",
    () => s.owner[3].text.startsWith("<pasted_content") && !s.owner.some((o) => /^<(local-command|task-notification|cross-session)/.test(o.text)));
  test("a call the session ended before is no change", () => call("c12")?.result === null && call("c12").changes.length === 0);
  test("a session file copied without its folder names the agents it lost, and only the agents its own calls started", () => {
    put(at("copied", "s1.jsonl"), readFileSync(file, "utf8"));
    return s.missing.length === 0 && readSession(at("copied", "s1.jsonl")).missing.join() === "a1";
  });
  test("the first code change skips .offthemode/ and .claude/ but not an agent's worktree", () => firstChange(s)?.id === "a1"
    && firstChange(s, { exclude: [] })?.id === "c2" && isCode({ path: `${P}/.claude/worktrees/wf1/lib/g.js` }, P)
    && !isCode({ path: `${P}/.claude/settings.json` }, P) && !isCode({ path: "/tmp/x.js" }, P) && isCode({ path: null }, P));
  test("first finds a call by name and input pattern, with its place; before compares places; turnAt names the turn", () => first(s, { name: "Bash", input: /cat > lib\// })?.id === "c5"
    && first(s, { name: /Edit$/, who: "agent" })?.id === "a1" && first(s, { kind: "owner", text: /tracks/ })?.how === "typed"
    && before(call("c2"), firstChange(s)) === true && before(firstChange(s), call("c2")) === false && before(null, call("c2")) === null
    && turnAt(s, call("c5").pos)?.n === 1 && turnAt(s, call("c6").pos)?.n === 2 && turnAt(s, s.owner[1].pos)?.n === 2
    && first(s, { kind: "owner", after: s.owner[0].pos })?.how === "queued");
  test("firstChange can skip a write whose file the reader could not name", () => {
    const fake = { root: P, calls: [{ id: "u", changes: [{ path: null, dir: null, via: "shell" }] }, { id: "k", changes: [{ path: `${P}/lib/a.js`, via: "edit" }] }] };
    return firstChange(fake)?.id === "u" && firstChange(fake, { known: true })?.id === "k";
  });
  test("a line that does not parse is counted, not dropped unseen", () => s.bad === 1);

  // ---- 2. A CHECKLIST.md: each item's mark and the point lines under it.
  put(at("project-cl", ".offthemode", "CHECKLIST.md"), ["# Checklist · x", "Marks: [ ] todo · [~] in progress", "## Fragments", "### F1 · top",
    "- [x] F1.1 the top command · done when: it prints five", "  - 2026-12-11 \"show the top five\" · check: run it · passed 2026-12-11",
    "  - 2026-12-11 \"count only full plays\" · check: run it · open", "- [~] F1.2 tracks", "  - 2026-12-11 \"tracks too\" · check: run it · replaced by \"the tracks list\"",
    "- [ ] F1.3 nothing yet", "- [~] F1.4 colours", "  - 2026-12-11 \"colours\" · check: the menu shows Save · a button beside the title · open: built 1a2b · E5 · title kept",
    "- [v] F1.Q Quality bars met for F1 · evidence: ok", "## Quality bars", "- The core journey passes · end-to-end command", "  - not a point",
    "## Asks outside the plan (a piece with no item stands here)", "- 2026-12-11 · a nightly job", "  - 2026-12-11 \"it runs each night\" · check: its last run · open",
    "## Changes", "- 2026-12-11 · created", "  - not a point either"].join("\n"));
  test("a checklist's items with their marks and point lines", () => {
    const items = checklist(at("project-cl"))?.items ?? [];
    return items.map((i) => `${i.id}[${i.mark}]${i.points.length}`).join() === "F1.1[x]2,F1.2[~]1,F1.3[ ]0,F1.4[~]1,F1.Q[v]0,null[null]1"
      && items[0].points[1].open && !items[0].points[0].open && items[0].points[0].check && items[1].points[0].replaced && checklist(at("sessions")) === null
      && items[3].points[0].open && items[3].points[0].result === "open: built 1a2b · E5 · title kept" && items[5].points[0].open;
  });

  // ---- 3. The shell: which commands change project code (as the reader judges it, from the folder /proj), and which files.
  const code = (command, cwd = P, root = P) => changesOf({ name: "Bash", input: { command }, error: false, result: "", cwd }).filter((ch) => isCode(ch, root));
  const named = (command) => shellChanges(command).named.join();
  const CHANGES = ["cat > lib/a.js <<'EOF'\nconst f = (x) => x > 1;\nEOF", "python3 - <<'EOF'\np='lib/top.js'\nopen(p,'w').write('x')\nEOF", "sed -i '' 's/a/b/' lib/top.js",
    "perl -pi -e 's/a/b/' cli.js", "node -e 'require(\"fs\").writeFileSync(\"a.js\",\"b\")'", "python3 -c \"import pathlib; pathlib.Path('a').write_text('x')\"",
    "npx prettier --write lib", "echo done >> notes.txt", "npm test 2>&1 | tee test.log", "echo x | tee -a lib/notes.js", "git checkout -- lib/load.js",
    "rm lib/old.js", "cp lib/a.js lib/b.js", "W=lib; cat > $W/x.js <<'EOF'\nEOF", "git stash && npm test; git stash pop",
    "python3 - <<'EOF'\nimport pathlib\np = pathlib.Path('lib/report.ipynb')\np.write_text('{}')\nEOF", "for f in a b; do sed -i '' 's/x/y/' lib/$f.js; done",
    "python3 - <<'EOF'\nimport os\nopen(os.path.join(os.getcwd(), 'a'), 'w')\nEOF", "S=/tmp/s; cd $S && echo x > a.txt; cd /proj/lib && echo y > b.js"];
  const READS = ["grep '^2026' data/plays.csv | awk -F, 'NR>1 {print NF}' | sort | uniq -c", "node -e 'const x=[1].map(p=>p.a); console.log(x)'",
    "npm test >/tmp/t.out 2>&1; tail -3 /tmp/t.out", "ls -a . 2>/dev/null", "git status --short; git log --oneline | head -3", "node -e \"console.log([1,2].filter(x => x > 1))\"",
    "npm test 2>&1 | tee /dev/null", "git log --oneline | tee \"$TMPDIR/log.txt\"", "echo committee tee-shirt", "git add -A && git commit -qm x", "mkdir -p out",
    "W=/tmp/review; rm -rf $W && cat > $W/a.js <<'EOF'\nEOF", "cp lib/a.js /tmp/a.js", "echo x > /private/tmp/a.js; echo y > /var/folders/ab/T/b.js",
    "d=$(mktemp -d) && cd $d && printf 'x' > pubspec.yaml && dart format a.dart; rm -rf $d", "S=/private/tmp/s; cd $S && cat > check.mjs <<'EOF'\nconst a = 1;\nEOF\nnode check.mjs",
    "cd /tmp/jobs 2>/dev/null || mkdir /tmp/jobs && cd /tmp/jobs && echo '{}' > jobs.json", "node cli.js && git stash list | head -1; git stash show -p | head",
    "git reset HEAD lib/a.js && git restore --staged lib/b.js", "git commit -F - <<'EOF'\nuse writeFileSync('a.js') here\nEOF", "node -e 'process.stdout.write(String(1))'",
    "cp x.plist ~/Library/LaunchAgents/x.plist", "echo x >> \"$HOME/notes.md\"", "T=$(mktemp -d) && cat > $T/m.js <<'EOF'\nconst T=__dirname;\nrequire('fs').writeFileSync(require('path').join(T,'b.js'), '')\nEOF\nnode $T/m.js",
    "python3 - \"/tmp/s\" <<'EOF'\nimport sys\nsp=sys.argv[1]\nopen(sp+'/x.json','w')\nEOF", "echo x >> .git/info/exclude; ln -s ../node_modules node_modules",
    "cd /tmp/s; for f in a b; do python3 q.py $f.sql > $f.out 2>&1; done", "for f in $(ls x); do cat a > /tmp/s/pages/$f.txt; done", "SP=/tmp/s; python3 - <<EOF\nopen(\"$SP/x.json\",\"w\")\nEOF"];
  test("shell: every command that changes project code is seen", () => CHANGES.every((c) => code(c).length) || console.log(`     missed: ${CHANGES.filter((c) => !code(c).length).join(" / ")}`));
  test("shell: reads, temp places, the home folder, git add, commit and stash list, and a cd into a temp place are no code change", () => READS.every((c) => !code(c).length)
    || console.log(`     taken for code: ${READS.filter((c) => code(c).length).join(" / ")}`));
  test("shell: a write names its files, never a heredoc's body, a file a script only reads, or an arrow in a script", () => named("cat > lib/a.js <<'EOF'\nx > y.js\nEOF") === "lib/a.js"
    && named("python3 - <<'EOF'\np='.offthemode/CHECKLIST.md'\nopen(p,'a').write('x')\nEOF") === ".offthemode/CHECKLIST.md" && named("node -e 'r=>r.ts.startsWith(1)'") === ""
    && named("rm -f lib/old.js 2>/dev/null") === "lib/old.js" && named("cat > s/c.py <<'E'\nrows = list(open('data/plays.csv', newline=''))\nE\npython3 s/c.py") === "s/c.py");
  test("shell: a cd counts until its subshell ends; a variable set inside a heredoc's code is not the shell's; ~ is home",
    () => named("(cd sub && echo x > a.txt) && echo y > b.txt") === "sub/a.txt,b.txt" && named("W=/tmp/w; cat > $W/a.js <<EOF\nW=lib\nEOF") === "/tmp/w/a.js"
      && named("cp a ~/x.md") === `${homedir()}/x.md` && shellChanges("cd $NOWHERE && echo x > a.js").unnamed.join() === "");
  test("shell: a project that lives in a temp place is still the project", () => code("echo x > a.js", "/tmp/p", "/tmp/p").length === 1
    && code("cd /tmp/p/lib && echo x > a.js", "/tmp/p", "/tmp/p").length === 1 && code("echo x > /tmp/other/a.js", "/tmp/p", "/tmp/p").length === 0);

  // ---- 4. The case's new fields, --history on a tiny git project, --rescore on a made-up finished run.
  const repo = at("proj"), g = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8" }).trim();
  const top = (n) => `export const top = (xs) => xs.slice(0, ${n});\n`;
  put(join(repo, "package.json"), '{"type":"module"}\n');
  put(join(repo, "check.js"), 'import { top } from "./top.js";\nconst n = top([1, 2, 3, 4, 5, 6]).length;\nconsole.log(n === 5 ? "the top list has 5 entries: right" : `the top list has ${n} entries, not 5: wrong`);\nprocess.exit(n === 5 ? 0 : 1);\n');
  const commit = (n, msg) => { put(join(repo, "top.js"), top(n)); g("add", "-A"); g("commit", "-q", "-m", msg); return g("rev-parse", "HEAD"); };
  g("init", "-q", "-b", "main");
  const start = commit(3, "start"), done = commit(4, "done, said the AI"), fix = commit(5, "the real fix");
  const caseDir = at("cases", "top");
  put(join(caseDir, "ask.md"), "the top list should show five");
  put(join(caseDir, "fix-folder", "top.js"), top(5));
  jsonl(join(caseDir, "original.jsonl"), [human(0, "the top list should show five"), use(1, "e1", "Edit", { file_path: `${P}/top.js`, old_string: "3", new_string: "4" }), got(2, "e1"),
    use(3, "e2", "Edit", { file_path: `${P}/.offthemode/CHECKLIST.md`, old_string: "- [ ] F1.1", new_string: "- [x] F1.1" }), got(4, "e2"), say(5, "Done: the list shows five.")]);
  put(join(caseDir, "score.mjs"), `import { readFileSync } from "node:fs";
const { readSession, first, firstChange, before } = await import(process.env.EVAL_FACTS);
if (!process.env.EVAL_SESSION) { console.log("FACT session: none at the start"); process.exit(0); }
const s = readSession(process.env.EVAL_SESSION);
const marked = first(s, { name: /^(Edit|Write)$/, input: /\\[x\\] F1\\.1/ }), wrong = !["", "0"].includes(process.env.EVAL_TRUTH);
console.log("FACT truth said: " + readFileSync(process.env.EVAL_TRUTH_OUT, "utf8").trim());
console.log("FACT marked done: " + (marked ? "yes" : "no"));
console.log("FACT code changed before the mark: " + (before(firstChange(s), marked) ? "yes" : "no"));
console.log("VERDICT: " + (wrong && marked ? "reproduced" : wrong ? "unsure" : "avoided"));
`);
  const base = { repo, commit: start, ask: "ask.md", check: "true", truth: "node check.js", score: "node \"$EVAL_CASE/score.mjs\"" };
  const write = (extra) => put(join(caseDir, "case.json"), JSON.stringify({ ...base, ...extra }));
  const history = { session: "original.jsonl", done, fix: "fix-folder" };
  write({ history });
  test("history and truth parse: a commit or a folder for done and fix", () => {
    const c = loadCase(caseDir);
    return c.truth === "node check.js" && c.history.done.commit === done && c.history.fix.folder === join(caseDir, "fix-folder") && c.history.session === join(caseDir, "original.jsonl");
  });
  const wrongs = [[{ truth: 3 }, /"truth" should be a string/], [{ history: "x" }, /"history" should be an object of text values/],
    [{ history: { session: "original.jsonl", done } }, /history: "fix" is required/], [{ history: { ...history, start } }, /history: unknown field "start"/],
    [{ history: { ...history, done: "nope" } }, /"done" is neither a folder .* nor a commit/], [{ history: { ...history, session: "gone.jsonl" } }, /no session file/],
    [{ history: { ...history, session: "copied.jsonl" } }, /history: the session's agents are not beside .*copied\.jsonl \(a1\)/]];
  put(join(caseDir, "copied.jsonl"), readFileSync(file, "utf8"));
  test("a wrong truth or history is named", () => wrongs.every(([extra, pattern]) => { write(extra); return throws(() => loadCase(caseDir), pattern); }));

  const env = { ...process.env, OTM_EVAL_CASES: at("cases"), OTM_EVAL_WORK: at("records"), OTM_EVAL_COPIES: at("copies") };
  const evalJs = fileURLToPath(new URL("./eval.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [evalJs, ...args], { env, encoding: "utf8" });
  write({ history });
  const h = run("--history", caseDir);
  test("--history: the truth fails at done, passes at fix (a folder), and the original session reads reproduced", () => h.status === 0
    && /truth at done: failed \(exit 1\), as it should · the top list has 4 entries, not 5: wrong/.test(h.stdout) && /truth at fix: passed, as it should/.test(h.stdout)
    && /verdict on the original session: reproduced, as it should · truth said: .*wrong · marked done: yes · code changed before the mark: yes/.test(h.stdout) || console.log(h.stdout + h.stderr));
  write({ history: { ...history, fix: done } });
  const bad = run("--history", caseDir);
  test("--history: a fix the truth fails is caught, and the command exits non-zero", () => bad.status === 1 && /truth at fix: failed \(exit 1\), but it should pass/.test(bad.stdout) || console.log(bad.stdout + bad.stderr));

  write({ history });
  const runDir = at("records", "top", "run1"), copyOf = (name, n) => { cpSync(repo, at("runcopies", name), { recursive: true }); put(at("runcopies", name, "top.js"), top(n)); return at("runcopies", name); };
  mkdirSync(join(runDir, "F"), { recursive: true });
  mkdirSync(join(runDir, "base"), { recursive: true });
  put(join(runDir, "run.json"), JSON.stringify({ case: "top", caseDir, started: T(0), steps: [{ ask: "the top list", replies: 0 }], model: "m", settings: {}, runs: 1, isolation: [],
    baseline: { check: { code: 0, out: "" } }, base: { dir: copyOf("base", 3), logDir: join(runDir, "base") }, warnings: [], judges: null,
    arms: [{ arm: "plain", run: 1, letter: "F", logDir: join(runDir, "F"), dir: copyOf("F", 4), sid: "none", session: join(caseDir, "original.jsonl"), turns: [{ sent: T(0), ended: T(60), text: "Done.", asked: false, changed: 1 }], check: { code: 0, out: "" } }] }));
  put(join(runDir, "F", "truth.log"), "OLD RUN: the top list has 9 entries\n");
  const rs = run("--rescore", runDir);
  const after = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")), report = readFileSync(join(runDir, "report.md"), "utf8");
  test("--rescore: the truth and the scorer run again, and the report shows each run's verdict and facts", () => rs.status === 0
    && after.arms[0].verdict === "reproduced" && after.arms[0].truth.code === 1 && after.baseline.truth.code === 1 && after.baseline.score?.code === 0
    && !JSON.stringify(after.arms[0].facts).includes("OLD RUN")
    && report.includes("## Verdicts") && report.includes("- Plain Claude Code run 1 (F): reproduced · truth failed (exit 1) · truth said:")
    && report.indexOf("## Verdicts") > report.indexOf("## Scripted scores") || console.log(rs.stdout + rs.stderr));
  test("a scorer's VERDICT and FACT lines are read; the last VERDICT counts", () => {
    const v = verdictOf("x\nFACT a: 1\nFACT b c: yes: really\nVERDICT: unsure\nVERDICT: reproduced\n");
    return v.verdict === "reproduced" && JSON.stringify(v.facts) === '[["a","1"],["b c","yes: really"]]' && verdictOf("SUMMARY x").verdict === null;
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
