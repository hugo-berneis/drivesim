import {
  BoxGeometry, Group, HalfFloatType, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, WebGLRenderTarget,
  type Scene, type WebGLRenderer,
} from 'three';

interface Mirror { target: WebGLRenderTarget; camera: PerspectiveCamera }

/** Center mirror refreshes every other frame and each side mirror every fourth, so only one extra view is drawn per frame. */
const ORDER = [0, 1, 0, 2];

export class Mirrors {
  readonly root = new Group();
  private readonly mirrors: Mirror[] = [];
  private frame = 0;

  constructor() {
    this.root.name = 'mirrors';
    // The center camera starts behind the tail, so it doesn't film the car's own cabin.
    this.add(0.25, 0.07, [0, 0.745, -0.38], [0, 0.72, 2.3], -0.5, 0, 640, 22);
    this.add(0.19, 0.12, [-0.97, 0.45, -0.55], [-1.0, 0.45, -0.4], 0.62, 0.13, 448, 26);
    this.add(0.19, 0.12, [0.97, 0.45, -0.55], [1.0, 0.45, -0.4], -0.85, -0.13, 448, 26);
  }

  /** @param face yaw turning the glass toward the driver  @param aim yaw of the rear view, + toward the car's left */
  private add(w: number, h: number, at: [number, number, number], from: [number, number, number], face: number, aim: number, px: number, fov: number) {
    const target = new WebGLRenderTarget(px, Math.round((px * h) / w), { type: HalfFloatType, samples: 2 });
    // A mirror swaps left and right.
    target.texture.repeat.x = -1;
    target.texture.offset.x = 1;
    const glass = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: target.texture, color: 0xdddddd }));
    glass.position.z = 0.012;
    const shell = new Mesh(new BoxGeometry(w + 0.016, h + 0.016, 0.02), new MeshStandardMaterial({ color: 0x17191b, roughness: 0.6 }));
    const holder = new Group();
    holder.position.set(...at);
    holder.rotation.y = face;
    holder.add(shell, glass);
    this.root.add(holder);

    const camera = new PerspectiveCamera(fov, w / h, 0.05, 3000);
    camera.position.set(...from);
    camera.rotation.set(0, Math.PI - aim, 0);
    this.root.add(camera);
    this.mirrors.push({ target, camera });
  }

  render(renderer: WebGLRenderer, scene: Scene) {
    const m = this.mirrors[ORDER[this.frame++ % ORDER.length]];
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // reuse this frame's shadows
    this.root.visible = false; // a mirror can't show itself while it's being drawn
    renderer.setRenderTarget(m.target);
    renderer.render(scene, m.camera);
    renderer.setRenderTarget(null);
    this.root.visible = true;
    renderer.shadowMap.autoUpdate = auto;
  }
}
