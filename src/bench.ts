/**
 * Compares renderers on this machine: /bench.html?r=webgl or ?r=webgpu
 * Each frame waits for the GPU to finish, so results aren't hidden by the display's refresh rate.
 */
import * as GL from 'three';
import * as GPU from 'three/webgpu';

const kind = new URLSearchParams(location.search).get('r') === 'webgpu' ? 'webgpu' : 'webgl';
const out = document.querySelector('#out')!;
const W = 1920, H = 1200;

async function main() {
  // Same scene code for both. The WebGPU build has its own copy of the core classes.
  const T = (kind === 'webgpu' ? GPU : GL) as typeof GL;
  let render: (s: GL.Scene, c: GL.Camera) => void;
  let finish: () => Promise<void>;
  let el: HTMLCanvasElement;
  let backend = 'WebGL 2';
  if (kind === 'webgpu') {
    const r = new GPU.WebGPURenderer({ antialias: true });
    await r.init();
    r.setSize(W, H, false);
    r.shadowMap.enabled = true;
    const device = (r.backend as unknown as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device;
    backend = device ? 'WebGPU' : 'WebGPURenderer on its WebGL 2 fallback';
    render = (s, c) => r.render(s as never, c as never);
    const gl = device ? null : (r.getContext() as unknown as WebGL2RenderingContext);
    finish = device ? () => device.queue.onSubmittedWorkDone() : () => glFinish(gl!);
    el = r.domElement;
  } else {
    const r = new GL.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setSize(W, H, false);
    r.shadowMap.enabled = true;
    render = (s, c) => r.render(s, c);
    finish = () => glFinish(r.getContext() as WebGL2RenderingContext);
    el = r.domElement;
  }
  document.body.append(el);

  const results: Record<string, unknown> = { backend };
  // instanced = rocks and plants. separate = road pieces, signs and car parts, one draw each.
  for (const [name, instanced, separate] of [['instanced 20k', 20000, 0], ['separate 500', 0, 500], ['mixed 20k + 500', 20000, 500], ['separate 2000', 0, 2000]] as const) {
    const scene = new T.Scene();
    scene.background = new T.Color(0x88aacc);
    const cam = new T.PerspectiveCamera(60, W / H, 0.1, 1000);
    const sun = new T.DirectionalLight(0xffffff, 3);
    sun.position.set(60, 100, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120, far: 400 });
    scene.add(sun, new T.HemisphereLight(0xbbddff, 0x445533, 1));
    const ground = new T.Mesh(new T.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ color: 0x667755 }));
    ground.receiveShadow = true;
    scene.add(ground);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const at = () => [(rnd() - 0.5) * 200, 0.5, (rnd() - 0.5) * 200] as const;
    if (instanced) {
      const mesh = new T.InstancedMesh(new T.IcosahedronGeometry(0.6, 1), new T.MeshStandardMaterial({ color: 0x998877 }), instanced);
      const m = new T.Matrix4();
      for (let i = 0; i < instanced; i++) mesh.setMatrixAt(i, m.makeTranslation(...at()));
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
    }
    const geo = new T.TorusKnotGeometry(0.5, 0.18, 48, 8);
    const mats = Array.from({ length: 20 }, (_, i) => new T.MeshStandardMaterial({ color: new T.Color().setHSL(i / 20, 0.6, 0.5), roughness: 0.5 }));
    for (let i = 0; i < separate; i++) {
      const mesh = new T.Mesh(geo, mats[i % 20]);
      mesh.position.set(...at());
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
    }
    const cpu: number[] = [], total: number[] = [];
    const FRAMES = 240, WARMUP = 60;
    for (let i = 0; i < FRAMES + WARMUP; i++) {
      const a = i * 0.01;
      cam.position.set(Math.cos(a) * 90, 25, Math.sin(a) * 90);
      cam.lookAt(0, 0, 0);
      const t0 = performance.now();
      render(scene, cam);
      const t1 = performance.now();
      await finish();
      if (i >= WARMUP) { cpu.push(t1 - t0); total.push(performance.now() - t0); }
    }
    const pct = (a: number[], p: number) => +[...a].sort((x, y) => x - y)[Math.floor(a.length * p)].toFixed(2);
    results[name] = { cpuMedian: pct(cpu, 0.5), totalMedian: pct(total, 0.5), totalP95: pct(total, 0.95) };
    out.textContent = JSON.stringify(results, null, 2);
  }
  Object.assign(window, { benchResult: results });
  out.textContent += '\nDone (ms per frame, lower is better)';
}

/** Reading one pixel back forces the GPU to complete all queued work. */
async function glFinish(gl: WebGL2RenderingContext) {
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

main().catch((e) => { out.textContent = `Failed: ${e}`; Object.assign(window, { benchResult: { error: String(e) } }); });
