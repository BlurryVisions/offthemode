## Living Checklist

> **Output:** the walk at the top of `.offthemode/STATE.md`, and `.offthemode/CHECKLIST.md`: the core concept split into fragments, each item with a provable done-when, kept true by `revisit-checklist`, with your points kept in it by your AI and the save.

A big build fails in one common way: every part gets built well, one after another, and nobody can use the whole until the very end, if it comes. So the plan starts from the whole. **The walk** is the product's main job written as 5 to 15 moments a person lives through, start to finish, on the real product, ending in the moment of value and in "close it, open it again: everything is still there". Each line, a step of the walk, says what just happened to them and what the best human for that job, standing beside them, would do for them then. It names no screen or button, so the plan never settles for what products usually do. It stands at the top of STATE.md, so every session starts by seeing it, and a run on the real product sets its marks, never the AI's opinion. Its first step that doesn't work is the next work.

- **Thin first, then deep.** The whole walk runs once before any step is deepened. Thin means fewer cases, never a rough screen. The one thing that could sink it is tried before that, only until the question is answered.
- **Your asks come first, and the walk goes on.** Anything you ask for is done and shown first. Then, in the same reply, your AI goes back to the first broken step, so a week of small changes can't leave the main job unbuilt.
- **What waits on you doesn't stop it.** A thing you will explain later is built on your AI's pick where it can be swapped. Only one-way doors wait.
- **Built by using it.** An AI that checks its work against its own plan finds only what it planned. So it gets the thing running first, on a copy of your data, uses it one action at a time, and says from the screen alone what the person now believes. Whatever isn't true or isn't told is its next change. It then uses it as the people least like the one it pictured. Where something new served them badly, it builds a second answer, uses both and keeps the better one.
- **Finished means a fresh pair of eyes did it.** When the walk runs whole, a helper that didn't build it does all of it, told only who comes and what they want. What misled it is reworked, and you get it. Your next message starts the next walk, drawn from what this one taught, and the finished walks run again with it.

A walk is not only for screens. For a data pipeline it is one source, one day, one number that matches one you already trust. For a marketplace it is one real seller, one buyer and one sale. For a rebuild it is one job moved over, with the old product still there.

The checklist holds the detail behind the walk. Your core concept lives in PRODUCT.md §Core concept, written during P1, and the checklist breaks it into **fragments**: the separate pieces of the core. Only the fragments the current walk needs have items, and each item says how you will know it is done; a later fragment is a name and one line until a walk reaches it, because a detailed plan for work far away is a guess. Nothing has to be ticked by hand, because `revisit-checklist` catches up by reading what changed in git. One thing is kept as you work: each piece's points, what you said must be true, in your words. Your AI writes them under the piece's item before it changes anything else, each with how it will be checked. It answers them one by one when it says done, and the save (`revisit-state`) records what each check showed. A point only you can judge is handed to you with where to look, and stays open until you answer. So a correction is never lost.

**One command, checklist only.** `revisit-checklist` builds the checklist the first time, when the file is missing or still the blank template. After that, run it on its own to see where you stand, or with a note (`revisit-checklist add CSV export to reports`) to change the list. Type `/revisit-checklist` with the skills pack, `/mcp__offthemode__revisit-checklist` through the link in Claude Code, or just say "revisit the checklist". It edits only .offthemode/CHECKLIST.md, never code or other docs. If a change also affects the vision or the architecture, it names the doc to update and leaves that to you.

**It talks first.** Every run starts with a report: what it found and exactly what it will change in the file. It asks only what you alone can settle, applies the rest in the same reply and tells you what it did.

