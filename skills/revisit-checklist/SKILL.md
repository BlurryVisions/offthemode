---
name: revisit-checklist
description: "Show, build or update the checklist in .offthemode/CHECKLIST.md. Use when the user says /revisit-checklist, asks where the project stands, or adds a feature or idea. Edits only the checklist."
license: MIT
---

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

## Files
- The user's note, if any, is whatever they typed after the command.
- Templates are in `templates/` next to this file: `templates/CHECKLIST.md`. Open one only when you are about to write that file or compare a filled file with it.
- The guides and all the templates are in the offthemode skill, next to this one: `../offthemode/method/` (`INDEX.md` lists the guides; their working rules are in `../offthemode/method/rules/`) and `../offthemode/templates/`.
- The other commands named here are sibling skills in the same skills folder: reassess is `../reassess/SKILL.md`.
- Install all 7 Off the Mode skills together; they read each other's files.
