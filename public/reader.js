// reader.js — The Thirteenth Frequency · in-browser book preview
// Front cover + the full story PDF, rendered page by page with PDF.js.
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs';

/* ── geometry: both PDFs are A4 (595.2 × 841.92 pt) ── */
const BASE_W = 595.2;
const BASE_H = 841.92;
const MAX_ZOOM = 4;
const MIN_ZOOM = 0.2;
const MAX_CANVAS_PX = 16_000_000; // cap per-page canvas memory

pdfjs.GlobalWorkerOptions.workerPort = new Worker(
  new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url),
  { type: 'module' },
);

/* ── DOM ── */
const $ = (sel) => document.querySelector(sel);
const app = $('#app');
const gate = $('#gate');
const reader = $('#reader');
const scroller = $('#scroller');
const pagesEl = $('#pages');
const sidebar = $('#sidebar');
const thumbList = $('#thumbs');
const backdrop = $('#backdrop');
const statusBox = $('#status');
const statusText = $('#status-text');
const statusRetry = $('#status-retry');

const btnOpen = $('#btn-open');
const btnCover = $('#btn-cover');
const btnSidebar = $('#btn-sidebar');
const btnPrev = $('#btn-prev');
const btnNext = $('#btn-next');
const pageForm = $('#page-form');
const pageInput = $('#page-input');
const pageTotal = $('#page-total');
const sideCount = $('#side-count');
const btnZoomOut = $('#btn-zoom-out');
const btnZoomIn = $('#btn-zoom-in');
const zoomLabel = $('#zoom-label');
const btnFit = $('#btn-fit');
const iconFit = $('#icon-fit');
const btnFull = $('#btn-fullscreen');
const iconFull = $('#icon-full');

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = window.matchMedia('(pointer: coarse)');
let lastLayoutW = 0;
let layoutPending = false; // true from resize signal until the debounced relayout finishes
let pendingScroll = false; // a scroll arrived while layoutPending; refresh the indicator after
let reading = null;        // { pn, fy } — the page/fraction sitting on the reading line

/* ── state ── */
const state = {
  doc: null,
  total: 0,          // front cover + story pages
  current: 0,
  zoomMode: 'fit-width', // 'fit-width' | 'fit-page' | 'custom'
  scale: 1,
  open: false,
  ready: false,
  sidebarOpen: true,
  narrow: false,
  navTarget: 0,      // page a scripted scroll is heading to
  navTop: -1,
};

/** @type {Map<number, {pn:number, el:HTMLElement, near:boolean, key:string|null, token:number, task:any, canvas:HTMLCanvasElement|null, thumb:HTMLButtonElement, thumbImg:HTMLImageElement}>} */
const pages = new Map();

/* ── helpers ── */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pixelRatio = () => Math.min(window.devicePixelRatio || 1, 2);

