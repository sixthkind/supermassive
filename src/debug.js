// Loaded only with ?debug in the URL. Never part of the main bundle's critical path.
import GUI from 'lil-gui';
import Stats from 'stats.js';
import { POSES } from './camera/scrollRig';

export function createDebug({ settings, uniforms, bloomPass, rig, pipeline, renderer, composer, resize, canvas }) {
  const stats = new Stats();
  stats.dom.style.cssText = 'position:fixed;left:0;top:0;z-index:100';
  document.body.appendChild(stats.dom);

  const gui = new GUI({ title: 'supermassive' });
  gui.domElement.style.zIndex = '100';

  const perf = gui.addFolder('Performance');
  perf.add(settings, 'quality', ['low', 'medium', 'high']).onChange((q) => pipeline.setQuality(q));
  perf.add(settings, 'adaptive').name('adaptive scale');
  perf.add(settings, 'scale', 0.25, 1.5, 0.05).name('render scale').listen().onFinishChange(() => resize());
  const info = { buffer: '' };
  perf.add(info, 'buffer').name('buffer px').listen().disable();
  perf.add(settings, 'bloom');

  const fx = gui.addFolder('Effects');
  for (const key of ['accretion_disk', 'use_disk_texture', 'lorentz_transform', 'doppler_shift', 'beaming']) {
    fx.add(uniforms[key], 'value').name(key);
  }
  fx.add(bloomPass, 'radius', 0, 1, 0.01);
  fx.add(bloomPass, 'threshold', 0, 1, 0.01);

  const cam = gui.addFolder('Camera');
  const scrub = { override: false, k: 0 };
  cam.add(scrub, 'override').name('scrub k').onChange((v) => { rig.kOverride = v ? scrub.k : null; });
  cam.add(scrub, 'k', 0, Math.max(1, rig.sectionCount - 1), 0.01).onChange((v) => { if (scrub.override) rig.kOverride = v; });
  for (const [name, pose] of Object.entries(POSES)) {
    const f = cam.addFolder(name).close();
    f.add(pose, 'r', 1.5, 40, 0.1);
    f.add(pose, 'elev', -60, 60, 0.5);
    f.add(pose, 'orbit', -180, 360, 1);
    f.add(pose, 'sx', -1, 1, 0.01);
    f.add(pose, 'sy', -1, 1, 0.01);
    f.add(pose, 'syP', -1, 1, 0.01);
    f.add(pose, 'ax', -45, 45, 0.1);
    f.add(pose, 'ay', -30, 30, 0.1);
    f.add(pose, 'roll', -45, 45, 0.5);
    f.add(pose, 'fov', 10, 100, 0.5);
    f.add(pose, 'bloom', 0, 3, 0.05);
    f.add(pose, 'spin', 0, 2, 0.01);
  }
  cam.add({ dump: () => console.log(JSON.stringify(POSES, null, 2)) }, 'dump').name('log poses');

  gui.add({ screenshot }, 'screenshot').name('save screenshot');

  function screenshot() {
    composer.render(0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `supermassive-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  }

  // expose for console tinkering
  window.__supermassive = { settings, uniforms, rig, renderer, POSES };

  return {
    begin: () => stats.begin(),
    end: () => {
      stats.end();
      const v = uniforms.resolution.value;
      info.buffer = `${v.x}×${v.y}`;
    },
    refresh: () => gui.controllersRecursive().forEach((c) => c.updateDisplay()),
  };
}
