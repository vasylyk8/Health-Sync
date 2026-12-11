# KROK mockup kit

Mockups let the owner see and comment on a design change before any app code is written. They live on ONE permanent
canvas, **KROK mockups** (artifact slug `185cbb12-e35e-4988-a1ff-c217133765ed`), one page per design change. Never
create a new canvas: every new canvas costs ~15k tokens of setup text, and the owner would have to find a new link.

## When
- A real design change (new screen, new section, layout or flow change): mockup first, OK from the owner, then build.
- Wording fixes and small tweaks: no mockup; go straight to the screenshot review (AGENTS.md, "Screen changes").
- No artifact tools (Codex, other agents): send a short plain-words plan with box sketches in chat instead.

## What's here
- `kit.css`: the app's look as classes (values from `ios/HealthSync/Support/Theme.swift` and `Components.swift`).
  Home: `k-home`, `k-pill k-fill|k-outline|k-grey`, `k-pair`. Sheets: `k-sheet`, `k-nav`, `k-sec`, `k-head`, `k-card`,
  `k-row`, `k-foot`, `k-sw on` (switch), `k-tick`, `k-check`, `k-ok`, `k-alert`, `k-brand` (Strava orange button).
  Wrap whatever you add or change in `k-new`: a dashed outline shows the owner what moved.
- `screens/*.dc.html`: the app today, one file per screen, with the app's real wording (from `Copy.swift`).
- `scripts/mockup/new-mockup.py`: assembles a page (today row + editable "Proposed" row) without hand-writing markup.

## Recipe (aim: a few minutes, a few thousand tokens)
1. `get_artifact` the slug (version), then `read_file` `project/canvas.json` and save it to `<out>/current.json`.
2. `python3 scripts/mockup/new-mockup.py <out> <page-id> "<short name>" <screens…> --into <out>/current.json`
   Screens: only the ones the change touches. A screen the kit lacks: `new:<name>` (blank sheet; draw it with kit classes).
3. Edit ONLY the printed "proposed" files: small edits to the copied markup, real wording, `k-new` on changes. No
   scripts, tweaks or interactivity unless the change is about behaviour.
4. `publish_files` (mode `patch`, `base_version` from step 1) with exactly the files the script printed.
5. Send the owner `https://claude.ai/artifact/41V6ZxKSKPSt13S1F9dr3v#page-<page-id>` and the one or two decisions you
   need. Their comments come back to the session: read them with `read_comments`, change the proposed files, republish.
6. Once the owner OKs it, build. When the change ships, save each changed screen back into the kit in the same PR:
   `python3 scripts/mockup/new-mockup.py --to-kit <out>/project/<page-id>/<screen>.dc.html <screen>`, then check the
   wording still matches `Copy.swift`. A kit that drifts from the app makes every later "today" row wrong.

Don't render or screenshot the mockup to check it unless something looks off: the owner's review is the check. The
mockup is an imitation (fonts, spacing, scrolling can differ); the real screenshots before merge stay the final check.
