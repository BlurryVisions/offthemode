// The owner's logins, closed to every arm, every judge and every case command, on top of the eval's own closed places
// (sandbox.mjs): the files and folders where a tool keeps a login (a token, a key, a session cookie), the agents that
// hold one, git's stored credentials, and secret-shaped environment variables. Found on the machine at run time, so a
// store that appears later is closed too where this looks. What stays open is in sandbox.mjs's header.
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { homedir, userInfo } from "node:os";
import { caseEnv, CaseError } from "./case.mjs";
import { sh } from "./run.mjs";
import { fenceFor, profile, realish } from "./sandbox.mjs";

// Under the home folder. ~/.gitconfig and ~/.config/flutter stay open: no login in them, and arms need them (the
// credential helpers ~/.gitconfig may name are switched off for git in cleanEnv).
const LOGINS = [
  ".databrickscfg", ".databrickscfg.bak", ".databricks", ".ssh", ".gnupg", ".config/gh", ".config/glab-cli", ".gitlab", ".copilot",
  ".config/github-copilot", ".android", ".vercel", "Library/Application Support/com.vercel.cli", ".config/gcloud", ".aws", ".azure", ".kube",
  ".docker/config.json", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".config/configstore", ".terraform.d", ".pgpass", ".snowflake",
  ".dbt", ".grokbot", "Library/Application Support/dart/pub-credentials.json",
  // iCloud's key store, readable by any process of the owner's.
  "Library/Application Support/com.apple.ProtectedCloudStorage",
  // Shell histories: a token once typed on a command line stays in them.
  ".zsh_history", ".zsh_sessions", ".bash_history", ".bash_sessions",
];

// A name that says a file holds a login. The folder holding it is closed whole: a browser's or an app's profile keeps
// cookies and local storage that sign in as the owner. Names only: no file is opened.
const LOGIN_NAME = /cookies|secret|token|credential|password|login data|logins\.json|key4\.db|hosts\.yml|\.pem$/i;
// [a folder under the home folder, the level of the folder closed in it, how deep to look]
const SCANNED = [["Library/Application Support", 1, 4], [".config", 1, 3], [".cache", 1, 3], [".local", 2, 4]];

const list = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const holdsLogin = (dir, depth) => list(dir).some((e) => LOGIN_NAME.test(e.name) || (depth > 1 && e.isDirectory() && holdsLogin(join(dir, e.name), depth - 1)));

function foundByName(home) {
  const out = [];
  for (const [root, level, depth] of SCANNED) {
    let at = [join(home, root)];
    for (let i = 1; i < level; i++) at = at.flatMap((d) => list(d).filter((e) => e.isDirectory()).map((e) => join(d, e.name)));
    for (const d of at) for (const e of list(d)) if (LOGIN_NAME.test(e.name) || (e.isDirectory() && holdsLogin(join(d, e.name), depth - level))) out.push(join(d, e.name));
  }
  // Apps' web sessions, kept for them by macOS. Apple's own stay open: Apple's developer tools may write there.
  const web = join(home, "Library", "HTTPStorages");
  return [...out, ...list(web).filter((e) => !e.name.startsWith("com.apple.")).map((e) => join(web, e.name))];
}

// ssh's agent: launchd keeps its socket in a folder of its own, which SSH_AUTH_SOCK names and launchctl still knows
// when the variable is gone, and an arm could list launchd's folders to find it. gpg's agent socket sits in ~/.gnupg.
const LAUNCHD = ["/private/var/run", "/private/tmp"];
function agentSockets(env, system) {
  const named = [env.SSH_AUTH_SOCK];
  if (system) try { named.push(execFileSync("/bin/launchctl", ["getenv", "SSH_AUTH_SOCK"], { encoding: "utf8" }).trim()); } catch { /* no launchd */ }
  const folders = system ? LAUNCHD.flatMap((d) => list(d).filter((e) => e.name.startsWith("com.apple.launchd.")).map((e) => join(d, e.name))) : [];
  const sockets = [...named, ...folders.flatMap((f) => list(f).map((e) => join(f, e.name)))].filter((p) => p && existsSync(p)).map(realish);
  return { sockets: [...new Set(sockets)], folders: folders.filter((f) => list(f).length) };
}

// adb's server: an arm on a phone app could install on the owner's phone through the server already running outside.
// One it starts itself finds no key (~/.android is closed), so the phone refuses it.
export const CLOSED_PORTS = [5037];