| You run | It reports | Then |
|---|---|---|
| `revisit-checklist` with no checklist yet | The core concept split into fragments, in the order the walk meets them, one line each | Writes the file; anything already built is marked `[x]`, never `[v]` |
| `revisit-checklist` | Commits since the last revisit mapped to items, the results of the cheap checks, each mark it would move with its evidence, and work that matches no item | Updates the marks, the header and the verified count, and places each ask from outside the plan as an item, its points with it |
| `revisit-checklist <idea or change>` | The fragment it belongs in (or a new one), the job in PRODUCT.md it serves, what it disturbs, and the exact diff to the list | Applies the diff and logs one line per change |

> **Rule:** An item is marked verified only with evidence the command can cite: a passing test by name, a measured number, a rule check's line (broke 0, judged N of N), a screenshot, a commit; and only when every point under it that still stands shows a passed check. "Built" and "verified" are separate marks, because the gap between them is where AI tools claim done.

**When a fragment can be verified depends on the product.** Some fragments can be proven on their own, early: a hard interaction, a speed limit, a platform constraint. Many can't. An AI data analyst only proves itself end to end: a real question goes in, correct SQL runs, the right answer comes out, and that needs the whole chain to exist. So each fragment says `Verify: early` or `Verify: on completion`. An on-completion fragment's done-when is an end-to-end run with real inputs (for a model-driven core, the eval set passing). Neither mode is better; the checklist just records which one each fragment is.

**The elite bar.** Once a walk runs whole, the quality bars are checked on everything it uses. They cover correctness, speed, experience, code and safety, and each names the command in RULES.md §Commands that measures it. Bars that don't apply get deleted with a reason: a backend-only product drops the UI ones. A number a bar checks is a key in RULES.md §Budgets, never written into the bar, so a threshold changes in one place; a bar whose key the product doesn't hold checks nothing numeric. `revisit-checklist` measures what it can and says plainly what it couldn't measure, instead of calling it passing.

> **Why:** A free-form session is good at momentum and bad at memory. The checklist is the memory, and `revisit-checklist` is the one step that has to be honest, so it runs checks instead of trusting claims.

