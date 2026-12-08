"""Multi-photo UI: several files at once, adding a photo, switching, removing, a photo of
another part (moved), desktop and phone."""
import glob
import os

from playwright.sync_api import sync_playwright

from bench import serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
app = os.environ.get("SNAPTRACE_APPDIR", "dist")
views = sorted(glob.glob("cases_multi/m00_*_v*.jpg"))
other = sorted(glob.glob("cases_multi/m01_*_v1.jpg"))[0]


def done(pg):
    pg.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=120000)
    pg.wait_for_function("document.getElementById('computing').classList.contains('hidden')", timeout=60000)
    pg.wait_for_timeout(400)


def info(pg, label):
    print(f"[{label}] views:", pg.evaluate("() => [...document.querySelectorAll('#viewList .view')].map(v => v.className + ' ' + v.querySelector('.thumb').title)"))
    print("   thick:", pg.input_value("#optThick"), "| hint:", pg.inner_text("#autoHint"))
    print("   table:", pg.inner_text("#objTable").replace("\n", " ")[40:160])
    print("   msgs:", pg.inner_text("#msgs").replace("\n", " | ")[:300])


with sync_playwright() as p:
    b = p.chromium.launch()
    for name, vp, mobile in (("desk", {"width": 1366, "height": 900}, False), ("mob", {"width": 390, "height": 844}, True)):
        ctx = b.new_context(viewport=vp, device_scale_factor=2 if mobile else 1, is_mobile=mobile, has_touch=mobile)
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
        pg.goto(f"{base}/{app}/index.html")
        pg.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'", timeout=60000)
        # one photo first, auto mode shows how to proceed
        pg.set_input_files("#file", views[0]); done(pg)
        pg.select_option("#optThick", "auto"); done(pg)
        info(pg, name + " 1 photo auto")
        pg.screenshot(path=f"shots/multi-{name}-1.png", full_page=not mobile)
        # add the rest
        pg.set_input_files("#fileAdd", views[1:]); done(pg)
        info(pg, name + " all")
        pg.click("text=Messdetails") if not mobile else None
        pg.screenshot(path=f"shots/multi-{name}-2.png", full_page=not mobile)
        # a photo of a different part counts as moved
        pg.set_input_files("#fileAdd", other); done(pg)
        info(pg, name + " + foreign")
        pg.screenshot(path=f"shots/multi-{name}-3.png", full_page=not mobile)
        # switch view and remove the foreign one
        def tap(sel):
            pg.locator(sel).dispatch_event("click")
        tap("#viewList .view:nth-child(2) .thumb"); pg.wait_for_timeout(300)
        tap("#viewList .view:last-child .rm"); pg.wait_for_timeout(4000)
        info(pg, name + " removed")
        # drop to a single photo again
        for _ in range(len(views) - 1):
            tap("#viewList .view:last-child .rm"); pg.wait_for_timeout(1500)
        info(pg, name + " single again")
        print("   errors:", errs)
        ctx.close()
    b.close()