function scrollTopOf(el) {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

function showStatus(text, { loading = false, error = false, retry = false } = {}) {
  statusText.textContent = text;
  statusBox.hidden = false;
  statusBox.classList.toggle('is-loading', loading);
  statusBox.classList.toggle('is-error', error);
  statusRetry.hidden = !retry;
}
function hideStatus() {
  statusBox.hidden = true;
  statusBox.classList.remove('is-loading', 'is-error');
}

/* ═══════════════════════════════════════════════
   PDF loading & page construction
   ═══════════════════════════════════════════════ */

let loadingTask = null;
function loadPdf() {
  if (!loadingTask) {
    const task = pdfjs.getDocument({
      url: './assets/story.pdf',
      cMapUrl: './vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './vendor/pdfjs/standard_fonts/',
      wasmUrl: './vendor/pdfjs/wasm/',
      iccUrl: './vendor/pdfjs/iccs/',
    });
    loadingTask = task;
    task.promise.catch(() => { if (loadingTask === task) loadingTask = null; });
  }
  return loadingTask.promise;
}

function coverNode() {
  const img = new Image();
  img.className = 'page-img';
  img.alt = 'Front cover of The Thirteenth Frequency';
  img.srcset = './assets/front-cover-860.jpg 860w, ./assets/front-cover.jpg 1654w';
  img.sizes = '(max-width: 900px) 96vw, 900px';
  img.src = './assets/front-cover.jpg';
  img.decoding = 'async';
  img.draggable = false;
  return img;
}

async function buildPages() {
  const doc = await loadPdf();
  state.doc = doc;
  state.total = doc.numPages + 1; // page 1 is the front cover
  state.ready = true;

  pageTotal.textContent = String(state.total);
  sideCount.textContent = String(state.total);
  pageInput.max = String(state.total);

  const pageFrag = document.createDocumentFragment();
  const thumbFrag = document.createDocumentFragment();

  for (let pn = 1; pn <= state.total; pn++) {
    const el = document.createElement('section');
    el.className = 'page';
    el.id = `page-${pn}`;
    el.dataset.page = String(pn);
    el.setAttribute('aria-label', `Page ${pn} of ${state.total}`);
    pageFrag.append(el);

    // One canvas element per story page, created up front and never removed:
    // swapping/removing the element the finger is touching cancels the browser's
    // touch gesture mid-scroll or mid-pinch. Redraws reuse this same node, and a
    // released page just drops its backing store (width/height = 0).
    let canvas = null;
    if (pn > 1) {
      canvas = document.createElement('canvas');
      canvas.className = 'page-canvas';
      canvas.width = 0;
      canvas.height = 0;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Page ${pn} of ${state.total}`);
      el.classList.add('is-blank');
      el.append(canvas);
    }

    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'thumb';
    b.dataset.page = String(pn);
    b.setAttribute('aria-label', pn === 1 ? 'Cover' : `Page ${pn}`);
    const im = document.createElement('img');
    im.alt = '';
    im.decoding = 'async';
    im.draggable = false;
    const num = document.createElement('span');
    num.className = 'n';
    num.textContent = String(pn);
    b.append(im, num);
    li.append(b);
    thumbFrag.append(li);

    pages.set(pn, { pn, el, near: false, key: null, token: 0, task: null, canvas, thumb: b, thumbImg: im });
  }

  pagesEl.append(pageFrag);
  thumbList.append(thumbFrag);
  setupObservers();
}

/* ═══════════════════════════════════════════════
   Page rendering (lazy, virtualised around the viewport)
   ═══════════════════════════════════════════════ */

const nearObserver = new IntersectionObserver(onNear, {
  root: scroller,
  rootMargin: '110% 0px 110% 0px',
  threshold: 0,
});
const thumbObserver = new IntersectionObserver(onThumb, {
  root: thumbList,
  rootMargin: '200% 0px 200% 0px',
  threshold: 0,
});

function setupObservers() {
  for (const st of pages.values()) {
    nearObserver.observe(st.el);
    thumbObserver.observe(st.thumb);
  }
}

function onNear(entries) {
  for (const entry of entries) {
    const st = pages.get(Number(entry.target.dataset.page));
    if (!st) continue;
    if (entry.isIntersecting) {
      st.near = true;
      want(st);
    } else {
      st.near = false;
      release(st);
    }
  }
}

function want(st) {
  if (st.pn === 1) {
    if (!st.el.firstChild) st.el.replaceChildren(coverNode());
    return;
  }
  renderPage(st);
}

function release(st) {
  if (st.pn === 1) return; // cover image is cheap; keep it
  // Drop the backing store but keep the canvas element in the DOM — removing the
  // element under the operator's finger would abort the active touch gesture.
  st.token++;
  if (st.task) {
    try { st.task.cancel(); } catch { /* already finished */ }
    st.task = null;
  }
  st.key = null;
  if (st.canvas && (st.canvas.width || st.canvas.height)) {
    st.canvas.width = 0;
    st.canvas.height = 0;
  }
  st.el.classList.add('is-blank');
}

async function renderPage(st) {
  if (!state.ready || !st.near) return;
  if (pinch) return; // hold crisp re-render until the pinch ends; CSS stretches the current canvas meanwhile

  const scale = state.scale;
  const ratio = pixelRatio();
  const key = `${Math.round(scale * 400)}|${ratio}`;
  if (st.key === key) return;

  const token = ++st.token;
  if (st.task) {
    try { st.task.cancel(); } catch { /* already finished */ }
    st.task = null;
  }

  let scratch = null;
  try {
    const pg = await state.doc.getPage(st.pn - 1);
    if (st.token !== token || !st.near) return;

    const viewport = pg.getViewport({ scale });

    let out = ratio;
    const px = viewport.width * viewport.height * out * out;
    if (px > MAX_CANVAS_PX) out *= Math.sqrt(MAX_CANVAS_PX / px);

    // Render off-screen, then blit into the page's persistent canvas. The visible
    // canvas is never replaced, so touch gestures targeting it survive a redraw.
    scratch = document.createElement('canvas');
    scratch.width = Math.max(1, Math.round(viewport.width * out));
    scratch.height = Math.max(1, Math.round(viewport.height * out));

    const task = pg.render({
      canvas: scratch,
      viewport,
      transform: out !== 1 ? [out, 0, 0, out, 0, 0] : undefined,
    });
    st.task = task;
    await task.promise;
    if (st.token !== token) return;

    st.task = null;
    if (st.near && st.canvas) {
      st.canvas.width = scratch.width;
      st.canvas.height = scratch.height;
      st.canvas.getContext('2d')?.drawImage(scratch, 0, 0);
      st.el.classList.remove('is-blank');
      st.key = key;
    }
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.warn(`page ${st.pn} failed to render`, err);
  } finally {
    if (scratch) { scratch.width = 0; scratch.height = 0; }
  }
}

function refreshNear() {
  if (!state.ready) return;
  for (const st of pages.values()) if (st.near) want(st);
}

/* ═══════════════════════════════════════════════
   Thumbnails (rendered once, kept as tiny JPEG blobs)
   ═══════════════════════════════════════════════ */

function onThumb(entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    thumbObserver.unobserve(entry.target);
    loadThumb(Number(entry.target.dataset.page));
  }
}

async function loadThumb(pn) {
  const st = pages.get(pn);
  if (!st) return;

  if (pn === 1) {
    st.thumbImg.srcset = './assets/front-cover-860.jpg';
    st.thumbImg.src = './assets/front-cover-860.jpg';
    return;
  }

  try {
    const pg = await state.doc.getPage(pn - 1);
    const k = (190 * pixelRatio()) / BASE_W;
    const viewport = pg.getViewport({ scale: k });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await pg.render({ canvas, viewport }).promise;
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    canvas.width = canvas.height = 0;
    if (blob) st.thumbImg.src = URL.createObjectURL(blob);
  } catch (err) {
    console.warn(`thumbnail ${pn} failed`, err);
  }
}

/* ═══════════════════════════════════════════════
   Zoom & layout
   ═══════════════════════════════════════════════ */

function fitScale(mode) {
  const vw = scroller.clientWidth || window.innerWidth;
  const vh = scroller.clientHeight || window.innerHeight;
  if (mode === 'fit-page') {
    const padX = state.narrow ? 20 : 60;
    const padY = 34;
    return Math.max(0.1, Math.min((vw - padX) / BASE_W, (vh - padY) / BASE_H));
  }
  const padX = vw < 700 ? 16 : 56;
  return Math.max(0.1, (vw - padX) / BASE_W);
}

function updateZoomUI() {
  zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
  const pageFit = state.zoomMode === 'fit-page';
  iconFit.setAttribute('href', pageFit ? '#i-fit-page' : '#i-fit-width');
  btnFit.setAttribute('aria-pressed', String(pageFit));
  btnFit.title = pageFit ? 'Fit page — click for fit width (0)' : 'Fit width — click for fit page (9)';
  btnFit.setAttribute('aria-label', pageFit ? 'Switch to fit width' : 'Switch to fit page');
}

/* Capture where a screen point sits inside the book so a re-layout can put the
   exact same spot back under it. Stored as (page, fractional y/x within that page),
   not as scrollTop, so it survives page size changes. */
function captureViewPoint(clientX, clientY) {
  const sr = scroller.getBoundingClientRect();
  const dx = clamp(clientX - sr.left, 0, scroller.clientWidth);
  const dy = clamp(clientY - sr.top, 0, scroller.clientHeight);
  const cy = scroller.scrollTop + dy;
  const cx = scroller.scrollLeft + dx;

  let st = pages.get(1);
  for (const cand of pages.values()) {
    const top = cand.el.getBoundingClientRect().top - sr.top + scroller.scrollTop;
    if (cy >= top) st = cand;
    else break;
  }
  const r = st.el.getBoundingClientRect();
  const top = r.top - sr.top + scroller.scrollTop;
  const left = r.left - sr.left + scroller.scrollLeft;
  return {
    pn: st.pn,
    fy: clamp((cy - top) / Math.max(1, r.height), 0, 1),
    fx: (cx - left) / Math.max(1, r.width),
    dx,
    dy,
  };
}

function restoreViewPoint(pt, dx = pt.dx, dy = pt.dy) {
  const st = pages.get(pt.pn);
  if (!st) return;
  const sr = scroller.getBoundingClientRect();
  const r = st.el.getBoundingClientRect();
  const top = r.top - sr.top + scroller.scrollTop;
  const left = r.left - sr.left + scroller.scrollLeft;
  const maxY = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const maxX = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  scroller.scrollTop = clamp(top + pt.fy * r.height - dy, 0, maxY);
  scroller.scrollLeft = clamp(left + pt.fx * r.width - dx, 0, maxX);
}

function reflowScale() {
  pagesEl.style.setProperty('--pw', `${(BASE_W * state.scale).toFixed(2)}px`);
  updateZoomUI();
  lastLayoutW = scroller.clientWidth;
}

function applyZoom(mode, { anchor = true, clientX = null, clientY = null, useReading = false } = {}) {
  if (mode) state.zoomMode = mode;
  if (!state.ready) return;

  let pt = null;
  if (anchor && state.open) {
    const sr = scroller.getBoundingClientRect();
    // anchor on the reading line (same 35% line that decides the current page),
    // not the very top edge — rotation / zoom then keeps the page you were on
    const ax = clientX ?? sr.left + sr.width / 2;
    const ay = clientY ?? sr.top + sr.height * 0.35;
    if (useReading && reading) {
      // relayout path: viewport geometry already changed, so use the reading spot
      // recorded in the old layout instead of re-probing the resized viewport
      pt = {
        pn: reading.pn,
        fy: reading.fy,
        fx: 0.5,
        dx: clamp(ax - sr.left, 0, scroller.clientWidth),
        dy: clamp(ay - sr.top, 0, scroller.clientHeight),
      };
    } else {
      pt = captureViewPoint(ax, ay);
    }
  }

  if (state.zoomMode !== 'custom') state.scale = fitScale(state.zoomMode);
  state.scale = clamp(state.scale, MIN_ZOOM, MAX_ZOOM);

  reflowScale();
  if (pt) restoreViewPoint(pt);
  let cur = updateReading();
  if (pt && state.zoomMode === 'fit-page') {
    // fit-page means the whole page; the reading-line anchor alone can leave the
    // page's bottom below the fold, so center the current page in the viewport
    const st = pages.get(cur);
    const pageH = st.el.getBoundingClientRect().height;
    const rawTop = scrollTopOf(st.el) - (scroller.clientHeight - pageH) / 2;
    scroller.scrollTop = clamp(rawTop, 0, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
    cur = updateReading();
  }
  if (!state.navTarget) setCurrent(cur);
  refreshNear();
}

function zoomBy(factor) {
  state.scale = clamp(state.scale * factor, MIN_ZOOM, MAX_ZOOM);
  applyZoom('custom');
}

/* ═══════════════════════════════════════════════
   Navigation
   ═══════════════════════════════════════════════ */

let navTimer = 0;
function finishNav() {
  state.navTarget = 0;
  state.navTop = -1;
  clearTimeout(navTimer);
}
function cancelNav() {
  if (state.navTarget) finishNav();
}

function setCurrent(pn, { hash = true } = {}) {
  if (!state.total) return;
  pn = clamp(Math.round(pn), 1, state.total);
  if (pn === state.current) return;

  state.current = pn;
  // don't overwrite what the operator is typing if the page field has focus
  if (document.activeElement !== pageInput) pageInput.value = String(pn);
  btnPrev.disabled = pn <= 1;
  btnNext.disabled = pn >= state.total;

  for (const st of pages.values()) {
    if (st.pn === pn) st.thumb.setAttribute('aria-current', 'true');
    else st.thumb.removeAttribute('aria-current');
  }
  // scroll only the thumbnail list itself — scrollIntoView walks every ancestor and
  // on mobile browsers that can shift the page scroller or the visual viewport
  const active = pages.get(pn)?.thumb;
  if (active && state.sidebarOpen) {
    const tr = active.getBoundingClientRect();
    const lr = thumbList.getBoundingClientRect();
    const pad = 10;
    if (tr.top < lr.top + pad) thumbList.scrollTop -= lr.top + pad - tr.top;
    else if (tr.bottom > lr.bottom - pad) thumbList.scrollTop += tr.bottom - (lr.bottom - pad);
  }

  if (hash) {
    try {
      const wantHash = `#p=${pn}`;
      if (location.hash !== wantHash) history.replaceState(null, '', wantHash);
    } catch { /* file:// or sandboxed contexts */ }
  }
}

function goToPage(pn, { smooth = false } = {}) {
  if (!state.ready) return;
  pn = clamp(Math.round(pn || 1), 1, state.total);
  const st = pages.get(pn);
  if (!st) return;

  // smooth only for one- or two-page hops; a long slide through every page in between
  // reads as the book flipping on its own, so long jumps land immediately
  const dist = Math.abs(pn - state.current);
  const pageH = st.el.offsetHeight;
  const fits = pageH < scroller.clientHeight - 10;
  const rawTop = fits
    ? scrollTopOf(st.el) - (scroller.clientHeight - pageH) / 2
    : scrollTopOf(st.el) - 12;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const target = clamp(rawTop, 0, maxScroll);

  setCurrent(pn);

  if (Math.abs(scroller.scrollTop - target) < 2) {
    finishNav();
    updateReading();
    return;
  }

  state.navTarget = pn;
  state.navTop = target;
  clearTimeout(navTimer);
  navTimer = setTimeout(finishNav, 1400);

  const useSmooth = smooth && dist <= 2 && !reduceMotion.matches;
  scroller.scrollTo({ top: target, behavior: useSmooth ? 'smooth' : 'auto' });
  if (!useSmooth) updateReading(); // scrollTo('auto') lands synchronously
}

/** Page/fraction currently sitting on the 35% reading line; also updates `reading`. */
function updateReading() {
  const sr = scroller.getBoundingClientRect();
  const line = sr.top + sr.height * 0.35;
  let cur = 1;
  for (let pn = 1; pn <= state.total; pn++) {
    const r = pages.get(pn).el.getBoundingClientRect();
    if (r.top <= line) cur = pn;
    else break;
  }
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) cur = state.total;
  const cr = pages.get(cur).el.getBoundingClientRect();
  reading = { pn: cur, fy: clamp((line - cr.top) / Math.max(1, cr.height), 0, 1) };
  return cur;
}

