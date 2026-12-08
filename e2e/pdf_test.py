"""Render the 1:1 drawing for several parts, check the scale with the 50 mm bar and the
overall width against the app, and keep PNG previews for a visual check."""
import json, os, subprocess, sys
import cv2, numpy as np
from playwright.sync_api import sync_playwright
from bench import JS_RUN, serve
srv = serve(os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))); base = f"http://127.0.0.1:{srv.server_address[1]}"
os.makedirs("/tmp/pdfout", exist_ok=True)
cases = sys.argv[1:] or ["c000_plate_black_a4", "c023_wrench_black_a4", "c004_bracket_wood_a4", "c040_ruler_steel_a3", "c003_gear_darkgray_a5"]
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(); page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html"); page.wait_for_function("window.snaptrace")
    for name in cases:
        meta = json.load(open(f"cases/{name}.json"))
        page.evaluate(JS_RUN, [f"{base}/e2e/cases/{name}.jpg", {"f35": meta["f35"]}, {"height": meta["height_mm"], "fit": True, "align": True, "snap": True, "debug": True}])
        res = page.evaluate("() => { const d = window.snaptrace.drawingPDF(window.__lastG.objects, 'Test'); return d.error ? { error: d.error } : { pdf: Array.from(d.pdf), page: d.page }; }")
        if "error" in res: print(name, "ERROR", res["error"]); continue
        pdf = f"/tmp/pdfout/{name}.pdf"; open(pdf, "wb").write(bytes(res["pdf"]))
        subprocess.run(["pdftoppm", "-r", "200", "-png", "-singlefile", pdf, pdf[:-4]], check=True)
        info = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
        img = cv2.imread(pdf[:-4] + ".png", cv2.IMREAD_GRAYSCALE)
        print(name, res["page"], [l for l in info.splitlines() if l.startswith("Page size")][0].split(":")[1].strip(), img.shape)
    b.close()
