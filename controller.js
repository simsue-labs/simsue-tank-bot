// Controller v2 — battle.training Season 3 (s3.0.1), built on the v1 champion
// v1 dies too often as single hulls (defeat in detail) and to missiles at long range.
// v2 keeps v1's aggressive site holding and adds: dodging inside the site radius instead
// of abandoning it, drone (their eyes) priority, closing inside a missile's blind range,
// pacing with the squad mate, and a low-hp break-off to cover.

const FP = 65536;
const FULL = 4096;

const CFG = Object.assign({

  draft: ["mbt", "mbt", "mbt"],
  deploy: "spread",       // "spread" over sites | "centre" cluster on the heaviest site
  stationFrac: 0.75,      // inside this fraction of the site radius counts as "on station"
  retreatFactor: 0.85,    // back off when the enemy is closer than desired*this
  fireFactor: 1.12,       // stop and shoot inside desired*this
  kiteSite: 0,            // 1: dodge to the far side of the site instead of leaving it
  focusDrone: 0,          // 1: treat a drone in reach as the priority target
  missileRush: 0,         // 1: close inside a missile's min range
  missileStandoff: 4.5,
  paceMates: 0,           // 1: hold the squad back until its mate closes up
  paceFactor: 0.5,
  hideLowHp: 0,           // 1: break off a hull below hpHide to hide on a rear site
  hpHide: 0.3,
  supportRatio: 0,        // >0: disengage when foes nearby exceed mates*ratio
  safeCapture: 0,         // 1: only the fastest hull wanders to a flank site, and only when it is quiet
  expandQuiet: 0,         // 1: with safeCapture, a second hull takes the other flank while no enemy is near
  apcKite: 0,             // 1: non-MBT hulls dodge inside their site instead of standing
  regroupRetreat: 0,      // 1: retreat toward the squad, not just away from the threat
  fleeFoes: 0,            // APC/scout breaks off when this many foes are inside fleeRange
  fleeRange: 14,
  noShove: 0,             // 1: slow down behind an ally instead of pushing into it
  wallStop: 0,            // 1: back off instead of grinding into a wall
  headClear: 1,           // 1: turn on the spot when the hull is pointing at a wall
  huntMissile: 1,         // 1: charge a missile/artillery launcher when nothing close guards it
  huntRange: 5.2,         // chase until inside this (below a missile's min range of 6)
  raid: 0,                // 1: when hit from beyond our vision, charge the shooter's side instead of standing
  holdOnStation: 0,       // 1: stand and duel only while inside our own site; otherwise keep closing on it
  mbtKite: 0,             // 1: a hull on its site slides to the far side of the site instead of leaving it
  duoMain: 0,             // 1: two hulls on the heaviest site, the third on the next one
  faceThreat: 1,          // 1: while standing, turn the hull at the nearest foe (front armour takes the hits)
  faceAll: 0,             // 1: also square the hull up whenever we stop to fire, in any mode
  anchorSite: 0,          // 1: once inside our site, stay inside it (points beat trades) unless badly hurt
  hillContest: 0,         // 1: if the enemy is alone on the heaviest point, send the two nearest hulls to break it
}, (typeof globalThis !== "undefined" && globalThis.__CFG) || {});

let R, M, W, H, PASS, HEIGHTS, SPAWN, ENEMY_HOME, FIELDS = [];
const mem = new Map();
let roles = new Map();
let roleTick = -9999;
let lastHp = -1, lastHitTick = -9999;
const q = new Int32Array(40000);

