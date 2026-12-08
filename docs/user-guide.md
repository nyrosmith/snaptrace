# User guide

← [Back to README](../README.md)

The interface is in German; labels are quoted as they appear in the app.

## Step by step

1. **Print the marker sheet.** Under *Markerblatt*, choose A5, A4, A3 or US Letter and save the PDF. Print it at 100 % (actual size). Measure the check distance printed on the sheet; if it differs from the nominal value, enter the measured value under *Gemessenes Prüfmaß*.
2. **Place the part** inside the dashed area of the sheet.
3. **Take a photo** from above with all 8 markers visible. Alternatively, use the live camera (*Kamera*): it shows the detected markers and the tilt while you aim.
4. **Load the photo** with the file picker, by drag and drop, or by pasting it (`Ctrl+V`).
5. **Check and adjust** the detection settings, edit the contour if needed (*Bearbeiten*), measure (*Messen*) and export.

## Tips for good photos

- Even, diffuse light from above. Hard shadows make the edge uncertain; snaptrace marks uncertain edges in yellow.
- Flat parts: one photo straight from above.
- Thick parts: 3–5 photos taken obliquely from around the part, without moving it. snaptrace combines them and derives the part height.

## Features

- **Shape fitting:** lines, arcs and circles instead of a jagged polyline; standard dimensions snap into place (edges at 0°/90°/45°, holes to standard diameters).
- **Gears:** detection with an ideal involute profile.
- **Screw holes:** metric hole detection (tap drill and ISO 273 clearance holes).
- **Calibration from a known dimension:** set two points on a known length and enter its real value.
- **FreeCAD export:** a fully constrained sketch and, optionally, a body: extrusion, top plus side view, turned part (revolution), or a holder block with a pocket for the part.
- **Export formats:** SVG, DXF, FreeCAD (.FCStd), JSON and a 1:1 PDF for checking against the real part.
- **Installable web app (PWA)** that works offline after the first visit.

## Known limitations

- Light grey parts with strong shadows: the edge is uncertain there (marked yellow). Holes in the deep shadow of a light grey part can hardly be told apart from the part; diffuse light from above helps.
- Holes in thick parts photographed obliquely from one direction only are hidden by perspective; several photos from around the part avoid this.
- Undercuts and recesses not visible from outside are not captured, even with several photos.
- Turned parts: bores along the axis are not visible in the photo. Shoulders are accurate to about ±0.5 mm, diameters more accurately. Turned parts are tested only analytically, not with rendered photos.
- Changes in the contour editor apply to the sketch, not to the turned profile or the side profile.
- Tested with synthetic photos so far, not with a set of real test photos.
