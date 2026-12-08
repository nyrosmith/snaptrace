/** DOM helpers, toasts and file saving. */

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    claude?: { use?: (cap: string) => Promise<any> };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    snaptrace?: any; __state?: unknown; __vs?: unknown; __lastG?: unknown;
  }
}

/** Element by id. Typed as input element because most lookups are form controls. */
export const $ = <T extends HTMLElement = HTMLInputElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} fehlt`);
  return el as T;
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(msg: string) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// artifact download capability where available, else a plain link
const downloadsCap = (window.claude && typeof window.claude.use === 'function')
  ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);

export type SaveResult = 'saved' | 'declined' | 'rejected';

export async function saveFile(filename: string, data: string | Uint8Array<ArrayBuffer> | Blob, mime: string): Promise<SaveResult> {
  const dl = await downloadsCap;
  if (dl) {
    try { await dl.save({ filename, data }); return 'saved'; }
    catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === 'declined') return 'declined';
      if (code === 'rejected_extension') return 'rejected';
      if (code === 'rate_limited') { toast('Bitte kurz warten und erneut versuchen.'); return 'declined'; }
      // anything else: fall back to a plain link
    }
  }
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'saved';
}

export function setMessages(list: string[], kind: 'warn' | 'err' = 'warn') {
  $('msgs').innerHTML = '';
  addMessages(list, kind);
}

export function addMessages(list: string[], kind: 'warn' | 'err' = 'warn') {
  const box = $('msgs');
  for (const m of list) { const d = document.createElement('div'); d.className = 'msg ' + kind; d.textContent = m; box.appendChild(d); }
}

/** Stops pointer and wheel events on overlay bars from reaching the viewer's pan/zoom. */
export function shieldOverlay(id: string) {
  for (const t of ['pointerdown', 'pointerup', 'wheel', 'dblclick']) $(id).addEventListener(t, e => e.stopPropagation());
}
