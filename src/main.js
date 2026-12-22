import { createRenderer, createPipeline, createUniforms, loadTextures } from './graphics/render';
import { createScrollRig } from './camera/scrollRig';
import { createPager } from './pager';

const root = document.documentElement;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const debug = new URLSearchParams(location.search).has('debug');

setupReveal();
createPager({ reducedMotion });

const canvas = document.getElementById('bh');
const renderer = createRenderer(canvas);
if (!renderer) {
  root.classList.add('no-webgl');
} else {
  start(renderer).catch((err) => {
    console.error(err);
    root.classList.add('no-webgl');
  });
}

async function start(renderer) {
  const uniforms = createUniforms();
  // Phones/tablets: start cheap and let the governor work upward. Their GPUs are far slower and
  // the opening close-up is the heaviest view (rays near the hole take the most steps).
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const pipeline = createPipeline(renderer, uniforms, touch ? 'low' : 'medium');
  const { composer, bloomPass } = pipeline;
  const rig = createScrollRig({ reducedMotion });
  let dirty = true;
  let resizePending = false;
  let contextLost = false;
  let debugApi = null;

  const MAX_DPR = touch ? 1.25 : 1.5;
  const settings = {
    quality: touch ? 'low' : 'medium',
    scale: touch ? Math.min(0.75, initialScale()) : initialScale(), // on top of the capped DPR
    adaptive: true,
    bloom: true,
  };
  const governor = createGovernor(settings, { warmupFrames: touch ? 30 : 75 }, () => {
    requestResize();
    if (debug) debugApi?.refresh();
  }, (q) => pipeline.setQuality((settings.quality = q)));

  let width = 0;
  let height = 0;

  // Resizing a WebGL canvas clears it. Doing that after a frame was drawn (from a
  // ResizeObserver or the governor) shows a blank frame, i.e. a flicker. So resizes are
  // queued and applied at the start of the next frame, right before it draws.
  function requestResize() {
    resizePending = true;
    dirty = true;
  }

  function resize() {
    resizePending = false;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const pr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * settings.scale;
    renderer.setPixelRatio(pr);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(pr);
    composer.setSize(width, height);
    renderer.getDrawingBufferSize(uniforms.resolution.value);
    rig.measure();
    dirty = true;
  }

  function initialScale() {
    // aim for at most ~2.2M shaded pixels before the governor has measured anything
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const px = canvas.clientWidth * canvas.clientHeight * dpr * dpr;
    return Math.min(1, Math.sqrt(2.2e6 / Math.max(px, 1)));
  }

  new ResizeObserver(requestResize).observe(canvas);
  // page height changes when fonts load or content reflows
  new ResizeObserver(() => { rig.measure(); dirty = true; }).observe(document.body);
  window.addEventListener('scroll', () => { dirty = true; }, { passive: true });
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    rig.setPointer((e.clientX / window.innerWidth) * 2 - 1, -((e.clientY / window.innerHeight) * 2 - 1));
    dirty = true;
  }, { passive: true });

  // Browsers can take the GPU context away (background tab under GPU memory pressure,
  // GPU process reset, sleep/wake). preventDefault() asks for it back; while it's gone the
  // static poster stands in, and once restored three.js rebuilds its GPU state (programs,
  // textures, render targets) on the next render, so we just resume the loop.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    stopLoop();
    root.classList.add('no-webgl');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    root.classList.remove('no-webgl');
    resizePending = true;
    dirty = true;
    governor.reset(true);
    startLoop();
  });

  resize();
  await loadTextures(renderer, uniforms);
  // compile the ray tracer, then do one hidden warm-up render (canvas is still transparent)
  // so the bloom and copy passes compile and allocate before anything is visible
  await renderer.compileAsync?.(composer.passes[0].scene, composer.passes[0].camera);
  if (resizePending) resize();
  rig.update(0, uniforms, width / Math.max(height, 1));
  composer.render(0);

  if (debug) {
    const { createDebug } = await import('./debug.js');
    debugApi = createDebug({ settings, uniforms, bloomPass, rig, pipeline, governor, renderer, composer, resize, canvas });
  }

  // render loop
  let last = performance.now();
  let raf = 0;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dtMs = Math.min(now - last, 100);
    last = now;
    const dt = dtMs / 1000;

    const moving = rig.update(dt, uniforms, width / Math.max(height, 1));
    // with reduced motion nothing animates on its own: only draw when something changed
    if (reducedMotion && !moving && !dirty) return;
    dirty = false;

    bloomPass.strength = settings.bloom ? rig.pose.bloom : 0;
    bloomPass.enabled = settings.bloom;

    if (resizePending) resize();

    debugApi?.begin();
    composer.render(dt);
    debugApi?.end();

    if (settings.adaptive && !reducedMotion) governor.sample(dtMs);
  }

  function stopLoop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function startLoop() {
    stopLoop();
    if (document.hidden || contextLost) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLoop();
    } else {
      governor.reset(true);
      startLoop();
    }
  });

  startLoop();
  root.classList.add('ready');
}

