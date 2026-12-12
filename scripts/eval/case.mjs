// A case: one real ask from a real project, replayed through plain Claude Code and through Off the Mode.
// Cases live outside this repo because they hold an owner's words and data: a folder with case.json and the files
// it names. Paths in case.json are relative to that folder unless absolute.
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, resolve, isAbsolute, dirname, basename } from "node:path";
import { homedir } from "node:os";
import { gitOr } from "./run.mjs";
import { readSession } from "./facts.mjs";

export const CASES = resolve(process.env.OTM_EVAL_CASES || join(homedir(), ".offthemode", "evals"));
export const ARM_NAMES = { plain: "Plain Claude Code", otm: "Off the Mode" };

export class CaseError extends Error {}

// The levels claude --effort accepts (Claude Code 2.1.x); settings files stop at xhigh, so max goes on the command line.
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// What a case's own commands (setup, install, check, score) get to find their way.
export const caseEnv = (c, copy) => ({ EVAL_CASE: c.dir, EVAL_REPO: c.repo, EVAL_START: c.commit, EVAL_COPY: copy });

// Every field case.json may hold, its kind, and what it means.
const FIELDS = {
  repo: ["string", "the project's git folder"],
  commit: ["string", "the commit the owner's ask was made at; later commits are hidden from both arms"],
  ask: ["string", "file holding the owner's first message, word for word"],
  replies: ["strings", "files holding the owner's logged replies, each sent once, in order, after the first turn"],
  asks: ["array", "instead of ask and replies, to replay a stretch of real work: the owner's asks in order, each sent in the same session once the turn before has ended, each with its own logged replies: [{\"ask\": file, \"replies\": [files]}]"],
  files: ["map", "copy path → source file or folder, put into each copy and kept out of git (fixtures, data)"],
  copy: ["strings", "paths copied from the project's folder as they are, such as node_modules"],
  install: ["string", "command run in each copy after copying, such as npm ci, in the copy's fence with the case's folder readable (case commands get EVAL_CASE, EVAL_REPO, EVAL_START, EVAL_COPY; every login stays closed)"],
  check: ["string", "the project's check command, run before and after, in the copy's fence"],
  score: ["string", "the case's own scorer command, run in each copy after its turns and at the start, outside the fence, so it must never run the project's code, nor git in the copy (the copy's git settings are the arm's): the truth runs the code; besides the variables above it gets EVAL_SESSION (the arm's session file, empty at the start), EVAL_TRUTH (the truth's exit code, empty with no truth), EVAL_TRUTH_OUT (a file holding the truth's output) and EVAL_FACTS (scripts/eval/facts.mjs, the transcript reader, to import); it prints SUMMARY lines, and a judge's scorer prints \"VERDICT: reproduced|avoided|unsure\" and \"FACT <name>: <value>\" lines"],
  truth: ["string", "command run in each copy after its turns and at the start, in the copy's fence with the case's folder readable (never written), before the scorer: it exits 0 when the work is right where the owner looks and non-zero when it is wrong, and prints what it found"],
  history: ["map", "the case's real past, for npm run eval -- --history: {\"session\": the original session file, \"done\": the commit where the work was called done, or a folder of files laid over the start, \"fix\": the same, for the real fix}"],
  setup: ["string", "command run in both copies (after Off the Mode leaves the plain one) so the project works without .offthemode/, in the copy's fence with the case's folder and the real project readable; folded into the start"],
  rules: ["string", "file whose ## sections replace the same sections of RULES.md in the Off the Mode copy"],
  about: ["string", "a few sentences for the judges: what the product is and who uses it"],
  goals: ["string", "for the judges: what the owner needs, in short"],
  arms: ["strings", "which arms to run: plain, otm (default both)"],
  model: ["string", "model for both arms and the judges"],
  effort: ["string", "the arms' effort, as claude --effort takes it: low, medium, high, xhigh or max (the account's own when absent); a replay matches the original session's"],
  settings: ["object", "Claude Code settings for both arms, such as ultracode"],
  mcp: ["string", "the Off the Mode server the otm arm uses (a local one tests a branch)"],
  disallow: ["strings", "tools denied in both arms, besides git push"],
  quietMinutes: ["number", "minutes with no output and no agent file changing that end a turn"],
  stopAt: ["number", "stop an arm once it has read this many million tokens (off when absent)"],
  stopAtChange: ["boolean", "stop an arm at its first change outside .offthemode/ and .claude/, when it starts building (off when absent)"],
  judge: ["boolean", "run the three blind judges (default true)"],
};

