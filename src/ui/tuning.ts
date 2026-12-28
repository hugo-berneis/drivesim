import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { loadCarConfig, type CarConfig } from '../vehicle/carConfig';
import { saveViewSettings, type ViewSettings } from '../camera/viewSettings';

type Key = { [K in keyof CarConfig]: CarConfig[K] extends number ? K : never }[keyof CarConfig];
const GROUPS: Record<string, [Key, number, number, number][]> = {
  Tires: [['grip', 0.4, 1.6, 0.01], ['gripFalloff', 1.1, 1.9, 0.01], ['peakSlipRatio', 0.05, 0.25, 0.005], ['peakSlipAngleDeg', 4, 16, 0.5]],
  Suspension: [
    ['springFront', 15000, 90000, 500], ['springRear', 15000, 90000, 500], ['damperFront', 500, 9000, 100], ['damperRear', 500, 9000, 100],
    ['antiRollFront', 0, 50000, 500], ['antiRollRear', 0, 50000, 500],
  ],
  Body: [['mass', 800, 2400, 10], ['comHeight', 0.35, 0.8, 0.01], ['frontWeight', 0.4, 0.62, 0.01], ['dragArea', 0.3, 1.2, 0.01]],
  Engine: [['peakTorque', 100, 900, 5], ['finalDrive', 2.5, 5, 0.05], ['shiftTime', 0.05, 0.6, 0.01], ['engineBraking', 0, 200, 5], ['diffLock', 0, 100, 1]],
  'Brakes and steering': [
    ['brakeTorqueFront', 500, 5000, 50], ['brakeTorqueRear', 200, 3000, 50], ['handbrakeTorque', 500, 5000, 50],
    ['maxSteerDeg', 20, 45, 1], ['steerSpeedDeg', 40, 400, 5],
  ],
};

export function createTuningPanel(cfg: CarConfig, changed: () => void, view: ViewSettings, viewChanged: () => void): GUI {
  const gui = new GUI({ title: 'Settings' });
  addViewFolder(gui, view, viewChanged);
  gui.onChange(({ object }) => { if (object === cfg) { save.name('Save car to file'); changed(); } });
  const assists = gui.addFolder('Assists');
  assists.add(cfg, 'abs').name('ABS');
  assists.add(cfg, 'tractionControl').name('Traction control');
  assists.add(cfg, 'stabilityControl').name('Stability control');
  assists.add(cfg, 'steerAssist').name('Steering limit');
  for (const [name, rows] of Object.entries(GROUPS)) {
    const folder = gui.addFolder(name).close();
    for (const [key, min, max, step] of rows) folder.add(cfg, key, min, max, step);
  }
  let saved = loadCarConfig();
  const actions = {
    async save() {
      try {
        const res = await fetch('/__save-car-config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfg) });
        if (res.ok) saved = structuredClone(cfg);
        save.name(res.ok ? 'Saved' : `Save failed (${res.status})`);
      } catch { save.name('Save failed: is the dev server running?'); }
    },
    restore() {
      Object.assign(cfg, structuredClone(saved));
      gui.controllersRecursive().forEach((c) => c.updateDisplay());
      changed();
    },
  };
  // Only the dev server can write the file.
  const save = gui.add(actions, 'save').name('Save car to file').show(import.meta.env.DEV);
  gui.add(actions, 'restore').name('Undo unsaved car changes');
  gui.hide();
  return gui;
}

function addViewFolder(gui: GUI, view: ViewSettings, changed: () => void) {
  const f = gui.addFolder('View');
  f.add(view, 'cockpitFov', 45, 90, 1).name('Inside field of view');
  f.add(view, 'chaseFov', 40, 80, 1).name('Outside field of view');
  f.add(view, 'chaseDistance', 4, 10, 0.1).name('Outside distance');
  f.add(view, 'headMotion', 0, 2, 0.1).name('Head motion');
  f.add(view, 'lookSensitivity', 0.3, 3, 0.1).name('Look speed');
  f.add(view, 'invertLook').name('Invert look up/down');
  f.add(view, 'mirrors').name('Mirrors');
  f.add(view, 'cockpitHud').name('Speed panel inside');
  f.onChange(() => { saveViewSettings(view); changed(); });
}
