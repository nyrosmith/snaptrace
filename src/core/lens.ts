/**
 * Radial lens distortion with one coefficient:
 *   p_u = c + (p_d - c) * (1 + k * r_d^2),  r_d = |p_d - c| / norm
 * k = 0 means no distortion. Pure functions (used by the worker and the viewer).
 */
import type { Lens, Pt } from './types.ts';

export function undistortPt(p: Pt, L: Lens | null | undefined): Pt {
  if (!L || !L.k) return p;
  const dx = p[0] - L.cx, dy = p[1] - L.cy, r2 = (dx * dx + dy * dy) / (L.norm * L.norm), f = 1 + L.k * r2;
  return [L.cx + dx * f, L.cy + dy * f];
}

export function distortPt(p: Pt, L: Lens | null | undefined): Pt {
  if (!L || !L.k) return p;
  const dx = p[0] - L.cx, dy = p[1] - L.cy, ru = Math.hypot(dx, dy) / L.norm;
  if (ru < 1e-9) return p;
  let rd = ru; // solve ru = rd * (1 + k rd^2) with Newton
  for (let i = 0; i < 6; i++) rd -= (rd * (1 + L.k * rd * rd) - ru) / (1 + 3 * L.k * rd * rd);
  const f = rd / ru;
  return [L.cx + dx * f, L.cy + dy * f];
}
