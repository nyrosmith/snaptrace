"""Drive the known-length calibration through the real UI: pick two points with the
mouse (and with touch on a phone layout), enter the length, check the result."""
import json
import os
import sys

from playwright.sync_api import sync_playwright

from bench import serve, known_length, truth_geom

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
name = sys.argv[1] if len(sys.argv) > 1 else "c013_block_black_a4"
meta = json.load(open(f"cases/{name}.json"))
kl = known_length(truth_geom(meta))
C = meta["camera_mm"]; D = -C[2]; hh = meta["height_mm"]
clicks = [[C[0] + (p[0] - C[0]) * D / (D - hh), C[1] + (p[1] - C[1]) * D / (D - hh)] for p in (kl["p1"], kl["p2"])]

with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp, mobile in [("desktop", {"width": 1400, "height": 900}, False), ("mobile", {"width": 390, "height": 844}, True)]:
        ctx = b.new_context(viewport=vp, device_scale_factor=2 if mobile else 1, is_mobile=mobile, has_touch=mobile)
        page = ctx.new_page()
        page.on("pageerror", lambda e: print("[pageerror]", e))
        page.goto(base + "/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html")
        page.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'", timeout=60000)
        page.set_input_files("#file", f"cases/{name}.jpg")
        page.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=60000)
        before = page.inner_text("#objTable tbody")
        page.select_option("#optThick", "known")
        page.click("#btnPick")
        page.wait_for_timeout(1500)
        page.screenshot(path=f"shots/calib-{label}-0-picking.png")
        # convert sheet mm to page coordinates with the viewer transform
        for q in clicks:
            xy = page.evaluate("""([x, y]) => {
              const A = window.__state.A, vs = window.__vs, r = document.getElementById('view').getBoundingClientRect();
              return [r.left + vs.tx + (x - A.rect.x0) * A.ppm * vs.scale, r.top + vs.ty + (y - A.rect.y0) * A.ppm * vs.scale];
            }""", q)
            if mobile:
                page.evaluate("() => { window.__ev = []; document.getElementById('stage').addEventListener('pointerup', e => window.__ev.push([e.clientX, e.clientY, e.pointerType]), { once: true }); }")
                page.touchscreen.tap(xy[0], xy[1])
                page.wait_for_timeout(100)
                print("   tap", [round(v, 1) for v in xy], page.evaluate("() => window.__ev"), page.evaluate("() => [window.scrollY, window.__vs.tx, window.__vs.ty, window.__vs.scale]"))
            else:
                page.mouse.click(xy[0], xy[1])
            page.wait_for_timeout(150)
        page.fill("#pickLen", f"{kl['length']:.2f}")
        page.wait_for_timeout(3000)
        print("   dbg", page.evaluate("() => [document.getElementById('optKnown').value, document.getElementById('optThick').value, JSON.stringify(window.snaptrace.readOpts().calib)]"))
        print(label, "| before:", before.replace("\n", " ").replace("\t", " "))
        print(label, "| after: ", page.inner_text("#objTable tbody").replace("\n", " ").replace("\t", " "))
        print(label, "| hint:  ", page.inner_text("#knownHint"))
        print(label, "| calib: ", page.evaluate("() => JSON.stringify(window.__state.calib)"), "clicks", [[round(v, 2) for v in c] for c in clicks])
        page.locator(".viewer").scroll_into_view_if_needed()
        page.screenshot(path=f"shots/calib-{label}-1-done.png", full_page=not mobile)
        ctx.close()
    b.close()
truth = truth_geom(meta).minimum_rotated_rectangle
print("truth height", hh, "known length", round(kl["length"], 2))
