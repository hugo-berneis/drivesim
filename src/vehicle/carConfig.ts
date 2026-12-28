import values from './carConfig.json';

/**
 * Every handling number lives in carConfig.json (SI units; torques per wheel).
 * Edit it there, or tune live in the panel and press "Save to file".
 */
export type CarConfig = typeof values;

export const loadCarConfig = (): CarConfig => structuredClone(values);
