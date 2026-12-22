import { Vector3 } from 'three';

/**
 * Scroll-driven camera.
 *
 * Each page section marked `data-cam="<name>"` gets a pose below. Scroll position is mapped
 * to a fractional keyframe index `k` (0 = first section centred, 1 = second, ...), which is
 * smoothed by a critically damped spring, then poses are blended with smoothstep.
 *
 * Pose fields:
 *   r      distance from the singularity (horizon radius = 1, disk spans 1.9 to 6.1)
 *   elev   camera elevation above the disk plane, degrees
 *   orbit  angle around the hole, degrees (added to a slow automatic drift)
 *   sx, sy where the hole sits on screen, in NDC (-1..1); syP is sy in portrait layouts
 *   ax, ay extra fixed aim offsets in degrees (hole to the right / above), for framings
 *          defined by angle rather than screen position, like the original site's camera
 *   roll   camera roll, degrees
 *   fov    vertical field of view, degrees
 *   bloom  bloom strength
 *   spin   accretion disk angular speed, rad/s
 */
export const POSES = {
  // intro + hero recreate the original (pre-revival) camera: 5° above the disk, looking level,
  // aimed 0.36 rad left of the hole, 5° roll, 28° FOV, slowly pulling out from r = 6.2
  intro: { r: 6.2, elev: 5, orbit: 0, sx: 0, sy: 0, syP: 0.25, ax: 20.6, ay: -5, roll: 5, fov: 28, bloom: 0.9, spin: 0.15 },
  hero: { r: 8.6, elev: 5, orbit: 0, sx: 0, sy: 0, syP: 0.25, ax: 17.2, ay: -5, roll: 5, fov: 28, bloom: 0.9, spin: 0.15 },
  // same framing as the opening view, pulled back slightly
  current: { r: 11, elev: 5, orbit: 6, sx: 0, sy: 0, syP: 0.3, ax: 15, ay: -5, roll: 5, fov: 28, bloom: 0.9, spin: 0.18 },
  projects: { r: 24, elev: 3.5, orbit: 115, sx: 0.58, sy: 0.0, syP: 0.5, ax: 0, ay: 0, roll: -12, fov: 30, bloom: 0.8, spin: 0.35 },
  outro: { r: 27, elev: 7, orbit: 170, sx: 0.0, sy: 0.22, syP: 0.3, ax: 0, ay: 0, roll: 0, fov: 48, bloom: 0.8, spin: 0.15 },
};

const FIELDS = ['r', 'elev', 'orbit', 'sx', 'sy', 'syP', 'ax', 'ay', 'roll', 'fov', 'bloom', 'spin'];
const DEG = Math.PI / 180;
// share of the angular aim offset (ax) kept on portrait screens: enough to show the shadow's
// curved edge and the disk sweeping up (like desktop) without pushing the hole off-screen
const PORTRAIT_AIM = 0.5;
const INTRO_SECONDS = 12; // the original drifted out at 0.2 units/s: 6.2 -> 8.6 in 12 s

