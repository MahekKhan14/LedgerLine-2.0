import crypto from 'crypto';
import { ENTITIES } from './entities.js';

const pick = (o, path) => String(path).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
const empty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function coerce(name, def, raw) {
  if (empty(raw)) {
    if (def.required) return { error: `${name} is required.` };
    return { value: def.default === undefined ? null : def.default };
  }
  let v = raw;
  switch (def.type) {
    case 'text': case 'email': {
      v = String(v).trim();
      if (def.type === 'email') { v = v.toLowerCase(); if (!EMAIL.test(v)) return { error: `${name} is not a valid email address.` }; }
      if (def.upper) v = v.toUpperCase();
      if (def.max && v.length > def.max) return { error: `${name} is longer than ${def.max} characters.` };
      if (def.pattern && !def.pattern.test(v)) return { error: `${name} ${def.patternMsg || 'has the wrong format'}.` };
      return { value: v };
    }
    case 'num': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
      if (!Number.isFinite(n)) return { error: `${name} must be a number.` };
      if (def.integer && !Number.isInteger(n)) return { error: `${name} must be a whole number.` };
      if (def.min !== undefined && n < def.min) return { error: `${name} must be at least ${def.min}.` };
      if (def.max !== undefined && n > def.max) return { error: `${name} must be at most ${def.max}.` };
      return { value: Math.round(n * 10000) / 10000 };
    }
    case 'date': {
      const s = String(v).trim().slice(0, 10);
      const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
      if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return { error: `${name} must be a real date written as YYYY-MM-DD.` };
      return { value: s };
    }
    case 'bool': {
      const s = String(v).trim().toLowerCase();
      if (['true', '1', 'yes', 'y', 'billable'].includes(s)) return { value: 1 };
      if (['false', '0', 'no', 'n', 'non-billable', 'nonbillable'].includes(s)) return { value: 0 };
      return { error: `${name} must be yes or no.` };
    }
    case 'enum': {
      const s = String(v).trim().toLowerCase();
      const hit = def.values.find((x) => x.toLowerCase() === s) ?? def.alias?.[s];
      return hit ? { value: hit } : { error: `${name} must be one of ${def.values.join(', ')} (got "${String(v).slice(0, 30)}").` };
    }
    default: return { value: v };
  }
}

/** Source-to-target field mapping: feed.mapping = { id, updated_at, deleted, fields: {target: "source.path"}, values: {target: {"Source value": "target value"}} } */
export function mapRecord(entity, raw, mapping = {}) {
  const E = ENTITIES[entity];
  const errors = [];
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawId = pick(rec, mapping.id || 'id');
  const sourceId = empty(rawId) ? '' : String(rawId).trim();
  if (!sourceId) errors.push(`The source identifier (${mapping.id || 'id'}) is missing.`);
  else if (sourceId.length > 100) errors.push('The source identifier is longer than 100 characters.');
  const values = {};
  for (const [name, def] of Object.entries(E.fields)) {
    let v = pick(rec, mapping.fields?.[name] || name);
    const vm = mapping.values?.[name];
    if (vm && !empty(v) && Object.prototype.hasOwnProperty.call(vm, String(v))) v = vm[String(v)];
    const r = coerce(name, def, v);
    if (r.error) errors.push(r.error); else values[name] = r.value;
  }
  if (!errors.length && E.check) errors.push(...E.check(values));
  const upd = pick(rec, mapping.updated_at || 'updated_at');
  const del = pick(rec, mapping.deleted || 'deleted');
  return {
    sourceId, values, errors,
    updatedAt: empty(upd) ? null : String(upd).slice(0, 30),
    deleted: ['true', '1', 'yes', 'y'].includes(String(del).toLowerCase()),
  };
}

export const hashOf = (entity, values) => crypto.createHash('sha256').update(JSON.stringify(Object.keys(ENTITIES[entity].fields).map((k) => values[k] ?? null))).digest('hex').slice(0, 32);
