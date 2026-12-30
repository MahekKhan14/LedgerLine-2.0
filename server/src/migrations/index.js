import m001 from './001_core.js';
import m002 from './002_sync.js';
import m003 from './003_features.js';
import m004 from './004_ai.js';

/** Applied once each, in this order. Never edit a migration that has shipped: add a new one. */
export const MIGRATIONS = [m001, m002, m003, m004];
