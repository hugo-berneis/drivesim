import { it } from 'vitest';
import { expectCleanRun } from './autopilot';

// One drive per file, so they run at the same time.
it('drives the whole route south at up to 70 km/h', () => expectCleanRun(70, false), 60000);
