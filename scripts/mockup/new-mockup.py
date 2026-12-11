#!/usr/bin/env python3
"""Add a design-mockup page to the KROK mockups canvas, built from the kit in design/mockups. See design/mockups/README.md.

Usage:
  python3 scripts/mockup/new-mockup.py <out folder> <page-id> "<page name>" <screen> [<screen> ...] [--into <canvas.json>]
  screens: the kit's screens (file names in design/mockups/screens without .dc.html), or new:<name> for a screen the kit
  doesn't have yet (a blank sheet to draw on).
  --into: the canvas's current project/canvas.json, saved to disk; the new page is added to it. Without it, a new index.
  --shots: a folder of the latest real screenshots (scripts/ci/review-shots.py main <folder>). The "today" row then shows
  the real screenshot named in each kit screen's "Matches review-..." comment, not the kit drawing. Upload the printed
  images with upload_asset, then: new-mockup.py --set-shots <out> <file>=<url> ...
  python3 scripts/mockup/new-mockup.py --to-kit <approved .dc.html> <screen>   saves a shipped screen back into the kit.

Writes <out>/project/canvas.json and, per screen, two artboards in <out>/project/<page-id>/: the app today (top row,
untouched) and an editable copy (bottom row, "proposed"), the only thing to edit. Prints what to edit and to publish.
"""
import json
import os
import re
import sys
from datetime import datetime, timezone

KIT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "design", "mockups")
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
BLANK = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
/*KIT*/
</style>
</helmet>
<div class="k-phone k-sheet">
<div class="k-nav"><span></span><span class="k-nav-title">{title}</span><button class="k-done">Done</button></div>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":390,"height":844}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
"""


def kit_css():
    """The kit's style sheet on a few lines (comments dropped), so each artboard's <helmet> stays short."""
    css = re.sub(r"/\*.*?\*/", "", open(os.path.join(KIT, "kit.css")).read(), flags=re.S)
    return "\n".join(line.strip() for line in css.splitlines() if line.strip())


SHOT_BOARD = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{title} today</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{{margin:0}}
</style>
</helmet>
<div style="width: 390px; height: {h}px; background: #fff">
<img src="SHOT:{file}" alt="{title} in the app today (real screenshot)" style="display: block; width: 390px; height: {h}px">
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":390,"height":{h}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
"""


def set_shots(out, pairs):
    """Puts each uploaded screenshot's url (from upload_asset) into the today boards that name it."""
    urls = dict(p.split("=", 1) for p in pairs)
    for url in urls.values():
        if not re.fullmatch(r"/_blob/[A-Za-z0-9_-]+", url):
            sys.exit(f"Not an upload url: {url}")
    done = 0
    for root, _, names in os.walk(os.path.join(out, "project")):
        for n in names:
            if n.startswith("today-") and n.endswith(".dc.html"):
                path = os.path.join(root, n)
                src = open(path).read()
                new = re.sub(r'SHOT:([\w.-]+)', lambda m: urls.get(m[1], m[0]), src)
                if new != src:
                    open(path, "w").write(new)
                    done += 1
    print(f"Filled {done} today board(s).")


def to_kit(path, screen):
    """Saves an approved, shipped screen back into the kit: the kit's style sheet becomes the placeholder again and the
    change marks (k-new) go."""
    if not ID.fullmatch(screen):
        sys.exit(f"Bad screen name: {screen}")
    src = open(path).read()
    src = re.sub(r"(<helmet>\s*<style>).*?(</style>)", r"\1\n/*KIT*/\n\2", src, count=1, flags=re.S)
    src = re.sub(r'\s*\bk-new\b', "", src).replace('class=""', "").replace('class=" ', 'class="')
    dest = os.path.join(KIT, "screens", screen + ".dc.html")
    with open(dest, "w") as f:
        f.write(src)
    print(f"Saved {os.path.normpath(dest)}")


