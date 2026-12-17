// tu-worldsync — puzzels. De server kent de oplossing en de voortgang; clients krijgen de oplossing nooit.
// Soorten: sequence (juiste volgorde), combination (juiste waarden), all (alles tegelijk aan), custom (eigen code beslist).
// Onderdelen sturen gewone objecten en effecten aan, dus iedereen in de buurt ziet dezelfde voortgang.
"use strict";
const { fail, id: checkId, isVec, vec, num, ms, equal, clone, add, dist, contains, errText, MAX_TIMER } = require("./util");

const TYPES = ["sequence", "combination", "all", "custom"];
const KINDS = { switch: ["Gebruiken", "🕹️"], symbol: ["Aanraken", "🔣"], rune: ["Draaien", "ᚱ"], plate: null, object: null }; // null: geen knop
const TEXTS = { progress: "Er verandert iets… ({stap}/{totaal})", solved: "Je hoort iets opengaan.", failed: "Alles springt terug.", timeout: "De tijd is om.", players: "Hier zijn meer mensen voor nodig." };

function createPuzzles(ctx) {
  const { core, access, interact, proximity, log, config, timers, now, storage } = ctx;
  const usedBy = new Map();  // "object:id" | "particle:id" | "door:id" -> Set(puzzelsleutels)
  const weighed = new Set(); // sleutels van puzzels waar een object op een plek telt

  const isPlate = (el) => el.kind === "plate" || el.kind === "object";
  const initialValue = (el) => (el.values ? el.values[0] : false);
  const blank = (def) => ({ solved: false, progress: [], values: Object.fromEntries(def.elements.map((el) => [el.id, initialValue(el)])), by: {}, data: {}, until: 0 });
  const isActive = (entry, el) => entry.state.solved || (entry.def.type === "sequence" ? entry.state.progress.includes(el.id) : !el.values && Boolean(entry.state.values[el.id]));

  // ------------------------------------------------------------ wat spelers zien
  function drive(entry, el, previous) {
    const key = `puzzle:${entry.id}`, value = entry.state.values[el.id], on = isActive(entry, el);
    if (el.object && el.kind !== "object") {
      const o = core.get("object", el.object);
      if (o) {
        const patch = { active: on };
        if (el.rotateStep && el.values) { const r = o.initial.rotation; patch.rotation = { ...r, yaw: r.yaw + el.rotateStep * el.values.indexOf(value) }; }
        ctx.objects.api.SetObjectState(el.object, patch, { cause: key });
      }
    }
    const show = (id, run) => { const p = core.get("particle", id); if (p && p.state.running !== run) (run ? ctx.particles.api.StartParticle(id, null, { cause: key }) : ctx.particles.api.StopParticle(id, { cause: key })); };
    if (el.particle) show(el.particle, on);
    for (const [v, id] of Object.entries(el.particles)) if (!previous || previous.values[el.id] !== value || String(value) === v) show(id, String(value) === v);
  }
  /** Deuren, effecten en objecten die bij 'opgelost' horen. */
  function link(entry, l) {
    const solved = entry.state.solved, info = { cause: `puzzle:${entry.id}` };
    if (!core.get(l.kind, l.id)) return; // volgt zodra het wordt geregistreerd
    if (l.kind === "door") ctx.doors.api.SetDoorState(l.id, solved ? l.solved || { locked: false, open: true } : l.unsolved || { open: false, locked: true }, info);
    if (l.kind === "object") ctx.objects.api.SetObjectState(l.id, solved ? l.solved || { active: true } : l.unsolved || { active: false }, info);
    if (l.kind === "particle") { if (solved) ctx.particles.api.StartParticle(l.id, l.solved || null, info); else ctx.particles.api.StopParticle(l.id, info); }
  }
  /** Na een herstart: alleen wat zelf geen bewaarde stand heeft volgt de puzzel. Een deur die staff dichtdeed blijft dicht. */
  function relink(entry, only) {
    if (!entry.state.solved) return;
    for (const l of entry.def.links) {
      const target = core.get(l.kind, l.id);
      if (!target || (only && target.key !== only) || (target.persist && storage.saved.has(target.key))) continue;
      core.guard(`${entry.key} koppeling ${target.key}`, () => link(entry, l));
    }
  }
  function schedule(entry) {
    if (entry.untilTimer) { timers.clearTimeout(entry.untilTimer); entry.untilTimer = null; }
    const { until, solved } = entry.state;
    if (!until) return;
    entry.untilTimer = timers.setTimeout(() => { entry.untilTimer = null; if (solved) reset(entry, { cause: "auto" }); else failed(entry, "timeout", {}); }, Math.min(MAX_TIMER, Math.max(0, until - now())));
  }

  core.define("puzzle", {
    apply(entry, previous, cause) {
      const fresh = !previous || cause === "restore";
      if (!previous) mount(entry);
      for (const el of entry.def.elements) core.guard(`${entry.key}/${el.id}`, () => drive(entry, el, fresh ? null : previous));
      if (!previous || previous.until !== entry.state.until) schedule(entry);
      if (fresh) relink(entry);
      else if (previous.solved !== entry.state.solved) for (const l of entry.def.links) core.guard(`${entry.key} koppeling ${l.kind}:${l.id}`, () => link(entry, l));
    },
    remove(entry) {
      if (entry.untilTimer) timers.clearTimeout(entry.untilTimer);
      for (const t of entry.holds.values()) timers.clearTimeout(t);
      for (const w of entry.watches) w.close();
      for (const target of refs(entry.def)) { const set = usedBy.get(target); if (set) { set.delete(entry.key); if (!set.size) usedBy.delete(target); } }
      for (const el of entry.def.elements) {
        if (!KINDS[el.kind]) continue;
        if (el.object) ctx.objects.setExtra(el.object, `${entry.key}/${el.id}`, null); else interact.remove(`${entry.key}/${el.id}`);
      }
      weighed.delete(entry.key);
    },
    restore(raw, entry) {
      const start = blank(entry.def);
      if (raw.until && raw.until <= now()) return start; // tijd verliep terwijl de server uit stond
      const ids = new Set(entry.def.elements.map((e) => e.id));
      const progress = entry.def.type === "sequence" ? (raw.progress || []) : [];
      // Is de puzzel in de code veranderd, dan telt oude voortgang alleen mee zolang die nog klopt.
      const fits = progress.every((id, i) => entry.def.solution[i] === id);
      for (const el of entry.def.elements) {
        const v = (raw.values || {})[el.id];
        if (v !== undefined && !isPlate(el) && !el.holdMs && (el.values ? el.values.includes(v) : typeof v === "boolean")) start.values[el.id] = v;
      }
      const by = Object.fromEntries(Object.entries(raw.by || {}).filter(([id]) => ids.has(id)));
      standing(entry, start);
      return { ...start, solved: Boolean(raw.solved), progress: fits ? progress : [], by: { ...start.by, ...by }, data: raw.data || {}, until: raw.until || 0 };
    },
    persist(s, entry) {
      // Wie op een plaat staat of iets ingedrukt houdt is tijdelijk; bewaren zou een herstart laten liegen.
      const values = {}, by = { ...s.by };
      for (const el of entry.def.elements) if (entry.def.type !== "sequence" && (isPlate(el) || el.holdMs)) delete by[el.id]; else values[el.id] = s.values[el.id];
      return { solved: s.solved, progress: s.progress, values, by, data: s.data, until: s.until };
    },
  });

  function* refs(def) {
    for (const el of def.elements) { if (el.object && el.kind !== "object") yield `object:${el.object}`; if (el.particle) yield `particle:${el.particle}`; for (const p of Object.values(el.particles)) yield `particle:${p}`; }
    for (const l of def.links) yield `${l.kind}:${l.id}`;
  }
  function mount(entry) {
    entry.holds = new Map(); entry.watches = []; entry.standing = new Map(); // onderdeel-id -> Set(wie of wat erop staat)
    for (const target of refs(entry.def)) { if (!usedBy.has(target)) usedBy.set(target, new Set()); usedBy.get(target).add(entry.key); }
    for (const el of entry.def.elements) {
      if (isPlate(el)) {
        entry.standing.set(el.id, new Set());
        if (el.kind === "plate") entry.watches.push(proximity.watch(el.shape, entry.space, {
          onEnter: (p) => step(entry, el, p, proximity.byId(p), true), onLeave: (p) => step(entry, el, p, null, false),
        }));
        if (el.objects) weighed.add(entry.key);
        continue;
      }
      const option = { name: el.id, label: el.label, icon: el.icon, distance: el.distance, order: -1,
        can: () => !entry.state.solved && !(entry.def.type === "sequence" && !entry.def.repeats && entry.state.progress.includes(el.id)),
        run: async (player) => { const r = await api.UsePuzzle(player, entry.id, el.id); if (!r.ok && r.reason) ctx.notify(player, r.reason, "warning"); } };
      if (el.object) ctx.objects.setExtra(el.object, `${entry.key}/${el.id}`, [option]);
      else interact.set(`${entry.key}/${el.id}`, { where: { position: el.position, radius: el.radius }, space: entry.space, options: [option] });
    }
    if (weighed.has(entry.key)) for (const o of core.entries.values()) if (o.kind === "object") weigh(entry, o);
  }

  // ------------------------------------------------------------ platen en neergelegde objecten
  async function step(entry, el, who, player, on) {
    const set = entry.standing.get(el.id);
    if (on) {
      set.add(who);
      if (player && entry.def.access && (await access.check(player, entry.def.access, { id: entry.id, element: el.id, action: "use" })) !== true) { set.delete(who); return; }
      if (entry.removed || !set.has(who)) return; // intussen weer weggestapt
      if (entry.state.values[el.id] !== true) input(entry, el, true, player);
      return;
    }
    if (!set.delete(who) || entry.removed) return;
    if (!set.size) input(entry, el, false, null);
    else if (entry.state.by[el.id] === who) { const next = [...set].find((w) => typeof w === "number"); if (next !== undefined) core.set(entry, { by: { ...entry.state.by, [el.id]: next } }, { cause: "input" }); }
  }
  function weigh(entry, object, gone = false) {
    for (const el of entry.def.elements) {
      if (!el.objects || (el.objects !== true && !el.objects.includes(object.id))) continue;
      const s = object.state, who = `object:${object.id}`, had = entry.standing.get(el.id).has(who);
      const on = !gone && Boolean(s.position) && s.visible && !s.carriedBy && object.space.world === entry.space.world && object.space.map === entry.space.map && contains(el.shape, s.position);
      if (on !== had) step(entry, el, who, null, on).catch((e) => log.warn(`${entry.key}: ${errText(e)}`));
    }
  }

  // ------------------------------------------------------------ spelregels
  function tell(entry, event, extra = {}) {
    const { def } = entry, payload = { id: entry.id, resource: entry.resource, event, playerId: extra.player ? extra.player.id : null, players: people(entry), element: extra.element || null, value: extra.value === undefined ? null : extra.value, reason: extra.reason || null, state: clone(entry.state) };
    ctx.emitEvent("tu-worldsync:puzzle", payload);
    const fn = def.on[event];
    if (fn) core.guard(`${event} van ${entry.key}`, () => { const r = fn({ ...payload, player: extra.player || null }); if (r && typeof r.catch === "function") r.catch((e) => log.warn(`${event} van ${entry.key}: ${errText(e)}`)); });
    if (def.sounds && def.position) ctx.sound(def.sounds[event], def.position, entry.space);
  }
  function announce(entry, name) {
    const { def } = entry;
    if (!def.announce || !def.announce[name] || !def.position) return;
    const total = def.type === "sequence" ? def.solution.length : def.required.length;
    const done = def.type === "sequence" ? entry.state.progress.length : def.required.filter((id) => fits(entry, id, entry.state.values)).length;
    const text = def.announce[name].replace("{stap}", done).replace("{totaal}", total);
    for (const { player } of proximity.near(def.position, def.range, entry.space)) ctx.notify(player, text, name === "solved" ? "success" : "inform");
  }
  const people = (entry) => [...new Set(Object.values(entry.state.by))];
  const enough = (entry, by) => new Set(Object.values(by)).size >= entry.def.minPlayers;
  function fits(entry, id, values) { return entry.def.type === "combination" ? equal(values[id], entry.def.solution[id]) : Boolean(values[id]); }

  /** Eén handeling. Alles hieronder gebeurt zonder wachten, dus twee spelers tegelijk kunnen elkaar niet in de weg zitten. */
  function input(entry, el, given, player) {
    const { def, state } = entry;
    if (state.solved || entry.removed) return { ok: false, reason: null };
    const extra = { player, element: el.id };
    let value = given;
    if (value === undefined) value = el.values ? el.values[(el.values.indexOf(state.values[el.id]) + 1) % el.values.length] : def.type === "sequence" || !state.values[el.id];
    if (el.values ? !el.values.includes(value) : typeof value !== "boolean") fail(`puzzel '${entry.id}': waarde '${value}' past niet bij '${el.id}'`);
    if (def.onInput) {
      // Zelf extra voorwaarden stellen: false teruggeven weigert de handeling.
      const r = core.guard(`onInput van ${entry.key}`, () => def.onInput({ id: entry.id, element: el.id, value, player, state: clone(state) }));
      if (r === false) return { ok: false, reason: null };
      if (entry.removed || entry.state !== state) return { ok: true }; // onInput heeft de puzzel zelf bijgewerkt
    }
    const by = { ...state.by };
    if (player) by[el.id] = player.id; else if (value === false) delete by[el.id];

    if (def.type === "sequence") {
      if (value !== true) return { ok: true }; // van een plaat af stappen telt niet
      if (def.solution[state.progress.length] !== el.id) {
        if (!def.repeats && state.progress.includes(el.id)) return { ok: true };
        failed(entry, "wrong", extra);
        return { ok: true };
      }
      const progress = [...state.progress, el.id], complete = progress.length === def.solution.length;
      if (complete && !enough(entry, by)) { failed(entry, "players", extra); return { ok: true }; }
      commit(entry, { progress, by }, complete, { ...extra, value });
      return { ok: true };
    }
    const values = { ...state.values, [el.id]: value };
    const right = def.type !== "custom" && def.required.every((id) => fits(entry, id, values)), complete = right && enough(entry, by);
    hold(entry, el, value === true && !complete);
    commit(entry, { values, by }, complete, { ...extra, value });
    if (right && !complete) announce(entry, "players");
    return { ok: true };
  }
  /** Een schakelaar met holdMs springt terug; zo moeten spelers het samen of snel doen. */
  function hold(entry, el, on) {
    const t = entry.holds.get(el.id);
    if (t) { timers.clearTimeout(t); entry.holds.delete(el.id); }
    if (on && el.holdMs) entry.holds.set(el.id, timers.setTimeout(() => { entry.holds.delete(el.id); input(entry, el, false, null); }, el.holdMs));
  }
  function commit(entry, patch, complete, extra) {
    const { def, state } = entry, next = { ...state, ...patch };
    const started = next.progress.length > 0 || !equal(next.values, entry.initial.values);
    const until = !def.timeLimitMs || !started ? 0 : state.until || now() + def.timeLimitMs;
    if (complete) return solve(entry, patch, extra);
    if (!core.set(entry, { ...patch, until }, { cause: "input", player: extra.player })) return undefined;
    tell(entry, "input", extra);
    if (!isPlate(def.byId.get(extra.element)) || extra.value) announce(entry, "progress");
    return undefined;
  }
  function solve(entry, patch, extra = {}) {
    const { def } = entry;
    for (const t of entry.holds.values()) timers.clearTimeout(t);
    entry.holds.clear();
    if (!core.set(entry, { ...patch, solved: true, until: def.resetAfterMs ? now() + def.resetAfterMs : 0 }, { cause: extra.cause || "solved", player: extra.player })) return false;
    log.debug(`${entry.key} opgelost`);
    tell(entry, "solved", extra);
    announce(entry, "solved");
    return true;
  }
  function standing(entry, s) {
    if (entry.def.type === "sequence" || !entry.standing) return s;
    for (const [id, set] of entry.standing) if (set.size) { s.values[id] = true; const who = [...set].find((w) => typeof w === "number"); if (who !== undefined) s.by[id] = who; }
    return s;
  }
  /** Terug naar het begin; wie nog op een plaat staat telt meteen weer mee. */
  function start(entry) {
    for (const t of entry.holds.values()) timers.clearTimeout(t);
    entry.holds.clear();
    return standing(entry, blank(entry.def));
  }
  function failed(entry, reason, extra) {
    if (reason === "timeout" || entry.def.resetOnError || reason === "players") core.set(entry, start(entry), { cause: reason, player: extra.player });
    tell(entry, "failed", { ...extra, reason });
    announce(entry, reason === "wrong" ? "failed" : reason);
  }
  function reset(entry, info = {}) {
    if (!core.set(entry, start(entry), { cause: info.cause || "reset", player: info.player })) return false;
    tell(entry, "reset", { player: info.player, reason: info.cause });
    return true;
  }

  // ------------------------------------------------------------ registreren
  function parseElement(raw, i, puzzle, type) {
    const what = `${puzzle} onderdeel ${i + 1}`;
    if (!raw || typeof raw !== "object") fail(`${what} moet een object zijn`);
    const id = checkId(raw.id, `${what}: id`), kind = raw.kind || "switch";
    if (!(kind in KINDS)) fail(`${what}: kind '${kind}' bestaat niet (${Object.keys(KINDS).join(", ")})`);
    if (raw.object !== undefined && typeof raw.object !== "string") fail(`${what}: object moet het id van een object zijn`);
    if (!isVec(raw.position) && (!raw.object || kind === "plate" || kind === "object")) fail(`${what}: geef 'position' mee${KINDS[kind] ? " of 'object'" : ""}`);
    if (kind === "object" && !raw.object) fail(`${what}: geef 'object' mee: het object dat hier moet liggen`);
    if (raw.values !== undefined && (type !== "combination" && type !== "custom")) fail(`${what}: values hoort bij combination of custom`);
    if (raw.values !== undefined && (!Array.isArray(raw.values) || raw.values.length < 2 || new Set(raw.values).size !== raw.values.length)) fail(`${what}: values moet een lijst van minstens 2 verschillende waarden zijn`);
    if (raw.values && (kind === "plate" || kind === "object")) fail(`${what}: een ${kind} is aan of uit en kent geen values`);
    const position = isVec(raw.position) ? vec(raw.position) : null, radius = num(raw.radius, KINDS[kind] ? 80 : 100, 10, 5000, `${what}: radius`);
    const [label, icon] = KINDS[kind] || [];
    return {
      id, kind, position, radius, object: raw.object || null, label: raw.label || label, icon: raw.icon || icon, distance: num(raw.distance, 300, 50, 2000, `${what}: distance`),
      values: raw.values ? [...raw.values] : null, rotateStep: num(raw.rotateStep, 0, -360, 360, `${what}: rotateStep`), holdMs: ms(raw.holdMs, 0, `${what}: holdMs`),
      particle: raw.particle || null, particles: raw.particles || {},
      objects: kind === "object" ? [raw.object] : kind === "plate" && raw.objects ? (raw.objects === true ? true : raw.objects.map(String)) : null,
      // Ruim naar onder en boven: de typings zeggen niet of de plek van een speler zijn voeten of zijn midden is.
      shape: isPlate({ kind }) ? { type: "cylinder", center: add(position, { x: 0, y: 0, z: -100 }), radius, height: num(raw.height, 350, 50, 5000, `${what}: height`) } : null,
    };
  }
  function parseLinks(raw, what) {
    const out = [];
    for (const [plural, kind] of [["doors", "door"], ["particles", "particle"], ["objects", "object"]]) {
      const list = (raw || {})[plural];
      if (list !== undefined && !Array.isArray(list)) fail(`${what}: links.${plural} moet een lijst zijn`);
      for (const l of list || []) out.push(typeof l === "string" ? { kind, id: l } : l && typeof l.id === "string" ? { kind, id: l.id, solved: l.solved, unsolved: l.unsolved } : fail(`${what}: links.${plural} bevat iets zonder id`));
    }
    return out;
  }

  const api = {
    RegisterPuzzle(d) {
      if (!d || typeof d !== "object") fail("RegisterPuzzle: geef een object mee");
      const what = `puzzel '${d.id}'`, type = d.type || "sequence";
      if (!TYPES.includes(type)) fail(`${what}: type '${type}' bestaat niet (${TYPES.join(", ")})`);
      if (!Array.isArray(d.elements) || (!d.elements.length && type !== "custom") || d.elements.length > 64) fail(`${what}: geef 1 tot 64 onderdelen mee in 'elements'`);
      const elements = d.elements.map((e, i) => parseElement(e, i, what, type)), byId = new Map(elements.map((e) => [e.id, e]));
      if (byId.size !== elements.length) fail(`${what}: twee onderdelen hebben hetzelfde id`);
      const known = (id) => { if (!byId.has(id)) fail(`${what}: solution noemt '${id}', maar dat onderdeel bestaat niet`); return id; };
      let solution = null, required = elements.map((e) => e.id);
      if (type === "sequence") { if (!Array.isArray(d.solution) || !d.solution.length) fail(`${what}: solution moet een lijst met ids in de juiste volgorde zijn`); solution = d.solution.map(known); }
      if (type === "all" && d.solution) { if (!Array.isArray(d.solution) || !d.solution.length) fail(`${what}: solution moet een lijst met ids zijn`); required = d.solution.map(known); }
      if (type === "combination") {
        if (!d.solution || typeof d.solution !== "object" || Array.isArray(d.solution) || !Object.keys(d.solution).length) fail(`${what}: solution moet { onderdeel: waarde } zijn`);
        solution = { ...d.solution }; required = Object.keys(solution).map(known);
        for (const id of required) { const el = byId.get(id); if (el.values ? !el.values.includes(solution[id]) : typeof solution[id] !== "boolean") fail(`${what}: waarde voor '${id}' kan niet voorkomen`); }
        if (required.every((id) => equal(initialValue(byId.get(id)), solution[id]))) fail(`${what}: de beginstand is al de oplossing`);
      }
      const placed = elements.map((e) => e.position || (core.get("object", e.object) && core.get("object", e.object).initial.position)).filter(Boolean);
      const def = {
        type, elements, byId, solution, required, persistDefault: true, repeats: type === "sequence" && new Set(solution).size !== solution.length,
        position: isVec(d.position) ? vec(d.position) : placed.length ? { x: avg(placed, "x"), y: avg(placed, "y"), z: avg(placed, "z") } : null,
        range: num(d.range, config.ranges.puzzle, 100, 200000, `${what}: range`), useDistance: num(d.useDistance, 500, 50, 10000, `${what}: useDistance`),
        timeLimitMs: ms(d.timeLimitMs, 0, `${what}: timeLimitMs`), resetAfterMs: ms(d.resetAfterMs, 0, `${what}: resetAfterMs`), resetOnError: d.resetOnError !== false,
        minPlayers: num(d.minPlayers, 0, 0, 64, `${what}: minPlayers`), access: access.normalize(d.access, `${what}: access`),
        announce: d.announce ? { ...TEXTS, ...(typeof d.announce === "object" ? d.announce : {}) } : null, sounds: d.sounds || null, links: parseLinks(d.links, what),
        onInput: typeof d.onInput === "function" ? d.onInput : null, on: { solved: d.onSolve, failed: d.onFail, reset: d.onReset },
      };
      return core.register("puzzle", d, def, blank(def));
    },
    /** Een speler gebruikt een onderdeel. Controleert afstand en toegang; 'value' alleen bij onderdelen met values. */
    async UsePuzzle(player, id, elementId, value) {
      const entry = core.need("puzzle", id), el = entry.def.byId.get(elementId) || fail(`puzzel '${id}': onderdeel '${elementId}' bestaat niet`);
      if (isPlate(el)) return { ok: false, reason: null }; // platen meet de server zelf
      const reach = () => {
        const o = el.object && core.get("object", el.object), at = el.position || (o && o.state.position), w = player && proximity.where(player);
        return !entry.removed && Boolean(w) && proximity.sameSpace(w, entry.space) && (!at || dist(w.position, at) <= entry.def.useDistance);
      };
      if (!reach()) return { ok: false, reason: "Je kunt hier niet bij." };
      const may = await access.check(player, entry.def.access, { id, element: elementId, action: "use" });
      if (may !== true) return { ok: false, reason: may };
      if (!reach()) return { ok: false, reason: "Je kunt hier niet bij." };
      return input(entry, el, value, player);
    },
    /** Vanaf de server: { input: "onderdeel", value?, player? } doet een handeling, { data: {...} } bewaart eigen voortgang. */
    UpdatePuzzle(id, patch) {
      const entry = core.need("puzzle", id), p = patch || {};
      if (p.input !== undefined) return input(entry, entry.def.byId.get(p.input) || fail(`puzzel '${id}': onderdeel '${p.input}' bestaat niet`), p.value, p.player || null).ok;
      if (!p.data || typeof p.data !== "object") fail(`puzzel '${id}': geef 'input' of 'data' mee`);
      const data = { ...entry.state.data, ...clone(p.data) };
      for (const k of Object.keys(data)) if (data[k] === null) delete data[k];
      if (JSON.stringify(data).length > 4096) fail(`puzzel '${id}': data is te groot (hoogstens 4096 tekens)`);
      return core.set(entry, { data }, { cause: "update", player: p.player });
    },
    /** Lost de puzzel op vanaf de server. Geeft false als hij al opgelost is. */
    CompletePuzzle(id, info) { const e = core.need("puzzle", id); return !e.state.solved && solve(e, {}, { cause: "completed", player: info && info.player }); },
    ResetPuzzle(id, info) { return reset(core.need("puzzle", id), info || {}); },
  };
  function avg(list, k) { return list.reduce((n, p) => n + p[k], 0) / list.length; }

  core.on((type, target) => {
    if (target.kind === "puzzle") return;
    if (target.kind === "object" && type !== "restored") for (const key of weighed) { const e = core.entries.get(key); if (e) weigh(e, target, type === "removed"); }
    if (type !== "registered" && type !== "restored") return;
    for (const key of [...(usedBy.get(target.key) || [])]) {
      const e = core.entries.get(key);
      if (!e) continue;
      for (const el of e.def.elements) if (`object:${el.object}` === target.key || `particle:${el.particle}` === target.key || Object.values(el.particles).some((p) => `particle:${p}` === target.key)) core.guard(`${e.key}/${el.id}`, () => drive(e, el, null));
      relink(e, target.key);
    }
  });
  return { api };
}
module.exports = { createPuzzles };
