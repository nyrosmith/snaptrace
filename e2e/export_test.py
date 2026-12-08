"""Check the generated marker PDFs and the SVG/DXF export.

PDF: rasterise at 300 dpi, detect markers, compare against the layout (must
match within a fraction of a pixel, scale 300/25.4 px/mm).
SVG/DXF: run one synthetic case, export, parse with ezdxf / xml and compare
extents with the reported object size.
"""
import json
import os
import subprocess
import tempfile
import xml.etree.ElementTree as ET

import cv2
import ezdxf
import numpy as np
from playwright.sync_api import sync_playwright

from bench import JS_RUN, serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
tmp = tempfile.mkdtemp()
ok = True
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html")
    page.wait_for_function("window.snaptrace")
    page.evaluate("() => window.snaptrace.cvReady")
    for key in ["a5", "a4", "a3", "letter"]:
        data = page.evaluate("(k) => Array.from(window.snaptrace.sheetPDF(k))", key)
        layout = page.evaluate("(k) => { const L = window.snaptrace.layoutFor(k); return { markers: [...L.markers.entries()], w: L.fmt.w, h: L.fmt.h }; }", key)
        pdf = os.path.join(tmp, f"{key}.pdf")
        open(pdf, "wb").write(bytes(data))
        info = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
        subprocess.run(["pdftoppm", "-r", "300", "-gray", "-png", pdf, os.path.join(tmp, key)], check=True)
        png = [f for f in os.listdir(tmp) if f.startswith(key) and f.endswith(".png")][0]
        img = cv2.imread(os.path.join(tmp, png), cv2.IMREAD_GRAYSCALE)
        det = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50))
        corners, ids, _ = det.detectMarkers(img)
        found = {int(i): c.reshape(4, 2) for i, c in zip(ids.ravel(), corners)} if ids is not None else {}
        k = 300 / 25.4
        errs = []; signed = []
        for mid, q in layout["markers"]:
            if mid in found:
                # pixel-centre convention: an edge at mm*k lies at mm*k - 0.5
                d = found[mid] - (np.array(q) * k - 0.5); errs.append(np.abs(d).max()); signed.append(d)
        size = [l for l in info.splitlines() if l.startswith("Page size")][0]
        good = len(found) == 8 and max(errs) < 1.0
        ok &= good
        sd = np.concatenate(signed); print('   signed mean dx %.2f dy %.2f px' % (sd[:,0].mean(), sd[:,1].mean()))
        print(f"PDF {key:6s} markers {len(found)}/8  max corner err {max(errs) if errs else -1:.2f} px  {size}  {'OK' if good else 'FAIL'}")

    name = "c000_plate_black_a4"
    meta = json.load(open(f"cases/{name}.json"))
    r = page.evaluate(JS_RUN, [f"{base}/e2e/cases/{name}.jpg", {"f35": meta["f35"]}, {"height": meta["height_mm"]}])
    svg = page.evaluate("(objs) => window.snaptrace.toSVG(objs)", r["objects"])
    dxf = page.evaluate("(objs) => window.snaptrace.toDXF(objs)", r["objects"])
    open(os.path.join(tmp, "o.svg"), "w").write(svg)
    open(os.path.join(tmp, "o.dxf"), "w", newline="").write(dxf)
    root_el = ET.fromstring(svg)
    print("SVG", root_el.attrib["width"], root_el.attrib["height"], "paths", len(root_el.findall("{http://www.w3.org/2000/svg}path")))
    doc = ezdxf.readfile(os.path.join(tmp, "o.dxf"))
    ents = list(doc.modelspace())
    pts = np.array([(v.dxf.location.x, v.dxf.location.y) for e in ents for v in e.vertices])
    ext = pts.max(0) - pts.min(0)
    print("DXF", doc.dxfversion, "entities", len(ents), [e.dxf.layer for e in ents], "extent %.2f x %.2f" % tuple(ext),
          "closed", all(e.is_closed for e in ents))
    o = r["objects"][0]
    bb = (o["bbox"][2] - o["bbox"][0], o["bbox"][3] - o["bbox"][1])
    good = abs(ext[0] - bb[0]) < 0.01 and abs(ext[1] - bb[1]) < 0.01
    ok &= good
    print("DXF extent matches bbox:", good)
    b.close()
print("ALL OK" if ok else "FAILURES")