def main():
    args = sys.argv[1:]
    if args[:1] == ["--to-kit"]:
        if len(args) != 3:
            sys.exit("usage: new-mockup.py --to-kit <approved .dc.html file> <screen name>")
        return to_kit(args[1], args[2])
    if args[:1] == ["--set-shots"]:
        return set_shots(args[1], args[2:])
    shots = None
    if "--shots" in args:
        i = args.index("--shots")
        shots = args[i + 1]
        del args[i:i + 2]
    into = None
    if "--into" in args:
        i = args.index("--into")
        into = args[i + 1]
        del args[i:i + 2]
    if len(args) < 4:
        sys.exit(__doc__)
    out, page, page_name, screens = args[0], args[1], args[2], args[3:]
    if not ID.fullmatch(page):
        sys.exit(f"Bad page id: {page} (lower case letters, digits, -)")
    css = kit_css()
    folder = os.path.join(out, "project", page)
    os.makedirs(folder, exist_ok=True)

    if into:
        canvas = json.load(open(into))
    else:
        canvas = {"v": 3, "createdOnFiles": {"v": 1, "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")},
                  "title": "KROK mockups", "launch": {"view": "canvas"}, "pages": [], "boards": {}, "order": [],
                  "notes": {}, "designSystems": []}
    if any(p["id"] == page for p in canvas.get("pages", [])):
        sys.exit(f"Page {page} already exists on the canvas: pick another id.")
    canvas.setdefault("pages", []).append({"id": page, "name": page_name})
    canvas["launch"] = {"view": "canvas", "page": page}

    files, today_row, proposed, uploads = ["project/canvas.json"], [], [], []
    for screen in screens:
        new = screen.startswith("new:")
        name = screen[4:] if new else screen
        if not ID.fullmatch(name):
            sys.exit(f"Bad screen name: {name}")
        src = BLANK.format(title=name.replace("-", " ").capitalize()) if new else open(os.path.join(KIT, "screens", name + ".dc.html")).read()
        src = src.replace("/*KIT*/", css)
        h = int(re.search(r'"height":(\d+)', src).group(1))
        shot = re.search(r"Matches (review-[\w-]+)", src)
        shot_file = shot and shots and os.path.join(shots, shot[1] + ".jpg")
        for kind in ([] if new else ["today"]) + ["proposed"]:
            rel = f"{page}/{name}.dc.html" if kind == "proposed" else f"{page}/today-{name}.dc.html"
            body, bh = src, h
            if kind == "today" and shot_file and os.path.exists(shot_file):
                bh = 848  # the screenshots are 460 x 1000
                body = SHOT_BOARD.format(title=name, h=bh, file=os.path.basename(shot_file))
                uploads.append(os.path.abspath(shot_file))
            with open(os.path.join(out, "project", rel), "w") as f:
                f.write(body)
            (proposed if kind == "proposed" else today_row).append((rel, name, bh))
            files.append("project/" + rel)

    col = {name: i * 470 for i, name in enumerate(dict.fromkeys(n for _, n, _ in proposed))}
    tall = max(h for _, _, h in today_row + proposed)
    row2 = tall + 420 if today_row else 0
    for rel, name, h in today_row:
        canvas["boards"][rel] = {"x": col[name], "y": 0, "w": 390, "h": h, "title": f"{name.replace('-', ' ').capitalize()} — real app", "page": page}
        canvas["order"].append(rel)
    for rel, name, h in proposed:
        canvas["boards"][rel] = {"x": col[name], "y": row2, "w": 390, "h": h, "title": f"{name.replace('-', ' ').capitalize()} — proposed", "page": page}
        canvas["order"].append(rel)
    width = max(600, len(col) * 470 - 80)
    if today_row:
        canvas["notes"][f"{page}-today"] = {"x": 0, "y": -300, "text": "Top: the real app today (for reference)", "kind": "title1", "maxW": width, "page": page}
    canvas["notes"][f"{page}-proposed"] = {"x": 0, "y": row2 - 300, "text": "Bottom: the proposed change (review and comment here)" if today_row else "The proposed screens (review and comment here)", "kind": "title1", "maxW": width, "page": page}

    with open(os.path.join(out, "project", "canvas.json"), "w") as f:
        json.dump(canvas, f, indent=1, ensure_ascii=False)
    if uploads:
        print("Upload these with upload_asset (one call), then run --set-shots <out> <file name>=<url> for each:")
        for u in uploads:
            print(f"  {u}")
    print("Edit only these (the proposed screens):")
    for rel, name, _ in proposed:
        print(f"  {os.path.join(out, 'project', rel)}")
    print("Then publish_files (mode patch), each as = its path below, path = <out>/<that path>:")
    for p in files:
        print(f"  {p}")


if __name__ == "__main__":
    main()