let scrollRaf = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!state.ready || !state.open) return;
    if (layoutPending) { pendingScroll = true; return; }

    if (state.navTarget) {
      if (Math.abs(scroller.scrollTop - state.navTop) <= 2) finishNav();
      else return; // scripted jump in flight
    }
    setCurrent(updateReading());
  });
}

/* ═══════════════════════════════════════════════
   Sidebar
   ═══════════════════════════════════════════════ */

function setSidebar(open, { relayout = true } = {}) {
  state.sidebarOpen = open;
  reader.classList.toggle('side-open', open);
  reader.classList.toggle('side-closed', !open);
  sidebar.inert = !open;
  btnSidebar.setAttribute('aria-pressed', String(open));
  backdrop.hidden = !(open && state.narrow);
  if (!relayout) return;
  // On desktop the column pushes the scroller; ResizeObserver re-fits and re-anchors.
  // On mobile it overlays, so nothing reflows.
  if (!state.narrow && state.open && state.ready) scheduleLayout();
}

/* ═══════════════════════════════════════════════
   Viewport changes
   ═══════════════════════════════════════════════ */

let layoutTimer = 0;
function scheduleLayout() {
  layoutPending = true;
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(runLayout, 150);
}

function runLayout() {
  layoutTimer = 0;
  if (!state.open || !state.ready || !scroller.clientWidth) { layoutPending = false; pendingScroll = false; return; }

  const wasNarrow = state.narrow;
  state.narrow = window.innerWidth <= 860;
  if (wasNarrow !== state.narrow) setSidebar(!state.narrow, { relayout: false });

  const w = scroller.clientWidth;
  const widthChanged = w !== lastLayoutW;
  lastLayoutW = w;
  const hadScroll = pendingScroll;
  pendingScroll = false;

  if (state.zoomMode !== 'custom') {
    const fit = clamp(fitScale(state.zoomMode), MIN_ZOOM, MAX_ZOOM);
    const drift = Math.abs(fit - state.scale) / Math.max(state.scale, 1e-6);
    // Phones resize the viewport vertically constantly while scrolling (URL bar
    // showing/hiding) and when the keyboard opens. If the fitted scale did not
    // meaningfully change, do nothing to the layout or scroll position: writing
    // either would interrupt momentum and snap the reader to a page top.
    const urlBarNoise = coarsePointer.matches && !widthChanged && drift < 0.12;
    if (drift > 0.0015 && !urlBarNoise) {
      applyZoom(null, { anchor: true, useReading: true });
    } else {
      // pure height noise (URL bar / keyboard): keep the current page; only pick
      // up scroll movement that happened while the relayout was pending
      if (hadScroll) {
        const cur = updateReading();
        if (!state.navTarget) setCurrent(cur);
      }
      refreshNear();
    }
  } else {
    updateZoomUI();
    if (hadScroll || !reading) {
      const cur = updateReading();
      if (!state.navTarget) setCurrent(cur);
    }
    refreshNear();
  }
  layoutPending = false;
}