const smoothstep = (t) => t * t * (3 - 2 * t);
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function createScrollRig({ reducedMotion }) {
  let sections = []; // [{ name, anchor }] anchor = scrollY at which the section is centred
  let k = 0; // smoothed keyframe index
  let kVel = 0;
  let kOverride = null; // debug scrub
  let introT = reducedMotion ? 1 : 0;
  let drift = 0; // automatic orbital drift, radians
  let diskPhase = 0;
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };

  const pose = {};
  const pos = new Vector3();
  const vel = new Vector3();
  const dir = new Vector3();
  const up = new Vector3();
  const F0 = new Vector3();
  const R0 = new Vector3();
  const U0 = new Vector3();
  const WORLD_UP = new Vector3(0, 1, 0);
  const tmpA = new Vector3();
  const tmpB = new Vector3();

  function measure() {
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    sections = [...document.querySelectorAll('[data-cam]')]
      .filter((el) => POSES[el.dataset.cam])
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const top = rect.top + window.scrollY;
        const centred = top + rect.height / 2 - window.innerHeight / 2;
        return { name: el.dataset.cam, anchor: clamp(centred, 0, maxScroll) };
      });
    if (sections.length === 0) sections = [{ name: 'hero', anchor: 0 }];
    // first and last sections pin to the very top/bottom of the page
    sections[0].anchor = 0;
    sections[sections.length - 1].anchor = maxScroll;
  }

  function targetK() {
    if (kOverride !== null) return kOverride;
    const y = window.scrollY;
    for (let i = 0; i < sections.length - 1; i++) {
      const a = sections[i].anchor;
      const b = sections[i + 1].anchor;
      if (y <= b || i === sections.length - 2) {
        return i + clamp((y - a) / Math.max(1, b - a), 0, 1);
      }
    }
    return 0;
  }

  function blend(out, a, b, t) {
    for (const f of FIELDS) out[f] = a[f] + (b[f] - a[f]) * t;
    return out;
  }

  /** Advances the rig and writes camera uniforms. Returns true while still moving. */
  function update(dt, uniforms, aspect) {
    // spring k toward its target (critically damped)
    const target = targetK();
    if (reducedMotion) {
      k = target;
      kVel = 0;
    } else {
      const w = 5.5;
      kVel += (w * w * (target - k) - 2 * w * kVel) * dt;
      k += kVel * dt;
    }

    // scroll pose
    const i = clamp(Math.floor(k), 0, sections.length - 1);
    const j = Math.min(i + 1, sections.length - 1);
    const t = smoothstep(clamp(k - i, 0, 1));
    blend(pose, POSES[sections[i].name], POSES[sections[j].name], t);

    // intro: slow pull-out from close to the hole. Only applies around the first section,
    // so scrolling early doesn't drag the intro framing into later views.
    if (introT < 1) {
      introT = Math.min(1, introT + dt / INTRO_SECONDS);
      const w = (1 - easeOutCubic(introT)) * (1 - clamp(k, 0, 1));
      if (w > 0) blend(pose, { ...pose }, POSES.intro, w);
    }

    // pointer parallax (smoothed)
    const ps = reducedMotion ? 0 : 1 - Math.exp(-dt * 3);
    pointer.sx += (pointer.x - pointer.sx) * ps;
    pointer.sy += (pointer.y - pointer.sy) * ps;

    // slow automatic orbit; the "velocity" fed to the relativistic effects
    const omega = reducedMotion ? 0 : 0.5 / Math.sqrt(2 * (pose.r - 1)) / pose.r;
    drift += omega * dt;
    diskPhase += pose.spin * (reducedMotion ? 0.15 : 1) * dt;

    const theta = pose.orbit * DEG + drift;
    const e = pose.elev * DEG;
    pos.set(Math.cos(e) * Math.sin(theta), Math.sin(e), Math.cos(e) * Math.cos(theta)).multiplyScalar(pose.r);
    vel.set(Math.cos(theta), 0, -Math.sin(theta)).multiplyScalar(omega);

    // basis looking straight at the hole
    F0.copy(pos).negate().normalize();
    R0.crossVectors(F0, WORLD_UP).normalize();
    U0.crossVectors(R0, F0);

    // turn the camera so the hole lands at (sx, sy) on screen
    // portrait screens are narrow: widen the vertical FOV so the hole still fits across
    const portrait = aspect < 0.85;
    const tanHalf = Math.tan((pose.fov * DEG) / 2) * (portrait ? Math.min(1.9, 0.75 / aspect) : 1);
    uniforms.fov.value = (2 * Math.atan(tanHalf)) / DEG;
    const sx = (portrait ? pose.sx * 0.1 : pose.sx) + pointer.sx * 0.04;
    const sy = (portrait ? pose.syP : pose.sy) + pointer.sy * 0.03;
    const yaw = Math.atan(sx * aspect * tanHalf) + (portrait ? pose.ax * PORTRAIT_AIM : pose.ax) * DEG;
    const pitch = Math.atan(sy * tanHalf) + pose.ay * DEG;

    // yaw about U0: F = cos(a) F0 - sin(a) R0, R = sin(a) F0 + cos(a) R0
    dir.copy(F0).multiplyScalar(Math.cos(yaw)).addScaledVector(R0, -Math.sin(yaw));
    const R = tmpA.copy(F0).multiplyScalar(Math.sin(yaw)).addScaledVector(R0, Math.cos(yaw));
    // pitch about R: hole moves up when sy > 0, so tilt the camera down
    const F1 = tmpB.copy(dir).multiplyScalar(Math.cos(pitch)).addScaledVector(U0, -Math.sin(pitch));
    up.copy(dir).multiplyScalar(Math.sin(pitch)).addScaledVector(U0, Math.cos(pitch));
    dir.copy(F1);
    // roll about dir
    const roll = pose.roll * DEG;
    up.multiplyScalar(Math.cos(roll)).addScaledVector(R, Math.sin(roll)).normalize();

    uniforms.cam_pos.value.copy(pos);
    uniforms.cam_vel.value.copy(vel);
    uniforms.cam_dir.value.copy(dir);
    uniforms.cam_up.value.copy(up);
    uniforms.disk_phase.value = diskPhase;

    return introT < 1 || Math.abs(target - k) > 1e-4 || Math.abs(kVel) > 1e-4;
  }

  function setPointer(nx, ny) {
    pointer.x = nx;
    pointer.y = ny;
  }

  return {
    measure,
    update,
    setPointer,
    pose,
    get k() { return k; },
    set kOverride(v) { kOverride = v; },
    get sectionCount() { return sections.length; },
  };
}
