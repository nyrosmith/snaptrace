/**
 * Camera pose and focal length from the sheet homography (pinhole model, square pixels,
 * principal point in the image centre).
 */
import { mat3mul, type Mat3 } from './geom.ts';
import type { Camera, Pt } from './types.ts';

/**
 * Focal length (px) from one view of the planar sheet (Zhang's constraints with square
 * pixels and the principal point in the image centre). Returns null when the view is too
 * frontal for a reliable estimate.
 */
export function estimateFocal(Hmm2img: Mat3, cx: number, cy: number, diag: number): number | null {
  const T = [1, 0, -cx, 0, 1, -cy, 0, 0, 1];
  const H = mat3mul(T, Hmm2img);
  const [h11, h12, , h21, h22, , h31, h32] = H;
  const a1 = h11 * h12 + h21 * h22, b1 = h31 * h32;
  const a2 = h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22, b2 = h31 * h31 - h32 * h32;
  const w = -(a1 * b1 + a2 * b2) / (a1 * a1 + a2 * a2);
  if (!(w > 0)) return null;
  const f = 1 / Math.sqrt(w);
  if (f < 0.25 * diag || f > 4 * diag) return null;
  // how much perspective there is: without tilt both constraints vanish and f is undefined
  const cam = cameraFromHomography(Hmm2img, f, cx, cy);
  if (cam.tilt < 8) return null;
  // residual of both constraints at this f, relative to their size
  const r = Math.hypot(a1 * w + b1, a2 * w + b2) / Math.hypot(b1, b2);
  return r < 0.25 ? f : null;
}

export function cameraFromHomography(Hmm2img: Mat3, fpx: number, cx: number, cy: number): Camera {
  const Kinv = [1 / fpx, 0, -cx / fpx, 0, 1 / fpx, -cy / fpx, 0, 0, 1];
  const M = mat3mul(Kinv, Hmm2img);
  const m1 = [M[0], M[3], M[6]], m2 = [M[1], M[4], M[7]], m3 = [M[2], M[5], M[8]];
  let lam = 2 / (Math.hypot(...m1) + Math.hypot(...m2));
  if (m3[2] * lam < 0) lam = -lam; // the sheet must lie in front of the camera
  const r1 = m1.map(v => v * lam), r2 = m2.map(v => v * lam), t = m3.map(v => v * lam);
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  // camera centre C = -R^T t, R = [r1 r2 r3] as columns
  const C = [
    -(r1[0] * t[0] + r1[1] * t[1] + r1[2] * t[2]),
    -(r2[0] * t[0] + r2[1] * t[1] + r2[2] * t[2]),
    -(r3[0] * t[0] + r3[1] * t[1] + r3[2] * t[2]),
  ];
  const tilt = Math.acos(Math.min(1, Math.abs(r3[2]) / Math.hypot(...r3))) * 180 / Math.PI;
  const foot: Pt = [C[0], C[1]];
  return { center: C, height: Math.abs(C[2]), foot, tilt };
}
