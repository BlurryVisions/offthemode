---
name: reassess
description: "Check the code against the core concept in .offthemode/PRODUCT.md: what serves it, drifted or is missing. Use when the user says /reassess or asks if the project is on course. Edits only its report."
license: MIT
---

# Off the Mode · reassess

Reassess what has been built against the core concept. Report only: edit nothing except `.offthemode/REASSESS.md`, not even the checklist. Running the command is the request, so never ask whether to start: explain what you found, ask only what the user alone can settle, do the rest in that reply and say what you did.

1. Read the core concept, person, jobs, moment of value, refusals, tie-breakers and experience promises in `.offthemode/PRODUCT.md`. Then read the code itself for what exists: routes and screens, handlers and jobs, the data model, and the core pipeline end to end. Docs are intent; code is fact.
2. For each piece of the core concept: built, partial or missing, citing files. Where the code does something different from the concept, say what it does and what the concept says.
3. Find drift: code that serves no job in PRODUCT.md, complexity the concept doesn't need, anything a refusal or tie-breaker rules out, architecture that works against the concept or breaks an experience promise (a flow slower than the time-to-value target, a confirm dialog the promises don't allow, no offline use where it is promised), and core pieces that exist only as stubs, mocks or hardcoded data.
4. Run STATE.md's walk (none there: draft it from PRODUCT.md, say it is a draft, and run that) and say its first broken step first in your reply. Then, if the core can run, propose one real input and the exact command you will run to push it through the whole chain, preferring test or seed data to live data so nothing real is sent, charged or changed. Run it at once on test or seed data; if it would touch live data or other people, ask in the round first. Note where it breaks or degrades.

Reply in at most 30 lines: alignment in one line (on course · drifting · off course) with the reason; then the gaps by severity, each with its evidence (file, function or run), the smallest change that realigns it, and, if it belongs in the checklist, the exact note for the revisit-checklist command.

Then save the report and say so: write it to `.offthemode/REASSESS.md`, replacing any earlier one: first line `REASSESS · <YYYY-MM-DD> · <on course | drifting | off course>`, then the report as shown.

End with this line: See it as a page: /view-project, or https://offthemode.vercel.app/view (open the .offthemode folder; nothing is uploaded).

## Files
- The guides and all the templates are in the offthemode skill, next to this one: `../offthemode/method/` (`INDEX.md` lists the guides; their working rules are in `../offthemode/method/rules/`) and `../offthemode/templates/`.
- The other commands named here are sibling skills in the same skills folder: revisit-checklist is `../revisit-checklist/SKILL.md`.
- Install all 7 Off the Mode skills together; they read each other's files.
