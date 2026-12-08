"""Exports with fitted lines/arcs/circles: SVG, DXF and FreeCAD must describe the same
geometry as the app. Areas are compared after flattening each format independently.
Usage: python3 fit_export_test.py [freecadcmd ...]"""
import io
import json
import os
import subprocess
import sys

import ezdxf
from ezdxf import path as dxfpath
from shapely.geometry import Polygon
from shapely.ops import unary_union
from svgpathtools import parse_path
import xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright

from bench import JS_RUN, serve

OUT = "/tmp/fitout"
os.makedirs(OUT, exist_ok=True)
root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
cases = ["c000_plate_black_a4", "c008_disc_darkgray_a4", "c023_wrench_black_a4", "c016_wrench_red_a3",
         "c003_gear_darkgray_a5", "c004_bracket_wood_a4", "c037_wrench_wood_a4"]


def rings_area(rings):
    """Even-odd area of closed point rings."""
    polys = [Polygon(r).buffer(0) for r in rings if len(r) >= 3]
    polys.sort(key=lambda p: -p.area)
    acc = polys[0]
    for p in polys[1:]:
        acc = acc.symmetric_difference(p)
    return acc.area


def svg_area(svg):
    rootel = ET.fromstring(svg)
    total = 0
    for el in rootel.iter("{http://www.w3.org/2000/svg}path"):
        p = parse_path(el.attrib["d"])
        rings = [[(s.point(t).real, s.point(t).imag) for s in sub for t in [i / 64 for i in range(64)]] for sub in p.continuous_subpaths()]
        total += rings_area(rings)
    return total


def dxf_area(txt):
    doc = ezdxf.read(io.StringIO(txt, newline=None))
    rings = []
    for e in doc.modelspace():
        pts = [(v.x, v.y) for v in dxfpath.make_path(e).flattening(0.001)]
        rings.append(pts)
    return rings_area(rings)


expected = {}
ok_all = True
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html")
    page.wait_for_function("window.snaptrace")
    for name in cases:
        meta = json.load(open(f"cases/{name}.json"))
        r = page.evaluate(JS_RUN, [f"{base}/e2e/cases/{name}.jpg", {"f35": meta["f35"]}, {"height": meta["height_mm"], "fit": True, "align": True, "snap": True, "debug": True}])
        # objects lose their .prims when crossing into Python; re-export inside the page
        res = page.evaluate("""async () => {
          const objs = window.__lastG.objects;
          return { svg: window.snaptrace.toSVG(objs), dxf: window.snaptrace.toDXF(objs),
                   fc: Array.from(new Uint8Array(await window.snaptrace.toFCStd(objs, 'T').arrayBuffer())),
                   area: objs.map(o => o.area), n: objs.map(o => [o.outer, ...o.holes].map(g => g.prims ? g.prims.length : -1)) };
        }""")
        a_app = res["area"][0] if len(res["area"]) == 1 else sum(res["area"])
        a_svg, a_dxf = svg_area(res["svg"]), dxf_area(res["dxf"])
        good = abs(a_svg - a_app) < 0.002 * a_app + 0.2 and abs(a_dxf - a_app) < 0.002 * a_app + 0.2
        ok_all &= good
        print(f"{name:28s} prims {res['n'][0]}  area app {a_app:9.2f}  svg {a_svg:9.2f}  dxf {a_dxf:9.2f}  {'OK' if good else 'FAIL'}")
        open(f"{OUT}/{name}.FCStd", "wb").write(bytes(res["fc"]))
        open(f"{OUT}/{name}.svg", "w").write(res["svg"])
        open(f"{OUT}/{name}.dxf", "w", newline="").write(res["dxf"])
        expected[name] = res["area"]
    b.close()
json.dump(expected, open(f"{OUT}/expected.json", "w"))

check = r'''
import FreeCAD as App, Part, json
exp = json.load(open("/tmp/fitout/expected.json"))
print("FreeCAD", ".".join(App.Version()[:3]))
for name, areas in exp.items():
    doc = App.openDocument(f"/tmp/fitout/{name}.FCStd")
    sks = sorted([o for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"], key=lambda o: o.Name)
    on_open = all(not s.Shape.isNull() for s in sks)
    doc.recompute()
    out = []
    for s, a in zip(sks, sorted(areas, reverse=True)):
        kinds = {}
        for g in s.Geometry: kinds[type(g).__name__] = kinds.get(type(g).__name__, 0) + 1
        closed = all(w.isClosed() for w in s.Shape.Wires)
        face = Part.makeFace(s.Shape.Wires, "Part::FaceMakerBullseye")
        dof = s.solve()
        cons = {}
        for c in s.Constraints: cons[c.Type] = cons.get(c.Type, 0) + 1
        kinds["cons"] = cons
        out.append((kinds, closed, dof, round(face.Area, 2), round(a, 2)))
    ok = on_open and all(c and d == 0 and abs(fa - a) < 0.002 * a + 0.2 for _, c, d, fa, a in out)
    print(f"{name:28s} {'OK' if ok else 'FAIL'} {out}")
    App.closeDocument(doc.Name)
'''
open(f"{OUT}/check.py", "w").write(check)
for fc in sys.argv[1:]:
    o = subprocess.run([fc, "-c", f"exec(open('{OUT}/check.py').read())"], capture_output=True, text=True, timeout=300)
    print("\n".join(l for l in (o.stdout + o.stderr).splitlines() if l.startswith(("FreeCAD 1", "FreeCAD 2", "c0")) or "Error" in l))
print("SVG/DXF", "ALL OK" if ok_all else "FAILURES")
