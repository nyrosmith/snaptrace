"""Render synthetic phone photos of objects on the marker sheet.

Each case writes <name>.jpg plus <name>.json with the ground-truth bottom
outline (mm, sheet coordinates), object height and camera parameters.
Rendering happens in linear light; blur, gamma, noise and JPEG follow the
order of a real camera pipeline.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random

import cv2
import numpy as np
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

from sheet import FORMATS, layout_for, render_sheet_image

SS = 16  # sheet texture resolution px/mm


# ---------------------------------------------------------------- shapes
def gear(teeth=16, r_out=35, r_root=29, hole=6):
    pts = []
    n = teeth * 4
    for i in range(n):
        a = 2 * math.pi * i / n
        r = r_out if (i % 4) in (1, 2) else r_root
        pts.append((r * math.cos(a), r * math.sin(a)))
    g = Polygon(pts)
    return g.difference(Point(0, 0).buffer(hole, 128))


def wrench():
    shaft = LineString([(-55, 0), (40, 0)]).buffer(7, 64)
    head = Point(52, 0).buffer(16, 128)
    jaw = box(52, -6.5, 75, 6.5)
    ring = Point(-58, 0).buffer(12, 128)
    hexhole = Polygon([(-58 + 6.5 * math.cos(k * math.pi / 3), 6.5 * math.sin(k * math.pi / 3)) for k in range(6)])
    return unary_union([shaft, head, ring]).difference(jaw).difference(hexhole)


def plate_with_holes():
    p = box(-40, -20, 40, 20)
    return p.difference(Point(-25, 0).buffer(5, 128)).difference(Point(25, 0).buffer(5, 128))


def involute_gear(z, m, hole=None, alpha=20.0):
    """Standard spur gear outline (x = 0, addendum m, dedendum 1.25 m, no root fillet)."""
    a = math.radians(alpha)
    rp = m * z / 2; rb = rp * math.cos(a); ra = rp + m; rf = rp - 1.25 * m
    inv = lambda t: math.tan(t) - t
    psi_p = math.pi / (2 * z)
    def psi(r):
        if r <= rb: r = rb
        ar = math.acos(rb / r)
        return psi_p + inv(a) - inv(ar)
    flank = []
    r0 = max(rf, rb)
    for i in range(16):
        r = r0 + (ra - r0) * i / 15
        flank.append((r, psi(r)))
    pts = []
    for k in range(z):
        c = 2 * math.pi * k / z
        tooth = []
        if rf < rb: tooth.append((rf, c - psi(rb)))
        tooth += [(r, c - p) for r, p in flank]
        tooth += [(ra, c - psi(ra) + (2 * psi(ra)) * i / 6) for i in range(1, 6)]
        tooth += [(r, c + p) for r, p in reversed(flank)]
        if rf < rb: tooth.append((rf, c + psi(rb)))
        # root arc to the next tooth
        nxt = 2 * math.pi * (k + 1) / z - psi(rb if rf < rb else r0)
        cur = c + psi(rb if rf < rb else r0)
        tooth += [(rf, cur + (nxt - cur) * i / 6) for i in range(1, 6)]
        pts += [(r * math.cos(t), r * math.sin(t)) for r, t in tooth]
    g = Polygon(pts).buffer(0)
    if hole:
        g = g.difference(Point(0, 0).buffer(hole / 2, 256))
    return g


def l_bracket():
    return unary_union([box(-50, -30, 50, -15), box(-50, -30, -35, 30)])


SHAPES = {
    "plate": (plate_with_holes, 2.0),
    "disc": (lambda: Point(0, 0).buffer(30, 256), 0.0),
    "wrench": (wrench, 6.0),
    "gear": (gear, 10.0),
    "bracket": (l_bracket, 3.0),
    "ruler": (lambda: box(-80, -10, 80, 10), 1.0),
    "block": (lambda: box(-25, -15, 25, 15), 25.0),
}
GEARS = {
    "g12m3": (lambda: involute_gear(12, 3.0, 10), 6.0),
    "g20m2": (lambda: involute_gear(20, 2.0, 8), 5.0),
    "g32m15": (lambda: involute_gear(32, 1.5, 12), 4.0),
    "g40m1": (lambda: involute_gear(40, 1.0, 6), 3.0),
    "g17m25": (lambda: involute_gear(17, 2.5, 10), 8.0),
    "g25m125": (lambda: involute_gear(25, 1.25, 5), 3.0),
}
THICK = {
    "thickplate": (plate_with_holes, 12.0),
    "tube": (lambda: Point(0, 0).buffer(25, 256).difference(Point(0, 0).buffer(14, 256)), 20.0),
    "tallblock": (lambda: box(-30, -20, 30, 20).difference(Point(10, 0).buffer(6, 128)), 30.0),
    "thickbracket": (l_bracket, 12.0),
    "thickwrench": (wrench, 8.0),
    "thickgear": (gear, 15.0),
}
# top and side view of the same blocks (side: tipped about the length axis)
SIDE = {
    "blocktop": (lambda: box(-30, -20, 30, 20).difference(Point(-12, 0).buffer(5, 128)), 30.0),
    "blockside": (lambda: box(-30, -15, 30, 15), 40.0),
    "steptop": (lambda: box(-35, -12, 35, 12), 16.0),
    "stepside": (lambda: unary_union([box(-35, -8, 35, 0), box(5, 0, 35, 8)]), 24.0),
}
SHAPES_ALL = {**SHAPES, **GEARS, **THICK, **SIDE}

# linear-light RGB
COLORS = {
    "black": (0.02, 0.02, 0.022),
    "darkgray": (0.08, 0.08, 0.085),
    "red": (0.45, 0.03, 0.025),
    "blue": (0.03, 0.08, 0.35),
    "wood": (0.38, 0.2, 0.08),
    "steel": (0.28, 0.29, 0.31),
    "lightgray": (0.42, 0.42, 0.43),
    "yellow": (0.75, 0.55, 0.03),
}
PAPER = np.array([0.83, 0.83, 0.82])


# ---------------------------------------------------------------- camera
def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def look_at(cam, target, up_hint):
    """World->camera rotation; camera looks along +z, image y follows up_hint."""
    z = target - cam
    z /= np.linalg.norm(z)
    x = np.cross(up_hint, z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    return np.stack([x, y, z])


def to_srgb(lin):
    lin = np.clip(lin, 0, 1)
    return np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)


def project(K, R, t, pts3):
    pc = (R @ pts3.T).T + t
    uv = (K @ pc.T).T
    return uv[:, :2] / uv[:, 2:3]


def poly_rings(geom):
    polys = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
    for p in polys:
        yield np.array(p.exterior.coords[:-1]), [np.array(i.coords[:-1]) for i in p.interiors]


def coverage(rings_px, h, w, ss=4):
    """Exact-ish area coverage (0..1) of polygons (even-odd) by 4x4 supersampling.
    Pixel centres are at integer coordinates. Returns (mask, y0, x0) cropped to the bbox."""
    allp = np.concatenate(rings_px)
    x0 = max(0, int(np.floor(allp[:, 0].min())) - 2); x1 = min(w, int(np.ceil(allp[:, 0].max())) + 3)
    y0 = max(0, int(np.floor(allp[:, 1].min())) - 2); y1 = min(h, int(np.ceil(allp[:, 1].max())) + 3)
    if x1 <= x0 or y1 <= y0:
        return None, 0, 0
    hr = np.zeros(((y1 - y0) * ss, (x1 - x0) * ss), np.uint8)
    sh = 4
    pts = [np.round((((r - [x0, y0]) + 0.5) * ss - 0.5) * (1 << sh)).astype(np.int32) for r in rings_px]
    cv2.fillPoly(hr, pts, 255, cv2.LINE_8, sh)
    cov = cv2.resize(hr.astype(np.float32) / 255.0, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA)
    return cov, y0, x0


def blend(img, cov, y0, x0, color):
    if cov is None:
        return
    hh, ww = cov.shape
    sub = img[y0:y0 + hh, x0:x0 + ww]
    a = cov[..., None]
    sub[:] = sub * (1 - a) + np.array(color, np.float32) * a


def fill(img, rings_px, color):
    """Fill polygons (outer + holes, even-odd) with exact coverage, in place, linear light."""
    cov, y0, x0 = coverage(rings_px, img.shape[0], img.shape[1])
    blend(img, cov, y0, x0, color)


def render(case, out_dir):
    rng = random.Random(case["seed"])
    fmt = FORMATS[case["format"]]
    layout = layout_for(fmt)
    W_mm, H_mm = fmt.width, fmt.height
    x0, y0, x1, y1 = layout.work_area

    shape_fn, height = SHAPES_ALL[case["shape"]]
    geom = shape_fn()
    geom = affinity.rotate(geom, case["obj_rot"], origin=(0, 0))
    cx, cy = (x0 + x1) / 2 + case["obj_dx"], (y0 + y1) / 2 + case["obj_dy"]
    geom = affinity.translate(geom, cx, cy)
    height = case.get("height", height)

    # sheet texture in linear light
    sheet = render_sheet_image(layout, SS).astype(np.float32) / 255.0
    # render_sheet_image puts module edges on pixel boundaries (edge convention);
    # shift by half a pixel so that mm * SS is a pixel-centre coordinate like everywhere else
    sheet = cv2.warpAffine(sheet, np.float32([[1, 0, 0.5], [0, 1, 0.5]]), (sheet.shape[1], sheet.shape[0]),
                           flags=cv2.INTER_LINEAR, borderValue=1.0)
    tex = np.empty(sheet.shape + (3,), np.float32)
    ink = np.array([0.012, 0.012, 0.014], np.float32)
    for c in range(3):
        tex[..., c] = ink[c] + (PAPER[c] - ink[c]) * sheet

    # soft contact shadow on the paper
    if case["shadow"] > 0:
        sh = np.zeros(sheet.shape, np.float32)
        sgeom = affinity.translate(geom.buffer(height * 0.3), case["shadow_dx"], case["shadow_dy"])
        for outer, holes in poly_rings(sgeom):
            m = np.zeros(sheet.shape, np.uint8)
            cv2.fillPoly(m, [np.round(outer * SS * 16).astype(np.int32)], 255, cv2.LINE_8, 4)
            sh = np.maximum(sh, m.astype(np.float32) / 255)
        sigma = (1.5 + height * 0.25) * SS
        sh = cv2.GaussianBlur(sh, (0, 0), sigma)
        tex *= (1 - case["shadow"] * sh)[..., None]

    # flat object (h == 0) drawn into the texture
    col = np.array(COLORS[case["color"]], np.float32)
    if height == 0:
        for outer, holes in poly_rings(geom):
            fill(tex, [outer * SS] + [hh * SS for hh in holes], col)

    # camera
    Wi, Hi = case["img_w"], case["img_h"]
    f35 = case["f35"]
    f = f35 / 43.27 * math.hypot(Wi, Hi)
    K = np.array([[f, 0, Wi / 2], [0, f, Hi / 2], [0, 0, 1]])
    # sheet frame: x right, y down, z into the table; camera above => z < 0
    tilt = math.radians(case["tilt"])
    az = math.radians(case["tilt_dir"])
    D = case["dist"]
    target = np.array([W_mm / 2 + case["aim_dx"], H_mm / 2 + case["aim_dy"], 0.0])
    cam = target + np.array([math.sin(tilt) * math.cos(az) * D, math.sin(tilt) * math.sin(az) * D, -math.cos(tilt) * D])
    roll = math.radians(case["roll"])
    y_des = np.array([-math.sin(roll), math.cos(roll), 0.0])  # image "down" in sheet coords
    R = look_at(cam, target, y_des)
    t = -R @ cam

    # homography sheet-texture-px -> image
    Hs = K @ np.column_stack([R[:, 0], R[:, 1], t]) @ np.diag([1 / SS, 1 / SS, 1])
    # prefilter texture to the effective downsampling factor
    centre_scale = f / D  # image px per mm
    ratio = SS / centre_scale
    if ratio > 1:
        tex = cv2.GaussianBlur(tex, (0, 0), 0.5 * ratio)
    img = cv2.warpPerspective(tex, Hs, (Wi, Hi), flags=cv2.INTER_LINEAR, borderValue=(0.18, 0.15, 0.12))

    # 3D prism
    if height > 0:
        shade_side = col * 0.55
        for outer, holes in poly_rings(geom):
            def p3(r, z):
                return np.column_stack([r, np.full(len(r), z)])
            bot = project(K, R, t, p3(outer, 0.0))
            top = project(K, R, t, p3(outer, -height))
            n = len(outer)
            quads = []
            for i in range(n):
                j = (i + 1) % n
                mid = np.array([(outer[i][0] + outer[j][0]) / 2, (outer[i][1] + outer[j][1]) / 2, -height / 2])
                dist = np.linalg.norm(mid - cam)
                quads.append((dist, np.array([bot[i], bot[j], top[j], top[i]])))
            quads.sort(key=lambda q: -q[0])
            # union of side quads drawn as one mask for clean AA
            # union of the side quads (max of individual coverages)
            side = np.zeros((Hi, Wi), np.float32)
            for _, q in quads:
                cov, qy, qx = coverage([q], Hi, Wi)
                if cov is not None:
                    hh, ww = cov.shape
                    np.maximum(side[qy:qy + hh, qx:qx + ww], cov, out=side[qy:qy + hh, qx:qx + ww])
            img = img * (1 - side[..., None]) + shade_side * side[..., None]
            # holes: the far wall of the hole is visible through it; draw top face with holes
            tops = [top] + [project(K, R, t, p3(hh, -height)) for hh in holes]
            fill(img, tops, col)
            # inside walls of holes, seen through the top opening
            for hh in holes:
                hb = project(K, R, t, p3(hh, 0.0))
                ht = project(K, R, t, p3(hh, -height))
                ct = np.zeros((Hi, Wi), np.float32); cb = np.zeros((Hi, Wi), np.float32)
                c1, a1, b1 = coverage([ht], Hi, Wi)
                c2, a2, b2 = coverage([hb], Hi, Wi)
                if c1 is not None: ct[a1:a1 + c1.shape[0], b1:b1 + c1.shape[1]] = c1
                if c2 is not None: cb[a2:a2 + c2.shape[0], b2:b2 + c2.shape[1]] = c2
                wall = ct * (1 - cb)
                img = img * (1 - wall[..., None]) + shade_side * wall[..., None]

    # lighting gradient + tint
    yy, xx = np.mgrid[0:Hi, 0:Wi].astype(np.float32)
    g = case["light_grad"]
    ang = math.radians(case["light_dir"])
    ramp = ((xx / Wi - 0.5) * math.cos(ang) + (yy / Hi - 0.5) * math.sin(ang))
    light = (1 - g / 2) + g * ramp
    vign = 1 - 0.25 * (((xx - Wi / 2) / Wi) ** 2 + ((yy - Hi / 2) / Hi) ** 2)
    tint = np.array(case["tint"], np.float32)
    img = img * (light * vign * case["exposure"])[..., None] * tint

    # optics: defocus blur, mild radial distortion
    img = cv2.GaussianBlur(img, (0, 0), case["blur"])
    if case["k1"] != 0:
        mx, my = np.meshgrid(np.arange(Wi, dtype=np.float32), np.arange(Hi, dtype=np.float32))
        nx, ny = (mx - Wi / 2) / (Wi / 2), (my - Hi / 2) / (Wi / 2)
        r2 = nx * nx + ny * ny
        s = 1 + case["k1"] * r2
        img = cv2.remap(img, (nx * s * Wi / 2 + Wi / 2).astype(np.float32),
                        (ny * s * Wi / 2 + Hi / 2).astype(np.float32), cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_REPLICATE)

    srgb = to_srgb(img) * 255
    srgb += np.random.default_rng(case["seed"]).normal(0, case["noise"], srgb.shape)
    out = np.clip(srgb, 0, 255).astype(np.uint8)[..., ::-1]
    name = case["name"]
    cv2.imwrite(os.path.join(out_dir, name + ".jpg"), out, [cv2.IMWRITE_JPEG_QUALITY, case["jpeg"]])

    rings = []
    for outer, holes in poly_rings(geom):
        rings.append({"outer": outer.tolist(), "holes": [h.tolist() for h in holes]})
    meta = dict(case)
    meta.update({
        "truth": rings,
        "height_mm": height,
        "area_mm2": geom.area,
        "camera_mm": cam.tolist(),
        "f_px": f,
        "img_px_per_mm": centre_scale,
    })
    with open(os.path.join(out_dir, name + ".json"), "w") as fh:
        json.dump(meta, fh)
    return meta


DEVICES = [
    # name, image size (w, h), 35 mm equivalent focal, residual radial distortion range, noise, jpeg
    ("ultrawide", (4000, 3000), 13, (-0.06, 0.06), (3, 6), (75, 90)),
    ("tele",      (4032, 3024), 70, (0.0, 0.0),   (2, 5), (80, 95)),
    ("lowres",    (1600, 1200), 28, (-0.02, 0.02), (3, 7), (65, 80)),
    ("webcam",    (1920, 1080), 30, (-0.04, 0.04), (4, 8), (60, 75)),
    ("dslr",      (6000, 4000), 50, (-0.01, 0.01), (1, 2), (92, 97)),
    ("phone48",   (8000, 6000), 24, (-0.01, 0.01), (2, 4), (85, 95)),
]


def make_device_cases(n, seed):
    """Cases spread over very different cameras; the camera distance follows the focal
    length so that the sheet fills a typical part of the frame."""
    base = make_cases(n, seed)
    rng = random.Random(seed + 99)
    out = []
    for i, c in enumerate(base):
        name, (w, h), f35, k1r, nz, jq = DEVICES[i % len(DEVICES)]
        portrait = rng.random() < 0.5 and name not in ("webcam",)
        c = dict(c)
        c["img_w"], c["img_h"] = (h, w) if portrait else (w, h)
        c["f35"] = f35
        fill = rng.uniform(0.55, 0.85)  # sheet long side relative to the long image side
        sheet_h = {"a5": 210, "a4": 297, "a3": 420, "letter": 279.4}[c["format"]]
        # distance where the sheet's long side spans `fill` of the long image side
        fov_long = 2 * math.atan(36 / 2 / f35)
        c["dist"] = sheet_h / fill / (2 * math.tan(fov_long / 2))
        c["k1"] = rng.uniform(*k1r)
        c["noise"] = rng.uniform(*nz)
        c["jpeg"] = rng.randint(*jq)
        c["name"] = f"d{i:03d}_{name}_{c['shape']}_{c['color']}_{c['format']}"
        out.append(c)
    return out


def make_gear_cases(n, seed):
    base = make_cases(n, seed)
    out = []
    for i, c in enumerate(base):
        c = dict(c)
        c["shape"] = list(GEARS)[i % len(GEARS)]
        c["format"] = "a4"
        c["dist"] = random.Random(seed + i).uniform(250, 380)
        c["name"] = f"g{i:03d}_{c['shape']}_{c['color']}"
        out.append(c)
    return out


def make_multi_cases(n, seed, views=5):
    """The same thick part photographed several times from different directions: four
    oblique views around it plus one roughly from above. Object, sheet and light stay."""
    base = make_cases(n, seed)
    shapes = list(THICK)
    out = []
    for i, c in enumerate(base):
        rng = random.Random(seed * 7 + i)
        scene = dict(c)
        scene["shape"] = shapes[i % len(shapes)]
        scene["format"] = "a4"
        scene["obj_rot"] = rng.uniform(0, 180)
        az0 = rng.uniform(0, 360)
        for j in range(views):
            v = dict(scene)
            v["seed"] = c["seed"] * 10 + j
            if j < views - 1:
                v["tilt"] = rng.uniform(14, 26)
                v["tilt_dir"] = az0 + j * 360 / (views - 1) + rng.uniform(-15, 15)
            else:
                v["tilt"] = rng.uniform(0, 5)
                v["tilt_dir"] = rng.uniform(0, 360)
            v["dist"] = rng.uniform(260, 380)
            v["roll"] = rng.uniform(-15, 15) + rng.choice([0, 90, 180, 270])
            v["aim_dx"], v["aim_dy"] = rng.uniform(-10, 10), rng.uniform(-10, 10)
            v["blur"] = rng.uniform(0.5, 1.4)
            v["noise"] = rng.uniform(1.5, 4)
            v["exposure"] = rng.uniform(0.9, 1.1)
            v["group"] = f"m{i:02d}"
            v["name"] = f"m{i:02d}_{scene['shape']}_{scene['color']}_v{j}"
            out.append(v)
    return out


def make_side_cases(seed):
    """Top and side photos of two parts; the side photos show the part tipped onto its side."""
    base = make_cases(8, seed)
    out = []
    for i, (top, side) in enumerate([("blocktop", "blockside"), ("steptop", "stepside")] * 2):
        for j, shape in enumerate((top, side)):
            c = dict(base[i * 2 + j])
            c.update(shape=shape, format="a4", color=["black", "blue", "red", "wood"][i], obj_rot=random.Random(seed + i * 7 + j).uniform(-12, 12),
                     tilt=random.Random(seed + i * 3 + j).uniform(0, 18), dist=random.Random(seed + i + j).uniform(280, 360), shadow=0.15)
            c["name"] = f"s{i}_{'top' if j == 0 else 'side'}_{shape}"
            c["group"] = f"s{i}"
            out.append(c)
    return out


def make_hole_cases(seed):
    """Light parts with holes under contact shadows of increasing strength."""
    base = make_cases(12, seed)
    out = []
    k = 0
    for shape in ("plate", "thickplate", "tube"):
        for color in ("lightgray", "steel", "yellow"):
            for shadow in (0.15, 0.3, 0.45):
                c = dict(base[k % len(base)]); k += 1
                c.update(shape=shape, color=color, shadow=shadow, format="a4", tilt=random.Random(seed + k).uniform(0, 10))
                c["name"] = f"h{k:02d}_{shape}_{color}_s{int(shadow * 100)}"
                out.append(c)
    return out


def make_cases(n, seed):
    rng = random.Random(seed)
    shapes = list(SHAPES)
    colors = list(COLORS)
    cases = []
    for i in range(n):
        shape = shapes[i % len(shapes)]
        color = colors[(i * 3 + i // len(shapes)) % len(colors)]
        fmt = rng.choice(["a4", "a4", "a4", "a3", "a5"])
        if fmt == "a5" and shape in ("ruler", "wrench", "bracket"):
            fmt = "a4"
        portrait = rng.random() < 0.6
        cases.append({
            "name": f"c{i:03d}_{shape}_{color}_{fmt}",
            "seed": seed * 1000 + i,
            "shape": shape,
            "color": color,
            "format": fmt,
            "obj_rot": rng.uniform(0, 180) if shape not in ("ruler", "wrench") else rng.uniform(80, 100),
            "obj_dx": rng.uniform(-8, 8),
            "obj_dy": rng.uniform(-8, 8),
            "shadow": rng.choice([0.0, 0.15, 0.3, 0.45]),
            "shadow_dx": rng.uniform(-4, 4),
            "shadow_dy": rng.uniform(-4, 4),
            "img_w": 3024 if portrait else 4032,
            "img_h": 4032 if portrait else 3024,
            "f35": rng.choice([24, 26, 26, 28]),
            "dist": {"a5": 1.0, "a4": 1.0, "a3": 1.4}[fmt] * rng.uniform(250, 420),
            "tilt": rng.uniform(0, 25),
            "tilt_dir": rng.uniform(0, 360),
            "roll": rng.uniform(-15, 15) + rng.choice([0, 90, 180, 270]),
            "aim_dx": rng.uniform(-10, 10),
            "aim_dy": rng.uniform(-10, 10),
            "light_grad": rng.uniform(0.0, 0.5),
            "light_dir": rng.uniform(0, 360),
            "tint": [rng.uniform(0.92, 1.05), 1.0, rng.uniform(0.85, 1.08)],
            "exposure": rng.uniform(0.85, 1.15),
            "blur": rng.uniform(0.5, 1.6),
            "k1": rng.choice([0.0, 0.0, 0.01, -0.01]),
            "noise": rng.uniform(1.5, 5),
            "jpeg": rng.choice([80, 88, 95]),
        })
    return cases


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default="cases")
    ap.add_argument("--only", default=None)
    ap.add_argument("--devices", action="store_true", help="vary the camera strongly (ultra-wide, tele, low-res ...)")
    ap.add_argument("--gears", action="store_true", help="standard involute spur gears")
    ap.add_argument("--multi", action="store_true", help="thick parts, several photos per part")
    ap.add_argument("--side", action="store_true", help="top and side views of blocks")
    ap.add_argument("--holes", action="store_true", help="light parts with holes and shadows")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    gen = (lambda n, seed: make_hole_cases(seed)) if args.holes else (lambda n, seed: make_side_cases(seed)) if args.side else make_multi_cases if args.multi else make_gear_cases if args.gears else make_device_cases if args.devices else make_cases
    for c in gen(args.n, args.seed):
        if args.only and args.only not in c["name"]:
            continue
        if os.path.exists(os.path.join(args.out, c["name"] + ".json")):
            continue
        m = render(c, args.out)
        print(c["name"], f"{m['img_px_per_mm']:.2f} px/mm")