// Adds the owner's logins to the eval's closed places: fenceFor reads where.alsoDeny, where.agents and where.ports.
// A place already closed for another reason is not added twice. system: this Mac's own agents (launchd's sockets,
// adb's port) are looked for when the eval runs in the owner's real home; with a made-up one (a test) the world is
// made up too, and the test's own agent stands in for ssh's.
export function withLogins(where, { home = homedir(), env = process.env, system = home === userInfo().homedir } = {}) {
  const closed = new Set(where.alsoDeny.map(([, p]) => realish(p)));
  const add = (name, p) => {
    if (!existsSync(p) || closed.has(realish(p))) return;
    closed.add(realish(p));
    where.alsoDeny.push([name, p]);
  };
  for (const p of LOGINS) add("a login", join(home, p));
  for (const p of foundByName(home)) add("a login store, by its files' names", p);
  const agents = agentSockets(env, system);
  for (const f of agents.folders) add("a folder of launchd's sockets (ssh's agent)", f);
  return Object.assign(where, { agents: agents.sockets, ports: system ? [...CLOSED_PORTS] : [] });
}

// Every environment the eval builds (arms, judges, case commands) leaves out: the launching Claude session's own
// settings (its id, effort, host socket) except what Claude Code needs for its own login; npm's variables (the
// package name, the eval script, this repo's path); the eval's own; anything shaped like a secret; the login agents
// (ssh's and gpg's, and the askpass helpers an editor sets so git can ask it for a password); and command-line git
// settings coming in, which could set a credential helper again.
const KEEP = new Set(["CLAUDE_CODE_OAUTH_SCOPES", "CLAUDE_CODE_ORGANIZATION_UUID", "CLAUDE_CODE_ACCOUNT_UUID", "CLAUDE_CODE_USER_EMAIL", "ANTHROPIC_BASE_URL"]);
const SECRET = /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|^(AWS|GOOGLE|GCLOUD|CLOUDSDK|DATABRICKS|AZURE|GH|GITHUB|GITLAB|VERCEL|NETLIFY|SLACK|OPENAI|HF)_/i;
const AGENT = /^(SSH_AUTH_SOCK|GPG_AGENT_INFO|GIT_ASKPASS|SSH_ASKPASS|SSH_ASKPASS_REQUIRE|VSCODE_GIT_\w+|VSCODE_IPC_HOOK\w*)$/;
const GIT_LINE = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/;
const DROP = (k) => !KEEP.has(k) && (k.startsWith("CLAUDE") || SECRET.test(k) || AGENT.test(k) || GIT_LINE.test(k)
  || /^(npm_|OTM_EVAL_)/i.test(k) || ["INIT_CWD", "OLDPWD", "PWD", "_"].includes(k));

// tmp: the scratch folder for Claude Code and every tool it runs (TMPDIR), kept next to the copy: the sandbox closes
// Claude Code's usual scratch folder in /tmp, and macOS empties /tmp after 3 days anyway.
export const cleanEnv = (tmp, cwd) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP(k))),
  PATH: (process.env.PATH ?? "").split(":").filter((p) => !/node_modules\/\.bin$|node-gyp-bin/.test(p)).join(":"),
  PWD: cwd,
  TMPDIR: tmp,
  CLAUDE_CODE_TMPDIR: tmp,
  // Git gets no stored credential: not the system config's helper (the keychain), not one the owner's global config
  // names (gh's), not one the copy's own config adds (an empty helper, read last, empties the list); and it never
  // asks on a terminal. The copy's own name and email still sign its commits.
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
});

// Git run by the eval itself in a copy an arm has worked in (what changed, the diffs): the copy's .git/config is the
// arm's to write, and git runs what it names there (core.fsmonitor, a filter on add, a diff driver), so that git
// runs in the copy's fence too. run.mjs gitIn takes this.
export const jail = (prof, tmp, dir) => ({ profile: prof, env: cleanEnv(tmp, dir) });

// What a case's command may read besides its own copy, read-only: the case's folder for the commands that come from
// it (a setup script, an install's patch, the truth's tests) and the real project for the setup, which may read it
// ($EVAL_REPO). The scorer alone runs outside: it reads the arm's session and imports facts.mjs, and never runs the
// project's code (case.mjs says so; the truth does that, in here).
export const OPENED = { setup: ["case", "repo"], install: ["case"], check: [], truth: ["case"] };

// Runs one of the case's own commands in a copy (dir sits in its place, beside the place's scratch folder): in the
// copy's own fence, every closed place and login closed, with the clean environment and the case's variables.
// where: the eval's closed places, with the logins added (withLogins).
export function caseCommands(c, where) {
  return (kind, command, { dir, logFile, env = {}, timeoutMin }) => {
    const place = dirname(dir), tmp = join(place, "tmp");
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    const all = { ...cleanEnv(tmp, dir), ...caseEnv(c, dir), ...env };
    if (kind === "score") return sh(command, { cwd: dir, env: all, logFile, timeoutMin });
    if (!OPENED[kind]) throw new CaseError(`no fence is set for the case's "${kind}" command`);
    const read = OPENED[kind].map((o) => (o === "case" ? c.dir : c.repo));
    return sh(command, { cwd: dir, env: all, logFile, timeoutMin, profile: profile(fenceFor(where, { own: place, read })) });
  };
}
