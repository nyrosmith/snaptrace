/** Point in millimetres (sheet or final coordinates) or pixels, depending on context. */
export type Pt = [number, number];

/**
 * Fitted primitives in sheet/final coordinates (y down).
 * "sweep" is signed in radians; positive = increasing atan2 angle.
 */
export type Line = { t: 'line'; a: Pt; b: Pt; axis?: 'h' | 'v' };
export type Arc = { t: 'arc'; c: Pt; r: number; a: Pt; b: Pt; sweep: number };
export type Circle = { t: 'circle'; c: Pt; r: number; rMeasured?: number };
export type Prim = Line | Arc | Circle;

/**
 * Closed ring of points. When shape fitting succeeded, `prims` holds the lines, arcs or
 * circle the points were sampled from; `dense` keeps the measured contour.
 */
export type Ring = Pt[] & { prims?: Prim[] | null; dense?: Pt[] };

export interface Gear {
  z: number; m: number; mRoot: number; mStd: number; dev: number;
  da: number; df: number; c: Pt; phase: number;
}

export interface Obj {
  outer: Ring;
  holes: Ring[];
  area: number;
  perimeter: number;
  size: [number, number];
  bbox: [number, number, number, number];
  /** outline enlarged by the clearance for a receptacle */
  clearance?: Ring;
  gear?: Gear;
  gearIdeal?: boolean;
}

/** Raw geometry before measurement (outer ring + holes). */
export interface Shape { outer: Ring; holes: Ring[] }

/** Final transform: final = c + s * R(rot) * (p - c). */
export interface Xf { c: Pt; s: number; cos: number; sin: number }

export interface Camera {
  center: number[]; height: number; foot: Pt; tilt: number;
  f35?: number; focalSource?: string;
}

export interface Lens { k: number; cx: number; cy: number; norm: number; rmsBefore?: number; rmsAfter?: number }

export interface FoundMarker { id: number; pts: Pt[] }

export interface SheetFormat { key: string; label: string; w: number; h: number; s: number; m: number; base: number }

export interface SheetLayout {
  fmt: SheetFormat;
  markers: Map<number, Pt[]>;
  work: [number, number, number, number];
  check: [Pt, Pt];
  checkDist: number;
}

export interface Calib { p1: Pt; p2: Pt; length?: number }

export interface Options {
  /** 'auto': height from several photos (multi-view only) */
  thick: 'none' | 'height' | 'known' | 'auto';
  height: number;
  calib: Calib | null;
  offset: number;
  holes: boolean;
  threshold: number;
  simplify: number;
  fit: boolean;
  align: boolean;
  snap: boolean;
  fitTol: number;
  minArea: number;
  check: number | null;
  focal: number | null;
  idealGears: Set<number> | number[];
  /** body for the FreeCAD export; 'turned' changes the analysis (turned part lying on the sheet) */
  body?: 'none' | 'extrude' | 'side' | 'turned';
  /** clearance of the receptacle outline (mm), null: no receptacle */
  clearance?: number | null;
}

/** Everything the worker computes once per photo (kept in the worker). */
export interface Analysis {
  layout: SheetLayout;
  found: FoundMarker[];
  Himg2mm: number[];
  Hmm2img: number[];
  lens: Lens;
  rms: number;
  maxErr: number;
  photoPpm: number;
  ppm: number;
  rect: { w: number; h: number; x0: number; y0: number; image?: ImageData };
  C: Float32Array;
  /** chromaticity distance from the paper (worker only) */
  K: Float32Array;
  objLevel: number;
  camera: Camera;
  pose: (f35: number) => Camera;
  warnings: string[];
  image: { w: number; h: number };
}

/** The part of the analysis the UI needs (structured-clone safe). */
export type AnalysisInfo = Omit<Analysis, 'C' | 'K' | 'pose' | 'rect' | 'layout'> & {
  rect: { w: number; h: number; x0: number; y0: number };
  formatKey: string;
};

export interface Segmentation {
  rings: Pt[][];
  level: number;
  touches: boolean;
  weak: Pt[];
  weakShare: number;
}

export interface CalibResult { measured: number; height?: number; uniform?: number }

export interface Geometry {
  objects: Obj[];
  parallax: { D: number; h: number; k: number; foot: Pt } | { error: string } | null;
  scale: number;
  xf: Xf;
  rot: number;
  calib: CalibResult | null;
  silhouette: Shape[];
  error: string | null;
  cam: Camera;
  /** several photos of the same part */
  multi: MultiInfo | null;
  /** turned part: half profile and axis */
  turned?: TurnedInfo | null;
  /** side view of the same part (body 'side') */
  side?: Geometry | null;
}

export interface TurnedInfo {
  /** half profile: x along the axis from 0, y = radius (y up) */
  profile: Prim[];
  length: number;
  diameters: number[];
  axisHeight: number;
  tilt: number;
  /** start of the axis in final coordinates (the axis runs along +x) */
  x0: number;
  axisY: number;
}

export interface ViewReport {
  cam: Camera;
  /** mean distance between this photo's footprint and the combined result, mm */
  dev: number;
  used: boolean;
  reason?: string;
}

export interface MultiInfo {
  views: ViewReport[];
  /** height used for the perspective correction, mm */
  height: number;
  /** height estimated from the photos (null: not determinable or not requested) */
  heightAuto: number | null;
  /** how clearly the photos pin down the height: disagreement growth for ±3 mm, mm */
  sharpness: number;
}