/**
 * Adaptive resolution. rAF intervals stretch when the GPU can't keep up, so:
 * slow for a while -> scale down; comfortably at the display rate for longer -> try scaling up,
 * and remember a ceiling if that attempt immediately proves too slow.
 */
function createGovernor(settings, { warmupFrames }, onScale, onQuality) {
  const MIN = 0.4;
  const MAX = 1.0;
  let samples = [];
  let ceiling = MAX;
  let lastMove = 0; // +1 up, -1 down
  let refresh = 1000 / 60;
  // ignore the first frames after start / tab return: shader compiles, texture uploads
  // and page load make them slow, and reacting to that causes needless resolution changes
  const WARMUP_FRAMES = warmupFrames;
  let warmup = WARMUP_FRAMES;
  // set once the governor has had to drop quality: never raise it again after that
  let qualityLocked = false;
  let justUpgraded = false; // quality was just raised: if it's too slow, undo that first

  function reset(rewarm = false) {
    samples = [];
    if (rewarm) warmup = WARMUP_FRAMES;
  }

  function sample(dtMs) {
    if (warmup > 0) {
      warmup--;
      return;
    }
    samples.push(dtMs);
    if (samples.length < 45) return;
    const sorted = [...samples].sort((a, b) => a - b);
    // the fastest frames approximate the display refresh interval. Cap it at ~55 Hz: when every
    // frame is slow (a GPU that can't keep up), the fastest frames are slow too and would
    // otherwise be mistaken for the display rate, hiding the problem entirely.
    refresh = Math.min(1000 / 55, Math.max(6.5, sorted[Math.floor(sorted.length * 0.1)]));
    const median = sorted[Math.floor(sorted.length / 2)];

    if (median > Math.max(refresh * 1.4, 1000 / 50)) {
      if (justUpgraded) {
        justUpgraded = false;
        onQuality('low');
        reset(true);
      } else if (settings.scale > MIN) {
        if (lastMove === 1) ceiling = settings.scale * 0.95;
        settings.scale = Math.max(MIN, settings.scale * 0.85);
        lastMove = -1;
        reset();
        onScale();
      } else if (settings.quality !== 'low') {
        qualityLocked = true;
        onQuality('low');
        reset();
      }
    } else if (samples.length >= 100) {
      if (median < refresh * 1.12 && settings.scale < ceiling) {
        settings.scale = Math.min(ceiling, settings.scale * 1.15);
        lastMove = 1;
        reset();
        onScale();
      } else if (median < refresh * 1.12 && settings.quality === 'low' && !qualityLocked && settings.scale >= ceiling) {
        // headroom at full scale while on low quality (devices that start low): step up once.
        // If that proves too slow, the next slow reading reverts it (see justUpgraded).
        qualityLocked = true;
        justUpgraded = true;
        onQuality('medium');
        reset(true);
      } else {
        justUpgraded = false; // the upgrade held up
        samples = samples.slice(-60);
      }
    }
  }

  return { sample, reset, get refresh() { return refresh; } };
}

/** Fade sections in as they enter the viewport. */
function setupReveal() {
  // the hero is on screen at load: reveal it straight away
  document.querySelectorAll('.hero .reveal').forEach((el) => el.classList.add('in'));
  const els = document.querySelectorAll('.reveal:not(.in)');
  if (!('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('in'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      }
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0 });
  els.forEach((el) => io.observe(el));
}
