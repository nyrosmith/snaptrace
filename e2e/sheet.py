"""Marker sheet layout and PDF generation.

All coordinates are in millimetres, origin at the top-left corner of the
sheet, x to the right, y downwards (portrait orientation).

Every sheet format uses its own block of ArUco IDs, so the pipeline can
detect the format from the photo without any user input.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

ARUCO_DICT_ID = cv2.aruco.DICT_4X4_50
MARKERS_PER_SHEET = 8


@dataclass(frozen=True)
class SheetFormat:
    key: str
    width: float
    height: float
    marker_size: float
    margin: float
    id_base: int


FORMATS: dict[str, SheetFormat] = {
    f.key: f
    for f in [
        SheetFormat("a5", 148.0, 210.0, 18.0, 8.0, 0),
        SheetFormat("a4", 210.0, 297.0, 24.0, 8.0, 8),
        SheetFormat("a3", 297.0, 420.0, 30.0, 8.0, 16),
        SheetFormat("letter", 215.9, 279.4, 24.0, 8.0, 24),
    ]
}


@dataclass
class SheetLayout:
    fmt: SheetFormat
    # marker id -> 4x2 array of corner coordinates (TL, TR, BR, BL) in mm
    markers: dict[int, np.ndarray] = field(default_factory=dict)
    # (x0, y0, x1, y1) of the free area where objects may be placed
    work_area: tuple[float, float, float, float] = (0, 0, 0, 0)
    # two marker corners whose distance the user can measure as print check
    check_points: tuple[np.ndarray, np.ndarray] | None = None

    @property
    def size(self) -> tuple[float, float]:
        return self.fmt.width, self.fmt.height


def layout_for(fmt: SheetFormat) -> SheetLayout:
    w, h, s, m = fmt.width, fmt.height, fmt.marker_size, fmt.margin
    # top-left positions of the 8 markers: 4 corners + 4 edge midpoints
    positions = [
        (m, m),                          # top-left
        ((w - s) / 2, m),                # top-mid
        (w - m - s, m),                  # top-right
        (w - m - s, (h - s) / 2),        # right-mid
        (w - m - s, h - m - s),          # bottom-right
        ((w - s) / 2, h - m - s),        # bottom-mid
        (m, h - m - s),                  # bottom-left
        (m, (h - s) / 2),                # left-mid
    ]
    layout = SheetLayout(fmt=fmt)
    for i, (x, y) in enumerate(positions):
        layout.markers[fmt.id_base + i] = np.array(
            [[x, y], [x + s, y], [x + s, y + s], [x, y + s]], dtype=np.float64
        )
    gap = 4.0
    inset = m + s + gap
    layout.work_area = (inset, inset, w - inset, h - inset)
    # outer-left corner of the top-left marker to outer-right of top-right
    layout.check_points = (
        layout.markers[fmt.id_base + 0][0],
        layout.markers[fmt.id_base + 2][1],
    )
    return layout


def layout_for_id(marker_id: int) -> SheetLayout | None:
    for fmt in FORMATS.values():
        if fmt.id_base <= marker_id < fmt.id_base + MARKERS_PER_SHEET:
            return layout_for(fmt)
    return None


def marker_bits(marker_id: int) -> np.ndarray:
    """6x6 module array (including the black border), True = black."""
    d = cv2.aruco.getPredefinedDictionary(ARUCO_DICT_ID)
    img = cv2.aruco.generateImageMarker(d, marker_id, 6)
    return img == 0


def render_sheet_image(layout: SheetLayout, px_per_mm: float) -> np.ndarray:
    """Raster image of the sheet (white paper, black markers), uint8 gray."""
    w = int(round(layout.fmt.width * px_per_mm))
    h = int(round(layout.fmt.height * px_per_mm))
    img = np.full((h, w), 255, np.uint8)
    for mid, corners in layout.markers.items():
        bits = marker_bits(mid)
        x0, y0 = corners[0]
        mod = layout.fmt.marker_size / 6.0
        for r in range(6):
            for c in range(6):
                if bits[r, c]:
                    p0 = (x0 + c * mod) * px_per_mm, (y0 + r * mod) * px_per_mm
                    p1 = (x0 + (c + 1) * mod) * px_per_mm, (y0 + (r + 1) * mod) * px_per_mm
                    img[int(round(p0[1])):int(round(p1[1])),
                        int(round(p0[0])):int(round(p1[0]))] = 0
    return img


def write_pdf(layout: SheetLayout, path: str) -> None:
    from reportlab.lib.colors import Color, black
    from reportlab.pdfgen import canvas

    MM = 72.0 / 25.4
    fmt = layout.fmt
    c = canvas.Canvas(path, pagesize=(fmt.width * MM, fmt.height * MM))
    c.setTitle(f"snaptrace Markerblatt {fmt.key.upper()}")

    def pt(x: float, y: float) -> tuple[float, float]:
        # reportlab origin is bottom-left
        return x * MM, (fmt.height - y) * MM

    c.setFillColor(black)
    c.setStrokeColor(black)
    for mid, corners in layout.markers.items():
        bits = marker_bits(mid)
        x0, y0 = corners[0]
        mod = fmt.marker_size / 6.0
        for r in range(6):
            for col in range(6):
                if bits[r, col]:
                    # merge runs are unnecessary; abutting rects render fine
                    px, py = pt(x0 + col * mod, y0 + (r + 1) * mod)
                    c.rect(px, py, mod * MM + 0.01, mod * MM + 0.01, stroke=0, fill=1)

    # working area frame
    x0, y0, x1, y1 = layout.work_area
    c.setStrokeColor(Color(0.75, 0.75, 0.75))
    c.setLineWidth(0.4)
    c.setDash(3, 3)
    px, py = pt(x0, y1)
    c.rect(px, py, (x1 - x0) * MM, (y1 - y0) * MM, stroke=1, fill=0)
    c.setDash()

    # labels in the top band between top-left and top-mid marker
    p_a, p_b = layout.check_points
    dist = float(np.linalg.norm(p_b - p_a))
    from reportlab.pdfbase.pdfmetrics import stringWidth

    lines = [
        ("Helvetica-Bold", f"snaptrace Markerblatt {fmt.key.upper()}"),
        ("Helvetica", "Mit 100 % / Originalgröße drucken."),
        ("Helvetica", "Prüfmaß: Außenkante Marker links oben"),
        ("Helvetica", f"bis rechts oben = {dist:.1f} mm"),
        ("Helvetica", "Objekt in den gestrichelten Bereich legen."),
    ]
    s, m = fmt.marker_size, fmt.margin
    # free band between top-left and top-mid marker, keeping 3 mm quiet zone
    tx = m + s + 3
    avail_w = (fmt.width - s) / 2 - 3 - tx
    avail_h = s
    size = 7.0
    while size > 3.0:
        widest = max(stringWidth(t, f, size) for f, t in lines) / MM
        line_h = size * 1.25 / MM
        if widest <= avail_w and line_h * len(lines) <= avail_h:
            break
        size -= 0.25
    line_h = size * 1.25 / MM
    c.setFillColor(Color(0.35, 0.35, 0.35))
    for i, (font, text) in enumerate(lines):
        c.setFont(font, size)
        c.drawString(*pt(tx, m + line_h * (i + 1) - 0.25 * line_h), text)

    c.showPage()
    c.save()


def main() -> None:
    import argparse
    import os

    ap = argparse.ArgumentParser(description="Markerblatt als PDF erzeugen")
    ap.add_argument("--format", choices=sorted(FORMATS), default="a4")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()
    layout = layout_for(FORMATS[args.format])
    out = args.out or f"markerblatt-{args.format}.pdf"
    write_pdf(layout, out)
    print(os.path.abspath(out))


if __name__ == "__main__":
    main()
