<h1 align="center">
  <img src="docs/images/logo.png" alt="" height="56"><br>
  snaptrace
</h1>

<p align="center"><b>Photograph a part, get a to-scale drawing.</b><br>
Contour from a phone photo, exported as SVG, DXF or a fully constrained FreeCAD sketch.</p>

<p align="center">
  <a href="https://nyrosmith.github.io/snaptrace/"><b>▶ Open snaptrace</b></a>
</p>

<p align="center">
  <a href="https://github.com/nyrosmith/snaptrace/releases"><img src="https://img.shields.io/github/v/release/nyrosmith/snaptrace" alt="Release"></a>
  <img src="https://img.shields.io/badge/runs%20in-the%20browser-0b6bcb" alt="Runs in the browser">
  <img src="https://img.shields.io/badge/UI-German-555" alt="UI: German">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/nyrosmith/snaptrace" alt="License: MIT"></a>
</p>

| Your photo | What snaptrace makes of it |
|---|---|
| ![Photo of a gear on the marker sheet](docs/images/photo-gear.jpg) | ![Detected, rectified contour of the gear](docs/images/result-gear.png) |

## What is it?

You need a replacement for a broken bracket, a holder that fits a tool exactly, or a gasket for an odd-shaped lid. Measuring the outline with calipers is tedious, and curved shapes are nearly impossible. **snaptrace** does it with a photo: put the part on a printed marker sheet, take a picture with your phone, and get a precise, to-scale contour ready for CAD, a laser cutter or a 3D printer.

**Who is it for?** Makers, repairers and anyone working with FreeCAD who needs to reproduce an existing flat part, or something that fits around one. Everything runs in your browser; your photos are never uploaded.

> The user interface is in German.

## Highlights

- **Accurate to scale:** markers on the sheet correct perspective and lens distortion, and you can calibrate with a known dimension.
- **Clean geometry:** lines, arcs and circles instead of a jagged outline, with standard angles and hole sizes snapped into place.
- **Recognises gears** (with an ideal involute profile) and **metric screw holes**.
- **Ready for FreeCAD:** a fully constrained sketch, optionally with a body (extrusion, turned part, or a holder block with a matching pocket).
- **Thick parts:** several photos from around the part are combined, and the height is derived from them.
- **Works offline** as an installable web app, with a live camera mode that shows marker detection while you aim.

![The whole workflow on one page: marker sheet, photo, settings, result and export](docs/images/workflow.png)

## Getting started

1. Open **[nyrosmith.github.io/snaptrace](https://nyrosmith.github.io/snaptrace/)** (on your phone or computer).
2. Download the **marker sheet** PDF and print it at 100 %.
3. Put the part inside the dashed area and **photograph it from above** so that all 8 markers are visible.
4. **Load the photo** and export as SVG, DXF, FreeCAD (.FCStd), JSON or a 1:1 PDF.

## Documentation

- [User guide](docs/user-guide.md): step by step, tips for good photos, all features, known limitations
- [Development](docs/development.md): build, tests, hosting, [architecture](docs/architecture.md)

## Status

Version 1.0. Accuracy has been verified with synthetic photos of known geometry, not yet with a set of real test photos. Very light parts with strong shadows and hidden recesses are the main limits (see the [user guide](docs/user-guide.md#known-limitations)). Results from real parts and bug reports are very welcome in [Issues](https://github.com/nyrosmith/snaptrace/issues).

## Related projects

snaptrace is part of a small set of tools for makers:

- [Nyro UI](https://github.com/nyrosmith/freecad-nyroui): a modern, switchable interface for FreeCAD, where your snaptrace sketches end up
- [shapesmith](https://github.com/nyrosmith/shapesmith): cookie cutters, key tags, signs and laser-cut boxes in the browser
- [Kramuri](https://github.com/nyrosmith/kramuri): a self-hosted library for laser, 3D printing and CAD files

## License

MIT, see [LICENSE](LICENSE). Bundled third-party components: [OpenCV.js](https://github.com/TechStark/opencv-js) (Apache License 2.0) and [Clipper](https://www.npmjs.com/package/clipper-lib) by Angus Johnson (Boost Software License 1.0).
