"""Run the browser pipeline on synthetic cases in headless Chromium and
compare the outlines with the ground truth.

Metrics per case (mm):
  mean_dev  = |A △ B| / perimeter(truth)   (average boundary deviation)
  hausdorff = max boundary deviation
  dA        = relative area error (%)
"""
from __future__ import annotations

import argparse
import functools
import glob
import http.server
import json
import os
import statistics
import threading

from playwright.sync_api import sync_playwright
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union

CASES = os.path.join(os.path.dirname(__file__), "cases")
os.makedirs("shots", exist_ok=True)  # screenshots of the UI tests


def serve(root):
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def to_geom(objs, xf=None):
    if xf:  # undo the app's final scale/rotation to compare in sheet coordinates
        c, s, co, si = xf["c"], xf["s"], xf["cos"], xf["sin"]
        inv = lambda p: (c[0] + (co * (p[0] - c[0]) + si * (p[1] - c[1])) / s, c[1] + (-si * (p[0] - c[0]) + co * (p[1] - c[1])) / s)
        objs = [{"outer": [inv(p) for p in o["outer"]], "holes": [[inv(p) for p in h] for h in o["holes"]]} for o in objs]
    polys = [Polygon(o["outer"], o["holes"]).buffer(0) for o in objs]
    return unary_union(polys) if polys else Polygon()


def truth_geom(meta):
    return unary_union([Polygon(r["outer"], r["holes"]) for r in meta["truth"]])


def known_length(truth):
    """Overall length along the long axis, measured like a caliper: the two outline
    points with the extreme projections onto that axis."""
    import numpy as np
    rect = truth.minimum_rotated_rectangle
    c = np.array(rect.exterior.coords)[:4]
    sides = [c[(i + 1) % 4] - c[i] for i in range(4)]
    axis = max(sides, key=lambda v: np.hypot(*v))
    axis = axis / np.hypot(*axis)
    pts = np.array(truth.exterior.coords if truth.geom_type == "Polygon" else
                   [p for g in truth.geoms for p in g.exterior.coords])
    proj = pts @ axis
    p1, p2 = pts[proj.argmin()], pts[proj.argmax()]
    return {"p1": p1.tolist(), "p2": p2.tolist(), "length": float(np.hypot(*(p2 - p1)))}


def metrics(res, truth):
    if res.is_empty:
        return dict(mean_dev=float("nan"), hausdorff=float("nan"), dA=float("nan"))
    sym = res.symmetric_difference(truth).area
    per = truth.length
    return dict(
        mean_dev=sym / per,
        hausdorff=res.boundary.hausdorff_distance(truth.boundary),
        dA=(res.area - truth.area) / truth.area * 100,
    )


JS_RUN_UNUSED = None
JS_RUN = """
async ([url, exif, opts]) => {
  await window.snaptrace.cvReady;
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const cx = c.getContext('2d'); cx.drawImage(bmp, 0, 0);
  const t0 = performance.now();
  try {
    const r = await window.snaptrace.run(cx.getImageData(0, 0, c.width, c.height), exif, opts);
    r.ms = performance.now() - t0;
    // primitive summary per ring (prims are a property of the ring arrays and do not survive JSON)
    r.shapes = r.objects.map(o => [o.outer, ...o.holes].map(g => g.prims ? g.prims.map(p => p.t === 'circle' ? ['C', +(2 * p.r).toFixed(3)] : p.t === 'arc' ? ['A', +p.r.toFixed(3)] : ['L']) : null));
    return r;
  } catch (e) { return { error: String(e && e.message || e) }; }
}
"""


