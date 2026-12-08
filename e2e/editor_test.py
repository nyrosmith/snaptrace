"""Editor through the real UI: drag a corner, convert a line to an arc and back,
delete an element, undo/redo; then the FreeCAD export of the edited part must still
be a closed, solvable sketch. Also checks the gear toggle and screenshots."""
import json
import os
import subprocess

from playwright.sync_api import sync_playwright

from bench import serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
SCREEN = """(p) => { const r = document.getElementById('view').getBoundingClientRect(); const q = editScreen(p); return [r.left + q[0], r.top + q[1]]; }"""


def area(page):
    return page.evaluate("() => window.__state.G.objects[0].area")


with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1400, "height": 950})
    page.on("pageerror", lambda e: print("[pageerror]", e))
    page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html")
    page.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'")
    page.set_input_files("#file", "cases/c000_plate_black_a4.jpg")
    page.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')")
    page.select_option("#optThick", "height"); page.fill("#optHeight", "2"); page.wait_for_timeout(500)
    a0 = area(page)
    page.click("#btnEdit"); page.wait_for_timeout(200)
    # drag the first corner 5 mm outwards (screen direction away from the centroid)
    prims = page.evaluate("() => window.__state.G.objects[0].outer.prims")
    corner = prims[0]["b"]
    cx = sum(q["a"][0] for q in prims) / len(prims); cy = sum(q["a"][1] for q in prims) / len(prims)
    d = ((corner[0] - cx) ** 2 + (corner[1] - cy) ** 2) ** 0.5
    target = [corner[0] + (corner[0] - cx) / d * 5, corner[1] + (corner[1] - cy) / d * 5]
    s0 = page.evaluate(SCREEN, corner); s1 = page.evaluate(SCREEN, target)
    page.mouse.move(*s0); page.mouse.down(); page.mouse.move((s0[0] + s1[0]) / 2, (s0[1] + s1[1]) / 2, steps=5); page.mouse.move(*s1, steps=5); page.mouse.up()
    a1 = area(page)
    print(f"drag corner: area {a0:.1f} -> {a1:.1f}")
    page.screenshot(path="shots/edit-1-drag.png")
    # select the longest line by clicking its middle, convert to arc
    prims = page.evaluate("() => window.__state.G.objects[0].outer.prims")
    k = max(range(len(prims)), key=lambda i: ((prims[i]["a"][0] - prims[i]["b"][0]) ** 2 + (prims[i]["a"][1] - prims[i]["b"][1]) ** 2) if prims[i]["t"] == "line" else -1)
    mid = [(prims[k]["a"][0] + prims[k]["b"][0]) / 2, (prims[k]["a"][1] + prims[k]["b"][1]) / 2]
    page.mouse.click(*page.evaluate(SCREEN, mid)); page.wait_for_timeout(100)
    print("selected:", page.inner_text("#editText"))
    page.click("#editConvert"); page.wait_for_timeout(100)
    print("after convert:", page.inner_text("#editText"), "| kinds", [q["t"][0] for q in page.evaluate("() => window.__state.G.objects[0].outer.prims")])
    page.screenshot(path="shots/edit-2-arc.png")
    page.click("#editUndo"); page.wait_for_timeout(100)
    print("undo:", [q["t"][0] for q in page.evaluate("() => window.__state.G.objects[0].outer.prims")], f"area {area(page):.1f}")
    page.click("#editRedo"); page.wait_for_timeout(100)
    print("redo:", [q["t"][0] for q in page.evaluate("() => window.__state.G.objects[0].outer.prims")])
    page.click("#editUndo")
    # delete a line: the neighbours meet at their intersection
    prims = page.evaluate("() => window.__state.G.objects[0].outer.prims")
    m2 = [(prims[1]["a"][0] + prims[1]["b"][0]) / 2, (prims[1]["a"][1] + prims[1]["b"][1]) / 2]
    page.mouse.click(*page.evaluate(SCREEN, m2)); page.wait_for_timeout(100)
    page.keyboard.press("Delete"); page.wait_for_timeout(100)
    print("after delete:", len(page.evaluate("() => window.__state.G.objects[0].outer.prims")), "elements", f"area {area(page):.1f}")
    page.keyboard.press("Control+z"); page.wait_for_timeout(100)
    print("ctrl+z:", len(page.evaluate("() => window.__state.G.objects[0].outer.prims")), "elements", f"area {area(page):.1f}")
    print("table:", page.inner_text("#objTable tbody").replace("\n", " ").replace("\t", " "))
    # export edited result to FreeCAD and check
    data = page.evaluate("async () => Array.from(new Uint8Array(await toFCStd(selectedObjects(), 'E').arrayBuffer()))")
    open("/tmp/edited.FCStd", "wb").write(bytes(data))
    # gear toggle
    page.keyboard.press("Escape"); page.keyboard.press("Escape")
    page.set_input_files("#file", "cases_gear/g004_g17m25_wood.jpg")
    page.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')")
    page.wait_for_timeout(300)
    print("gear row:", page.inner_text("#objTable tbody").replace("\n", " | "))
    page.check("input.gear"); page.wait_for_timeout(600)
    print("gear ideal:", page.inner_text("#objTable tbody").replace("\n", " | "))
    page.screenshot(path="shots/gear-ideal.png")
    b.close()

chk = """
import FreeCAD as App, Part
doc = App.openDocument('/tmp/edited.FCStd'); doc.recompute()
s = doc.Objects[0]
print('FreeCAD edited: closed', all(w.isClosed() for w in s.Shape.Wires), 'solve', s.solve(), 'area', round(Part.makeFace(s.Shape.Wires, 'Part::FaceMakerBullseye').Area, 1), [type(g).__name__ for g in s.Geometry])
"""
open("/tmp/chk_edit.py", "w").write(chk)
o = subprocess.run(["/opt/fc10/bin/freecadcmd", "-c", "exec(open('/tmp/chk_edit.py').read())"], capture_output=True, text=True, timeout=200)
print([l for l in o.stdout.splitlines() if l.startswith("FreeCAD edited")])
