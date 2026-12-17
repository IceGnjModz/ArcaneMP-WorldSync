// tu-worldsync — vrije statussen: een resource bewaart eigen gegevens op een plek en de clients in dat gebied krijgen ze.
"use strict";
const { fail, isVec, vec, clone } = require("./util");

const MAX = 4096; // tekens JSON per status; groter hoort niet in een status die steeds verstuurd wordt

function createStates({ core }) {
  function check(value, id) {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail(`status '${id}' moet een object zijn`);
    const text = JSON.stringify(value);
    if (text.length > MAX) fail(`status '${id}' is te groot (${text.length} van ${MAX} tekens)`);
    return JSON.parse(text);
  }
  core.define("state", { apply() {}, remove() {}, restore: (raw) => raw, persist: (s) => s });
  return {
    RegisterState(def) {
      const d = def || {};
      const position = isVec(d.position) ? vec(d.position) : null;
      const client = d.client === false ? null : d.client || (position ? true : null);
      return core.register("state", { ...d, client }, { position }, check(d.initial || {}, d.id));
    },
    /** Voegt velden toe of wijzigt ze; een veld op null haalt het weg. */
    SetState(id, patch) {
      const entry = core.need("state", id);
      const next = clone(entry.state);
      for (const [k, v] of Object.entries(patch || {})) if (v === null || v === undefined) delete next[k]; else next[k] = v;
      return core.set(entry, check(next, id), { replace: true });
    },
    GetState(id) { const e = core.get("state", id); return e ? clone(e.state) : null; },
  };
}
module.exports = { createStates };
