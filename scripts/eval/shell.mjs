// What a shell command writes, read from its text: best effort, for the transcript reader (facts.mjs). Taken from
// the points test of 2026-11, where a pilot found shell edits that a reader of edit tools alone missed. The command
// is read one piece at a time (cut at && || ; | & and new lines outside quotes), as the shell runs it, because a
// fresh review on real sessions (2026-12-11) found the whole-text reading wrong where it decides the first code
// change: a cd after the start (d=$(mktemp -d) && cd $d && printf > a.yaml) moves where the relative paths after it
// point, and a subshell's cd ends with it; a variable is one the shell sets (W=/tmp/x; d=$(mktemp -d) is a temp
// place), never one set inside a heredoc's code; ~ and $HOME are the home folder; quoted text holds no redirect; a
// heredoc's body is code only when the command runs an interpreter, never a file's text written with cat alone; a
// script's open() writes only in a write mode, and a path held in its variable counts only when a write call uses
// it; git stash list and show, git add and commit, a plain git reset and mkdir change no file. Its controls are in
// scripts/test-eval-judge.mjs.
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

const HOME = homedir();
// What a mktemp stands for: a place under /tmp, so a path in it reads as temp.
const MKTEMP = "/tmp/mktemp-dir";
const INTERPRETER = /^(python[\d.]*|node|nodejs|ruby|perl|php|deno|bun|tsx|ts-node|osascript)$/;
// A write a script makes, whether or not its file can be named.
const BODY = /\bopen\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?,\s*(?:mode\s*=\s*)?f?["'][rbt]*[wxa+]|write_text\(|write_bytes\(|writeFileSync\(|appendFileSync\(|\.writeFile\(|\.appendFile\(|createWriteStream\(/g;
// Whether code makes more write calls than it names files for.
const quotesOut = (text) => text.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');

// ~ at the start of a path is the home folder.
export const homeOf = (p) => p.replace(/^~(?=\/|$)/, HOME);

// The command with its heredoc bodies taken out of the shell's text. A body stays with the command that opens it,
// by a mark (\0n\0) put where it opens. A << with no end line is no heredoc (it sits in quotes or arithmetic).
// quoted: its end word was quoted (<<'EOF'), so the shell puts no variables into it.
function lift(cmd) {
  const lines = cmd.split("\n"), shell = [], bodies = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const opens = [...line.matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)];
    let j = i;
    for (const m of opens) {
      const endAt = lines.findIndex((l, k) => k > j && (m[1] ? l.replace(/^\t+/, "") : l) === m[3]);
      if (endAt < 0) continue;
      line = line.replace(m[0], `${m[0]} \0${bodies.length}\0`);
      bodies.push({ text: lines.slice(j + 1, endAt).join("\n"), quoted: Boolean(m[2]) });
      j = endAt;
    }
    shell.push(line);
    i = j;
  }
  return { shell: shell.join("\n"), bodies };
}

