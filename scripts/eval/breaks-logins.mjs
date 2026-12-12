// Deliberate breaks of the owner's logins closed (logins.mjs, the fences in sandbox.mjs, the eval's case commands),
// with a control: each must fail the test meant for it in scripts/test-eval-logins.mjs (eval/breaks.mjs runs them).
// Run by hand, not in CI; it writes the table to the file given.
//   node scripts/eval/breaks-logins.mjs <out file>
import { runBreaks } from "./breaks.mjs";

const L = "scripts/eval/logins.mjs", S = "scripts/eval/sandbox.mjs", E = "scripts/eval.mjs", H = "scripts/eval/history.mjs", R = "scripts/eval/run.mjs";
const OUTSIDE = (kind) => `(k, cmd, o) => runner(k === "${kind}" ? "score" : k, cmd, o)`;
// [what breaks, file, the text, what it becomes, the test meant to catch it]
const BREAKS = [
  ["one login place dropped (~/.ssh)", L, `".databricks", ".ssh", ".gnupg"`, `".databricks", ".gnupg"`, "every made-up login place is found"],
  ["the stores found by name not looked for", L, "for (const p of foundByName(home)) add(", "for (const p of []) add(", "every made-up login place is found"],
  ["SSH_AUTH_SOCK kept", L, "const AGENT = /^(SSH_AUTH_SOCK|GPG_AGENT_INFO|", "const AGENT = /^(GPG_AGENT_INFO|", "the environment: secret-shaped names and login agents dropped"],
  ["a TOKEN variable let through", L, "const SECRET = /TOKEN|SECRET|", "const SECRET = /SECRET|", "the environment: secret-shaped names and login agents dropped"],
  ["git's system config (its helper, a header with a login) left in", L, `  GIT_CONFIG_NOSYSTEM: "1",\n`, "", "the check at the start runs in the copy's fence"],
  ["the owner's global credential helper left in", L, `  GIT_CONFIG_COUNT: "1",\n`, "", "the check at the end runs in the copy's fence"],
  // Caught before any arm runs: prepare's probe meets the agent's socket open, and the eval refuses to start.
  ["ssh's agent socket left open", S, ", ...(where.agents ?? [])].map(realish);", "].map(realish);", "the run is prepared and driven: the sandbox held"],
  ["adb's port left open", L, "export const CLOSED_PORTS = [5037];", "export const CLOSED_PORTS = [];", "adb's server port (5037) is closed"],
  ["the port rule dropped from the profile", S, "...(ports.length ? [", "...(false ? [", "a login agent's port is refused inside"],
  ["the truth run outside the fence", L, `if (kind === "score") return sh(`, `if (kind === "score" || kind === "truth") return sh(`, "the truth at the end runs in the copy's fence"],
  ["the case folder opened for writing", S, "  const allow = [ownPlace, ...(sid ? [join(history, sid)] : [])];", "  const allow = [ownPlace, ...(sid ? [join(history, sid)] : []), ...read.map(realish)];", "the truth at the end runs in the copy's fence"],
  ["the check at the end run outside the fence", E, "Object.assign(a, await checkAndScore(c, runner, a.dir,", `Object.assign(a, await checkAndScore(c, ${OUTSIDE("check")}, a.dir,`, "the check at the end runs in the copy's fence"],
  ["the install run outside the fence", L, `if (kind === "score") return sh(`, `if (kind === "score" || kind === "install") return sh(`, "install runs in the copy's fence"],
  ["the setup run outside the fence", L, `if (kind === "score") return sh(`, `if (kind === "score" || kind === "setup") return sh(`, "setup runs in the copy's fence"],
  ["--rescore's truth run outside the fence", H, "Object.assign(a, await truthAndScore(c, runner, a.dir,", `Object.assign(a, await truthAndScore(c, ${OUTSIDE("truth")}, a.dir,`, "--rescore: the truth runs in the copy's fence"],
  ["--history's truth run outside the fence", H, "const atDone = await truthAndScore(c, runner, done.dir,", `const atDone = await truthAndScore(c, ${OUTSIDE("truth")}, done.dir,`, "--history: the truth runs in the copy's fence"],
  ["the eval's own git on an arm's copy run outside the fence", R, `const [cmd, wrapped] = sandboxed(jailed.profile, "git", args);`, `const [cmd, wrapped] = ["git", args];`, "the eval's own git in the arm's copy runs in its fence"],
];

const out = process.argv[2];
if (!out) { console.error("usage: node scripts/eval/breaks-logins.mjs <out file>"); process.exit(2); }
process.exit(runBreaks({ title: "breaks of the owner's logins closed", table: BREAKS, test: "scripts/test-eval-logins.mjs", out }) ? 0 : 1);
