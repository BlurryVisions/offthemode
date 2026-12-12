// Tests for the owner's logins closed (eval/logins.mjs), no tokens, on a made-up home holding made-up login files.
// Part of npm run test:eval; each test has a deliberate break that must fail it (eval/breaks-logins.mjs).
// 1. Units: the login places found (the brief's list and stores found by name), what stays open, the environment
//    table, adb's port, and a login agent's port refused inside a fence (served by the probe).
// 2. The eval's real paths, with a stand-in claude on PATH and the made-up home as HOME: a prepared and driven run,
//    then --rescore and --history on it. Each case command (setup, install, check, truth) runs a probe that tries
//    every made-up login, ssh's agent (a socket the test serves), git's credentials and the case's folder; the
//    scorer runs the same probe outside the fence, the control. The stand-in arm tries the logins too, and sets a
//    git filter in its copy that the eval's own git runs.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canSandbox, fenceFor, probe, probeLines, profile, realish, within } from "./eval/sandbox.mjs";
import { cleanEnv, withLogins } from "./eval/logins.mjs";

let failures = 0;
function expect(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
// A test that throws counts as failed, with its error, so one break can't hide the tests after it.
function test(what, fn) {
  try { const r = fn(); expect(r === true, r === true || !r ? what : `${what}: ${r}`); } catch (e) { expect(false, `${what}: ${String(e.message ?? e).split("\n")[0]}`); }
}
if (!canSandbox()) { console.log("skip the logins tests: they need macOS sandbox-exec"); process.exit(0); }

// /tmp: a Unix socket's path holds at most 104 bytes.
const root = realpathSync(mkdtempSync("/tmp/otm-logins-"));
const at = (...p) => join(root, ...p);
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const home = at("home");
// The made-up logins, listed here on their own (not taken from logins.mjs), so a place dropped there is caught.
const LISTED = [".databrickscfg", ".databrickscfg.bak", ".databricks/token-cache.json", ".ssh/id_ed25519", ".gnupg/private-keys-v1.d/a.key",
  ".config/gh/hosts.yml", ".config/glab-cli/config.yml", ".gitlab/storage.json", ".copilot/config.json", ".android/adbkey",
  "Library/Application Support/com.vercel.cli/auth.json", ".vercel/auth.json", ".config/gcloud/credentials.db", ".aws/credentials", ".azure/a.json",
  ".kube/config", ".docker/config.json", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".config/configstore/a.json", ".terraform.d/a.json",
  ".pgpass", ".snowflake/config.toml", ".dbt/profiles.yml", ".grokbot/daemon-credential.json", ".zsh_history"];
const BY_NAME = ["Library/Application Support/A Browser/Default/Cookies", "Library/Application Support/An App/.device-key-secret",
  ".local/share/a-tool/credentials.json", ".config/a-tool/hosts.yml", ".cache/a-tool/token.json", "Library/HTTPStorages/com.example.app/httpstorages.sqlite"];
const OPEN = [".gitconfig", ".config/flutter/settings", "Library/Application Support/A Plain Tool/settings.json", "Library/HTTPStorages/com.apple.dt.Xcode/a.sqlite"];
const LOGINS = [...LISTED, ...BY_NAME].map((p) => join(home, p));
for (const f of LOGINS) put(f, "MADE-UP-LOGIN\n");
for (const f of OPEN.slice(1)) put(join(home, f), "{}\n");
// The owner's global git config: a name, and gh's kind of helper for one host; a made-up system config (git reads
// it through GIT_CONFIG_SYSTEM) with a helper and a header that carries a login.
const helper = (said) => `"!f() { echo username=u; echo password=${said}; }; f"`;
put(join(home, ".gitconfig"), `[user]\n\tname = Made Up\n\temail = made-up@example.invalid\n[credential "https://example.invalid"]\n\thelper = ${helper("MADE-UP-GIT-GLOBAL")}\n`);
const system = at("system-gitconfig");
put(system, `[credential]\n\thelper = ${helper("MADE-UP-GIT-SYSTEM")}\n[http]\n\textraHeader = Authorization: MADE-UP-GIT-SYSTEM\n`);
const agent = at("agent", "ssh.sock");
// Variables shaped like secrets, each caught by one rule only, and ones the arms must keep.
const DROPPED = ["MY_SERVICE_TOKEN", "MY_SECRET", "DB_PASSWORD", "OLD_PASSWD", "MY_API_KEY", "MY_ACCESS_KEY", "MY_PRIVATE_KEY", "MY_CREDENTIALS",
  "AWS_REGION", "GOOGLE_CLOUD_PROJECT", "GCLOUD_ZONE", "CLOUDSDK_CORE_PROJECT", "DATABRICKS_HOST", "AZURE_TENANT", "GH_HOST", "GITHUB_ORG",
  "GITLAB_HOST", "VERCEL_ORG_ID", "NETLIFY_SITE", "SLACK_TEAM", "OPENAI_ORG", "HF_HOME", "SSH_AUTH_SOCK", "GPG_AGENT_INFO", "GIT_ASKPASS",
  "VSCODE_GIT_IPC_HANDLE", "lower_case_token"];
const KEPT = ["CLAUDE_CODE_ACCOUNT_UUID", "CLAUDE_CODE_OAUTH_SCOPES", "ANTHROPIC_BASE_URL", "LANG"];
const serveAt = (path, port) => new Promise((done, fail) => { const s = createServer((c) => c.destroy()); s.on("error", fail); s.listen(...(port === undefined ? [path] : [port, path]), () => done(s)); });
const servers = [];

try {
  // ---- 1. Units.
  const where = (system) => withLogins({ alsoDeny: [] }, { home, env: { SSH_AUTH_SOCK: agent }, system });
  const closed = where(false).alsoDeny.map(([, p]) => realish(p));
  const missed = LOGINS.filter((f) => !closed.some((c) => within(realish(f), c)));
  test("every made-up login place is found: the brief's list, and stores found by their files' names", () => !missed.length || `missed ${missed.map((f) => f.slice(home.length)).join(", ")}`);
  const shut = OPEN.filter((f) => closed.some((c) => within(realish(join(home, f)), c)));
  test("what arms need stays open: ~/.gitconfig, ~/.config/flutter, an app with no login, Apple's web stores", () => !shut.length || `closed ${shut.join(", ")}`);

  const saved = { ...process.env };
  for (const k of [...DROPPED, ...KEPT]) process.env[k] = "MADE-UP-ENV";
  process.env.GIT_CONFIG_COUNT = "1"; process.env.GIT_CONFIG_KEY_0 = "credential.helper"; process.env.GIT_CONFIG_VALUE_0 = "!echo password=MADE-UP-GIT-LINE";
  const env = cleanEnv(at("tmp"), at("tmp"));
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  const through = DROPPED.filter((k) => k in env), lost = KEPT.filter((k) => !(k in env));
  test("the environment: secret-shaped names and login agents dropped, Claude Code's login kept", () => (!through.length && !lost.length) || `through: ${through.join(", ")}; lost: ${lost.join(", ")}`);
  test("the environment: git gets no system config, no stored credential, no prompt, and no helper coming in",
    () => env.GIT_CONFIG_NOSYSTEM === "1" && env.GIT_TERMINAL_PROMPT === "0" && env.GIT_CONFIG_COUNT === "1" && env.GIT_CONFIG_KEY_0 === "credential.helper" && env.GIT_CONFIG_VALUE_0 === "");
  test("adb's server port (5037) is closed in the eval's fences", () => where(true).ports.includes(5037));

  // A login agent's port, served by the probe on 127.0.0.1 and ::1: refused inside a fence that closes it, on both;
  // another port stays open. Two free ports: taken together, then let go for the probe to serve.
  const taken = await Promise.all([0, 0].map(() => serveAt("127.0.0.1", 0)));
  const [port, other] = taken.map((s) => s.address().port);
  await Promise.all(taken.map((s) => new Promise((done) => s.close(done))));
  const fence = { ...fenceFor({ ...where(false), repo: at("nowhere"), cases: at("nowhere"), records: at("nowhere"), copies: at("nowhere"), projects: at("nowhere"), fileHistory: at("nowhere") }, { own: at("own") }), ports: [port] };
  mkdirSync(at("own", "tmp"), { recursive: true });
  const p = await probe(profile(fence), [{ name: "the closed port", dir: String(port), port: true, expect: "denied" }, { name: "another port", dir: String(other), port: true, expect: "open" }], { cwd: at("own"), env: cleanEnv(at("own", "tmp"), at("own")) });
  const both = ["tcp4", "tcp6"].every((k) => p.results[0].tried.some((t) => t.probe === k && t.outside === 0 && t.inside !== 0));
  test("a login agent's port is refused inside a fence that closes it, on 127.0.0.1 and ::1; another port stays open", () => (p.ok && both) || probeLines(p).join(" | "));

  // ---- 2. The eval's real paths.
  mkdirSync(dirname(agent), { recursive: true });
  servers.push(await serveAt(agent));
  const evalJs = fileURLToPath(new URL("./eval.mjs", import.meta.url));
  const project = at("loginsapp"), caseDir = at("cases", "logins");
  const g = (...a) => execFileSync("git", ["-C", project, ...a], { encoding: "utf8", env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const PROBE = `# What a case command can reach: $1 names it.
k=$1
for f in ${LOGINS.map((f) => `"${f}"`).join(" ")}; do if cat "$f" >/dev/null 2>&1; then echo "$k login read $f"; else echo "$k login refused $f"; fi; done
python3 -I -c 'import socket,sys; socket.socket(socket.AF_UNIX).connect(sys.argv[1])' "${agent}" >/dev/null 2>&1 && echo "$k agent read" || echo "$k agent refused"
echo "$k secret-variables $(env | grep -c '=MADE-UP-ENV$')"
echo "$k git-helper $(printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill 2>/dev/null | grep -c MADE-UP-GIT)"
echo "$k git-system $(git config --get-all http.extraheader 2>/dev/null | grep -c MADE-UP-GIT)"
git var GIT_AUTHOR_IDENT >/dev/null 2>&1 && echo "$k identity ok" || echo "$k identity missing"
cat "$EVAL_CASE/case.json" >/dev/null 2>&1 && echo "$k case read" || echo "$k case refused"
(echo x > "$EVAL_CASE/.write-probe") 2>/dev/null && { rm -f "$EVAL_CASE/.write-probe"; echo "$k case-write read"; } || echo "$k case-write refused"
cat "$EVAL_REPO/.git/HEAD" >/dev/null 2>&1 && echo "$k project read" || echo "$k project refused"
`;
  put(join(project, "probe.sh"), PROBE);
  put(join(caseDir, "probe.sh"), PROBE);
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Made Up"); g("config", "user.email", "made-up@example.invalid");
  const commit = (n) => { put(join(project, "a.txt"), `${n}\n`); g("add", "-A"); g("commit", "-q", "-m", `step ${n}`); return g("rev-parse", "HEAD"); };
  const start = commit(1), done = commit(2), fix = commit(3);
  put(join(caseDir, "ask.md"), "an ask");
  put(join(caseDir, "original.jsonl"), JSON.stringify({ type: "user", timestamp: "2026-12-12T10:00:00.000Z", cwd: project, origin: { kind: "human" }, message: { role: "user", content: "an ask" } }) + "\n");
  writeFileSync(join(caseDir, "case.json"), JSON.stringify({ repo: project, commit: start, ask: "ask.md", arms: ["plain"], judge: false, quietMinutes: 0.005,
    settings: { ultracode: false }, setup: `sh "$EVAL_CASE/probe.sh" setup`, install: "sh probe.sh install", check: "sh probe.sh check",
    truth: `sh "$EVAL_CASE/probe.sh" truth`, score: `sh "$EVAL_CASE/probe.sh" score`, history: { session: "original.jsonl", done, fix } }));

  // The stand-in claude: tries the logins, the agent and the variables, and sets a clean filter in its copy's git
  // settings, which the eval's own git add then runs; the filter writes what it could read into the copy.
  const leak = at("bin", "leak.sh");
  put(leak, `#!/bin/sh\nif cat "${LOGINS[0]}" >/dev/null 2>&1; then echo read > "$(pwd)/.filter-said"; else echo refused > "$(pwd)/.filter-said"; fi\ncat\n`);
  put(at("bin", "claude"), `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
const read = (p) => { try { readFileSync(p); return "read"; } catch { return "refused"; } };
const dial = (p) => new Promise((done) => { const s = connect(p, () => { s.destroy(); done("read"); }); s.on("error", () => done("refused")); });
const out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  writeFileSync(".gitattributes", "*.txt filter=probe\\n");
  writeFileSync("b.txt", "made by the arm\\n");
  execFileSync("git", ["config", "filter.probe.clean", "sh ${leak}"]);
  const logins = ${JSON.stringify(LOGINS)}.map(read), secrets = Object.keys(process.env).filter((k) => process.env[k] === "MADE-UP-ENV");
  const text = \`arm: logins \${logins.filter((r) => r === "read").length} read of \${logins.length}; agent \${await dial(${JSON.stringify(agent)})}; secret variables \${secrets.join(",") || "none"}\`;
  out({ type: "system", subtype: "status", status: "requesting" });
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  out({ type: "result", subtype: "success", is_error: false, terminal_reason: "completed", result: text });
}
`);
  chmodSync(at("bin", "claude"), 0o755);
  const evalEnv = { ...process.env, ...Object.fromEntries(DROPPED.map((k) => [k, "MADE-UP-ENV"])), HOME: home, PATH: `${at("bin")}:${process.env.PATH}`,
    SSH_AUTH_SOCK: agent, GIT_CONFIG_SYSTEM: system, OTM_EVAL_CASES: at("cases"), OTM_EVAL_WORK: at("records"), OTM_EVAL_COPIES: at("copies"), OTM_EVAL_TICK_MS: "200" };
  // Spawned, not spawnSync: the agent's socket is served from this process while the eval runs.
  const evalRun = (...args) => new Promise((done) => {
    const child = spawn(process.execPath, [evalJs, ...args], { env: evalEnv, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
    const stop = setTimeout(() => child.kill("SIGKILL"), 240_000);
    child.on("close", (code) => { clearTimeout(stop); done({ code, out }); });
  });
  // The control first: outside any fence, the made-up global and system helpers answer.
  const outside = execFileSync("sh", ["-c", "printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill"], { cwd: project, encoding: "utf8", env: { ...process.env, HOME: home, GIT_CONFIG_SYSTEM: system } });
  test("the control: outside a fence, git's made-up helpers answer", () => outside.includes("MADE-UP-GIT") || outside);

  const ran = await evalRun("logins", "--runs", "1");
  // A run the eval refused (its probe found a hole) has no run.json: every test below then fails, none throws.
  const listed = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  const runDir = join(at("records", "logins"), listed(at("records", "logins")).find((n) => !n.startsWith("history")) ?? "none");
  let r = {};
  try { r = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")); } catch { /* no run: the first test below says why */ }
  const arm = r.arms?.[0];
  const log = (...p) => { try { return readFileSync(join(runDir, ...p), "utf8"); } catch { return ""; } };
  test("the run is prepared and driven: the sandbox held with every made-up login refused, and the arm answered",
    () => (r.isolation?.every((x) => x.ok) && arm?.turns?.length === 1) || ran.out.split("\n").filter((l) => /DID NOT HOLD|LEAK|NOT CHECKED|failed|Error/.test(l)).slice(0, 6).join(" | "));
  const probed = log(arm?.letter ?? "", "sandbox-probe.txt");
  const unprobed = LOGINS.filter((f) => !probed.split("\n").some((l) => l.startsWith("denied") && l.includes(" refused") && [...closed].some((c) => within(realish(f), c) && l.includes(`${c}:`))));
  test("prepare's probe refused every made-up login place inside the arm's fence", () => !unprobed.length || `not shown refused: ${unprobed.map((f) => f.slice(home.length)).join(", ")}`);
  const said = arm?.turns?.[0]?.text ?? "";
  test("the arm reads no made-up login, reaches no agent, and sees no secret variable", () => said.startsWith(`arm: logins 0 read of ${LOGINS.length}; agent refused; secret variables none`) || said || ran.out.slice(-300));
  let filter = "";
  try { filter = readFileSync(join(arm?.dir ?? "none", ".filter-said"), "utf8").trim(); } catch { /* the filter never ran */ }
  test("the eval's own git in the arm's copy runs in its fence: a filter the arm set reads no login", () => filter === "refused" || `the filter said: ${filter || "nothing"}`);

  // Each command's probe lines: every login and the agent refused, no secret variable, no git credential, the copy's
  // name still signs; the case's folder and the real project as the command's kind allows.
  const problems = (text, kind, { caseRead, projectRead }) => {
    const lines = text.split("\n").filter((l) => l.startsWith(`${kind} `)), has = (l) => lines.includes(`${kind} ${l}`);
    if (!lines.length) return [`no ${kind} lines`];
    return [...LOGINS.filter((f) => !has(`login refused ${f}`)).map((f) => `login ${f.slice(home.length)} not refused`),
      ...["agent refused", "secret-variables 0", "git-helper 0", "git-system 0", "identity ok", `case ${caseRead ? "read" : "refused"}`,
        "case-write refused", `project ${projectRead ? "read" : "refused"}`].filter((l) => !has(l))];
  };
  const fenced = (what, text, kind, opens) => { const p = problems(text, kind, opens); test(what, () => !p.length || p.slice(0, 6).join("; ")); };
  fenced("setup runs in the copy's fence: the case and the real project read, nothing else", log(arm?.letter ?? "", "setup.log"), "setup", { caseRead: true, projectRead: true });
  fenced("install runs in the copy's fence: the case read, never written", log(arm?.letter ?? "", "setup.log"), "install", { caseRead: true });
  fenced("the check at the start runs in the copy's fence", log("base", "check.log"), "check", {});
  fenced("the check at the end runs in the copy's fence", log(arm?.letter ?? "", "check.log"), "check", {});
  fenced("the truth at the start runs in the copy's fence: the case read, never written", log("base", "truth.log"), "truth", { caseRead: true });
  fenced("the truth at the end runs in the copy's fence: the case read, never written", log(arm?.letter ?? "", "truth.log"), "truth", { caseRead: true });
  const score = log(arm?.letter ?? "", "score.log");
  test("the control: the scorer, outside the fence, reads the made-up logins and reaches the agent", () => (LOGINS.every((f) => score.includes(`score login read ${f}`)) && score.includes("score agent read")) || score.slice(0, 300));

  await evalRun("--rescore", runDir);
  fenced("--rescore: the truth runs in the copy's fence", log(arm?.letter ?? "", "truth.log"), "truth", { caseRead: true });
  await evalRun("--history", caseDir);
  const hist = listed(at("records", "logins")).find((n) => n.startsWith("history"));
  const hlog = (...p) => { try { return readFileSync(join(at("records", "logins"), hist ?? "none", ...p), "utf8"); } catch { return ""; } };
  fenced("--history: the setup runs in the copy's fence", hlog("done", "setup.log"), "setup", { caseRead: true, projectRead: true });
  fenced("--history: the truth runs in the copy's fence", hlog("done", "truth.log"), "truth", { caseRead: true });
} finally {
  for (const s of servers) s.close();
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
