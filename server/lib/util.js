// tu-worldsync — controles en kleine hulpfuncties. Geen toestand in dit bestand: elke module is een fabriek,
// zodat een herstart van de resource altijd schoon begint.
"use strict";

const ID = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const ASSET = /^\/[A-Za-z0-9_-]+(\/[^/\s]+)*\/[^/.\s]+\.[^/.\s]+$/;
const MAX_TIMER = 2147483647; // setTimeout kan niet langer (ruim 24 dagen)

function fail(message) { throw new TypeError(`tu-worldsync: ${message}`); }

function id(value, what = "id") {
  const s = String(value === undefined || value === null ? "" : value);
  if (!ID.test(s)) fail(`${what} '${s}' is ongeldig (kleine letters, cijfers en . : _ -, hoogstens 64 tekens)`);
  return s;
}
function isVec(v) { return Boolean(v) && [v.x, v.y, v.z].every((n) => typeof n === "number" && Number.isFinite(n)); }
function vec(v, what = "position") {
  if (!isVec(v)) fail(`${what} moet { x, y, z } met getallen zijn`);
  return { x: v.x, y: v.y, z: v.z };
}
/** Gedeeltelijke vector: ontbrekende assen zijn 0. */
function offset(v, what) {
  if (v === undefined || v === null) return { x: 0, y: 0, z: 0 };
  if (typeof v !== "object") fail(`${what} moet een object zijn`);
  return vec({ x: v.x || 0, y: v.y || 0, z: v.z || 0 }, what);
}
function rot(v, what = "rotation") {
  const r = v && typeof v === "object" ? v : {};
  const out = { pitch: r.pitch || 0, yaw: r.yaw || 0, roll: r.roll || 0 };
  if (![out.pitch, out.yaw, out.roll].every((n) => typeof n === "number" && Number.isFinite(n))) fail(`${what} moet { pitch, yaw, roll } in graden zijn`);
  return out;
}
/** Getal binnen grenzen, met een standaardwaarde. */
function num(value, fallback, min, max, what) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) fail(`${what} moet een getal van ${min} tot ${max} zijn`);
  return value;
}
const ms = (value, fallback, what) => num(value, fallback, 0, MAX_TIMER, what);
function asset(path, what) {
  if (typeof path !== "string" || path.length > 300 || !ASSET.test(path)) fail(`${what} moet een volledig pad zijn, zoals /Game/Map/Naam.Naam`);
  return path;
}
/** Gebied waarin iets bestaat: de map van de game en de virtuele wereld. "Overland" en "" zijn dezelfde gedeelde map. */
function space(def) {
  const map = normalMap(def.map !== undefined ? def.map : def.areaId);
  return { map, world: num(def.virtualWorld, 0, 0, 4294967295, "virtualWorld") };
}
function normalMap(map) { const m = map === undefined || map === null ? "" : String(map); return m === "Overland" ? "" : m; }

function equal(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && equal(a[k], b[k]));
}
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
/** Draait een verschuiving mee met de yaw van een object. */
function turn(o, yaw) {
  const r = (yaw * Math.PI) / 180;
  return { x: o.x * Math.cos(r) - o.y * Math.sin(r), y: o.x * Math.sin(r) + o.y * Math.cos(r), z: o.z };
}
function errText(e) { return e && e.message ? e.message : String(e); }

/** Vorm van een gebied, in de velden die Zone.create kent. */
function shape(def, what = "gebied") {
  const s = def || {};
  if (s.type === "box") {
    const size = vec(s.size, `${what}.size`);
    if (!(size.x > 0 && size.y > 0 && size.z > 0)) fail(`${what}.size moet groter dan 0 zijn`);
    return { type: "box", center: vec(s.center, `${what}.center`), size, yaw: num(s.yaw, 0, -360, 360, `${what}.yaw`) };
  }
  if (s.type === "cylinder") return { type: "cylinder", center: vec(s.center, `${what}.center`), radius: num(s.radius, 100, 1, 200000, `${what}.radius`), height: num(s.height, 250, 1, 200000, `${what}.height`) };
  return { type: "sphere", center: vec(s.center, `${what}.center`), radius: num(s.radius, 1000, 1, 200000, `${what}.radius`) };
}
function contains(s, p) {
  const dx = p.x - s.center.x, dy = p.y - s.center.y, dz = p.z - s.center.z;
  if (s.type === "sphere") return dx * dx + dy * dy + dz * dz <= s.radius * s.radius;
  if (s.type === "cylinder") return dz >= 0 && dz <= s.height && dx * dx + dy * dy <= s.radius * s.radius;
  const local = turn({ x: dx, y: dy, z: dz }, -(s.yaw || 0));
  return Math.abs(local.x) <= s.size.x / 2 && Math.abs(local.y) <= s.size.y / 2 && Math.abs(local.z) <= s.size.z / 2;
}

module.exports = { fail, id, isVec, vec, offset, rot, num, ms, asset, space, normalMap, equal, clone, add, dist, turn, errText, shape, contains, MAX_TIMER };
