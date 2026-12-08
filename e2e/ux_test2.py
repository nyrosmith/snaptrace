"""New UX features: empty state, error view with markers, measuring hole centres,
table hover/click, settings persistence, keyboard zoom, toolbar on a phone."""
import json
import os

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

from bench import serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
case = "c000_plate_black_a4"  # 80 x 40 plate, two round holes 50 mm apart
meta = json.load(open(f"cases/{case}.json"))
TO_SCREEN = """([x, y]) => {
  const st = window.__state, A = st.A, vs = window.__vs, r = document.getElementById('view').getBoundingClientRect();
  const s = 1 / (st.G.scale || 1), [cx, cy] = st.G.scaleCenter || [0, 0];
  const d = [cx + (x - cx) * s, cy + (y - cy) * s];
  return [r.left + vs.tx + (d[0] - A.rect.x0) * A.ppm * vs.scale, r.top + vs.ty + (d[1] - A.rect.y0) * A.ppm * vs.scale];
}"""


def ready(page):
    page.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'", timeout=60000)


def loaded(page):
    page.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=60000)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1400, "height": 900})
    page = ctx.new_page()
    page.on("pageerror", lambda e: print("[pageerror]", e))
    page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html"); ready(page)
    page.screenshot(path="shots/ux2-empty.png")

    # error: photo with only two markers cut off -> photo view with markers
    img = cv2.imread(f"cases/{case}.jpg")
    h, w = img.shape[:2]
    img[: h // 2] = 90  # cover the upper half (and its markers)
    img[h // 2:, : w // 2] = 90
    cv2.imwrite("/tmp/partial.jpg", img)
    page.set_input_files("#file", "/tmp/partial.jpg")
    page.wait_for_function("document.querySelector('.msg.err') || document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=60000)
    page.wait_for_timeout(300)
    print("partial photo:", page.inner_text("#msgs").replace("\n", " | "))
    page.screenshot(path="shots/ux2-partial.png")

    # measuring hole centres
    page.set_input_files("#file", f"cases/{case}.jpg"); loaded(page)
    page.select_option("#optThick", "height"); page.fill("#optHeight", str(meta["height_mm"])); page.wait_for_timeout(500)
    holes = page.evaluate("() => window.__state.G.objects[0].holes.map(h => { let x = 0, y = 0; for (const p of h) { x += p[0]; y += p[1]; } return [x / h.length, y / h.length]; })")
    page.click("#btnMeasure")
    for hc in holes:
        xy = page.evaluate(TO_SCREEN, [hc[0] + 1.0, hc[1] - 0.8])  # click a bit off-centre inside the hole
        page.mouse.click(*xy); page.wait_for_timeout(100)
    print("measure bar:", page.inner_text("#measureText"), "| table holes:", page.inner_text("#objTable tbody").replace("\n", " ").replace("\t", " "))
    page.screenshot(path="shots/ux2-measure.png")
    page.keyboard.press("Escape")
    # table hover + click zooms
    page.hover("#objTable tbody tr"); page.wait_for_timeout(100)
    before = page.evaluate("() => window.__vs.scale")
    page.click("#objTable tbody tr td.num >> nth=0"); page.wait_for_timeout(200)
    print("row click zoom:", round(before, 3), "->", round(page.evaluate("() => window.__vs.scale"), 3))
    # keyboard zoom
    page.mouse.click(5, 5)
    s0 = page.evaluate("() => window.__vs.scale"); page.keyboard.press("+"); s1 = page.evaluate("() => window.__vs.scale")
    page.keyboard.press("0"); s2 = page.evaluate("() => window.__vs.scale")
    print("keys + / 0:", round(s0, 3), round(s1, 3), round(s2, 3))
    # persistence
    page.select_option("#sheetFormat", "a3"); page.fill("#optOffset", "0.3")
    page.reload(); ready(page)
    print("persisted:", page.input_value("#sheetFormat"), page.input_value("#optOffset"), page.input_value("#optThick"))
    page.evaluate("() => localStorage.clear()")
    ctx.close()

    # phone: toolbar and measure bar
    ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    page = ctx.new_page(); page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html"); ready(page)
    page.set_input_files("#file", f"cases/{case}.jpg"); loaded(page)
    page.click("#btnMeasure"); page.wait_for_timeout(800)
    page.locator(".viewer").screenshot(path="shots/ux2-mobile-measure.png")
    ctx.close()
    b.close()