if ('ResizeObserver' in window) new ResizeObserver(scheduleLayout).observe(scroller);
window.addEventListener('resize', scheduleLayout);
window.addEventListener('orientationchange', scheduleLayout);

/* ═══════════════════════════════════════════════
   Open / close the reader
   ═══════════════════════════════════════════════ */

let openingPromise = null;

function openReader(target) {
  if (state.open) return Promise.resolve();
  if (openingPromise) return openingPromise;

  openingPromise = (async () => {
    state.open = true;
    gate.hidden = true;
    reader.hidden = false;
    app.dataset.view = 'reader';
    state.narrow = window.innerWidth <= 860;
    setSidebar(!state.narrow, { relayout: false });

    const firstOpen = !state.ready;
    if (firstOpen) {
      showStatus('Opening the book…', { loading: true });
      try {
        await buildPages();
      } catch (err) {
        console.error('Could not open the book', err);
        showStatus('The book could not be opened just now. Check the connection and try again.', { error: true, retry: true });
        return;
      }
    }

    hideStatus();
    applyZoom(firstOpen ? 'fit-width' : null, { anchor: false });
    goToPage(Number.isFinite(target) && target > 0 ? target : Math.max(1, state.current), { smooth: false });
    scroller.focus({ preventScroll: true });
    // Observers re-evaluate once the scroller is visible; nudge after paint too.
    requestAnimationFrame(refreshNear);
  })();

  openingPromise.finally(() => { openingPromise = null; });
  return openingPromise;
}