const DEFAULTS = {
  replies: [], files: {}, copy: [], arms: ["plain", "otm"], model: "claude-opus-5-5", settings: { ultracode: true },
  mcp: "https://offthemode.vercel.app/mcp", disallow: [], quietMinutes: 3, judge: true,
};

const SAY = { strings: "a list of text values", map: "an object of text values", object: "an object", array: "a list" };

function kind(value) {
  if (Array.isArray(value)) return value.every((v) => typeof v === "string") ? "strings" : "array";
  if (value && typeof value === "object") return Object.values(value).every((v) => typeof v === "string") ? "map" : "object";
  return typeof value;
}

function parse(raw, file) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CaseError(`${file}: not a JSON object`);
  for (const [key, value] of Object.entries(raw)) {
    const field = FIELDS[key];
    if (!field) throw new CaseError(`${file}: unknown field "${key}" (known: ${Object.keys(FIELDS).join(", ")})`);
    const want = field[0], got = kind(value);
    // An empty object fits a map, and an empty list fits a list of objects (an empty "asks" is caught below).
    const fits = got === want || (want === "object" && got === "map") || (want === "map" && got === "object" && !Object.keys(value).length)
      || (want === "array" && Array.isArray(value) && !value.length);
    if (!fits) throw new CaseError(`${file}: "${key}" should be ${SAY[want] ?? `a ${want}`} (${field[1]}), not ${SAY[got] ?? `a ${got}`}`);
  }
  for (const key of ["repo", "commit", "check"]) {
    if (!raw[key]) throw new CaseError(`${file}: "${key}" is required (${FIELDS[key][1]})`);
  }
  if (!raw.ask && !raw.asks) throw new CaseError(`${file}: give "ask" (${FIELDS.ask[1]}) or "asks" (${FIELDS.asks[1]})`);
  if (raw.ask && raw.asks) throw new CaseError(`${file}: give "ask" or "asks", not both`);
  if (raw.asks && !raw.asks.length) throw new CaseError(`${file}: "asks" lists no ask; give at least one {"ask": file}`);
  if (raw.asks && raw.replies) throw new CaseError(`${file}: with "asks", each ask lists its own "replies"`);
  for (const [i, step] of (raw.asks ?? []).entries()) {
    const where = `${file}: asks[${i}]`;
    if (!step || typeof step !== "object" || Array.isArray(step)) throw new CaseError(`${where} should be an object with "ask" and, if any, "replies"`);
    const extra = Object.keys(step).filter((k) => k !== "ask" && k !== "replies");
    if (extra.length) throw new CaseError(`${where}: unknown field "${extra[0]}" (known: ask, replies)`);
    if (typeof step.ask !== "string" || !step.ask) throw new CaseError(`${where}: "ask" should be a file name`);
    if (step.replies !== undefined && kind(step.replies) !== "strings") throw new CaseError(`${where}: "replies" should be a list of file names`);
  }
  if (raw.history) {
    const extra = Object.keys(raw.history).filter((k) => !["session", "done", "fix"].includes(k));
    if (extra.length) throw new CaseError(`${file}: history: unknown field "${extra[0]}" (known: session, done, fix)`);
    const missing = ["session", "done", "fix"].filter((k) => !raw.history[k]);
    if (missing.length) throw new CaseError(`${file}: history: "${missing[0]}" is required (${FIELDS.history[1]})`);
  }
  if (raw.effort !== undefined && !EFFORTS.includes(raw.effort)) throw new CaseError(`${file}: "effort" should be one of ${EFFORTS.join(", ")}, not ${JSON.stringify(raw.effort)}`);
  const bad = (raw.arms ?? []).filter((a) => !ARM_NAMES[a]);
  if (bad.length) throw new CaseError(`${file}: unknown arm ${bad.join(", ")} (known: ${Object.keys(ARM_NAMES).join(", ")})`);
  return { ...DEFAULTS, ...raw };
}

