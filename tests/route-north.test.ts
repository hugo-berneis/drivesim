import { it } from 'vitest';
import { expectCleanRun } from './autopilot';

// One drive per file, so they run at the same time.
it('drives the whole route north at up to 70 km/h', () => expectCleanRun(70, true), 60000);
