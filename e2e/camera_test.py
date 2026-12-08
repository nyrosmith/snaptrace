"""Live camera with Chromium's fake camera fed from a synthetic photo: marker overlay, status,
shutter, first photo starts a part, second photo adds to it. Also checks that manifest,
icons and service worker are served. Desktop and phone."""
import glob
import os
import tempfile

import cv2
from playwright.sync_api import sync_playwright

from bench import serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
app = os.environ.get("SNAPTRACE_APPDIR", "dist")
photo = sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases_multi/m00_*_v1.jpg")))[0]

# MJPEG stream (Chromium plays it in a loop as the camera)
img = cv2.resize(cv2.imread(photo), (1600, 1200), interpolation=cv2.INTER_AREA)
ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
mj = os.path.join(tempfile.mkdtemp(), "cam.mjpeg")
with open(mj, "wb") as f:
    for _ in range(30):
        f.write(jpg.tobytes())

shots = os.path.join(root, "shots")
os.makedirs(shots, exist_ok=True)
fails = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        fails.append(msg)


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                f"--use-file-for-fake-video-capture={mj}"])
    for name, vp, mobile in (("desk", {"width": 1366, "height": 900}, False), ("mob", {"width": 390, "height": 844}, True)):
        ctx = b.new_context(viewport=vp, device_scale_factor=2 if mobile else 1, is_mobile=mobile, has_touch=mobile,
                            permissions=["camera"])
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
        pg.goto(f"{base}/{app}/index.html")
        pg.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'", timeout=60000)
        if name == "desk":
            for path in ("manifest.json", "sw.js", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-180.png"):
                st = pg.evaluate("async u => (await fetch(u)).status", f"{base}/{app}/{path}")
                check(st == 200, f"{path} served ({st})")
            man = pg.evaluate("async u => (await fetch(u)).json()", f"{base}/{app}/manifest.json")
            check(man.get("display") == "standalone" and len(man.get("icons", [])) >= 2, "manifest standalone with icons")
            sw = pg.evaluate("async u => (await fetch(u)).text()", f"{base}/{app}/sw.js")
            check("opencv.js" in sw and "worker.js" in sw, "service worker caches app files")
        check(pg.is_visible("#btnCamera"), f"[{name}] camera button visible")
        pg.click("#btnCamera")
        pg.wait_for_function("document.getElementById('camStatus').textContent.includes('Marker')", timeout=30000)
        pg.wait_for_function("/\\d\\/8 Marker/.test(document.getElementById('camStatus').textContent)", timeout=30000)
        pg.wait_for_timeout(800)
        status = pg.inner_text("#camStatus")
        print(f"[{name}] status:", status)
        check(not pg.is_disabled("#camShot"), f"[{name}] shutter enabled")
        pg.screenshot(path=f"{shots}/camera_{name}.png")
        pg.click("#camShot")
        pg.wait_for_function("document.getElementById('camCount').textContent.length > 0", timeout=10000)
        pg.click("#camShot")
        pg.wait_for_function("document.getElementById('camCount').textContent.startsWith('2')", timeout=10000)
        pg.click("#camClose")
        check(pg.is_hidden("#camera"), f"[{name}] camera closed")
        pg.wait_for_function("document.querySelectorAll('#viewList .view').length === 2", timeout=120000)
        pg.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=120000)
        pg.wait_for_function("document.getElementById('computing').classList.contains('hidden')", timeout=60000)
        pg.wait_for_timeout(500)
        tracks = pg.evaluate("() => { const v = document.getElementById('camVideo'); return v.srcObject ? v.srcObject.getTracks().filter(t => t.readyState === 'live').length : 0 }")
        check(tracks == 0, f"[{name}] camera stream stopped")
        tbl = pg.inner_text("#objTable").replace("\n", " ")
        print(f"[{name}] table:", tbl[:160])
        check("mm" in tbl or len(tbl) > 20, f"[{name}] result table filled")
        pg.screenshot(path=f"{shots}/camera_{name}_after.png", full_page=not mobile)
        # "+ Kamera" adds to the part instead of starting a new one
        check(pg.is_visible("#btnCameraAdd"), f"[{name}] + Kamera visible with a part loaded")
        pg.click("#btnCameraAdd")
        pg.wait_for_function("/\\d\\/8 Marker/.test(document.getElementById('camStatus').textContent)", timeout=30000)
        pg.click("#camShot")
        pg.wait_for_function("document.getElementById('camCount').textContent.startsWith('3')", timeout=10000)
        pg.click("#camClose")
        pg.wait_for_function("document.querySelectorAll('#viewList .view').length === 3", timeout=120000)
        check(True, f"[{name}] + Kamera added a third photo")
        check(not errs, f"[{name}] no console errors {errs[:3]}")
        ctx.close()
    b.close()
print("FAILED" if fails else "ALL OK", len(fails))
