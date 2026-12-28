import {
  ACESFilmicToneMapping, DirectionalLight, Fog, MathUtils, PCFShadowMap, PerspectiveCamera, PMREMGenerator, Scene, Vector3, WebGLRenderer,
} from 'three';
import type { Mirrors } from './mirrors';
import { Sky } from 'three/addons/objects/Sky.js';

/**
 * WebGL, not WebGPU: on the M4 Air (three r188, 2026-12-27, /bench.html) a mixed scene took
 * 14.1 ms vs 17.2 ms per frame, and 2000 separate meshes 11 ms vs 21 ms.
 */
/** Renderer, sky, sun and the shadow that follows the car. */
export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(55, 1, 0.1, 9000);
  private readonly sky: Sky;
  private readonly sun = new DirectionalLight(0xfff1dc, 5);
  private readonly sunDir = new Vector3().setFromSphericalCoords(1, MathUtils.degToRad(90 - 38), MathUtils.degToRad(130));

  constructor(canvas: HTMLCanvasElement) {
    const r = (this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    r.toneMapping = ACESFilmicToneMapping;
    r.toneMappingExposure = 0.42;
    r.info.autoReset = false; // count every view drawn in a frame, mirrors included
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;

    const sky = new Sky();
    sky.scale.setScalar(8000);
    sky.material.uniforms.sunPosition.value.copy(this.sunDir);
    // Light the scene from the sky itself. The sun disc is hidden, as the directional light already covers it.
    sky.material.uniforms.showSunDisc.value = 0;
    const skyScene = new Scene();
    skyScene.add(sky);
    const pmrem = new PMREMGenerator(r);
    this.scene.environment = pmrem.fromScene(skyScene, 0, 1, 10000).texture;
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();
    sky.material.uniforms.showSunDisc.value = 1;
    // Always drawn first and kept around the camera, so distant hills are never hidden behind it.
    sky.renderOrder = -1;
    sky.frustumCulled = false;
    this.sky = sky;
    this.scene.add(sky);
    this.scene.fog = new Fog(0xb4c4cf, 800, 9000);

    const s = this.sun.shadow;
    this.sun.castShadow = true;
    s.mapSize.set(2048, 2048);
    Object.assign(s.camera, { left: -35, right: 35, top: 35, bottom: -35, near: 1, far: 200 });
    s.bias = -0.0004;
    s.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  private resize() {
    const w = window.innerWidth, h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  render(focus: Vector3, mirrors: Mirrors | null) {
    this.renderer.info.reset();
    // Move in whole steps, so shadow edges don't crawl as the car drives.
    const snap = (v: number) => Math.round(v / 2) * 2;
    this.sun.target.position.set(snap(focus.x), snap(focus.y), snap(focus.z));
    this.sky.position.copy(this.camera.position);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 100);
    this.renderer.render(this.scene, this.camera);
    mirrors?.render(this.renderer, this.scene); // shown next frame
  }
}