const clampi = (v, a, b) => (v < a ? a : v > b ? b : v);
function distFx(ax, ay, bx, by) { const dx = bx - ax, dy = by - ay; return Math.sqrt(dx * dx + dy * dy); }
const distT = (ax, ay, bx, by) => distFx(ax, ay, bx, by) / FP;
function angTo(ax, ay, bx, by) { return Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1); }
function angDiff(a, b) { const d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
const passableTile = (tx, ty) => tx >= 0 && ty >= 0 && tx < W && ty < H && PASS[ty * W + tx] === 1;
const passableAt = (x, y) => passableTile(x >> 16, y >> 16);
function heightAtFx(x, y) {
  const tx = clampi(x >> 16, 0, W - 1), ty = clampi(y >> 16, 0, H - 1);
  return HEIGHTS[ty * W + tx];
}

function buildField(tx, ty) {
  const f = new Int16Array(W * H).fill(-1);
  if (!passableTile(tx, ty)) {
    let best = null, bd = 1e9;
    for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
      const x = tx + dx, y = ty + dy;
      if (!passableTile(x, y)) continue;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = [x, y]; }
    }
    if (!best) return f;
    tx = best[0]; ty = best[1];
  }
  let head = 0, tail = 0;
  const start = ty * W + tx;
  f[start] = 0; q[tail++] = start;
  while (head < tail) {
    const i = q[head++];
    const x = i % W, y = (i - x) / W;
    const v = f[i] + 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (f[j] !== -1 || !PASS[j]) continue;
      if (dx && dy && (!PASS[y * W + nx] || !PASS[ny * W + x])) continue;
      f[j] = v; q[tail++] = j;
    }
  }
  return f;
}

function fieldStep(u, fi) {
  const f = FIELDS[fi];
  if (!f) return null;
  const tx = u.x >> 16, ty = u.y >> 16;
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return null;
  const cur = f[ty * W + tx];
  if (cur <= 0) return null;
  let bx = -1, by = -1, bv = cur;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const nx = tx + dx, ny = ty + dy;
    if (!passableTile(nx, ny)) continue;
    if (dx && dy && (!passableTile(nx, ty) || !passableTile(tx, ny))) continue;
    const v = f[ny * W + nx];
    if (v >= 0 && v < bv) { bv = v; bx = nx; by = ny; }
  }
  if (bx < 0) return null;
  return [(bx << 16) + 32768, (by << 16) + 32768];
}

function clearanceOk(u, ang, ahead) {
  const c = Math.cos(ang / FULL * 2 * Math.PI), s = Math.sin(ang / FULL * 2 * Math.PI);
  return passableAt(u.x + c * ahead * FP, u.y + s * ahead * FP);
}

function drive(u, spec, tx, ty, order, scale) {
  let want = angTo(u.x, u.y, tx, ty);
  let free = -1;
  if (!clearanceOk(u, want, 0.9) || !clearanceOk(u, want, 1.9)) {
    const offs = [341, -341, 683, -683, 1024, -1024, 1365, -1365, 1707, -1707];
    for (const off of offs) {
      const a = (want + off) & (FULL - 1);
      if (clearanceOk(u, a, 0.9) && clearanceOk(u, a, 1.9)) { want = a; free = a; break; }
    }
  } else free = want;
  const d = angDiff(u.heading, want);
  order.steer = clampi(Math.round(d / Math.max(1, spec.turnRate) * FP), -FP, FP);
  if (free < 0 && CFG.wallStop) {
    // nowhere to go straight ahead: back off and turn instead of grinding into the wall
    order.throttle = -Math.round(FP * 0.45);
    return;
  }
  if (CFG.headClear && !clearanceOk(u, u.heading, 0.9)) {
    // the way we are actually pointing is shut: turn on the spot, do not push into it
    order.throttle = 0;
    return;
  }
  const ad = Math.abs(d);
  const th = (ad > 800 ? 0.2 : ad > 400 ? 0.45 : 1) * (scale || 1);
  order.throttle = Math.round(FP * th);
}

/** reverse toward (tx,ty) keeping the hull roughly facing the threat */
function driveReverse(u, spec, tx, ty, order) {
  const wantBack = (angTo(u.x, u.y, tx, ty) + FULL / 2) & (FULL - 1);
  const d = angDiff(u.heading, wantBack);
  order.steer = clampi(Math.round(d / Math.max(1, spec.turnRate) * FP), -FP, FP);
  order.throttle = -Math.round(FP * 0.9);
  if (u.blocked) order.throttle = 0;
}

function awayPoint(u, from, tiles) {
  const ang = angTo(from.x, from.y, u.x, u.y);
  const rad = ang / FULL * 2 * Math.PI;
  return [clampi(Math.round(u.x + Math.cos(rad) * tiles * FP), FP, (W << 16) - FP),
          clampi(Math.round(u.y + Math.sin(rad) * tiles * FP), FP, (H << 16) - FP)];
}

