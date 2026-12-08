"""Several photos of the same thick part: compares single photos (without and with the
true height) against the combination of 2, 3 and all photos with automatic height."""
from __future__ import annotations

import argparse
import glob
import json
import os
import statistics
from collections import defaultdict

from playwright.sync_api import sync_playwright

from bench import metrics, serve, to_geom, truth_geom

JS_MULTI = """
async ([urls, exifs, opts]) => {
  await window.snaptrace.cvReady;
  const photos = [];
  for (const [k, url] of urls.entries()) {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    photos.push({ img: c.getContext('2d').getImageData(0, 0, c.width, c.height), exif: exifs[k] });
  }
  const t0 = performance.now();
  try {
    const r = await window.snaptrace.runMulti(photos, opts);
    r.total = performance.now() - t0;
    return r;
  } catch (e) { return { error: String(e && e.message || e) }; }
}
"""


def hole_err(res_objs, truth):
    """Relative error of the total hole area (only parts with holes)."""
    t = sum(sum(abs(_area(h)) for h in r["holes"]) for r in truth)
    if t == 0:
        return None
    a = sum(sum(abs(_area(h)) for h in o["holes"]) for o in res_objs)
    return (a - t) / t * 100


def _area(r):
    return 0.5 * sum(r[i][0] * r[(i + 1) % len(r)][1] - r[(i + 1) % len(r)][0] * r[i][1] for i in range(len(r)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", default="cases_multi")
    ap.add_argument("--app", default="dist")
    ap.add_argument("--filter", default="")
    ap.add_argument("--out", default="bench_multi.json")
    args = ap.parse_args()
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    here = os.path.basename(os.path.dirname(os.path.abspath(__file__)))
    srv = serve(root)
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    groups = defaultdict(list)
    for jp in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), args.cases, "*.json"))):
        m = json.load(open(jp))
        if args.filter and args.filter not in m["name"]:
            continue
        groups[m["group"]].append(m)
    rows = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page()
        page.on("console", lambda m: m.type == "error" and print("  [console]", m.text))
        page.goto(f"{base}/{args.app}/index.html")
        page.wait_for_function("window.snaptrace", timeout=120000)
        for g, metas in sorted(groups.items()):
            truth = truth_geom(metas[0])
            H = metas[0]["height_mm"]
            url = lambda m: f"{base}/{here}/{args.cases}/{m['name']}.jpg"
            exif = lambda m: {"f35": m["f35"]}
            def run(ms, opts, label):
                r = page.evaluate(JS_MULTI, [[url(m) for m in ms], [exif(m) for m in ms], opts])
                if "error" in r:
                    print(f"  {label:22s} ERROR {r['error']}"); return None
                xf = r.get("xf")
                met = metrics(to_geom(r["objects"], xf), truth)
                he = hole_err(r["objects"], metas[0]["truth"])
                mu = r.get("multi") or {}
                row = {"group": g, "label": label, **met, "holes": he, "h": mu.get("heightAuto"), "H": H,
                       "sharp": mu.get("sharpness"), "used": [v["used"] for v in mu.get("views", [])], "devs": [round(v["dev"], 3) for v in mu.get("views", [])],
                       "error": r.get("geomError"), "ms": r.get("ms")}
                rows.append(row)
                hs = f"h {row['h']:.2f}/{H:.0f}" if row["h"] is not None else f"h -/{H:.0f}"
                print(f"  {label:22s} dev {met['mean_dev']:.3f}  haus {met['hausdorff']:.2f}  dA {met['dA']:+.2f}%  holes {'' if he is None else f'{he:+.1f}%':7s} {hs}  sharp {row['sharp'] or 0:.2f}  {row['ms'] or 0:.0f}ms {row['error'] or ''}")
                return row
            print(g, metas[0]["shape"], metas[0]["color"], f"H={H}")
            obl = [m for m in metas if m["tilt"] > 8]
            top = [m for m in metas if m["tilt"] <= 8]
            for m in metas:
                run([m], {"fit": False}, f"single v{m['name'][-1]} none")
            for m in metas:
                run([m], {"fit": False, "height": H}, f"single v{m['name'][-1]} H")
            run(obl[:2], {"fit": False, "thick": "auto"}, "2 oblique (adjacent)")
            run([obl[0], obl[2]], {"fit": False, "thick": "auto"}, "2 oblique (opposite)")
            run(obl[:3], {"fit": False, "thick": "auto"}, "3 oblique")
            run(obl, {"fit": False, "thick": "auto"}, "4 oblique")
            run(metas, {"fit": False, "thick": "auto"}, "all 5")
            run(top + obl[:1], {"fit": False, "thick": "auto"}, "top + 1 oblique")
        b.close()
    srv.shutdown()
    json.dump(rows, open(args.out, "w"), indent=1)
    print("\nSummary (median over parts)")
    by = defaultdict(list)
    for r in rows:
        key = r["label"] if not r["label"].startswith("single") else "single " + r["label"].split()[-1]
        by[key].append(r)
    for k, rs in by.items():
        md = statistics.median(r["mean_dev"] for r in rs); hd = statistics.median(r["hausdorff"] for r in rs)
        he = [abs(r["holes"]) for r in rs if r["holes"] is not None]
        herr = [abs(r["h"] - r["H"]) for r in rs if r["h"] is not None]
        print(f"  {k:22s} mean_dev {md:.3f}  haus {hd:.2f}  |holes| {statistics.median(he) if he else float('nan'):5.1f}%  |h err| {statistics.median(herr) if herr else float('nan'):.2f} ({len(herr)}/{len(rs)})")


if __name__ == "__main__":
    main()
