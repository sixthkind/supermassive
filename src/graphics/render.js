import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';
import vertexShader from './vertex.glsl?raw';
import fragmentShader from './fragmentShader.glsl?raw';
import starUrl from '../../assets/star_noise.webp';
import milkywayUrl from '../../assets/milkyway.webp';
import diskUrl from '../../assets/accretion_disk.webp';

// Base step length and iteration cap for the geodesic integrator.
const QUALITY = {
  low: { STEP: 0.08, NSTEPS: 220 },
  medium: { STEP: 0.05, NSTEPS: 360 },
  high: { STEP: 0.025, NSTEPS: 700 },
};

export function createUniforms() {
  return {
    resolution: { value: new THREE.Vector2(1, 1) },
    accretion_disk: { value: true },
    use_disk_texture: { value: true },
    lorentz_transform: { value: true },
    doppler_shift: { value: true },
    beaming: { value: true },
    cam_pos: { value: new THREE.Vector3() },
    cam_vel: { value: new THREE.Vector3() },
    cam_dir: { value: new THREE.Vector3() },
    cam_up: { value: new THREE.Vector3() },
    fov: { value: 30 },
    bg_texture: { value: null },
    star_texture: { value: null },
    disk_texture: { value: null },
    disk_phase: { value: 0 },
  };
}

/** Returns null when WebGL2 is unavailable. */
export function createRenderer(canvas) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
  } catch {
    return null;
  }
  renderer.setClearColor(0x000000, 1);
  renderer.autoClear = false;
  return renderer;
}

export function createPipeline(renderer, uniforms, quality = 'medium') {
  const scene = new THREE.Scene();
  // Fixed camera: everything is drawn by the fragment shader onto a fullscreen quad.
  // The "real" camera lives in uniforms (see camera/scrollRig.js).
  const camera = new THREE.Camera();

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: defines(quality) + fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  // 8-bit buffers clamp the (very bright) disk before bloom, as three r148 did. HDR buffers make
  // the glow bleed into the shadow and turn it grey.
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  // resolution (overridden by setSize), strength, radius, threshold
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.7, 0.98);
  useLegacyBloomBlur(bloomPass);
  composer.addPass(bloomPass);
  // Plain copy to screen: no tone mapping / colour-space conversion, matching the original look.
  composer.addPass(new ShaderPass(CopyShader));

  function setQuality(q) {
    material.fragmentShader = defines(q) + fragmentShader;
    material.needsUpdate = true;
  }

  return { composer, bloomPass, material, setQuality };
}

/**
 * three r15x+ doubled UnrealBloomPass's blur kernels ([3..11] -> [6..22]) with a different
 * falloff, so the glow spreads about twice as far. Close to the hole, where the disk fills the
 * screen, that washes the shadow grey. Swap in the original (r148) blur so the glow, and the
 * pure-black shadow, match the original site. Relies on the pass's public
 * `separableBlurMaterials` and its uniforms colorTexture / invSize / direction.
 */
function useLegacyBloomBlur(bloomPass) {
  const kernels = [3, 5, 7, 9, 11];
  bloomPass.separableBlurMaterials.forEach((current, i) => {
    const legacy = legacyBlurMaterial(kernels[i]);
    legacy.uniforms.invSize.value.copy(current.uniforms.invSize.value);
    current.dispose();
    bloomPass.separableBlurMaterials[i] = legacy;
  });
}

function legacyBlurMaterial(kernelRadius) {
  return new THREE.ShaderMaterial({
    defines: { KERNEL_RADIUS: kernelRadius, SIGMA: kernelRadius },
    uniforms: {
      colorTexture: { value: null },
      invSize: { value: new THREE.Vector2(0.5, 0.5) },
      direction: { value: new THREE.Vector2(0.5, 0.5) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D colorTexture;
      uniform vec2 invSize;
      uniform vec2 direction;
      float gaussianPdf(in float x, in float sigma) {
        return 0.39894 * exp(-0.5 * x * x / (sigma * sigma)) / sigma;
      }
      void main() {
        float fSigma = float(SIGMA);
        float weightSum = gaussianPdf(0.0, fSigma);
        vec3 diffuseSum = texture2D(colorTexture, vUv).rgb * weightSum;
        for (int i = 1; i < KERNEL_RADIUS; i++) {
          float x = float(i);
          float w = gaussianPdf(x, fSigma);
          vec2 uvOffset = direction * invSize * x;
          diffuseSum += (texture2D(colorTexture, vUv + uvOffset).rgb + texture2D(colorTexture, vUv - uvOffset).rgb) * w;
          weightSum += 2.0 * w;
        }
        gl_FragColor = vec4(diffuseSum / weightSum, 1.0);
      }`,
  });
}

function defines(quality) {
  const { STEP, NSTEPS } = QUALITY[quality] ?? QUALITY.medium;
  return `#define STEP ${STEP.toFixed(4)}\n#define NSTEPS ${NSTEPS}\n`;
}

/** Loads all textures into the uniforms; resolves once every texture is ready. */
export function loadTextures(renderer, uniforms) {
  const loader = new THREE.TextureLoader();
  const load = (url, filter, key) =>
    loader.loadAsync(url).then((tex) => {
      // Textures are data for the shader, not display colours: keep them un-decoded,
      // exactly like three r148 did, so the look matches the original.
      tex.colorSpace = THREE.NoColorSpace;
      tex.magFilter = filter;
      tex.minFilter = filter;
      tex.generateMipmaps = false;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      renderer.initTexture(tex);
      uniforms[key].value = tex;
      return tex;
    });

  return Promise.all([
    load(milkywayUrl, THREE.NearestFilter, 'bg_texture'),
    load(starUrl, THREE.LinearFilter, 'star_texture'),
    load(diskUrl, THREE.LinearFilter, 'disk_texture'),
  ]);
}