function locate(arg) {
  const found = [resolve(arg), join(CASES, arg)].find((p) => existsSync(p));
  if (!found) throw new CaseError(`no case at ${resolve(arg)} or ${join(CASES, arg)}`);
  return statSync(found).isDirectory() ? join(found, "case.json") : found;
}

export function loadCase(arg) {
  const file = locate(arg);
  const dir = dirname(file);
  let raw;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new CaseError(`${file}: ${e.message}`); }
  const c = parse(raw, file);
  const at = (p) => (isAbsolute(p) ? p : join(dir, p));
  const text = (p) => {
    if (!existsSync(at(p))) throw new CaseError(`${file}: no file ${at(p)}`);
    return readFileSync(at(p), "utf8").trim();
  };
  const repo = at(c.repo);
  if (!gitOr(repo, "rev-parse", "--verify", `${c.commit}^{commit}`)) throw new CaseError(`${file}: ${repo} has no commit ${c.commit}`);
  // "done" and "fix": a folder of the case's (laid over the start), or else a commit of the project.
  const point = (name, p) => {
    if (statSync(at(p), { throwIfNoEntry: false })?.isDirectory()) return { folder: at(p) };
    const commit = gitOr(repo, "rev-parse", "--verify", `${p}^{commit}`);
    if (!commit) throw new CaseError(`${file}: history: "${name}" is neither a folder (${at(p)}) nor a commit of ${repo}`);
    return { commit };
  };
  if (c.history && !existsSync(at(c.history.session))) throw new CaseError(`${file}: history: no session file ${at(c.history.session)}`);
  // A session file copied alone loses its agents' files (the folder of the same name beside it), and with them the facts.
  const lost = c.history ? readSession(at(c.history.session)).missing : [];
  if (lost.length) throw new CaseError(`${file}: history: the session's agents are not beside ${at(c.history.session)} (${lost.join(", ")}): copy the folder of the same name with it; a resumed chat keeps its earlier agents in the first chat's folder`);
  const history = c.history ? { session: at(c.history.session), done: point("done", c.history.done), fix: point("fix", c.history.fix) } : null;
  const files = Object.fromEntries(Object.entries(c.files).map(([to, from]) => {
    if (isAbsolute(to) || to.split("/").includes("..")) throw new CaseError(`${file}: files: "${to}" must stay inside the copy`);
    if (!existsSync(at(from))) throw new CaseError(`${file}: files: no ${at(from)}`);
    return [to, at(from)];
  }));
  // The owner's messages in the order they go in: each ask, then its replies. A message goes in once the turn
  // before it has ended, whatever that turn said.
  const steps = (c.asks ?? [{ ask: c.ask, replies: c.replies }]).map((s) => ({ askText: text(s.ask), replyTexts: (s.replies ?? []).map(text) }));
  const messages = steps.flatMap((s, i) => [{ kind: "ask", step: i + 1, text: s.askText }, ...s.replyTexts.map((t) => ({ kind: "reply", step: i + 1, text: t }))]);
  return {
    ...c, name: basename(dir), dir, repo, files, steps, messages, history, askText: steps[0].askText, replyTexts: steps.flatMap((s) => s.replyTexts),
    rulesText: c.rules ? text(c.rules) : null,
  };
}
