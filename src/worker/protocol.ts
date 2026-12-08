/** Messages between UI and worker. */
import type { AnalysisInfo, FoundMarker, Options, Pt } from '../core/types.ts';
import type { LiveCheck } from '../core/analyze.ts';
import type { WireGeometry } from '../core/wire.ts';

export type Request =
  /** analyse a photo as view `viewId`; `replace` drops all other views first */
  | { type: 'analyze'; id: number; viewId: number; replace: boolean; width: number; height: number; pixels: ArrayBuffer; exif: { f35?: number } | null }
  | { type: 'remove'; viewId: number }
  /** quick marker check of a camera frame */
  | { type: 'live'; id: number; width: number; height: number; pixels: ArrayBuffer }
  /** outline from the given views (one: single photo, several: same part from several directions) */
  | { type: 'compute'; id: number; views: number[]; sideViews?: number[]; opts: Options; debug?: boolean };

export interface SegInfo { level: number; touches: boolean; weak: Pt[]; weakShare: number; rings?: Pt[][] }

export type Response =
  | { type: 'ready' }
  | { type: 'fatal'; message: string }
  | { type: 'progress'; id: number; text: string }
  | { type: 'analyzed'; id: number; info: AnalysisInfo; rect: { width: number; height: number; pixels: ArrayBuffer } }
  | { type: 'computed'; id: number; segs: SegInfo[]; sideSegs: SegInfo[]; geom: WireGeometry; ms: number }
  | { type: 'dropped'; id: number }
  | { type: 'live'; id: number; check: LiveCheck }
  | { type: 'error'; id: number; message: string; user: boolean; found: FoundMarker[] | null };
