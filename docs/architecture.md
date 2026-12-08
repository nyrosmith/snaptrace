# Architecture

## Layout

```
src/
  core/          analysis and geometry, no DOM
    deps.ts        injection of OpenCV and Clipper (set by the worker)
    types.ts       shared types
    analyze.ts     marker detection, homography, lens distortion, rectification, contrast map
    camera.ts      camera pose and focal length from the homography
    segment.ts     contours from the contrast map, sub-pixel edge refinement
    build.ts       thickness correction, calibration, shape fitting, alignment → Geometry
    multi.ts       several photos: height from agreement, intersection of the footprints
    sketch.ts      FreeCAD sketch: constraints (rank-based selection) and solver
    turned.ts      turned parts: radius profile from the silhouette
    side.ts        side profile for the body from top view + side view
    holes.ts       holes: tap drill / clearance hole of metric screws
    fit.ts         fit lines, arcs and circles into a closed contour
    shape.ts       standard dimensions, alignment, dimensions of an object
    gear.ts        gear detection, ideal involute profile
    clip.ts        Clipper helpers (union, footprint of thick parts)
    geom.ts, lens.ts, sheet.ts, exif.ts, format.ts, errors.ts
    wire.ts        transfer format worker ↔ UI
    export/        svg, dxf, fcstd + fcdoc (FreeCAD), pdf (marker sheet, check drawing), json, zip
  worker/
    protocol.ts    messages between UI and worker
    worker.ts      holds the analyses of all photos, answers analyze/remove/compute
  ui/
    main.ts        entry point, wiring, export, keyboard, test hook
    controller.ts  load photo, trigger recomputation, apply result
    client.ts      promise API to the worker
    state.ts       UI state
    viewer.ts      view with zoom/pan, drawing of the contours
    panels.ts      read settings, result table, measurement details
    calibrate.ts   "known dimension"
    measure.ts     measuring tool
    editor.ts      contour editing (drag transitions, line ↔ arc, delete, undo)
    camera.ts      live camera with marker check
    body.ts        card "FreeCAD model": body, side view, turned part, holder, preview
    io.ts          DOM helpers, saving
static/          index.html, styles.css, manifest.json, icons/
test/            unit tests
e2e/             end-to-end tests (Python)
build.mjs        esbuild build, generates the service worker
```

## Flow

1. The UI decodes the photo (`createImageBitmap`, EXIF orientation), scales it down to at most 4600 px and reads the focal length from EXIF.
2. The pixels are transferred (without copy) to the worker. `analyze` finds the markers, estimates lens distortion and camera, rectifies the sheet and computes the contrast map. It returns the parameters and the rectified image for display.
3. Every settings change sends `compute`. The worker segments again only if edge threshold, minimum size or "holes" changed, then builds the geometry. While a computation runs, only the newest waiting request is kept; older ones are dropped.
4. Exports and the contour editor run in the UI on the received geometry.

The UI does not block during processing: zooming, panning and input stay responsive. If the worker dies (for example out of memory), a message is shown and a new worker is started.

### Live camera

`ui/camera.ts` shows the detected markers, the work area and the tilt angle while aiming (checked in the worker on 960 px frames). The shutter takes the full sensor image (`ImageCapture`, otherwise the video frame). The first photo starts a new part, further photos are added as additional views. Without camera access (for example in an embedded iframe) the system camera opens through the file input.

## Several photos of the same part

A thick part can be photographed several times from different directions (3–5 photos, obliquely from around the part, without moving it). All photos share the sheet coordinate system through the markers; each provides a silhouette and its camera position (`multi.ts`, `buildMultiGeometry` in `build.ts`):

- For an assumed height h every photo gives a footprint B_i(h) (like the thickness correction with one photo). At the correct height all of them agree; below it each is too large on the side facing away from its camera, above it too small, each on a different side.
- The height is therefore where the photos differ least: h* = argmin area(∪ B_i) − area(∩ B_i) (coarse search, then golden-section search).
- The result is ∩ B_i(h*). The intersection also combines what the individual photos see through holes; a single oblique photo partly hides holes in thick parts.
- Photos that do not show the same part at the same place (low overlap of the silhouettes) or differ clearly after combination (part moved, blurred photo) are not used and are marked in the UI.
- If all photos are taken from one side, the height cannot be determined (parameter `sharpness`); the photos are then combined without thickness correction and a hint is shown.

## FreeCAD model

`export/fcstd.ts` writes the document with `export/fcdoc.ts` (minimal Document.xml; bodies are marked as touched and are created in FreeCAD with one recompute).

- **Fully constrained sketch** (`sketch.ts`): constraints are proposed in a fixed order: coincidence (endpoint tangency at smooth transitions), horizontal/vertical, equal radii, radii and diameters, positions of horizontal/vertical edges from the origin (ordinate dimensions, so rounding errors do not add up), remaining lengths and angles, arc angles, hole positions. A constraint is kept only if it increases the rank of the Jacobian; at full rank the sketch is fully constrained and redundant dimensions (for example the last edge of a closed loop) are dropped. The sketch is then solved with the rounded values (damped Gauss-Newton); if the solution deviates by more than 0.3 mm, exact values are used, if necessary without tangencies.
- **Holes:** diameters that match the tap drill or the clearance hole (ISO 273) of a metric screw are labelled in the table and named accordingly in FreeCAD (`holes.ts`).
- **Bodies:** extrusion (Pad); top view + side view (Pad, then a through-all Pocket with the frame around the side profile); turned part (Revolution of the half profile). Optionally a **holder**: block with a pocket of the contour enlarged by the clearance. The rectified photo is placed as an image plane below the sketch.
- **Side view** (`side.ts`): photos of the part tipped onto its side are evaluated like the top view; the width from the top view serves as thickness. Both views are aligned along the length; mirroring is set by the user.
- **Turned part** (`turned.ts`): photographed lying down, the points at axis height form the contour. For each cross section the radius follows exactly from the two camera tangent rays through the silhouette edges and the axis height (= largest radius; for a part resting on a collar, linear along the axis). Lengths are corrected for perspective along the axis; end faces visible beyond steps are detected and become sharp shoulders.

## Holes in light parts

Paper visible through a hole often lies in the shadow of the part and is then almost as dark as a light part, so the global mask misses such holes. For each object (`shadowedHoles` in `segment.ts`) regions that are clearly lighter than the object itself are searched and kept if their border is a sharp step (a shadow gradient is not). For coloured parts the chromaticity helps as well: paper keeps its chromaticity in shadow, a yellow part does not (map `K` from `contrastMap`). The same map sets edge points where the brightness step is too weak. Edge point normals are derived from the contour geometry, with one direction for the whole ring.

## Conventions

- Core coordinates are in mm on the sheet, y pointing down. DXF and FreeCAD export with y pointing up, origin at the bottom left of the contour.
- A `Ring` is a point array; fitted shapes are attached as `ring.prims`, the measured contour as `ring.dense`. They are transferred to the UI explicitly through `wire.ts`.
- Code and comments in English, UI texts in German.
