// What a shell command writes, read from its text: best effort, for the transcript reader (facts.mjs). Taken from
// the points test of 2026-11, where a pilot found shell edits that a reader of edit tools alone missed, and two
// reviews fixed how the shell is read: a redirect counts only in the shell's own text (heredoc bodies and quoted
// strings left out, never after "="), temp places are left out, and an interpreter's body is read for its writes.
// Changed here, after a run over real sessions: git add and git commit change no file and mkdir makes none, so they
// no longer count; a variable set in the command (W=/tmp/x; cat > $W/a) is read as its value; rm, touch, cp, mv and
// ln name their targets, so a command that only works in a temp place is no write; and a leading cd moves where
// relative paths point. Its controls are in scripts/test-eval-judge.mjs.

const TEMP = /^["']?(\/tmp|\/private\/tmp|\/var\/folders|\/dev\/|\$\{?TMPDIR|\$\(mktemp)/;
const WRITER = /\bsed\s+(-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|\bgit\s+(apply|mv|rm|stash|restore|reset)\b|\bgit\s+checkout\b[^|;&]*\s--\s+\S|(^|[\s;&|(])patch\s|\bprettier\b[^|;&]*--write|\beslint\b[^|;&]*--fix/;
const BODY = /\.write\(|write_text\(|open\([^)]*,\s*['"][wa+]|writeFileSync|appendFileSync|\.writeFile\(/;
const quotesOut = (text) => text.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
const toTemp = (head, op) => new RegExp(String.raw`${op}\s*["'](\/tmp|\/dev\/|\/private\/tmp|\$\{?TMPDIR)`).test(head);
const heredocsOut = (cmd) => cmd.replace(/(<<-?\s*(['"]?)([A-Za-z_]\w*)\2[^\n]*)\n[\s\S]*?\n\3(?=\n|$)/g, "$1");

// Variables the command sets to a plain value, put in where it uses them ($W, ${W}).
export function expand(cmd) {
  const vars = new Map();
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=("[^"$`]*"|'[^']*'|[^\s;&|)$`'"]+)(?=[\s;&|)]|$)/g)) vars.set(m[1], m[2].replace(/^["']|["']$/g, ""));
  return vars.size ? cmd.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name) => vars.get(name) ?? all) : cmd;
}

// The folder a leading cd moves to, for relative paths, or null.
export const cdOf = (cmd) => cmd.match(/^\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;|\n)/)?.[1].replace(/^["']|["']$/g, "") ?? null;

// The targets of rm, touch, cp, mv and ln in the shell's own text: every path rm and touch name, the last one cp, mv
// and ln name. A path still holding a variable is unknown ("$").
function fileCommandTargets(shell) {
  const out = [];
  for (const segment of shell.split(/&&|\|\||[;|\n]/)) {
    const words = (segment.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, "")).filter((w) => !/[<>]/.test(w));
    while (/^(do|then|else|sudo|\{|\(|!)$/.test(words[0] ?? "")) words.shift();
    const args = words.slice(1).filter((w) => !w.startsWith("-"));
    if (/^(rm|touch)$/.test(words[0] ?? "")) out.push(...args);
    else if (/^(cp|mv|ln)$/.test(words[0] ?? "") && args.length >= 2) out.push(args.at(-1));
  }
  return out.map((p) => (p.includes("$") ? "$" : p));
}

// Whether a command changes a file outside the temp places.
export function writes(raw) {
  const cmd = expand(raw);
  if (BODY.test(cmd)) return true;
  const head = cmd.split(/<<-?\s*['"]?[A-Za-z_]+/)[0];
  const bare = quotesOut(head);
  if (WRITER.test(bare)) return true;
  if (fileCommandTargets(heredocsOut(cmd)).some((t) => !TEMP.test(t))) return true;
  for (const m of bare.matchAll(/(^|[\s;&|(])tee\s+((?:-[a-zA-Z]+\s+)*)([^|;&)]*)/g)) {
    const named = m[3].trim().split(/\s+/).filter(Boolean);
    if (named.some((t) => (t === '""' || t === "''" ? !toTemp(head, String.raw`tee\s+(?:-[a-zA-Z]+\s+)*`) : !TEMP.test(t)))) return true;
  }
  for (const m of bare.matchAll(/(^|[^0-9&>])>>?\s*([^\s;&|)]+)/g)) {
    const target = m[2];
    if (target.startsWith("&")) continue;
    if (target === '""' || target === "''") { if (!toTemp(head, ">>?")) return true; continue; }
    if (!TEMP.test(target)) return true;
  }
  return false;
}

// The files a command names as what it writes: a redirect's target, a path a script opens, assigns or edits in
// place, and what rm, touch, cp, mv and ln name. A path with no known file ending is not found by the first two;
// "$" stands for a path the reader could not resolve.
const PATH = String.raw`["']?((?:\.{1,2}\/|\/)?(?:[\w.-]+\/)*[\w.-]+\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|csv|txt|py|dart|sql|ya?ml|html|css|sh|toml|swift|kt|go|rs|rb|java|vue|svelte))\b`;
const INSIDE = new RegExp(String.raw`(?:open\(\s*|writeFileSync\(\s*|appendFileSync\(\s*|Path\(\s*|\b[A-Za-z_]\w*\s*=\s*|\bsed\s+-i\s+(?:''\s+)?(?:'[^']*'|"[^"]*")\s+|\bperl\s+-pi\s+-e\s+(?:'[^']*'|"[^"]*")\s+)` + PATH, "g");
const REDIRECT = new RegExp(String.raw`(?:^|[^0-9&>=])>>?\s*` + PATH, "g");
export function targets(raw) {
  const cmd = expand(raw), shell = heredocsOut(cmd);
  const found = [...[...cmd.matchAll(INSIDE)].map((m) => m[1]), ...[...quotesOut(shell).matchAll(REDIRECT)].map((m) => m[1]), ...fileCommandTargets(shell)];
  return [...new Set(found)].filter((p) => !/^\/dev\//.test(p));
}
