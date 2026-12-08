# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

snaptrace is a static browser app (TypeScript, bundled with esbuild) that turns a photo of a part on a printed marker sheet into a to-scale contour and exports SVG, DXF, FreeCAD (.FCStd), JSON and 1:1 PDF. No backend. Processing runs in a Web Worker with OpenCV.js and Clipper.

Architecture, data flow and algorithms: `docs/architecture.md`. End-to-end tests: `e2e/README.md`.

## Commands

```sh
npm install
npm run build     # dist/
npm run watch
npm run check     # tsc, strict
npm test          # unit tests, node --test with --experimental-strip-types (Node >= 22.6)
python3 -m http.server -d dist   # serve; file:// does not work
```

## Conventions

- `src/core` has no DOM access and receives OpenCV and Clipper through `core/deps.ts`.
- Only the worker loads `opencv.js` and `clipper.js`.
- Core coordinates are mm on the sheet, y pointing down; DXF and FreeCAD exports use y up with the origin at the bottom left of the contour.
- Data crossing the worker boundary goes through `core/wire.ts` (`ring.prims` and `ring.dense` are transferred explicitly).
- Code, comments and docs in English; UI texts in German.
- Verify changes with `npm run check`, `npm test` and `npm run build`. Algorithm changes should be checked with `e2e/bench.py` against synthetic cases.
