// Section paging: one wheel gesture, swipe or key press moves exactly one section, with an
// eased scroll between them. The camera rig reads window.scrollY, so it follows the ease.
//
// The page keeps its normal document scroll (so reveals, anchors, find-in-page and the
// scrollbar keep working); this only replaces how the user moves it, and puts it back on
// a section whenever something else (scrollbar drag, find-in-page) leaves it in between.

const DURATION = 1100; // ms for one section; longer jumps take a little longer
const WHEEL_THRESHOLD = 24; // px of accumulated wheel delta to count as a gesture
const SWIPE_THRESHOLD = 36; // px of finger travel to count as a swipe
const WHEEL_GAP = 160; // ms of wheel silence that ends a gesture (trackpad inertia)

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function createPager({ reducedMotion }) {
  let stops = []; // scrollY positions to rest at
  let index = 0;
  let anim = null; // { from, to, start, duration }
  let raf = 0;

  function measure() {
    const vh = window.innerHeight;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
    const ys = [];
    for (const el of document.querySelectorAll('[data-cam]')) {
      const top = el.getBoundingClientRect().top + window.scrollY;
      ys.push(top);
      // a section taller than the screen (small landscape phones): page through it too
      for (let y = top + vh; y < top + el.offsetHeight - vh * 0.15; y += vh) ys.push(y);
    }
    stops = [...new Set(ys.map((y) => Math.round(Math.min(Math.max(y, 0), maxScroll))))].sort((a, b) => a - b);
    if (stops.length === 0) stops = [0];
  }

  function nearest(y) {
    let best = 0;
    for (let i = 1; i < stops.length; i++) if (Math.abs(stops[i] - y) < Math.abs(stops[best] - y)) best = i;
    return best;
  }

  function jump(y) {
    window.scrollTo({ top: y, behavior: 'instant' });
  }

  function goTo(i) {
    i = Math.max(0, Math.min(stops.length - 1, i));
    const from = window.scrollY;
    const to = stops[i];
    index = i;
    cancelAnimationFrame(raf);
    if (reducedMotion || Math.abs(to - from) < 1) {
      anim = null;
      jump(to);
      return;
    }
    const sections = Math.abs(to - from) / window.innerHeight;
    anim = { from, to, start: performance.now(), duration: DURATION * (0.75 + 0.25 * Math.min(3, Math.max(1, sections))) };
    raf = requestAnimationFrame(step);
  }

  function step(now) {
    if (!anim) return;
    const t = Math.min(1, (now - anim.start) / anim.duration);
    jump(anim.from + (anim.to - anim.from) * easeInOutCubic(t));
    if (t < 1) raf = requestAnimationFrame(step);
    else anim = null;
  }

  const move = (dir) => goTo(index + dir);
  const busy = () => anim !== null;

  // ---------- wheel (mouse and trackpad) ----------
  // A trackpad flick keeps sending decaying wheel events for a second or more. Those must
  // not trigger another page, so a gesture only counts if it starts after a quiet gap, or
  // if the deltas suddenly grow again (a new push on top of the old inertia).
  let lastWheel = 0;
  let lastMag = 0;
  let acc = 0;
  let armed = true;

  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return; // pinch zoom
    e.preventDefault();
    const now = performance.now();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * window.innerHeight : e.deltaY;
    const mag = Math.abs(dy);
    if (now - lastWheel > WHEEL_GAP || (mag > lastMag * 1.6 && mag > 12)) {
      if (!busy()) armed = true;
      acc = 0;
    }
    lastWheel = now;
    lastMag = mag;
    if (!armed || busy()) return;
    acc += dy;
    if (Math.abs(acc) >= WHEEL_THRESHOLD) {
      armed = false;
      move(Math.sign(acc));
    }
  }, { passive: false });

  // ---------- touch ----------
  let touchY = null;
  let swiped = false;

  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchY = e.touches[0].clientY;
    swiped = false;
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    if (touchY === null || e.touches.length !== 1) return;
    const dy = touchY - e.touches[0].clientY;
    // at the top, pulling down is left to the browser (pull-to-refresh)
    if (index === 0 && dy < 0 && window.scrollY <= 0 && !busy()) return;
    e.preventDefault();
    if (!swiped && !busy() && Math.abs(dy) >= SWIPE_THRESHOLD) {
      swiped = true;
      move(Math.sign(dy));
    }
  }, { passive: false });

  window.addEventListener('touchend', () => { touchY = null; }, { passive: true });

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
    let dir = 0;
    if (e.key === 'ArrowDown' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) dir = 1;
    else if (e.key === 'ArrowUp' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) dir = -1;
    else if (e.key === 'Home') return e.preventDefault(), goTo(0);
    else if (e.key === 'End') return e.preventDefault(), goTo(stops.length - 1);
    if (!dir) return;
    e.preventDefault();
    if (!busy()) move(dir);
  });

  // ---------- in-page links and keyboard focus ----------
  function stopFor(el) {
    const y = el.getBoundingClientRect().top + window.scrollY;
    let i = 0;
    while (i + 1 < stops.length && stops[i + 1] <= y + 1) i++;
    return i;
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target) return;
    e.preventDefault();
    goTo(stopFor(target));
    target.focus({ preventScroll: true });
    history.replaceState(null, '', a.getAttribute('href'));
  });

  // tabbing into a card in another section brings that section in properly
  document.addEventListener('focusin', (e) => {
    const i = stopFor(e.target);
    if (i !== index) goTo(i);
  });

  // ---------- anything else that moves the page (scrollbar drag, find-in-page) ----------
  let settleTimer = 0;
  window.addEventListener('scroll', () => {
    if (busy()) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      if (busy()) return;
      const i = nearest(window.scrollY);
      if (Math.abs(stops[i] - window.scrollY) > 1) goTo(i);
      else index = i;
    }, 180);
  }, { passive: true });

  // layout changes (fonts, rotation, resize): re-measure and stay on the same section
  let resizeTimer = 0;
  const remeasure = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      measure();
      if (!busy()) jump(stops[Math.min(index, stops.length - 1)]);
    }, 100);
  };
  window.addEventListener('resize', remeasure);
  new ResizeObserver(remeasure).observe(document.body);

  // start on the section the browser restored (reload / #hash), aligned
  measure();
  const hashEl = location.hash && document.getElementById(location.hash.slice(1));
  index = hashEl ? stopFor(hashEl) : nearest(window.scrollY);
  jump(stops[index]);

  return { goTo, get index() { return index; } };
}
