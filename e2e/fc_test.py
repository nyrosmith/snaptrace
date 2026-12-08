"""Generate .FCStd files in the browser and open them with FreeCAD (freecadcmd).

Checks per sketch: shape present without recompute, all wires closed, sketch solves,
face area (outer minus holes) equals the area reported by the app.
Usage: python3 fc_test.py /opt/fc/bin/freecadcmd [more freecadcmd binaries]
"""
import json
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

from bench import JS_RUN, serve

OUT = "/tmp/fcout"
os.makedirs(OUT, exist_ok=True)
root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
cases = ["c000_plate_black_a4", "c023_wrench_black_a4", "c003_gear_darkgray_a5", "c002_wrench_lightgray_a4"]
expected = {}
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html")
    page.wait_for_function("window.snaptrace")
    for name in cases:
        meta = json.load(open(f"cases/{name}.json"))
        r = page.evaluate(JS_RUN, [f"{base}/e2e/cases/{name}.jpg", {"f35": meta["f35"]}, {"height": meta["height_mm"], "simplify": 0.05}])
        data = page.evaluate("""async (objs) => Array.from(new Uint8Array(await window.snaptrace.toFCStd(objs, 'Test').arrayBuffer()))""", r["objects"])
        open(f"{OUT}/{name}.FCStd", "wb").write(bytes(data))
        expected[name] = [o["area"] for o in r["objects"]]
    b.close()
json.dump(expected, open(f"{OUT}/expected.json", "w"))

check = r'''
import FreeCAD as App, Part, json, os
exp = json.load(open("/tmp/fcout/expected.json"))
print("FreeCAD", ".".join(App.Version()[:3]))
for name, areas in exp.items():
    doc = App.openDocument(f"/tmp/fcout/{name}.FCStd")
    sks = sorted([o for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"], key=lambda o: o.Name)
    shape_ok = all(not s.Shape.isNull() and len(s.Shape.Edges) == len(s.Geometry) for s in sks)
    doc.recompute()
    res = []
    for s, a in zip(sks, sorted(areas, reverse=True)):
        closed = all(w.isClosed() for w in s.Shape.Wires)
        face = Part.makeFace(s.Shape.Wires, "Part::FaceMakerBullseye")
        res.append((len(s.Geometry), closed, s.solve(), round(face.Area, 2), round(a, 2)))
    ok = shape_ok and len(sks) == len(areas) and all(c and sol == 0 and abs(fa - a) < 0.01 * a + 0.5 for _, c, sol, fa, a in res)
    print(f"{name:30s} sketches {len(sks)} shape_on_open {shape_ok} {'OK' if ok else 'FAIL'}  (segments, closed, solve, face area, app area): {res[:3]}")
    App.closeDocument(doc.Name)
'''
open(f"{OUT}/check.py", "w").write(check)
for fc in sys.argv[1:]:
    out = subprocess.run([fc, "-c", f"exec(open('{OUT}/check.py').read())"], capture_output=True, text=True, timeout=300)
    print("\n".join(l for l in (out.stdout + out.stderr).splitlines() if not l.startswith(("(C)", "FreeCAD is"))))
