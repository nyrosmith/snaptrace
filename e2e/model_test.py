"""FreeCAD models from the app: fully constrained sketches, extrusion, body from top and side
view, receptacle. Writes .FCStd files and checks them with freecadcmd.
Usage: python3 model_test.py /path/to/freecadcmd [more freecadcmd binaries]"""
import glob
import json
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

from bench import serve

OUT = "/tmp/model_out"
os.makedirs(OUT, exist_ok=True)
for f in glob.glob(f"{OUT}/*.FCStd"):
    os.remove(f)
root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
here = os.path.basename(os.path.dirname(os.path.abspath(__file__)))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
app = os.environ.get("SNAPTRACE_APPDIR", "dist")

JS = """
async ([tops, sides, opts, variants, title]) => {
  await window.snaptrace.cvReady;
  const load = async url => {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    return { img: c.getContext('2d').getImageData(0, 0, c.width, c.height), exif: null };
  };
  const r = await window.snaptrace.runMulti(await Promise.all(tops.map(load)), opts, await Promise.all(sides.map(load)));
  const out = { areas: r.objects.map(o => o.area), size: r.objects.map(o => o.size), side: r.side && r.side.objects.map(o => o.size), turned: r.turned, files: {} };
  for (const [name, v] of Object.entries(variants)) {
    const o = { ...v };
    if (o.body === 'side') { const sp = window.snaptrace.sideProfile(r.side.objects[0], false, false); o.side = { outline: sp.outline, height: sp.height }; o.height = sp.height; }
    if (o.body === 'turned') o.turned = { profile: r.turned.profile, axisHeight: r.turned.axisHeight, axisY: r.turned.axisY, x0: r.turned.x0 };
    const blob = window.snaptrace.toFCStd(r.objects, title, o);
    out.files[name] = Array.from(new Uint8Array(await blob.arrayBuffer()));
  }
  return out;
}
"""

jobs = []
for g in sorted({os.path.basename(p).split("_")[0] for p in glob.glob("cases_side/*.json")}):
    top = glob.glob(f"cases_side/{g}_top_*.jpg")[0]; side = glob.glob(f"cases_side/{g}_side_*.jpg")[0]
    mt = json.load(open(top[:-4] + ".json")); ms = json.load(open(side[:-4] + ".json"))
    H = mt["height_mm"]
    expect_side = None
    if "block" in top:
        expect_side = 60 * 40 * 30 - 3.14159265 * 25 * 30
    else:
        expect_side = 70 * 24 * 8 + 30 * 24 * 8
    jobs.append((g, [top], [side], {"fit": True, "snap": True, "align": True, "height": H, "thick": "height", "body": "side"},
                 {"side": {"dims": True, "body": "side"}, "extrude": {"dims": True, "body": "extrude", "height": H},
                  "recept": {"dims": True, "receptacle": {"wall": 5, "floor": 3, "depth": H}}},
                 {"side": expect_side, "extrude": None}))
names = ["c000_plate_black_a4", "c002_wrench_lightgray_a4", "c004_bracket_wood_a4", "c016_wrench_red_a3", "c003_gear_darkgray_a5", "c010_gear_yellow_a4", "c025_bracket_lightgray_a4", "c037_wrench_wood_a4"]
if os.environ.get("ALL"):  # every synthetic case
    names = sorted(os.path.basename(p)[:-5] for p in glob.glob("cases/c*.json"))
for name in names:
    m = json.load(open(f"cases/{name}.json"))
    jobs.append((name, [f"cases/{name}.jpg"], [], {"fit": True, "snap": True, "align": True, "height": m["height_mm"], "thick": "height"},
                 {"dims": {"dims": True}, "extrude": {"dims": True, "body": "extrude", "height": 5}}, {}))

expected = {}
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    page.on("console", lambda m: m.type == "error" and print("  [console]", m.text))
    page.goto(f"{base}/{app}/index.html")
    page.wait_for_function("window.snaptrace", timeout=120000)
    for name, tops, sides, opts, variants, exp in jobs:
        r = page.evaluate(JS, [[f"{base}/{here}/{t}" for t in tops], [f"{base}/{here}/{s}" for s in sides], opts, variants, name])
        for v, data in r["files"].items():
            open(f"{OUT}/{name}__{v}.FCStd", "wb").write(bytes(data))
        expected[name] = {"areas": r["areas"], "exp": exp, "extrude": variants.get("extrude", {}).get("height", 0)}
        print(f"{name:28s} sizes {[[round(x, 1) for x in s] for s in r['size']]} side {r['side'] and [[round(x, 1) for x in s] for s in r['side']]}")
    b.close()
json.dump(expected, open(f"{OUT}/expected.json", "w"))

check = r'''
import FreeCAD as App, Part, json, glob, os
exp = json.load(open("/tmp/model_out/expected.json"))
print("FreeCAD", ".".join(App.Version()[:3]))
bad = 0
for f in sorted(glob.glob("/tmp/model_out/*.FCStd")):
    name, var = os.path.basename(f)[:-6].split("__")
    d = App.openDocument(f); d.recompute()
    msgs = []
    sketches = [o for o in d.Objects if o.TypeId == "Sketcher::SketchObject"]
    for s in sketches:
        r = s.solve()
        ok = r == 0 and not list(s.ConflictingConstraints) and not list(s.RedundantConstraints) and not s.Shape.isNull() and all(w.isClosed() for w in s.Shape.Wires)
        if not ok: bad += 1
        msgs.append(f"{s.Label}:{'ok' if ok else 'FAIL'} dof {s.DoF}")
    # area of the main sketches against the app
    mains = [s for s in sketches if s.Label.startswith("Umriss")]
    for i, s in enumerate(mains):
        if s.Shape.isNull(): bad += 1; msgs.append("NULL"); continue
        faces = sorted([Part.Face(w) for w in s.Shape.Wires], key=lambda x: -x.Area)
        a = faces[0].Area - sum(x.Area for x in faces[1:])
        ea = exp[name]["areas"][i]
        if abs(a - ea) > 0.01 * ea: bad += 1; msgs.append(f"AREA {a:.1f} vs {ea:.1f}")
    for o in d.Objects:
        if o.TypeId == "PartDesign::Body":
            v = o.Shape.Volume if (not o.Shape.isNull() and o.Shape.isValid()) else -1
            e = exp[name]["exp"].get(var)
            msgs.append(f"{o.Label} vol {v:.0f}" + (f" (soll {e:.0f})" if e else ""))
            if v <= 0 or (e and abs(v - e) > 0.03 * e): bad += 1; msgs.append("BODY FAIL")
            if var == "extrude" and o.Label.startswith("Teil"):
                i = int(o.Label.split()[-1]) - 1 if " " in o.Label else 0
                e2 = exp[name]["areas"][i] * exp[name]["extrude"]
                if abs(v - e2) > 0.015 * e2: bad += 1; msgs.append(f"EXTRUDE FAIL {e2:.0f}")
    print(f"{name:28s} {var:8s} " + "  ".join(msgs))
    App.closeDocument(d.Name)
print("FAILURES", bad)
'''
open(f"{OUT}/check.py", "w").write(check)
for fc in sys.argv[1:]:
    out = subprocess.run([fc, f"{OUT}/check.py"], capture_output=True, text=True).stdout
    print("\n".join(l for l in out.splitlines() if l.startswith(("FreeCAD", "FAIL")) or "__" not in l and ("ok" in l or "FAIL" in l)))
srv.shutdown()