function closeReader() {
  if (!state.open) return;
  state.open = false;
  cancelNav();
  reader.hidden = true;
  gate.hidden = false;
  app.dataset.view = 'gate';
  gate.scrollTop = 0;
  hideStatus();
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
  btnOpen.focus({ preventScroll: true });
}

/* ═══════════════════════════════════════════════
   Events
   ═══════════════════════════════════════════════ */

btnOpen.addEventListener('click', () => openReader());
btnCover.addEventListener('click', closeReader);
btnSidebar.addEventListener('click', () => setSidebar(!state.sidebarOpen));
backdrop.addEventListener('click', () => setSidebar(false));
btnPrev.addEventListener('click', () => goToPage(state.current - 1, { smooth: true }));
btnNext.addEventListener('click', () => goToPage(state.current + 1, { smooth: true }));
btnZoomOut.addEventListener('click', () => zoomBy(1 / 1.15));
btnZoomIn.addEventListener('click', () => zoomBy(1.15));
btnFit.addEventListener('click', () => {
  applyZoom(state.zoomMode === 'fit-width' ? 'fit-page' : 'fit-width');
});
statusRetry.addEventListener('click', () => location.reload());

scroller.addEventListener('scroll', onScroll, { passive: true });
scroller.addEventListener('wheel', cancelNav, { passive: true });
scroller.addEventListener('touchstart', cancelNav, { passive: true });
scroller.addEventListener('keydown', cancelNav);