function clearShot(u, spec, tx, ty) {
  const z0 = heightAtFx(u.x, u.y) + (spec.eyeHeight || 4);
  const z1 = heightAtFx(tx, ty) + 3;
  const d = distT(u.x, u.y, tx, ty);
  const steps = Math.max(2, Math.ceil(d / 1.5));
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const px = Math.round(u.x + (tx - u.x) * f), py = Math.round(u.y + (ty - u.y) * f);
    const tile = clampi(py >> 16, 0, H - 1) * W + clampi(px >> 16, 0, W - 1);
    if (M.terrain[tile] === 6) return false;
    if (HEIGHTS[tile] > z0 + (z1 - z0) * f) return false;
  }
  return true;
}

function enemyReach(kind) {
  const s = R.units[kind];
  if (!s || !s.gun) return 10;
  if (s.gun.mode === "indirect") return s.gun.maxRange / FP;
  return s.gun.maxRange / FP + (s.secondary ? 0 : 0);
}

function threatOf(kind) {
  const s = R.units[kind];
  if (!s || !s.gun) return 5;
  if (s.gun.mode === "indirect") return 60;
  return s.gun.damage + (s.secondary ? s.secondary.damage : 0);
}

function pickTarget(u, o, focus) {
  let best = null, bs = -1e9;
  const gun = R.units[u.kind].gun;
  const reach = gun && gun.mode !== "none" ? gun.maxRange / FP : 14;
  if (focus) {
    const fd = distT(u.x, u.y, focus.x, focus.y);
    if (fd <= reach) return focus;
  }
  for (const c of o.contacts) {
    const d = distT(u.x, u.y, c.x, c.y);
    const hp = c.hpFrac === undefined ? 1 : c.hpFrac / FP;
    let s = 20 + (1 - hp) * 45 - d * 0.7;
    if (c.kind === "missile") s += 55;
    else if (c.kind === "artillery") s += 50;
    else if (c.kind === "mbt") s += 30;
    else if (c.kind === "apc") s += 12;
    else if (c.kind === "drone") s += CFG.focusDrone && d <= reach ? 95 : -35;
    if (d > reach) s -= 30;
    if (s > bs) { bs = s; best = c; }
  }
  return best;
}

function leadPoint(u, spec, c, gun) {
  const spd = gun.shellSpeed / FP;
  const d = distT(u.x, u.y, c.x, c.y);
  const flight = Math.max(1, d / Math.max(0.5, spd));
  const rad = c.heading / FULL * 2 * Math.PI;
  const v = (c.speed || 0) / FP;
  return [Math.round(c.x + Math.cos(rad) * v * flight * FP), Math.round(c.y + Math.sin(rad) * v * flight * FP)];
}

function tryFireMain(u, spec, c, order, o) {
  const gun = spec.gun;
  if (!gun || gun.mode === "none") return -1;
  const d = distT(u.x, u.y, c.x, c.y);
  if (gun.mode === "direct") {
    if (d > gun.maxRange / FP || d < gun.minRange / FP) return -1;
    const aim = leadPoint(u, spec, c, gun);
    order.aimAt = [aim[0], aim[1]];
    if (u.reload !== 0 || u.ammo === 0) return d;
    if (Math.abs(angDiff(u.turret, angTo(u.x, u.y, aim[0], aim[1]))) > gun.aimTolerance) return d;
    if (!clearShot(u, spec, aim[0], aim[1])) return d;
    let blocked = false;
    const ddx = aim[0] - u.x, ddy = aim[1] - u.y, len2 = ddx * ddx + ddy * ddy || 1;
    for (const a of o.units) {
      if (!a.alive || a.id === u.id) continue;
      const tt = ((a.x - u.x) * ddx + (a.y - u.y) * ddy) / len2;
      if (tt < 0.02 || tt > 1) continue;
      if (distFx(u.x + ddx * tt, u.y + ddy * tt, a.x, a.y) < FP * 1.2) { blocked = true; break; }
    }
    if (!blocked) order.fire = true;
    return d;
  }
  if (gun.mode === "indirect") {
    if (u.reload !== 0 || u.ammo === 0) return d;
    if (d < gun.minRange / FP || d > gun.maxRange / FP) return -1;
    const flight = 40 + d;
    const rad = c.heading / FULL * 2 * Math.PI;
    const v = (c.speed || 0) / FP;
    const px = clampi(Math.round(c.x + Math.cos(rad) * v * flight * FP), FP, (W << 16) - FP);
    const py = clampi(Math.round(c.y + Math.sin(rad) * v * flight * FP), FP, (H << 16) - FP);
    order.fire = [px, py];
    return d;
  }
  return -1;
}