// The variables the shell's own text sets to a plain value or a mktemp, put in where it uses them; $HOME and
// $TMPDIR, unless the command sets them, are the home folder and a temp place.
function expand(shell) {
  const temp = (t) => t.replace(/\$\(\s*mktemp\b[^)]*\)|`\s*mktemp\b[^`]*`/g, MKTEMP), text = temp(shell);
  const vars = new Map([["HOME", HOME], ["TMPDIR", "/tmp"]]);
  for (const m of text.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=("[^"$`]*"|'[^']*'|[^\s;&|)$`'"]+)(?=[\s;&|)]|$)/g)) vars.set(m[1], m[2].replace(/^["']|["']$/g, ""));
  // A loop over plain words (for f in a b; do) is read as its first word: the folder its paths fall in.
  for (const m of text.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\s+([^\s;$`'"]+)[^;\n]*[;\n]\s*do\b/g)) if (!vars.has(m[1])) vars.set(m[1], m[2]);
  const sub = (t) => temp(t).replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name) => vars.get(name) ?? all);
  return { text: sub(text), sub };
}

// The shell's text cut into its commands, in order, at && || ; | & and new lines outside quotes.
function commands(shell) {
  const out = [];
  let cur = "", q = null;
  for (let i = 0; i < shell.length; i++) {
    const ch = shell[i], next = shell[i + 1];
    if (q) { cur += ch; if (ch === "\\" && q === '"') cur += shell[++i] ?? ""; else if (ch === q) q = null; continue; }
    if (ch === "\\") { cur += ch + (shell[++i] ?? ""); continue; }
    if (ch === "'" || ch === '"') q = ch;
    const pair = (ch === "&" && next === "&") || (ch === "|" && next === "|");
    const one = ch === ";" || ch === "\n" || (ch === "|" && next !== "&") || (ch === "&" && next !== ">" && !/[>|]/.test(shell[i - 1] ?? ""));
    if (!pair && !one) { cur += ch; continue; }
    out.push(cur);
    cur = "";
    if (pair) i++;
  }
  out.push(cur);
  return out.map((c) => c.trim()).filter(Boolean);
}

// A command's words, quotes taken off. to: the word is the target of a > or >> redirect. The word after < or << (an
// input, a heredoc's end word) and an fd copy (2>&1) name no file and are left out.
function wordsOf(cmd) {
  const words = [];
  let cur = null, q = null, to = false, skip = false;
  const end = () => { if (cur !== null) { if (!skip) words.push({ w: cur, to }); to = skip = false; } cur = null; };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) { if (ch === q) q = null; else if (ch === "\\" && q === '"' && i + 1 < cmd.length) cur += cmd[++i]; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur ??= ""; continue; }
    if (ch === "\\") { cur = (cur ?? "") + (cmd[++i] ?? ""); continue; }
    if (/\s/.test(ch)) { end(); continue; }
    if (ch !== ">" && ch !== "<") { cur = (cur ?? "") + ch; continue; }
    if (cur !== null && /^(\d+|&)$/.test(cur)) cur = null; else end();
    while (cmd[i + 1] === ch || (ch === ">" && cmd[i + 1] === "|")) i++;
    if (ch === ">" && cmd[i + 1] === "&") { i++; skip = true; continue; }
    if (ch === ">") to = true; else skip = true;
  }
  end();
  return words;
}

// Where a cd moves: null when it can't be known (cd -, a variable the command does not set).
function moveTo(dir, to) {
  if (to === undefined || to === "~") return HOME;
  if (to === "-" || /[$`]/.test(to)) return null;
  const p = homeOf(to);
  return isAbsolute(p) ? p : dir === null ? null : join(dir, p);
}

// A path as the command names it, read from the folder the shell stands in; "$" when it can't be known.
function place(dir, p) {
  if (/[$`]/.test(p)) return "$";
  const at = homeOf(p);
  return isAbsolute(at) ? at : dir === null ? "$" : join(dir, at);
}

// The folder a path holding a variable is written in: the part before the variable, up to its last /; null when
// the path starts with the variable.
function folderOf(dir, p) {
  const at = homeOf(p), head = at.slice(0, at.search(/[$`]/));
  if (!head) return null;
  return moveTo(dir, head.includes("/") ? head.slice(0, head.lastIndexOf("/")) || "/" : ".");
}

// Whether a git command changes the work tree's files; its -C folder, if any.
function gitWrite(args) {
  let k = 0, dirArg;
  while (k < args.length && args[k].startsWith("-")) { if (args[k] === "-C") dirArg = args[k + 1]; if (args[k] === "-C" || args[k] === "-c") k++; k++; }
  const [sub, ...more] = args.slice(k), has = (re) => more.some((a) => re.test(a));
  const writes = sub === "stash" ? !/^(list|show|drop|clear|create|store)$/.test(more[0] ?? "")
    : sub === "reset" ? has(/^--(hard|merge|keep)$/) : sub === "restore" ? !more.includes("--staged") || has(/^(--worktree|-W)$/)
    : sub === "apply" ? !has(/^--(check|stat|numstat|summary)$/) : sub === "rm" ? !more.includes("--cached")
    : sub === "mv" || (sub === "checkout" && more.includes("--"));
  return { writes, dirArg };
}

// The files sed -i or perl -i edits: its words that are neither flags nor the script (the word after -e, or with no
// -e the first word). macOS's sed -i '' gives an empty suffix word.
function inPlace(args) {
  const out = [];
  let script = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (/^(-[a-zA-Z]*[ef]|--expression|--file)$/.test(a)) { script = true; k++; continue; }
    if (a.startsWith("-")) { if (/i$/.test(a) && args[k + 1] === "") k++; continue; }
    if (a) out.push(a);
  }
  return script ? out : out.slice(1);
}

// The files a command's own words say it writes: rm, touch and tee name all theirs, cp, mv, ln and install the last.
function fileArgs(name, args) {
  const plain = args.filter((a) => !a.startsWith("-") && a !== "");
  if (/^(rm|touch|tee)$/.test(name)) return plain;
  if (/^(cp|mv|ln|install)$/.test(name)) return plain.length >= 2 ? [plain.at(-1)] : [];
  if ((name === "sed" && args.some((a) => /^(-[a-zA-Z]*i|--in-place)/.test(a))) || (name === "perl" && args.some((a) => /^-[a-zA-Z]*i/.test(a)))) return inPlace(args);
  if (name === "git") return args.includes("checkout") && args.includes("--") ? args.slice(args.indexOf("--") + 1).filter((a) => !a.startsWith("-")) : [];
  return [];
}

// A script's write calls, each with its first argument: a path in quotes, a variable, or an expression on one
// (SP + '/a.md', os.path.join(SP, 'a'), f'{SP}/a', `${T}/a`).
const ARG = String.raw`[^,()]*(?:\((?:[^()]|\([^()]*\))*\)[^,()]*)*`;
const CALLS = new RegExp(String.raw`\bopen\(\s*(${ARG}?)\s*,\s*(?:mode\s*=\s*)?f?["'][rbt]*[wxa+]|(?:writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream)\(\s*(${ARG}?)\s*[,)]|\bPath\(\s*(${ARG}?)\s*\)\s*\.write_(?:text|bytes)\(|\b([A-Za-z_]\w*)\s*\.write_(?:text|bytes)\(`, "g");

// Where a write call's first argument points: a path in quotes, a name the code sets to one (p = 'a.json',
// p = pathlib.Path('a.json')), or an expression built on such a name (SP + '/a.md', os.path.join(SP, 'a'), f'{SP}/a',
// dst = SP + '/a.md'), which is a write in that name's folder.
function pointOf(code, arg, depth = 0) {
  const quoted = arg.match(/^["']([^"'\s]+)["']$/)?.[1];
  if (quoted || depth > 3) return quoted ? { path: quoted } : null;
  if (/^[A-Za-z_]\w*$/.test(arg)) {
    const set = code.match(new RegExp(String.raw`(?:^|[^\w.])${arg}\s*=(?!=)\s*([^\n;]+)`))?.[1].trim();
    return set ? pointOf(code, set.replace(/^(?:[\w.]+\.)?Path\(\s*(.*?)\s*\)$/, "$1"), depth + 1) : null;
  }
  const lead = arg.match(/^(?:[\w.]*(?:join|resolve)\(\s*|f?["']\{|`\$\{)?([A-Za-z_]\w*)/)?.[1], base = lead ? pointOf(code, lead, depth + 1) : null;
  return base ? { folder: base.path ?? base.folder } : null;
}

// What a script's code writes: the paths its write calls name (the call says it is a path, whatever its ending),
// the folders of the calls that build a path on a name, and how many write calls are left that name neither.
function codeTargets(code) {
  const named = [], folders = [];
  for (const m of code.matchAll(CALLS)) {
    const at = pointOf(code, (m[1] ?? m[2] ?? m[3] ?? m[4]).trim());
    if (at?.path) named.push(at.path);
    else if (at?.folder) folders.push(at.folder);
  }
  return { named, folders, unnamed: Math.max(0, (code.match(BODY) ?? []).length - named.length - folders.length) };
}

// One command of the shell's text: its words, the files it names as written (to: by a redirect), whether it writes
// a file it does not name (a git command, a formatter, its own code's write call), and the code of the heredocs it
// opens, when the command runs an interpreter.
function readOne(text, bodies, runsCode) {
  const words = wordsOf(text.replace(/^[({]+\s*/, ""));
  const marks = words.flatMap((w) => (/^\0(\d+)\0$/.test(w.w) ? [bodies[Number(w.w.slice(1, -1))]] : []));
  const args = words.filter((w) => !w.to && !/^\0\d+\0$/.test(w.w)).map((w) => w.w);
  while (args.length && (/^(do|then|else|sudo|!|time|exec|command|nohup|env|\{|\()$/.test(args[0]) || /^[A-Za-z_]\w*=/.test(args[0]))) args.shift();
  const [name = "", ...rest] = args;
  const own = rest.slice(0, 3).concat(name).some((w) => INTERPRETER.test(basename(w))) ? text : "";
  // A script read from stdin (python3 - "$S/q.py") gets the words after "-" as sys.argv[1] and on.
  const argv = rest.includes("-") ? rest.slice(rest.indexOf("-")) : [];
  const bodyCode = runsCode ? marks.join("\n").replace(/\bsys\.argv\[(\d+)\]/g, (all, k) => (argv[k] && !/["'\s]/.test(argv[k]) ? `'${argv[k]}'` : all)) : "";
  const git = name === "git" ? gitWrite(rest) : { writes: false };
  const mine = codeTargets(own), body = codeTargets(bodyCode);
  const unnamed = git.writes || name === "patch" || (/\bprettier\b/.test(text) && /--write\b/.test(text)) || (/\beslint\b/.test(text) && /--fix\b/.test(text)) || mine.unnamed > 0;
  return { name, rest, to: words.filter((w) => w.to).map((w) => w.w), named: [...fileArgs(name, rest), ...mine.named, ...body.named], folders: [...mine.folders, ...body.folders], unnamed, bodyWrites: body.unnamed > 0, gitDir: git.dirArg };
}

// What a command writes, read piece by piece. named: each file it names, placed from the folder the shell stands in
// at that piece (absolute, relative to the command's own folder, or "$" when it can't be known). unnamed: for each
// write whose file can't be named (a git command, a formatter, a script's write call), the folder it happens in, or
// null. A script the command writes into a file is taken to write unnamed files where it lives. Whether a place is
// the project's code is the transcript reader's call (facts.mjs isCode): a project can itself live in /tmp.
export function shellChanges(raw) {
  const lifted = lift(raw), { text, sub } = expand(lifted.shell), pieces = commands(text);
  const bodies = lifted.bodies.map((b) => (b.quoted ? b.text : sub(b.text)));
  const runsCode = pieces.some((p) => wordsOf(p.replace(/^[({]+\s*/, "")).slice(0, 4).some((w) => INTERPRETER.test(basename(w.w))));
  const named = [], unnamed = [], stack = [];
  let dir = ".";
  for (const raw of pieces) {
    const bare = quotesOut(raw), depth = (bare.match(/\(/g) ?? []).length - (bare.match(/\)/g) ?? []).length;
    for (let k = 0; k < depth; k++) stack.push(dir);
    const one = readOne(depth < 0 ? raw.replace(new RegExp(String.raw`\){1,${-depth}}\s*$`), "") : raw, bodies, runsCode);
    if (one.name === "cd" || one.name === "pushd") dir = moveTo(dir, one.rest.find((a) => !a.startsWith("-") || a === "-"));
    else if (one.name === "popd") dir = null;
    const to = one.to.map((p) => place(dir, p));
    // A path still holding a variable (a loop's $f) is a write in the folder written before it, when there is one.
    for (const n of [...one.to, ...one.named]) {
      const p = place(dir, n);
      if (p !== "$") named.push(p);
      else unnamed.push(/[$`]/.test(n) ? folderOf(dir, n) : null);
    }
    for (const f of one.folders) unnamed.push(moveTo(dir, f));
    if (one.unnamed) unnamed.push(one.gitDir === undefined ? dir : moveTo(dir, one.gitDir));
    if (one.bodyWrites) unnamed.push(to.length ? (to[0] === "$" ? folderOf(dir, one.to[0]) : dirname(to[0])) : dir);
    for (let k = 0; k < -depth && stack.length; k++) dir = stack.pop();
  }
  return { named: [...new Set(named)].filter((p) => !/^(\/private)?\/dev(\/|$)/.test(p)), unnamed: [...new Set(unnamed)] };
}
