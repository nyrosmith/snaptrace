/** Application state shared by the UI modules. */
import type { AnalysisInfo, FoundMarker, Geometry, Obj, Prim, Pt, SheetLayout } from '../core/types.ts';
import type { SegInfo } from '../worker/protocol.ts';

/** An analysed photo as the UI knows it. */
export interface Doc extends AnalysisInfo {
  /** id of this photo in the worker */
  viewId: number;
  name: string;
  layout: SheetLayout;
  photo: HTMLCanvasElement;
  rectCanvas: HTMLCanvasElement;
}

export interface Handle { oi: number; ri: number; k: number; kind: 'joint' | 'mid' | 'centre' | 'radius'; p: Pt }
export interface ElementRef { oi: number; ri: number; k: number }
export type EditSnapshot = (Prim[] | null)[][];

export interface State {
  /** all photos of the current part */
  views: Doc[];
  /** index of the photo shown in the viewer */
  active: number;
  /** photos of the side view (part tipped onto its side) and their contours */
  sideViews: Doc[];
  sideSegs: SegInfo[];
  /** index of the shown side photo, -1: a top photo is shown */
  showingSide: number;
  /** orientation of the side profile relative to the top view */
  sideFlip: { x: boolean; z: boolean };
  /** the shown photo (views[active]) and its contours */
  A: Doc | null;
  seg: SegInfo | null;
  segs: SegInfo[];
  G: Geometry | null;
  photo: HTMLCanvasElement | null;
  view: 'rect' | 'photo';
  baseName: string;
  exclude: Set<number>;
  lastCount: number;
  calib: { p1: Pt; p2: Pt } | null;
  pick: { active: boolean; points: Pt[] };
  measure: { active: boolean; first: Pt | null };
  measures: { a: Pt; b: Pt }[];
  hover: number | null;
  errFound: FoundMarker[] | null;
  idealGears: Set<number>;
  edit: {
    active: boolean; sel: ElementRef | null;
    drag: { h: Handle; start: Prim[]; mids: (Pt | null)[] } | null;
    undo: EditSnapshot[]; redo: EditSnapshot[]; dirty: boolean;
  };
}

export const state: State = {
  views: [], active: 0, sideViews: [], sideSegs: [], showingSide: -1, sideFlip: { x: false, z: false }, A: null, seg: null, segs: [], G: null, photo: null, view: 'rect', baseName: 'umriss', exclude: new Set(), lastCount: -1,
  calib: null, pick: { active: false, points: [] }, measure: { active: false, first: null }, measures: [],
  hover: null, errFound: null, idealGears: new Set(),
  edit: { active: false, sel: null, drag: null, undo: [], redo: [], dirty: false },
};

/** Makes photo i the shown one. */
export function activate(i: number) {
  state.active = Math.max(0, Math.min(i, state.views.length - 1));
  state.showingSide = -1;
  state.A = state.views[state.active] || null;
  state.photo = state.A ? state.A.photo : state.photo;
  state.seg = state.segs[state.active] || null;
}

/** Shows side photo i in the viewer (the top photo index stays). */
export function activateSide(i: number) {
  if (!state.sideViews[i]) return;
  state.showingSide = i;
  state.A = state.sideViews[i];
  state.photo = state.A.photo;
  state.seg = state.sideSegs[i] || null;
}

/** Geometry drawn over the shown photo. */
export const shownGeometry = (): Geometry | null => (state.showingSide >= 0 ? (state.G && state.G.side) || null : state.G);

export const selectedObjects = (): Obj[] => state.G ? state.G.objects.filter((_, i) => !state.exclude.has(i)) : [];
