import os
import cv2
import numpy as np
from playwright.sync_api import sync_playwright
from bench import serve
srv = serve(os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))); base=f"http://127.0.0.1:{srv.server_address[1]}"
cv2.imwrite("/tmp/zz_nomarker.jpg", np.full((1200, 900, 3), 200, np.uint8))  # blank photo: no markers
with sync_playwright() as p:
    b=p.chromium.launch(); page=b.new_page(viewport={"width":1400,"height":900})
    page.goto(base+"/" + os.environ.get("SNAPTRACE_APPDIR", "dist") + "/index.html"); page.wait_for_function("document.getElementById('loadState').textContent === 'Bereit.'")
    page.set_input_files("#file","/tmp/zz_nomarker.jpg"); page.wait_for_selector(".msg.err", timeout=30000)
    print(page.inner_text("#msgs"))
    page.set_input_files("#file","cases/c016_wrench_red_a3.jpg"); page.wait_for_function("document.getElementById('loadState').textContent.startsWith('Fertig')", timeout=60000)
    page.click("#vPhoto"); page.wait_for_timeout(300); page.screenshot(path="shots/photo-view.png")
    page.click("#vRect"); page.click("text=Messdetails"); page.select_option("#optThick","height"); page.fill("#optHeight","6"); page.wait_for_timeout(600)
    print(page.inner_text("#facts")); print(page.inner_text("#objTable"))
    b.close()