thumbList.addEventListener('click', (e) => {
  const b = e.target.closest('.thumb');
  if (!b) return;
  goToPage(Number(b.dataset.page), { smooth: true });
  if (state.narrow) setSidebar(false);
});

let pageInputDirty = false;
function commitPageInput() {
  const text = pageInput.value.trim();
  const n = /^\d+$/.test(text) ? parseInt(text, 10) : NaN;
  if (Number.isFinite(n) && n >= 1 && n <= state.total && n !== state.current) {
    goToPage(n, { smooth: false });
  }
  pageInputDirty = false;
  pageInput.value = String(state.current || 1);
}

pageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  commitPageInput();
  pageInput.blur();
});
pageInput.addEventListener('focus', () => {
  pageInputDirty = false;
  pageInput.select();
});
pageInput.addEventListener('input', () => { pageInputDirty = true; });
// Mobile number pads often have no Go/Enter key, so tapping away commits a typed
// page number instead of silently discarding it. Untouched field just re-syncs.
pageInput.addEventListener('blur', () => {
  if (pageInputDirty) commitPageInput();
  else pageInput.value = String(state.current || 1);
});

/* fullscreen */
if (!document.fullscreenEnabled) btnFull.hidden = true;
btnFull.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { /* the browser refused; nothing to do */ }
});
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  btnFull.setAttribute('aria-pressed', String(on));
  iconFull.setAttribute('href', on ? '#i-collapse' : '#i-full');
  btnFull.title = on ? 'Exit full screen (F)' : 'Full screen (F)';
  scheduleLayout();
});

