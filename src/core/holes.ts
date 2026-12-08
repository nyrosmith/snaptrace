/**
 * What a round hole probably is: tap drill or clearance hole for a metric screw
 * (ISO 261 coarse thread, clearance holes ISO 273 fine / medium / coarse).
 */

// thread, tap drill, clearance fine, medium, coarse (mm)
const METRIC: [string, number, number, number, number][] = [
  ['M2', 1.6, 2.2, 2.4, 2.6], ['M2,5', 2.05, 2.7, 2.9, 3.1], ['M3', 2.5, 3.2, 3.4, 3.6], ['M4', 3.3, 4.3, 4.5, 4.8],
  ['M5', 4.2, 5.3, 5.5, 5.8], ['M6', 5.0, 6.4, 6.6, 7.0], ['M8', 6.8, 8.4, 9.0, 10.0], ['M10', 8.5, 10.5, 11.0, 12.0],
  ['M12', 10.2, 13.0, 13.5, 14.5], ['M14', 12.0, 15.0, 15.5, 16.5], ['M16', 14.0, 17.0, 17.5, 18.5],
  ['M20', 17.5, 21.0, 22.0, 24.0], ['M24', 21.0, 25.0, 26.0, 28.0],
];
const KINDS = ['Kernloch', 'Durchgang fein', 'Durchgang mittel', 'Durchgang grob'];

export interface HoleGuess { label: string; /** for FreeCAD constraint names */ id: string; dev: number }

/** Matches within max(0.1 mm, 1.5 %), best first; at most two. */
export function holeGuesses(d: number): HoleGuess[] {
  const tol = Math.max(0.1, 0.015 * d), out: HoleGuess[] = [];
  for (const [m, ...ds] of METRIC) ds.forEach((v, k) => {
    const dev = Math.abs(d - v);
    if (dev <= tol) out.push({ label: `${KINDS[k]} ${m}`, id: `${KINDS[k].replace(/ /g, '_')}_${m.replace(',', '_')}`, dev });
  });
  return out.sort((a, b) => a.dev - b.dev).slice(0, 2);
}
