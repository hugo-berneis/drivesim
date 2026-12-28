export interface ViewSettings {
  /** Vertical field of view in degrees. */
  chaseFov: number;
  cockpitFov: number;
  chaseDistance: number;
  lookSensitivity: number;
  invertLook: boolean;
  /** 0 = head locked to the car, 1 = normal */
  headMotion: number;
  mirrors: boolean;
  cockpitHud: boolean;
}

const DEFAULTS: ViewSettings = {
  chaseFov: 55, cockpitFov: 62, chaseDistance: 5.8, lookSensitivity: 1, invertLook: false, headMotion: 1, mirrors: true, cockpitHud: true,
};
const KEY = 'drivesim.view';

export const defaultViewSettings = (): ViewSettings => ({ ...DEFAULTS });

export function loadViewSettings(): ViewSettings {
  const out = defaultViewSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    // Only accept known keys of the right type, so old or damaged data can't break the camera.
    for (const k of Object.keys(DEFAULTS) as (keyof ViewSettings)[]) {
      if (typeof saved?.[k] === typeof DEFAULTS[k]) Object.assign(out, { [k]: saved[k] });
    }
  } catch { /* keep defaults */ }
  return out;
}

export function saveViewSettings(s: ViewSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private browsing */ }
}