/* keyboard */
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable;

  if (!state.open) {
    // gate: Enter / Space opens the book (unless a button already has focus and handles it)
    if ((k === 'Enter' || k === ' ') && tag !== 'BUTTON') {
      e.preventDefault();
      openReader();
    }
    return;
  }

  if (k === 'Escape') {
    if (document.fullscreenElement) return;
    if (state.narrow && state.sidebarOpen) {
      setSidebar(false);
      e.preventDefault();
    }
    return;
  }
  if (typing) return;

  switch (k) {
    case 'ArrowRight':
      e.preventDefault();
      goToPage(state.current + 1, { smooth: true });
      break;
    case 'ArrowLeft':
      e.preventDefault();
      goToPage(state.current - 1, { smooth: true });
      break;
    case 'Home':
      e.preventDefault();
      goToPage(1, { smooth: true });
      break;
    case 'End':
      e.preventDefault();
      goToPage(state.total, { smooth: true });
      break;
    case '+': case '=':
      e.preventDefault();
      zoomBy(1.15);
      break;
    case '-': case '_':
      e.preventDefault();
      zoomBy(1 / 1.15);
      break;
    case '0':
      e.preventDefault();
      applyZoom('fit-width');
      break;
    case '9':
      e.preventDefault();
      applyZoom('fit-page');
      break;
    case 't': case 'T':
      setSidebar(!state.sidebarOpen);
      break;
    case 'f': case 'F':
      if (!btnFull.hidden) btnFull.click();
      break;
  }
});

