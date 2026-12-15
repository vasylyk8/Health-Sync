# KROK mockup kit

Mockups let the owner see and comment on a design change before any app code is written. They live on ONE permanent
canvas, **KROK mockups** (artifact slug `185cbb12-e35e-4988-a1ff-c217133765ed`), one page per design change. Never
create a new canvas: every new canvas costs ~15k tokens of setup text, and the owner would have to find a new link.

## When
- A real design change (new screen, new section, layout or flow change): mockup first, OK from the owner, then build.
- Wording fixes and small tweaks: no mockup; go straight to the screenshot review (AGENTS.md, "Screen changes").
- Screenshots of a screen that matches a mockup the owner approved go to the owner as information; the merge doesn't
  wait. A changed screen no approved mockup covers is a design choice: wait for the owner's OK on its screenshots.
- No artifact tools (Codex, other agents): send a short plain-words plan with box sketches in chat instead.

## Behaviour iOS doesn't offer built in
When a mockup needs behaviour the iPhone's standard controls don't give (a custom gesture, a custom pull-to-refresh, a
custom animation or scroll effect), say so on the canvas next to it, with a rough time cost ("custom swipe: about half
a day, may not feel right"). Once the owner OKs the mockup, build and test that piece first (quick build with its
screenshot test). If it isn't working after one attempt, ship the rest without it, tell the owner, and follow up
in a separate change. (14 Dec 2026: a small Home screen change took ~90 minutes from the owner's OK.)

## What's here
- `kit.css`: the app's look as classes (values from `ios/HealthSync/Support/Theme.swift`, `Components.swift` and the
  review screenshots). Home: `k-home`, `k-pill k-fill|k-outline|k-grey`, `k-pair`, `k-link`. Sheets: `k-sheet`, `k-nav`,
  `k-done`, `k-glass`, `k-back`, `k-plain`, `k-plain-head`, `k-bullets`, `k-sec`, `k-head`, `k-card`, `k-row`,
  `k-indent`, `k-foot`, `k-sw on|ink`, `k-tick`, `k-ok`, `k-chip`, `k-black`, `k-red`.
  Wrap whatever you add or change in `k-new`: a dashed outline shows the owner what moved.
- `screens/*.dc.html`: the app today, one file per screen, real wording. Each names the review screenshot it matches.
- `scripts/mockup/new-mockup.py`: builds a page (top row: the real app today; bottom row: the editable proposal) without hand-writing markup.
- The canvas's "Kit" page shows each real screenshot above its kit drawing: drift is visible at a glance.

## Recipe (aim: a few minutes, a few thousand tokens)
1. `python3 scripts/ci/review-shots.py main <out>/shots` (the latest real screens).
2. `get_artifact` the slug (version), then `read_file` `project/canvas.json` and save it to `<out>/current.json`.
3. Compare each kit screen you'll use with its screenshot. If they differ (the app changed since), fix the kit screen
   first: proposals start from the kit drawing, so a stale kit gives a wrong proposal.
4. `python3 scripts/mockup/new-mockup.py <out> <page-id> "<short name>" <screens…> --into <out>/current.json --shots <out>/shots`
   Screens: only the ones the change touches. A screen the kit lacks: `new:<name>` (draw it with kit classes).
5. `upload_asset` the screenshots it prints (one call), then `new-mockup.py --set-shots <out> <file>=<url> …`.
   The "today" row is then the real app, never a drawing.
6. Edit ONLY the printed "proposed" files: small edits, real wording, `k-new` on changes. No scripts or tweaks unless
   the change is about behaviour.
7. `publish_files` (mode `patch`, `base_version` from step 2) with exactly the files the script printed.
8. Send the owner `https://claude.ai/artifact/41V6ZxKSKPSt13S1F9dr3v#page-<page-id>` and the one or two decisions you
   need. Their comments come back to the session: `read_comments`, change the proposed files, republish.
9. Once the owner OKs it, build. When it ships, in the same PR: `new-mockup.py --to-kit <proposed file> <screen>` for
   each changed screen, set its "Matches review-…" comment, and make sure ios-ci takes that review screenshot.

Don't render or screenshot the mockup to check it unless something looks off: the owner's review is the check. The
mockup is an imitation (fonts, spacing, scrolling can differ); the real screenshots before merge stay the final check.