The file starts from the CHECKLIST.md template (from get_template or the skill's templates/ folder). It has these parts:

| Part | What it holds |
|---|---|
| Header | The date of the last revisit and the verified count, for example "Verified 7/19" |
| Marks | `[ ]` todo · `[~]` in progress · `[x]` built, not proven · `[v]` verified, evidence cited · `[-]` dropped, reason kept |
| Vision | Thesis, moment of value and core concept, read from PRODUCT.md and never edited here |
| Fragments | F1, F2 and on: what each one does for the person, what it depends on, its Verify mode, and, once a walk reaches it, its items (each with a provable done-when and the guide that applies) |
| Points | Under an item, one dated line for each thing you said must be true, in your words, with its check and what the check showed: open, a result, or replaced by a newer point |
| Foundation | Only what this product needs, each item placed by its phase: rules and memory in place first; host-ready (deploy target chosen, config checked at startup, forward-only migrations), and for a product with a UI the visual language and the screen states, both growing with each walk's screens; the security audit and the launch checklist before launch |
| Quality bars | The elite bar, checked once a walk runs whole |
| Asks outside the plan | Work that matched no item, each with its points, until `revisit-checklist` places it as an item |
| Changes | One dated line per change to the list |

A fragment in a filled checklist reads like this:

```text
F2 · Ask in plain words, get the right number · depends on: F1 · Verify: on completion
For the person: ask a question about their own sales data and get the answer, with the query behind it
- [v] F2.1 Question becomes SQL · done when: evals/sql passes 27 of 30, no case regressed · evidence: eval run 2026-09-12, commit 4f2a9c1
- [x] F2.2 Answer shown with its query · done when: state "answer-with-sql" screenshotted at phone and wide widths · evidence:
```

The bars themselves live in one place, the Quality bars part of the CHECKLIST.md template (from get_template or the skill's templates/ folder), so there is one copy to change. Trim them to what the product needs: "(UI)" bars go when there is no interface, "(native)" bars when there is no native app, each with a one-line reason.

The command runs the steps below. In a tool without the skills pack or the link, paste this prompt instead.

```prompt title="Revisit Checklist"
# Off the Mode · revisit checklist

Input: the user's note, whatever they typed after the command. Empty means show the status; otherwise it is a new feature, idea or change. Edit only `.offthemode/CHECKLIST.md`: never code, never other files. Running the command is the request, so never ask whether to start: explain what you found, ask only what the user alone can settle, do the rest in that reply and say what you did.

## If the checklist is missing or still the unfilled template, build it
1. Read the plan: `.offthemode/PRODUCT.md`, or the plan file the user names, and, if you were given a report from the reassess command, every note in it (each becomes an item, or, for a fragment no walk has reached yet, a few words in that fragment's line).
2. Read the walk at the top of `.offthemode/STATE.md`: the main job as the moments the person lives through, as RULES.md §How to work writes them (none there: draft it from PRODUCT.md and show it in the reply; the save writes it). Split the core concept into fragments: the separate pieces of the core a user would notice. A fragment cuts through every layer it needs; "the API for F2" is not a fragment. For each: what it does for the person, what it depends on, and Verify: early (it can be proven on its own) or on completion (only an end-to-end run proves it).
3. Give items only to the fragments the current walk needs, just the ones its steps need; a later fragment stays its name and its line for the person until a walk reaches it. Each item comes with a provable "done when": a test by name, a number against a key in RULES.md §Budgets, a rule check's line (broke 0, judged N of N), a named state you can screenshot on real data, or an end-to-end run with real inputs. Reject "works", "clean" and "fast". Tag each item with the guide from RULES.md §Guides that applies, so whoever builds it opens the right one.
4. Keep only the foundation items and quality bars this product needs; delete the rest with a one-line reason each. Point every bar at a command from RULES.md §Commands.
5. Order: the fragments in the order the walk meets them, then the later ones. What a step depends on is built with that step, as thin as the step needs, never finished ahead of it.
Show the user the fragments in order, one line each, and write the file in that reply, with anything already built marked [x], never [v], and under ## Changes, what it was created from (for the reassess command's report, its one-line summary). Keep word for word any point lines already written and anything under ## Asks outside the plan.

## Otherwise
1. Reconcile: map the git log and diff since the header's "Last revisit" to items. Work that matches no item, and any TODO in the code without a checklist id, is Untracked. A piece under ## Asks outside the plan, kept there with its points, is placed as an item in its fragment or a new one, its point lines moved with it, marked [x] when it is built whole and every point that still stands shows a passed check, else [~].
2. Verify: for every [~] and [x] item, find its evidence and run the cheap checks from RULES.md §Commands. Propose promoting to [v] only with evidence you can cite and only when every point under the item that still stands (not marked replaced) shows a passed check, and demoting a [v] whose evidence broke, with the reason. The point lines under an item (indented) stay word for word. An on-completion fragment stays unverified until its end-to-end check passes.
3. If there is a note: say which fragment it belongs to or that it's new, which job in PRODUCT.md it serves (if none, ask in the report), and what it disturbs (data model, screens, budgets, other fragments, anything already [v]). Draft the change to the list: added, changed, dropped (dropped items stay as [-] with the reason). If the vision or architecture must change too, name the file and stop there.
4. Show one report: the status, the mark changes you would record and the note's change to the list. Apply all of it in that reply: the marks, the list changes with one line each under ## Changes, and the header ("Last revisit" and the verified count).

Reply in at most 25 lines: progress per fragment with its Verify mode (F2 ■■■□□ 3/5 · on completion), what moved since last time and why, untracked work, risks (failing bars, items stuck at [x], blocked fragments), and what comes next: the walk's first broken step (no walk in STATE.md: draft it from PRODUCT.md) and the items it needs.

End with this line: See it as a page: /view-project, or https://offthemode.vercel.app/view (open the .offthemode folder; nothing is uploaded).
```
