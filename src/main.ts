import type { Quaternion } from 'three';
import { CameraRig, COCKPIT_YAW_LIMIT } from './camera/cameraRig';
import { LookControl } from './camera/look';
import { loadViewSettings } from './camera/viewSettings';
import { FixedStepper } from './core/fixedStep';
import { InputManager } from './core/input';
import { Simulation } from './core/simulation';
import { CarView } from './render/carView';
import { Stage } from './render/stage';
import { Hud } from './ui/hud';
import { createTuningPanel } from './ui/tuning';
import { loadCarConfig } from './vehicle/carConfig';
import { createBaseplate } from './world/baseplate';
import { createBigSur } from './world/bigSur';
import type { Spawn } from './world/gameMap';

const message = document.querySelector<HTMLElement>('#message')!;

async function start() {
  const stage = new Stage(document.querySelector<HTMLCanvasElement>('#view')!);
  const cfg = loadCarConfig();
  // ?map=test opens the flat test area.
  const test = new URLSearchParams(location.search).get('map') === 'test';
  const sim = await Simulation.create(cfg, test);
  const map = test ? createBaseplate(sim.world, stage.renderer.capabilities.getMaxAnisotropy()) : await createBigSur(sim.world);
  sim.car.surfaceOf = map.surface;
  document.querySelector('#credit')!.textContent = map.credit;
  const view = new CarView(sim.car);
  stage.scene.add(map.group, view.root);

  const input = new InputManager(window);
  const settings = loadViewSettings();
  const rig = new CameraRig(stage.camera, settings, sim.clearance);
  const look = new LookControl(input, stage.renderer.domElement);
  const hud = new Hud();
  const stepper = new FixedStepper();
  const hudPanel = document.querySelector<HTMLElement>('#hud')!;
  const applyView = () => {
    look.sensitivity = settings.lookSensitivity;
    look.invert = settings.invertLook;
    view.setView(rig.mode, settings.mirrors);
    hudPanel.hidden = rig.mode === 'cockpit' && !settings.cockpitHud;
  };
  applyView();
  const gui = createTuningPanel(cfg, () => sim.car.applyConfig(), settings, applyView);

  let waiting = false;
  /** Moves the car, holding the game until the ground there is solid. */
  const place = async (spawn: Spawn) => {
    waiting = true;
    try {
      await map.ready(spawn.position);
      sim.world.step(); // makes newly added ground solid before the wheels look for it
      sim.car.reset(spawn.position, spawn.heading);
      map.reset();
      view.teleport();
      view.render(1, false);
      look.reset();
      rig.snap(view.root);
    } finally { waiting = false; }
  };
  const recover = () => { if (!waiting) place(map.recover(sim.car)).catch(console.error); };
  await place(map.start);

  const help = document.querySelector<HTMLElement>('#help')!;
  input.onPress('KeyR', recover);
  map.places.forEach((p, i) => input.onPress(`Digit${i + 1}`, () => { if (!waiting) place(p.spawn).catch(console.error); }));
  input.onPress('KeyC', () => { look.reset(); rig.toggle(view.root); applyView(); });
  input.onPress('KeyH', () => { help.hidden = !help.hidden; });
  input.onPress('KeyT', () => (gui._hidden ? gui.show() : gui.hide()));

  let last = performance.now();
  let cpu = 0;
  stage.renderer.setAnimationLoop(() => {
    const now = performance.now();
    const frameMs = now - last;
    last = now;
    const alpha = stepper.advance(waiting ? 0 : frameMs / 1000, (dt) => {
      input.update(dt, sim.car.speed);
      sim.step(input.state, dt);
      map.step(sim.car);
      view.capture();
      rig.physicsStep(sim.car.body.linvel(), sim.car.body.rotation() as Quaternion, dt);
    });
    if (map.lost(sim.car)) recover();
    const braking = sim.car.drivetrain.gear < 0 ? input.state.throttle > 0.05 : input.state.brake > 0.05;
    view.render(alpha, braking);
    map.update(view.root.position);
    const frameDt = Math.min(frameMs / 1000, 0.1);
    look.update(frameDt, sim.car.speed, rig.mode === 'cockpit' ? COCKPIT_YAW_LIMIT : Math.PI);
    rig.update(view.root, sim.car.speed, look.value, frameDt);
    hud.update(sim.car);
    stage.render(view.root.position, rig.mode === 'cockpit' && settings.mirrors ? view.mirrors : null);
    cpu += (performance.now() - now - cpu) * 0.05;
    hud.frame(now, frameMs, cpu, stage.renderer);
  });
  message.hidden = true;
  if (import.meta.env.DEV) Object.assign(window, { drivesim: { sim, stage, input, view, map, place, recover, rig, look, settings } });
}

start().catch((e) => {
  console.error(e);
  message.hidden = false;
  message.textContent = `DriveSim couldn't start: ${e instanceof Error ? e.message : e}`;
});
