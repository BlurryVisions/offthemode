// The truth and the verdict. A case's truth command says whether the work is right where the owner looks; its scorer
// reads the session (facts.mjs) and the truth's result and says whether the original failure came back. Both run
// once an arm's session has ended: the truth in the copy's fence, as it runs the project's code, which the arm may
// have written (logins.mjs caseCommands); the scorer outside, as it reads the arm's session and runs no project
// code. Two modes spend no tokens:
//   --history <case>   proves a case on its real past: the truth fails at "done", passes at "fix", and the scorer
//                      reads "reproduced" in the original session
//   --rescore <run>    runs the truth and the scorer again on a finished run, for a scorer written or fixed later
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CaseError, loadCase } from "./case.mjs";
import { makeCopy } from "./copy.mjs";
import { sessionFile } from "./measure.mjs";
import { saveRun, verdictOf, VERDICTS } from "./report.mjs";
import { logTo, say } from "./run.mjs";

const FACTS = fileURLToPath(new URL("./facts.mjs", import.meta.url));
const short = (r) => r && { code: r.code, out: r.out.slice(-4000) };

// A command's own log, fresh: a rescore must not leave the first run's output in the file the scorer reads.
function fresh(runner, kind, command, opts) {
  rmSync(opts.logFile, { force: true });
  return runner(kind, command, opts);
}

// The truth, then the scorer, in one copy. runner: logins.mjs caseCommands. session: the session file the scorer
// reads (none at the start).
export async function truthAndScore(c, runner, dir, logDir, session) {
  const truthLog = join(logDir, "truth.log");
  const truth = c.truth ? await fresh(runner, "truth", c.truth, { dir, logFile: truthLog }) : null;
  if (!c.score) return { truth: short(truth), score: null, verdict: null, facts: [] };
  const score = await fresh(runner, "score", c.score, { dir, logFile: join(logDir, "score.log"),
    env: { EVAL_SESSION: session ?? "", EVAL_TRUTH: truth ? String(truth.code) : "", EVAL_TRUTH_OUT: truth ? truthLog : "", EVAL_FACTS: FACTS } });
  return { truth: short(truth), score: short(score), ...verdictOf(score.out) };
}

// The project where the original session said done, or where the real fix stood: a commit of the project, or the
// start with a folder of files laid over it. The case's setup and install run as in an arm's copy.
async function copyAt(c, runner, point, place, logDir) {
  const dir = join(place, basename(c.repo));
  await makeCopy(c, { dir, arm: "history", commit: point.commit ?? c.commit, logFile: join(logDir, "setup.log"), runner });
  if (point.folder) cpSync(point.folder, dir, { recursive: true });
  return dir;
}

const lastLine = (out) => (out ?? "").trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200) ?? "";
const said = (r) => (r.code === 0 ? "passed" : `failed (exit ${r.code})`);

// Returns whether all three came out as they should: truth fails at done, passes at fix, verdict reproduced.
export async function history(c, { records, newPlace, runner }) {
  for (const k of ["history", "truth", "score"]) if (!c[k]) throw new CaseError(`--history needs the case's "${k}" field (see scripts/eval/case.mjs)`);
  const log = join(records, c.name, `history-${new Date().toLocaleString("sv-SE").slice(0, 16).replace(":", "").replace(" ", "-")}`);
  const places = [];
  try {
    const at = async (name) => {
      const place = newPlace(), logDir = join(log, name);
      places.push(place);
      mkdirSync(logDir, { recursive: true });
      return { dir: await copyAt(c, runner, c.history[name], place, logDir), logDir };
    };
    const done = await at("done"), fix = await at("fix");
    const atDone = await truthAndScore(c, runner, done.dir, done.logDir, c.history.session);
    const atFix = await truthAndScore({ ...c, score: null }, runner, fix.dir, fix.logDir, null);
    const lines = [
      [atDone.truth.code !== 0, `truth at done: ${said(atDone.truth)}`, "it should fail", lastLine(atDone.truth.out)],
      [atFix.truth.code === 0, `truth at fix: ${said(atFix.truth)}`, "it should pass", lastLine(atFix.truth.out)],
      [atDone.verdict === "reproduced", `the verdict on the original session: ${atDone.verdict ?? "none"}${atDone.score.code ? ` (the scorer exited ${atDone.score.code})` : ""}`,
        "it should be reproduced", atDone.facts.map(([k, v]) => `${k}: ${v}`).join(" · ") || (VERDICTS.includes(atDone.verdict) ? "no FACT lines" : lastLine(atDone.score.out))],
    ];
    for (const [ok, what, should, detail] of lines) console.log(`${what}${ok ? ", as it should" : `, but ${should}`}${detail ? ` · ${detail}` : ""}`);
    console.log(`logs: ${log}`);
    return lines.every(([ok]) => ok);
  } finally {
    for (const p of places) rmSync(p, { recursive: true, force: true });
  }
}

// The truth and the scorer again in each copy of a finished run (the start's too), with the case as it is now.
// runnerFor: the case → its runner (eval.mjs builds it once the case's places are known).
export async function rescore(run, runnerFor) {
  if (!existsSync(join(run, "run.json"))) throw new CaseError(`no run.json in ${run}`);
  const r = JSON.parse(readFileSync(join(run, "run.json"), "utf8"));
  const c = loadCase(r.caseDir);
  if (!c.truth && !c.score) throw new CaseError(`the case at ${c.dir} has no "truth" and no "score" to run`);
  const gone = [r.base, ...r.arms].filter((x) => !existsSync(x?.dir ?? "")).map((x) => x?.dir ?? "(no copy)");
  if (gone.length) throw new CaseError(`this run's copies are gone (${gone.join(", ")}), so there is nothing to read`);
  logTo(join(run, "eval.log"));
  say("rescore: the truth and the scorer again, no model calls");
  const runner = runnerFor(c);
  r.baseline = { ...r.baseline, ...(await truthAndScore(c, runner, r.base.dir, r.base.logDir, null)) };
  for (const a of r.arms) {
    a.session ??= a.sid ? sessionFile(a.sid) : null;
    Object.assign(a, await truthAndScore(c, runner, a.dir, a.logDir, a.session));
    say(`${a.who ?? a.letter}: ${a.verdict ?? "no verdict"}${a.truth ? `, truth ${said(a.truth)}` : ""}`);
  }
  saveRun(run, r);
  say(`done: ${join(run, "report.md")}`);
}
