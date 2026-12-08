"""Main-thread responsiveness while a photo is processed: longest gap between
animation frames from choosing the file until the result is shown."""
import os, sys
from playwright.sync_api import sync_playwright
from bench import serve

root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
srv = serve(root)
base = f"http://127.0.0.1:{srv.server_address[1]}"
app = sys.argv[1] if len(sys.argv) > 1 else "dist"
cases = sys.argv[2].split(",") if len(sys.argv) > 2 else ["cases/c016_wrench_red_a3.jpg", "cases_dev/d016_dslr_wrench_red_a3.jpg", "cases_gear/g001_g20m2_blue.jpg"]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1280, "height": 860})
    pg.goto(f"{base}/{app}/index.html")
    pg.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'", timeout=60000)
    for c in cases:
        pg.evaluate("""() => { window.__gaps = []; const gen = window.__gen = (window.__gen || 0) + 1; let last = performance.now(); window.__t0 = last;
          const f = t => { if (gen !== window.__gen) return; window.__gaps.push(t - last); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f); }""")
        pg.set_input_files("#file", c)
        pg.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=120000)
        load = pg.evaluate("() => { window.__gen++; const g = window.__gaps.slice(1); return [Math.max(...g), g.length, performance.now() - window.__t0]; }")
        # settings change: drag the threshold slider several times quickly
        pg.evaluate("""() => { window.__gaps = []; const gen = window.__gen = (window.__gen || 0) + 1; let last = performance.now(); window.__t0 = last;
          const f = t => { if (gen !== window.__gen) return; window.__gaps.push(t - last); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f); }""")
        for v in (40, 45, 55, 60, 50):
            pg.evaluate("v => { const e = document.getElementById('optThreshold'); e.value = v; e.dispatchEvent(new Event('input')); }", v)
            pg.wait_for_timeout(40)
        pg.wait_for_timeout(2500)
        chg = pg.evaluate("() => { window.__gen++; const g = window.__gaps.slice(1); return Math.max(...g); }")
        print(f"{app:5s} {os.path.basename(c):32s} load {load[2]:.0f} ms, longest frame gap {load[0]:.0f} ms ({load[1]} frames) | settings: longest gap {chg:.0f} ms")
    b.close()
srv.shutdown()
