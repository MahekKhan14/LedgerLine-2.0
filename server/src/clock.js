import { FAKE_NOW } from './config.js';

/** The business clock. It is the real clock unless APP_FAKE_NOW freezes it (tests and demos only). */
export const nowMs = () => (FAKE_NOW ?? Date.now());
export const nowDate = () => new Date(nowMs());
export const isFrozen = () => FAKE_NOW !== null;
