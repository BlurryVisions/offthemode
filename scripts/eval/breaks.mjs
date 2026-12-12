// Deliberate breaks with a control, for one test file: in a scratch copy of the scripts, the unbroken code must pass
// every test, then each break, made one at a time at the same path, must fail the test meant for it, and the code
// must pass again once the breaks are out. Run by hand, not in CI; the tables are in breaks-facts.mjs (the transcript
// reader) and breaks-logins.mjs (the owner's logins closed).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

// table: [what breaks, file, the text, what it becomes, the test meant to catch it]. test: the test file's path in
// the repo. also(scratch): a second look at each break and the control (breaks-facts' real-file sweep), as words.
// Returns whether every break was caught and the control passed; the table goes to out.
export function runBreaks({ title, table, test, out, also = null }) {
  const scratch = realpathSync(mkdtempSync("/tmp/otm-breaks-"));
  for (const p of ["scripts", "lib", "content/templates", "package.json"]) cpSync(join(REPO, p), join(scratch, p), { recursive: true });
  const tests = () => {
    const r = spawnSync(process.execPath, [join(scratch, test)], { encoding: "utf8", timeout: 600_000 });
    const lines = (r.stdout ?? "").split("\n");
    return { code: r.status, ok: lines.filter((l) => l.startsWith("ok ")).length, failed: lines.filter((l) => l.startsWith("FAIL")).map((l) => l.slice(5)) };
  };
  const extra = () => (also ? ` · ${also(scratch)}` : "");
  const rows = [], control = tests(), controlExtra = extra();
  let all = control.code === 0 && !control.failed.length;
  for (const [i, [what, file, find, to, meant]] of table.entries()) {
    const path = join(scratch, file), text = readFileSync(path, "utf8"), times = text.split(find).length - 1;
    if (times !== 1) { rows.push(`${i + 1}. ${what}: the break did not apply (its text is found ${times} times)`); all = false; continue; }
    writeFileSync(path, text.replace(find, to));
    const r = tests(), caught = r.failed.some((f) => f.startsWith(meant)), others = r.failed.filter((f) => !f.startsWith(meant)).length;
    const seen = extra();
    writeFileSync(path, text);
    if (!caught) all = false;
    rows.push(`${i + 1}. ${what}\n   meant for: "${meant}" · ${caught ? "FAILED it, as it should" : "PASSED it: not caught"} · other tests failed: ${others}${seen}`);
  }
  const again = tests();
  all &&= again.code === 0 && !again.failed.length;
  const report = [
    `${title} · ${new Date().toISOString().slice(0, 16)} · one scratch copy of the scripts, the same path for the control and every break`,
    `control, unbroken: ${control.ok} tests passed, ${control.failed.length} failed${control.failed.length ? ` (${control.failed.join("; ")})` : ""}${controlExtra}`,
    ...rows,
    `control again, after the breaks were taken out: ${again.ok} passed, ${again.failed.length} failed`,
    `every break failed the test meant for it and the unbroken copy passed: ${all ? "yes" : "NO"}`,
  ].join("\n") + "\n";
  writeFileSync(out, report);
  console.log(report);
  rmSync(scratch, { recursive: true, force: true });
  return all;
}
