/**
 * Live camera: shows which markers are visible and where the work area is while aiming,
 * so that bad photos are avoided instead of repaired. The first photo of a session starts a
 * new part, further photos are added to it (several photos from different directions).
 */
import { $, toast } from './io.ts';
import { state } from './state.ts';
import { client, loadFiles } from './controller.ts';
import { fmtNum } from '../core/format.ts';
import type { LiveCheck } from '../core/analyze.ts';

let stream: MediaStream | null = null;
let running = false;
let shots = 0;
let adding = false; // shots add to the current part instead of starting a new one
let base = 0;       // photos of the part before the camera was opened
let queue: Promise<unknown> = Promise.resolve();
let last: LiveCheck | null = null;
const CHECK_SIDE = 960; // long side of the frames checked live

export const cameraAvailable = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

/** Without live camera: the system camera via the file input. */
function systemCamera(add: boolean) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*'; inp.setAttribute('capture', 'environment');
  inp.onchange = () => { if (inp.files && inp.files[0]) loadFiles([inp.files[0]], add); };
  inp.click();
}

export async function openCamera(add = false) {
  adding = add && state.views.length > 0;
  base = adding ? state.views.length : 0;
  if (!cameraAvailable()) { systemCamera(adding); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 3072 } } });
  } catch {
    toast('Die Kamera ist hier nicht verfügbar. Es öffnet sich die Kamera-App.');
    systemCamera(adding);
    return;
  }
  const video = $<HTMLVideoElement>('camVideo');
  video.srcObject = stream;
  await video.play().catch(() => {});
  shots = 0; last = null;
  $('camCount').textContent = '';
  $('camera').classList.remove('hidden');
  running = true;
  loop();
}

export function closeCamera() {
  running = false;
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  $('camera').classList.add('hidden');
}

async function loop() {
  const video = $<HTMLVideoElement>('camVideo');
  const small = document.createElement('canvas');
  while (running) {
    if (!video.videoWidth) { await new Promise(r => setTimeout(r, 100)); continue; }
    const k = Math.min(1, CHECK_SIDE / Math.max(video.videoWidth, video.videoHeight));
    small.width = Math.round(video.videoWidth * k); small.height = Math.round(video.videoHeight * k);
    const cx = small.getContext('2d', { willReadFrequently: true })!;
    cx.drawImage(video, 0, 0, small.width, small.height);
    try {
      const check = await client.live(cx.getImageData(0, 0, small.width, small.height));
      last = check;
      render(check, small.width, small.height);
    } catch { /* worker busy or restarting: try the next frame */ }
    await new Promise(r => requestAnimationFrame(() => r(null)));
  }
}

function render(c: LiveCheck, fw: number, fh: number) {
  const cv = $<HTMLCanvasElement>('camOverlay'), r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const g = cv.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height);
  // the video is shown with object-fit: contain
  const s = Math.min(r.width / fw, r.height / fh), ox = (r.width - fw * s) / 2, oy = (r.height - fh * s) / 2;
  const P = ([x, y]: [number, number]) => [ox + x * s, oy + y * s] as const;
  g.lineWidth = 3; g.strokeStyle = '#30d158';
  for (const m of c.markers) { g.beginPath(); m.pts.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.stroke(); }
  let inside = false;
  if (c.work) {
    inside = c.work.every(([x, y]) => x >= 0 && y >= 0 && x <= fw && y <= fh);
    g.setLineDash([10, 8]); g.lineWidth = 2; g.strokeStyle = inside ? 'rgba(48,209,88,.9)' : 'rgba(255,159,10,.95)';
    g.beginPath(); c.work.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.stroke(); g.setLineDash([]);
  }
  const n = c.markers.length, ok = n >= 6 && inside;
  const tilt = c.tilt !== null ? ` · ${fmtNum(c.tilt, 0)}° schräg` : '';
  const el = $('camStatus');
  el.textContent = !c.formatKey ? 'Markerblatt ins Bild nehmen' : `${n}/8 Marker${tilt}` + (ok ? '' : inside ? ' – mehr Marker ins Bild' : ' – Arbeitsbereich nicht ganz im Bild');
  el.className = ok ? 'ok' : c.formatKey ? 'bad' : '';
  const shot = $<HTMLButtonElement>('camShot');
  shot.disabled = n < 2;
  shot.classList.toggle('ready', ok);
}

/** Full-resolution photo of the current frame. */
async function capture(): Promise<Blob | null> {
  const track = stream && stream.getVideoTracks()[0];
  // ImageCapture gives the full sensor resolution where supported
  const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> } }).ImageCapture;
  if (track && IC) { try { return await new IC(track).takePhoto(); } catch { /* fall back to the video frame */ } }
  const video = $<HTMLVideoElement>('camVideo'), c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext('2d')!.drawImage(video, 0, 0);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
}

async function shoot() {
  const blob = await capture();
  if (!blob) return;
  const n = ++shots, file = new File([blob], `kamera-${n}.jpg`, { type: 'image/jpeg' });
  // the first photo starts a new part (unless adding), the others are further photos of it
  const add = adding || n > 1;
  queue = queue.then(() => loadFiles([file], add));
  const total = base + n;
  $('camCount').textContent = total === 1 ? '1 Foto' : `${total} Fotos dieses Teils`;
  if (!adding && n === 1 && last && last.tilt !== null && last.tilt > 8) toast('Für dicke Teile weitere Fotos rundum schräg aufnehmen.');
}

export function initCamera() {
  // in the app the button is always useful: live camera, or else the system camera
  $('btnCamera').classList.remove('hidden');
  $('btnCamera').addEventListener('click', () => openCamera(false));
  $('btnCameraAdd').addEventListener('click', () => openCamera(true));
  $('camClose').addEventListener('click', closeCamera);
  $('camShot').addEventListener('click', shoot);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && running) closeCamera(); });
}
