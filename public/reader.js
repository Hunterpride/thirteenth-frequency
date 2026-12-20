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

/** @type {Map<number, {pn:number, el:HTMLElement, near:boolean, key:string|null, token:number, task:any, thumb:HTMLButtonElement, thumbImg:HTMLImageElement}>} */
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

    pages.set(pn, { pn, el, near: false, key: null, token: 0, task: null, thumb: b, thumbImg: im });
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
  st.token++;
  if (st.task) {
    try { st.task.cancel(); } catch { /* already finished */ }
    st.task = null;
  }
  st.key = null;
  if (st.el.firstChild) st.el.replaceChildren();
}

async function renderPage(st) {
  if (!state.ready || !st.near) return;

  const scale = state.scale;
  const ratio = pixelRatio();
  const key = `${Math.round(scale * 400)}|${ratio}`;
  if (st.key === key && st.el.firstChild) return;

  const token = ++st.token;
  if (st.task) {
    try { st.task.cancel(); } catch { /* already finished */ }
    st.task = null;
  }

  try {
    const pg = await state.doc.getPage(st.pn - 1);
    if (st.token !== token || !st.near) return;

    const viewport = pg.getViewport({ scale });

    let out = ratio;
    const px = viewport.width * viewport.height * out * out;
    if (px > MAX_CANVAS_PX) out *= Math.sqrt(MAX_CANVAS_PX / px);

    const canvas = document.createElement('canvas');
    canvas.className = 'page-canvas';
    canvas.width = Math.max(1, Math.round(viewport.width * out));
    canvas.height = Math.max(1, Math.round(viewport.height * out));
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Page ${st.pn} of ${state.total}`);

    const task = pg.render({
      canvas,
      viewport,
      transform: out !== 1 ? [out, 0, 0, out, 0, 0] : undefined,
    });
    st.task = task;
    await task.promise;
    if (st.token !== token) return;

    st.task = null;
    st.key = key;
    if (st.near) st.el.replaceChildren(canvas);
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.warn(`page ${st.pn} failed to render`, err);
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

function applyZoom(mode, { anchor = true } = {}) {
  if (mode) state.zoomMode = mode;
  if (!state.ready) return;

  let anchorEl = null;
  let frac = 0;
  if (anchor && state.open) {
    const st = pages.get(state.current);
    if (st) {
      const r = st.el.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      frac = clamp((sr.top - r.top) / Math.max(1, r.height), 0, 1);
      anchorEl = st.el;
    }
  }

  if (state.zoomMode !== 'custom') state.scale = fitScale(state.zoomMode);
  state.scale = clamp(state.scale, MIN_ZOOM, MAX_ZOOM);

  pagesEl.style.setProperty('--pw', `${(BASE_W * state.scale).toFixed(2)}px`);
  updateZoomUI();

  if (anchorEl) {
    scroller.scrollTop = Math.max(0, scrollTopOf(anchorEl) - frac * anchorEl.offsetHeight);
  }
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
  pageInput.value = String(pn);
  btnPrev.disabled = pn <= 1;
  btnNext.disabled = pn >= state.total;

  for (const st of pages.values()) {
    if (st.pn === pn) st.thumb.setAttribute('aria-current', 'true');
    else st.thumb.removeAttribute('aria-current');
  }
  const active = pages.get(pn)?.thumb;
  if (active && state.sidebarOpen) active.scrollIntoView({ block: 'nearest' });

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
    return;
  }

  state.navTarget = pn;
  state.navTop = target;
  clearTimeout(navTimer);
  navTimer = setTimeout(finishNav, 1400);

  const useSmooth = smooth && !reduceMotion.matches;
  scroller.scrollTo({ top: target, behavior: useSmooth ? 'smooth' : 'auto' });
}

let scrollRaf = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!state.ready || !state.open) return;

    if (state.navTarget) {
      if (Math.abs(scroller.scrollTop - state.navTop) <= 2) finishNav();
      else return; // scripted jump in flight
    }

    const sr = scroller.getBoundingClientRect();
    const line = sr.top + sr.height * 0.35;
    let cur = 1;
    for (let pn = 1; pn <= state.total; pn++) {
      const r = pages.get(pn).el.getBoundingClientRect();
      if (r.top <= line) cur = pn;
      else break;
    }
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) cur = state.total;
    setCurrent(cur);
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
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    layoutTimer = 0;
    if (!state.open || !state.ready || !scroller.clientWidth) return;

    const wasNarrow = state.narrow;
    state.narrow = window.innerWidth <= 860;
    if (wasNarrow !== state.narrow) setSidebar(!state.narrow, { relayout: false });

    if (state.zoomMode !== 'custom') applyZoom(null, { anchor: true });
    else { updateZoomUI(); refreshNear(); }
  }, 170);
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

pageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const n = parseInt(pageInput.value, 10);
  if (Number.isFinite(n)) {
    pageInput.blur();
    goToPage(n, { smooth: false });
  } else {
    pageInput.value = String(state.current);
  }
});
pageInput.addEventListener('focus', () => pageInput.select());
pageInput.addEventListener('blur', () => { pageInput.value = String(state.current || 1); });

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

/* ctrl / ⌘ + wheel (and trackpad pinch) zooms the page */
let wheelRaf = 0;
scroller.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  state.scale = clamp(state.scale * Math.exp(-e.deltaY * 0.0022), MIN_ZOOM, MAX_ZOOM);
  state.zoomMode = 'custom';
  if (wheelRaf) return;
  wheelRaf = requestAnimationFrame(() => { wheelRaf = 0; applyZoom('custom'); });
}, { passive: false });

/* two-finger pinch on touch screens */
const touchPts = new Map();
let pinch = null;
let pinchRaf = 0;
scroller.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touchPts.size === 2) {
    const [a, b] = [...touchPts.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: state.scale };
    cancelNav();
  }
});
scroller.addEventListener('pointermove', (e) => {
  if (!touchPts.has(e.pointerId)) return;
  touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!pinch || touchPts.size < 2) return;
  const [a, b] = [...touchPts.values()];
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  const next = clamp(pinch.scale * (d / pinch.d), MIN_ZOOM, MAX_ZOOM);
  if (Math.abs(next - state.scale) <= state.scale * 0.01) return;
  state.scale = next;
  state.zoomMode = 'custom';
  if (pinchRaf) return;
  pinchRaf = requestAnimationFrame(() => { pinchRaf = 0; if (pinch) applyZoom('custom'); });
});
function endTouch(e) {
  if (!touchPts.delete(e.pointerId)) return;
  if (touchPts.size < 2 && pinch) {
    pinch = null;
    applyZoom('custom');
  }
}
scroller.addEventListener('pointerup', endTouch);
scroller.addEventListener('pointercancel', endTouch);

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
