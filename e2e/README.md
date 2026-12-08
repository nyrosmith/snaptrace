# End-to-end tests

Requirements: Python 3 with `playwright` (Chromium), `opencv-python`, `numpy`, `shapely`, `ezdxf`, `svgpathtools`, `reportlab` and `matplotlib`. `fc_test.py` and `model_test.py` additionally need FreeCAD (`freecadcmd`), the PDF check needs `pdftoppm`.

Run all scripts from the `e2e/` folder after `npm run build`; they load the app from `dist/` (other folder: `SNAPTRACE_APPDIR=…` or `bench.py --app …`).

```sh
python3 synth.py --out cases                 # synthetic photos with known contour
python3 synth.py --devices --out cases_dev    # different cameras
python3 synth.py --gears --out cases_gear     # gears
python3 synth.py --multi --n 12 --out cases_multi   # thick parts, 5 photos each from different directions
python3 synth.py --side --out cases_side      # top view and side view of the same blocks
python3 synth.py --holes --out cases_holes    # light parts with holes in shadow

python3 bench.py                              # contour deviation (mean_dev, Hausdorff, area)
python3 bench.py --fit --snap                 # with shape fitting and standard dimensions
python3 bench.py --known --no-exif --fit      # calibration from a known dimension
python3 bench.py --cases cases_gear --fit --ideal

python3 bench.py --cases cases_holes          # holes in shadow
PLOT=1 python3 bench.py --filter c016         # diagnosis: /tmp/plot_<case>.png (result, ground truth, raw contour)

python3 bench_multi.py                        # single photo vs. 2/3/4/5 photos combined

python3 ux_test2.py        # UI: empty state, errors, measuring, table, keyboard, mobile
python3 calib_ui_test.py   # "known dimension" with mouse and touch
python3 editor_test.py     # editor, undo/redo, ideal gear
python3 err_test.py        # error cases
python3 export_test.py     # marker sheet PDF, SVG, DXF
python3 fit_export_test.py # areas SVG/DXF against the app
python3 pdf_test.py        # 1:1 PDF
python3 multi_ui_test.py   # several photos: add, switch, remove, foreign photo
python3 camera_test.py     # live camera (Chromium test camera), manifest, service worker
python3 resp_test.py       # UI responsiveness during processing
python3 fc_test.py /path/to/freecadcmd     # open and check the .FCStd in FreeCAD
python3 model_test.py /path/to/freecadcmd  # constrained sketches, extrusion, side view, holder (ALL=1: all cases)
```

Screenshots are written to `shots/`.