function assignRoles(o) {
  const units = o.units.filter(u => u.alive);
  const res = new Map();
  const taken = new Set();
  const obs = o.objectives.map((ob, i) => ({ i, x: ob.x, y: ob.y, w: ob.weight, radius: ob.radius }));
  obs.sort((a, b) => b.w - a.w || a.i - b.i);
  if (CFG.deploy === "centre") {
    for (const u of units) res.set(u.id, obs.length ? obs[0].i : 0);
    return res;
  }
  if (CFG.safeCapture) {
    // the whole squad holds the heaviest site; only while the field is quiet does the fastest
    // hull (and with expandQuiet a second one) pick up a flank — a lone hull there is what dies
    const main = obs[0];
    const ranked = units.slice().sort((a, b) => (R.units[b.kind].maxSpeed || 0) - (R.units[a.kind].maxSpeed || 0));
    for (const u of units) res.set(u.id, main ? main.i : 0);
    if (!main) return res;
    const quiet = (ob, r) => ob && !o.contacts.some(c => distT(c.x, c.y, ob.x, ob.y) < r);
    const nearMain = o.contacts.some(c => distT(c.x, c.y, main.x, main.y) < 30);
    const roam = [];
    const flank1 = obs[1], flank2 = obs[2];
    if (quiet(flank1, 18)) roam.push(flank1);
    if (CFG.expandQuiet && !nearMain && quiet(flank2, 18)) roam.push(flank2);
    for (let i = 0; i < roam.length && i < ranked.length - 1; i++) res.set(ranked[i].id, roam[i].i);
    return res;
  }
  for (const ob of obs) {
    const seats = CFG.duoMain && ob === obs[0] && units.length >= 3 ? 2 : 1;
    for (let k = 0; k < seats; k++) {
      let best = null, bs = -1e9;
      for (const u of units) {
        if (taken.has(u.id)) continue;
        const spec = R.units[u.kind] || {};
        const cw = spec.captureWeight || 1;
        const d = distT(u.x, u.y, ob.x, ob.y);
        const eta = d / Math.max(1, (spec.maxSpeed || FP) / FP * 20);
        const prev = roles.get(u.id) === ob.i ? 25 : 0;
        const s = cw * 45 + ob.w * 6 - d * 0.6 - eta * 4 + prev;
        if (s > bs) { bs = s; best = u; }
      }
      if (!best) break;
      taken.add(best.id); res.set(best.id, ob.i);
    }
  }
  const heaviest = obs.length ? obs[0].i : 0;
  for (const u of units) if (!res.has(u.id)) res.set(u.id, roles.get(u.id) ?? heaviest);
  return res;
}

