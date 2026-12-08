/**
 * External libraries loaded as classic scripts (OpenCV.js, Clipper). They are injected
 * once at start-up so the core modules stay testable in Node.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export let cv: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export let ClipperLib: any = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setDeps(deps: { cv?: any; ClipperLib?: any }): void {
  if (deps.cv) cv = deps.cv;
  if (deps.ClipperLib) ClipperLib = deps.ClipperLib;
}