def plot_case(name, res, truth, raw=None):
    """Diagnostic: result (red) over truth (black) to /tmp/plot_<name>.png (PLOT=1)."""
    import matplotlib; matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(8, 8))
    for g, c in ((truth, "k"), (res, "r")):
        for poly in getattr(g, "geoms", [g]):
            for ring in [poly.exterior, *poly.interiors]:
                x, y = ring.xy; ax.plot(x, y, c, lw=0.6)
    for ring in raw or []:
        x, y = zip(*(ring + ring[:1])); ax.plot(x, y, "b", lw=0.4)
    ax.set_aspect("equal"); fig.savefig(f"/tmp/plot_{name}.png", dpi=150); plt.close(fig)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--filter", default="")
    ap.add_argument("--no-exif", action="store_true")
    ap.add_argument("--no-height", action="store_true", help="do not tell the pipeline the object height")
    ap.add_argument("--known", action="store_true", help="calibrate with the known overall length instead of the height")
    ap.add_argument("--cases", default="cases")
    ap.add_argument("--fit", action="store_true", help="fit lines/arcs/circles")
    ap.add_argument("--snap", action="store_true", help="align + standard sizes")
    ap.add_argument("--ideal", action="store_true", help="replace detected gears by the ideal involute")
    ap.add_argument("--out", default="bench.json")
    ap.add_argument("--app", default="dist", help="app directory relative to the project root")
    args = ap.parse_args()

    # serve app and cases from a common root
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    srv = serve(root)
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    rows = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page()
        page.on("console", lambda m: m.type == "error" and print("  [console]", m.text))
        page.goto(f"{base}/{args.app}/index.html")
        page.wait_for_function("window.snaptrace", timeout=120000)
        cdir = os.path.join(os.path.dirname(os.path.abspath(__file__)), args.cases)
        for jp in sorted(glob.glob(os.path.join(cdir, "*.jpg"))):
            name = os.path.basename(jp)[:-4]
            if args.filter and args.filter not in name:
                continue
            meta = json.load(open(jp[:-4] + ".json"))
            exif = None if args.no_exif else {"f35": meta["f35"]}
            h = 0 if args.no_height else meta["height_mm"]
            opts = {"height": h, "fit": args.fit, "align": args.snap, "snap": args.snap, "idealGears": [0] if args.ideal else []}
            if args.known:
                kl = known_length(truth_geom(meta))
                # the user clicks the visible ends: the top edge as the camera sees it on the sheet
                C = meta["camera_mm"]; D = -C[2]; hh = meta["height_mm"]
                for k in ("p1", "p2"):
                    p = kl[k]
                    kl[k] = [C[0] + (p[0] - C[0]) * D / (D - hh), C[1] + (p[1] - C[1]) * D / (D - hh)]
                opts = {"calib": kl, "fit": args.fit}
            if os.environ.get("PLOT"): opts["debug"] = True
            r = page.evaluate(JS_RUN, [f"{base}/e2e/{args.cases}/{name}.jpg", exif, opts])
            if "error" in r:
                print(f"{name:34s} ERROR {r['error']}")
                rows.append({"name": name, "error": r["error"]})
                continue
            m = metrics(to_geom(r["objects"], r.get("xf") if args.fit else None), truth_geom(meta))
            if os.environ.get("PLOT") and r.get("debug"):
                import base64
                open(f"/tmp/rect_{name}.jpg", "wb").write(base64.b64decode(r["debug"]["img"].split(",")[1]))
                json.dump({k: r["debug"][k] for k in ("x0", "y0", "ppm", "raw")}, open(f"/tmp/rect_{name}.json", "w"))
            if os.environ.get("PLOT"):
                plot_case(name, to_geom(r["objects"], r.get("xf") if args.fit else None), truth_geom(meta),
                          (r.get("debug") or {}).get("raw"))
            row = {"name": name, **m, "n_obj": len(r["objects"]), "markers": r["markers"], "rms": r["rms"],
                   "ppm": r["photoPpm"], "ms": r["ms"], "height": meta["height_mm"], "tilt": meta["tilt"],
                   "cam_h_est": r["camera"]["height"], "cam_h_true": -meta["camera_mm"][2],
                   "shadow": meta["shadow"], "color": meta["color"], "warnings": r["warnings"],
                   "level": r["level"], "objLevel": r["objLevel"], "lensK": r.get("lensK", 0), "k1": meta["k1"],
                   "weak": r.get("weakShare", 0), "touches": r.get("touches"),
                   "h_est": (r.get("calib") or {}).get("height"),
                   "f35_est": r["camera"].get("f35"), "f35": meta["f35"], "fsrc": r["camera"].get("focalSource")}
            row["shapes"] = r.get("shapes")
            row["gear"] = (r.get("gears") or [None])[0]
            rows.append(row)
            print(f"{name:34s} dev {m['mean_dev']:.3f}  haus {m['hausdorff']:.2f}  dA {m['dA']:+.2f}%  "
                  f"obj {row['n_obj']}  mk {row['markers']}  rms {row['rms']:.3f}  "
                  f"k {row['lensK']:+.3f}/{row['k1']:+.2f}  weak {row['weak']*100:.0f}%  "
                  + (f"h {row['h_est']:.1f}/{row['height']:.0f}  " if row['h_est'] is not None else "") + f"f {row['f35_est']}/{row['f35']}  {row['ms']:.0f}ms")
            if args.fit and row["shapes"]:
                def summ(g):
                    if g is None: return "poly"
                    from collections import Counter
                    c = Counter(p[0] for p in g)
                    txt = " ".join(f"{v}{k}" for k, v in sorted(c.items()))
                    circ = [p[1] for p in g if p[0] == "C"]
                    return txt + (f" Ø{circ[0]}" if circ else "")
                print("    shapes:", " | ".join(summ(g) for g in row["shapes"][0]))
                g = row["gear"]
                if g: print(f"    gear: z={g['z']} m={g['m']:.3f} (root {g['mRoot']:.3f}) std {g['mStd']} dev {g['dev']*100:+.1f}%  da {g['da']:.2f} df {g['df']:.2f}")
        b.close()
    srv.shutdown()
    ok = [r for r in rows if "error" not in r and r["mean_dev"] == r["mean_dev"]]
    if ok:
        print("\nSummary over", len(ok), "of", len(rows), "cases")
        for k in ("mean_dev", "hausdorff"):
            v = sorted(r[k] for r in ok)
            print(f"  {k:10s} median {statistics.median(v):.3f}  p90 {v[int(len(v) * 0.9) - 1]:.3f}  max {v[-1]:.3f}")
        v = sorted(abs(r["dA"]) for r in ok)
        print(f"  |dA| %     median {statistics.median(v):.2f}  p90 {v[int(len(v) * 0.9) - 1]:.2f}  max {v[-1]:.2f}")
    json.dump(rows, open(args.out, "w"), indent=1)


if __name__ == "__main__":
    main()