/* ctrl / ⌘ + wheel (and trackpad pinch) zooms the page under the pointer */
let wheelRaf = 0;
let wheelPoint = null;
scroller.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  wheelPoint = { x: e.clientX, y: e.clientY };
  state.scale = clamp(state.scale * Math.exp(-e.deltaY * 0.0022), MIN_ZOOM, MAX_ZOOM);
  state.zoomMode = 'custom';
  if (wheelRaf) return;
  wheelRaf = requestAnimationFrame(() => {
    wheelRaf = 0;
    const p = wheelPoint;
    wheelPoint = null;
    applyZoom('custom', { clientX: p?.x, clientY: p?.y });
  });
}, { passive: false });

/* two-finger pinch on touch screens.
   Uses touch events, which always report the complete live touch list — a finger
   lifting outside the scroller can never leave a ghost point behind the way the
   old pointer-map version could (a ghost point turned the next one-finger scroll
   into a zoom). The pinch midpoint stays pinned to the same spot in the page. */
let pinch = null;
let pinchRaf = 0;
let pinchTarget = null;

function pinchMetrics(a, b) {
  return {
    d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
  };
}

function endPinch() {
  if (!pinch) return;
  pinch = null;
  pinchTarget = null;
  if (pinchRaf) { cancelAnimationFrame(pinchRaf); pinchRaf = 0; }
  // settle back into fit-width when the pinch lands near it, so rotation keeps
  // fitting (9% grace: the 6% deadband eats a little of the finger travel)
  if (state.zoomMode === 'custom') {
    const fit = fitScale('fit-width');
    if (Math.abs(state.scale - fit) / fit < 0.09) applyZoom('fit-width', { anchor: true });
  }
  refreshNear();
}

scroller.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    cancelNav();
    const m = pinchMetrics(e.touches[0], e.touches[1]);
    pinch = { d: m.d, scale: state.scale, pt: captureViewPoint(m.x, m.y), active: false };
    pinchTarget = null;
  } else if (e.touches.length > 2) {
    pinch = null;
    pinchTarget = null;
  }
}, { passive: true });

scroller.addEventListener('touchmove', (e) => {
  if (!pinch || e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault(); // stop the browser panning while pinching
  const m = pinchMetrics(e.touches[0], e.touches[1]);
  // deadband: a second finger brushing the glass during a thumb scroll must not
  // start a zoom jolt — only a real spread/pinch (>6% finger-distance change) zooms
  if (!pinch.active) {
    if (Math.abs(m.d / pinch.d - 1) < 0.06) return;
    pinch.active = true;
    pinch.d = m.d;
    pinch.scale = state.scale;
    pinch.pt = captureViewPoint(m.x, m.y);
    return;
  }
  pinchTarget = { scale: pinch.scale * (m.d / pinch.d), x: m.x, y: m.y };
  if (pinchRaf) return;
  pinchRaf = requestAnimationFrame(() => {
    pinchRaf = 0;
    const t = pinchTarget;
    pinchTarget = null;
    if (!pinch || !t) return;
    const next = clamp(t.scale, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(next - state.scale) <= state.scale * 0.002) return;
    state.scale = next;
    state.zoomMode = 'custom';
    reflowScale();
    const sr = scroller.getBoundingClientRect();
    restoreViewPoint(
      pinch.pt,
      clamp(t.x - sr.left, 0, scroller.clientWidth),
      clamp(t.y - sr.top, 0, scroller.clientHeight),
    );
    setCurrent(updateReading());
  });
}, { passive: false });

scroller.addEventListener('touchend', (e) => {
  if (pinch && e.touches.length < 2) endPinch();
}, { passive: true });
scroller.addEventListener('touchcancel', () => { endPinch(); }, { passive: true });

/* ═══════════════════════════════════════════════
   Boot
   ═══════════════════════════════════════════════ */

function pageFromHash() {
  const m = /^#p=(\d+)$/.exec(location.hash);
  return m ? parseInt(m[1], 10) : 0;
}

window.addEventListener('hashchange', () => {
  const p = pageFromHash();
  if (p && state.open) goToPage(p, { smooth: false });
});

function scheduleIdle(fn) {
  if ('requestIdleCallback' in window) window.requestIdleCallback(fn, { timeout: 1500 });
  else setTimeout(fn, 500);
}

const deepPage = pageFromHash();
if (deepPage) openReader(deepPage);
else scheduleIdle(() => { loadPdf().catch(() => { /* retried on open */ }); });