/** preferred engagement distance for this unit against a given enemy kind */
function desiredRange(u, spec, t) {
  const myReach = spec.gun && spec.gun.mode !== "none" ? spec.gun.maxRange / FP : 12;
  const theirReach = enemyReach(t.kind);
  if (CFG.missileRush && t.kind === "missile" && myReach > 8) return clampi(CFG.missileStandoff, 3, myReach * 0.6);
  let want;
  if (theirReach >= myReach - 1) {
    // outgunned at range: close in (missiles/artillery are long but fragile)
    want = t.kind === "artillery" ? Math.min(9, myReach * 0.5) : myReach * 0.55;
  } else {
    want = Math.min(myReach * 0.9, theirReach - 1.5);
  }
  return clampi(want, 4, myReach * 0.95);
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    let pick = CFG.draft.slice();
    const cap = k => (d.maxPerKind ? d.maxPerKind[k] : undefined);
    const count = (a, k) => a.filter(x => x === k).length;
    pick = pick.map(k => (cap(k) !== undefined && count(pick, k) > cap(k)) ? "apc" : k);
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    if (pick.length >= (d.min ?? 0) && pick.length <= (d.max ?? 9) && cost <= d.budget && pick.every(k => d.roster.includes(k)))
      return pick;
    const out = [];
    let left = d.budget;
    for (const k of ["apc", "apc", "mbt", "scout", "apc"]) {
      if (out.length >= (d.max ?? 5)) break;
      if (d.roster.includes(k) && (d.costs[k] ?? 99) <= left) { out.push(k); left -= d.costs[k]; }
    }
    return out.length >= (d.min ?? 0) ? out : undefined;
  },

  hello(h) {
    R = h.rules; M = h.map; W = M.width; H = M.height;
    PASS = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) PASS[i] = ((R.terrainSpeed[M.terrain[i]] ?? 0) > 0) ? 1 : 0;
    HEIGHTS = M.heights;
    const sp = M.spawns[h.side], en = M.spawns[1 - h.side];
    SPAWN = [(sp[0] << 16) + 32768, (sp[1] << 16) + 32768];
    ENEMY_HOME = [(en[0] << 16) + 32768, (en[1] << 16) + 32768];
    FIELDS = h.objectives.map(o => buildField(o.x >> 16, o.y >> 16));
    mem.clear(); lastHp = -1; lastHitTick = -9999; roles = new Map(); roleTick = -9999;
  },

  tick(o) {
    const tick = o.tick;
    for (const c of o.contacts) mem.set(c.id, { x: c.x, y: c.y, h: c.heading, s: c.speed, kind: c.kind, hp: c.hpFrac, t: tick });
    for (const [id, m] of mem) if (tick - m.t > 200) mem.delete(id);

    if (tick - roleTick > 25) { roles = assignRoles(o); roleTick = tick; }

    // focus fire: the enemy piece the squad should delete first
    o.__focus = null;
    let fb = -1e9, fh = 0;
    for (const c of o.contacts) {
      const hp = c.hpFrac === undefined ? 1 : c.hpFrac / FP;
      const dd = distT(SPAWN[0], SPAWN[1], c.x, c.y);
      let s = 30 + (1 - hp) * 70 - dd * 0.5;
      if (c.kind === "missile" || c.kind === "artillery") s += 45;
      else if (c.kind === "mbt") s += 25;
      else if (c.kind === "drone") s -= 40;
      if (s > fb) { fb = s; o.__focus = c; }
    }

    const orders = [];
    // the enemy is scoring alone on the heaviest point: contest it, do not just duel beside it
    let contestTarget = new Map();
    if (CFG.hillContest) {
      let bi = -1, bw = -1;
      o.objectives.forEach((ob, i) => { if (ob.weight > bw) { bw = ob.weight; bi = i; } });
      const cob = bi >= 0 ? o.objectives[bi] : null;
      if (cob) {
        const rad = cob.radius / FP;
        const foeIn = o.contacts.some(c => distT(c.x, c.y, cob.x, cob.y) <= rad);
        const usIn = o.units.some(u => u.alive && distT(u.x, u.y, cob.x, cob.y) <= rad);
        if (foeIn && !usIn) {
          const near = o.units.filter(u => u.alive)
            .sort((a, b) => distT(a.x, a.y, cob.x, cob.y) - distT(b.x, b.y, cob.x, cob.y)).slice(0, 2);
          for (const u of near) contestTarget.set(u.id, cob);
        }
      }
    }
    // raiding: if hulls keep losing hp while nothing is in sight, the fire is coming from beyond our
    // vision (a drone spots, a missile kills from 40). Standing still is then a slow death: go at it.
    let hpNow = 0;
    for (const u of o.units) if (u.alive) hpNow += u.hp;
    if (lastHp >= 0 && hpNow < lastHp && o.contacts.length === 0) lastHitTick = tick;
    lastHp = hpNow;
    let raidGoal = null;
    if (CFG.raid && o.contacts.length === 0 && tick > 250 && tick - lastHitTick < 150) {
      let bestT = -1;
      for (const [id, m] of mem) if (m.t > bestT) { bestT = m.t; raidGoal = [m.x, m.y]; }
      if (!raidGoal) raidGoal = [ENEMY_HOME[0], ENEMY_HOME[1]];
    }
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = R.units[u.kind];
      const order = { id: u.id };
      const obi = roles.get(u.id) ?? 0;
      const ob = o.objectives[obi] || o.objectives[0];
      const t = pickTarget(u, o, o.__focus);
      const dObj = ob ? distT(u.x, u.y, ob.x, ob.y) : 0;
      const inRad = ob ? dObj <= (ob.radius / FP) * CFG.stationFrac : true;
      const td = t ? distT(u.x, u.y, t.x, t.y) : Infinity;
      const want = t ? desiredRange(u, spec, t) : 0;
      let mode = inRad ? "hold" : "move";

      if (CFG.supportRatio > 0 && t) {
        let mates = 0, foes = 0;
        for (const m of o.units) if (m.alive && m.id !== u.id && distT(u.x, u.y, m.x, m.y) <= 18) mates++;
        for (const c of o.contacts) if (distT(u.x, u.y, c.x, c.y) <= 18) foes++;
        if (foes > mates * CFG.supportRatio + 0.5 && (t.hpFrac ?? FP) / FP > 0.35 && !(inRad && ob && distT(ob.x, ob.y, t.x, t.y) < ob.radius / FP + 2))
          mode = "retreat";
      }
      if (CFG.hideLowHp && u.hp < spec.hp * CFG.hpHide && t && td < 28) mode = "retreat";
      if (CFG.fleeFoes && u.kind !== "mbt" && t && td < CFG.fleeRange) {
        let foes = 0;
        for (const c of o.contacts) if (distT(u.x, u.y, c.x, c.y) <= CFG.fleeRange) foes++;
        if (foes >= CFG.fleeFoes) mode = "retreat";
      }

      // threat reactions
      if (t) {
        if (u.kind === "artillery") {
          if (td < spec.gun.minRange / FP + 4) mode = "retreat";
        } else if (td < want * CFG.retreatFactor) {
          mode = "retreat";
        } else if (td < want * CFG.fireFactor) {
          mode = CFG.holdOnStation && !inRad ? "move" : "hold";
        } else if (inRad) {
          mode = "hold";
        } else if (mode !== "retreat") {
          mode = "move";
        }
      }

      // dodge incoming indirect fire
      if (o.incoming && o.incoming.length) {
        for (const inc of o.incoming) {
          if (inc.ticks > 30) continue;
          if (distT(u.x, u.y, inc.x, inc.y) < 2.5) { mode = "dodge"; break; }
        }
      }
      if (CFG.anchorSite && inRad && u.hp > spec.hp * 0.3 && !(t && td < 5)) mode = "hold";
      if (raidGoal) mode = "raid";
      const cob = contestTarget.get(u.id);
      if (cob && u.hp > spec.hp * 0.35) {
        const rad = cob.radius / FP;
        if (distT(u.x, u.y, cob.x, cob.y) > rad * 0.6) mode = "contest";
      }

      // charge a launcher that nothing close is guarding: inside 6 tiles a missile cannot fire
      let rush = null;
      if (CFG.huntMissile && t && (t.kind === "missile" || t.kind === "artillery")) {
        let guard = 0;
        for (const c of o.contacts) {
          if (c.kind !== "mbt" && c.kind !== "apc" && c.kind !== "scout") continue;
          if (distT(u.x, u.y, c.x, c.y) < 18) guard++;
        }
        if (guard === 0) { rush = t; mode = td > CFG.huntRange ? "hunt" : "hold"; }
      }

      // hold fire discipline: stand still for the shot, reposition while reloading
      let stopToFire = false;
      if (t && spec.gun && spec.gun.mode === "direct" && u.reload === 0 && u.ammo !== 0 && !(rush && td > 8)) {
        const myReach = spec.gun.maxRange / FP;
        if (td <= myReach * 0.97 && td >= spec.gun.minRange / FP) stopToFire = true;
      }

      // do not shove a hull that is right ahead of us: crowding is most of the blocked ticks
      let shoveScale = 1;
      if (CFG.noShove) {
        const hx = Math.cos(u.heading / FULL * 2 * Math.PI), hy = Math.sin(u.heading / FULL * 2 * Math.PI);
        for (const m of o.units) {
          if (!m.alive || m.id === u.id) continue;
          const dx = m.x - u.x, dy = m.y - u.y;
          const d = Math.hypot(dx, dy) / FP;
          if (d > 4.5 || d < 0.01) continue;
          if ((dx * hx + dy * hy) / FP / d > 0.7) { shoveScale = d > 3 ? 0.55 : 0.15; break; }
        }
      }

      if (o.canMove) {
        if (stopToFire && mode !== "dodge") {
          if (CFG.faceAll && t) {
            const wantH = angTo(u.x, u.y, t.x, t.y);
            const dd = angDiff(u.heading, wantH);
            if (Math.abs(dd) > 40) order.steer = clampi(Math.round(dd / Math.max(1, spec.turnRate) * FP), -FP, FP);
          }
          if (u.speed !== 0) order.throttle = 0;
        } else if (mode === "dodge") {
          const inc = o.incoming[0];
          const g = awayPoint(u, inc, 4);
          drive(u, spec, g[0], g[1], order, 1);
        } else if (mode === "hunt") {
          drive(u, spec, t.x, t.y, order, 1);
        } else if (mode === "raid") {
          drive(u, spec, raidGoal[0], raidGoal[1], order, 1);
        } else if (mode === "contest") {
          drive(u, spec, cob.x, cob.y, order, 1);
        } else if (mode === "retreat") {
          if ((CFG.apcKite && u.kind !== "mbt" && t && ob && inRad) || (CFG.mbtKite && t && ob && inRad)) {            // dodge to the far side of the site instead of giving the site up
            const r = (ob.radius / FP) * 0.6;
            const a = angTo(t.x, t.y, ob.x, ob.y) / FULL * 2 * Math.PI;
            const gx = clampi(Math.round(ob.x + Math.cos(a) * r * FP), FP, (W << 16) - FP);
            const gy = clampi(Math.round(ob.y + Math.sin(a) * r * FP), FP, (H << 16) - FP);
            drive(u, spec, gx, gy, order, 1);
          } else {
            let g;
            if (CFG.regroupRetreat && t && ob) {
              const rad = angTo(t.x, t.y, u.x, u.y) / FULL * 2 * Math.PI;
              let vx = Math.cos(rad), vy = Math.sin(rad);
              const a2 = angTo(u.x, u.y, ob.x, ob.y) / FULL * 2 * Math.PI;
              vx += 0.9 * Math.cos(a2); vy += 0.9 * Math.sin(a2);
              const n = Math.hypot(vx, vy) || 1;
              g = [clampi(Math.round(u.x + vx / n * 8 * FP), FP, (W << 16) - FP), clampi(Math.round(u.y + vy / n * 8 * FP), FP, (H << 16) - FP)];
            } else {
              g = awayPoint(u, t, 8);
            }
            if (u.kind === "scout" || u.kind === "drone" || spec.fixedGun) drive(u, spec, g[0], g[1], order, 1);
            else driveReverse(u, spec, g[0], g[1], order);
          }
        } else if (mode === "move") {
          const fs = fieldStep(u, obi);
          const g = fs || [ob.x, ob.y];
          let scale = 1;
          if (CFG.paceMates && dObj < 26) {
            for (const m of o.units) {
              if (!m.alive || m.id === u.id || roles.get(m.id) !== obi) continue;
              if (distT(m.x, m.y, ob.x, ob.y) > dObj + 8) { scale = CFG.paceFactor; break; }
            }
          }
          drive(u, spec, g[0], g[1], order, scale);
        } else {
          // hold: settle at a spot inside the site, brake and shoot
          const seat = seatPoint(u, ob);
          if (distT(u.x, u.y, seat[0], seat[1]) > 1.6) drive(u, spec, seat[0], seat[1], order, adScale(u));
          else if (u.speed !== 0) order.throttle = 0;
          if (CFG.faceThreat && t && u.speed === 0 && distT(u.x, u.y, t.x, t.y) < 36) {
            // keep the thick front plate towards the shooter; the turret aims on its own
            const wantH = angTo(u.x, u.y, t.x, t.y);
            const dd = angDiff(u.heading, wantH);
            if (Math.abs(dd) > 40) order.steer = clampi(Math.round(dd / Math.max(1, spec.turnRate) * FP), -FP, FP);
          }
          if (u.blocked) { order.throttle = -Math.round(FP * 0.6); order.steer = FP; }
        }
      }
      if (shoveScale < 1 && order.throttle > 0) order.throttle = Math.max(1, Math.round(order.throttle * shoveScale));

      // ---- guns
      if (spec.gun && spec.gun.lockTicks) {
        if (t && td <= spec.gun.maxRange / FP && td >= spec.gun.minRange / FP) {
          order.target = t.id;
          order.aimAt = [t.x, t.y];
          if (u.lockTicks >= spec.gun.lockTicks && u.reload === 0 && u.ammo !== 0) order.fire = true;
        }
      } else if (spec.gun && spec.gun.mode === "none") {
        if (t && spec.secondary) {
          if (td <= spec.secondary.maxRange / FP && u.reload2 === 0) {
            const wantA = angTo(u.x, u.y, t.x, t.y);
            if (spec.fixedGun) {
              const dd = angDiff(u.heading, wantA);
              order.steer = clampi(Math.round(dd / Math.max(1, spec.turnRate) * FP), -FP, FP);
              order.throttle = 0;
              if (Math.abs(dd) <= spec.secondary.aimTolerance) order.fire = true;
            } else {
              order.aimAt = [t.x, t.y];
              if (Math.abs(angDiff(u.turret, wantA)) <= spec.secondary.aimTolerance) order.fire = true;
            }
          }
        }
        if (spec.abilities && u.charges && mode === "hold") {
          if (spec.abilities.smoke && u.charges.smoke > 0 && t && td < 14 && u.hp < spec.hp * 0.8 && tick % 20 < 2) order.ability = "smoke";
          else if (spec.abilities.mine && u.charges.mine > 0 && inRad && tick % 40 === 0) order.ability = "mine";
        }
      } else if (spec.gun && spec.gun.mode === "direct") {
        if (u.kind === "scout") {
          if (t && td <= spec.gun.maxRange / FP && u.reload === 0 && clearShot(u, spec, t.x, t.y)) {
            const aim = leadPoint(u, spec, t, spec.gun);
            const wantA = angTo(u.x, u.y, aim[0], aim[1]);
            const dd = angDiff(u.heading, wantA);
            if (mode !== "retreat") {
              order.steer = clampi(Math.round(dd / Math.max(1, spec.turnRate) * FP), -FP, FP);
              order.throttle = order.throttle === undefined ? 0 : order.throttle;
            }
            if (Math.abs(dd) <= spec.gun.aimTolerance) order.fire = true;
          }
        } else if (t) {
          const d = tryFireMain(u, spec, t, order, o);
          if (!order.fire && spec.secondary && u.reload2 === 0 && d > 0 && d <= spec.secondary.maxRange / FP) {
            const wantA = angTo(u.x, u.y, t.x, t.y);
            if (Math.abs(angDiff(u.turret, wantA)) <= spec.secondary.aimTolerance) order.fire = true;
            else order.aimAt = [t.x, t.y];
          }
        }
      } else if (spec.gun && spec.gun.mode === "indirect") {
        if (t) {
          const d = tryFireMain(u, spec, t, order, o);
          if (!order.fire && spec.secondary && u.reload2 === 0 && d > 0 && d <= spec.secondary.maxRange / FP) {
            const wantA = angTo(u.x, u.y, t.x, t.y);
            if (Math.abs(angDiff(u.turret, wantA)) <= spec.secondary.aimTolerance) order.fire = true;
            else order.aimAt = [t.x, t.y];
          }
        }
      }
      if (!t && spec.gun && spec.gun.mode !== "none" && u.kind !== "scout") {
        order.aimAt = ob ? [ob.x, ob.y] : ENEMY_HOME;
      }

      orders.push(order);
    }
    return { tick, units: orders };
  },
};

function adScale(u) { return u.speed > FP * 0.5 ? 0.5 : 1; }

/** where a unit should stand on its site: spread around the centre by unit id */
function seatPoint(u, ob) {
  if (!ob) return [u.x, u.y];
  const a = (u.id * 2.399) % (Math.PI * 2);
  const r = Math.min(2.5, (ob.radius / FP) * 0.35) * FP;
  return [Math.round(ob.x + Math.cos(a) * r), Math.round(ob.y + Math.sin(a) * r)];
}
