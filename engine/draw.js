// Browser-side pixel renderer: villager composer, terrain, buildings, ship, sea, fog, lights.
// The world is drawn at native resolution (1 px = 1 art pixel) into a small buffer, then
// scaled up with nearest-neighbour onto the 1080x1920 canvas. Every frame is a pure function
// of (world, camera, t).
(function () {
  const LH = globalThis.LH;
  const { PAL, SPR, SKIN, map } = LH;
  const C = LH.core;
  const T = map.T;

  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
  // A home's left and right edge in world pixels, measured from how it is really drawn (roof overhang,
  // annex, signs, a founder's plaque), in the band where its side yard is. Cached per look of the home.
  const extentCache = new Map();
  const firstFences = new WeakMap();
  function homeExtent(v, districts) {
    const h = v.home, key = JSON.stringify([h, v.patron === true, LH.map.isFounder(v), (districts[h.district] || {}).style]);
    let e = extentCache.get(key);
    if (e) return e;
    const W = 112, H = 80, ox = h.tileX * LH.map.T - 40, oy = h.tileY * LH.map.T - 40;
    const cv = canvas(W, H), g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, -ox, -oy);
    LH.bld.drawHome(g, v, districts, 0, []);
    const d = g.getImageData(0, 0, W, H).data;
    let a = Infinity, b = -Infinity;
    for (let y = 40 + 6; y < 40 + 34; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 0) { a = Math.min(a, x); b = Math.max(b, x); }
    e = a === Infinity ? [h.tileX * LH.map.T, (h.tileX + 2) * LH.map.T] : [ox + a, ox + b];
    extentCache.set(key, e);
    return e;
  }
  const rgbCache = {};
  const rgb = (name) => {
    if (rgbCache[name]) return rgbCache[name];
    const hex = PAL[name];
    if (!hex) throw new Error('unknown palette colour ' + name);
    const n = parseInt(hex.slice(1), 16);
    return (rgbCache[name] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]);
  };
  // Winter (2026-11-29): while the ground is drawn (landTile), REMAP turns its greens into snow.
  let REMAP = null;
  const SNOW_GROUND = { grass: 'white', moss: 'foam2', moss2: 'fog2' };
  const col = (name) => { if (!PAL[name]) throw new Error('unknown palette colour ' + name); return PAL[(REMAP && REMAP[name]) || name]; };
  function rect(c, name, x, y, w, h) { c.fillStyle = col(name); c.fillRect(Math.round(x), Math.round(y), w, h); }
  function px(c, name, x, y) { c.fillStyle = col(name); c.fillRect(Math.round(x), Math.round(y), 1, 1); }
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
  const bayer = (x, y) => BAYER[(((y % 4) + 4) % 4) * 4 + (((x % 4) + 4) % 4)];

  // ---------------------------------------------------------------- villagers
  const FW = 32, FH = 32, OX = 8, OY = 11;

  function part(lib, spec, kind) {
    const [name, colour] = String(spec || 'none').split(':');
    const p = lib[name];
    if (!p) throw new Error('unknown ' + kind + ' part "' + name + '"');
    return { p, colour: colour || p.accent || 'grey' };
  }

  function stamp(G, rows, ox, oy, colourOf) {
    rows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        const ch = row[c];
        if (ch === '.' || ch === ' ') continue;
        const y = oy + r, x = ox + c;
        if (y < 0 || y >= G.length || x < 0 || x >= G[0].length) continue;
        const v = colourOf(ch);
        if (!v) throw new Error('unknown sprite letter "' + ch + '"');
        G[y][x] = v;
      }
    });
  }

  function composeGrid(app, f) {
    const skin = SKIN[app.skin] || SKIN[2];
    const hair = LH.fam(app.hairColor, 'brown');
    const outC = LH.fam(app.outfitColor, 'blue');
    const outfit = part(SPR.OUTFIT, app.outfit || 'tunic', 'outfit');
    const oAcc = LH.fam(outfit.colour);
    const legs = outfit.p.legs === 'accent' ? oAcc : outfit.p.legs === 'outfit' ? outC : LH.fam(outfit.p.legs || 'grey');
    const boots = LH.fam(outfit.p.boots || 'dark');
    const base = { S: skin[0], s: skin[1], H: hair[0], h: hair[1], O: outC[0], o: outC[1], L: legs[0], B: boots[0] };
    const colourOf = (accent) => {
      const a = LH.fam(accent);
      return (ch) => SPR.FIXED[ch] || base[ch] || (ch === 'A' ? a[0] : ch === 'a' ? a[1] : null);
    };
    const G = Array.from({ length: FH }, () => Array(FW).fill(null));
    const put = (pt) => stamp(G, pt.p.rows, OX, OY + pt.p.y, colourOf(pt.colour));
    put({ p: { rows: SPR.BODY, y: 0 }, colour: 'grey' });
    put(outfit);
    const accs = [app.accessory || 'none', ...(app.extras || [])].map((s) => part(SPR.ACCESSORY[String(s).split(':')[0]] ? SPR.ACCESSORY : SPR.HAT, s, 'accessory'));
    accs.filter((a) => a.p.layer === 'neck').forEach(put);
    put(part(SPR.BEARD, app.beard, 'beard'));
    put(part(SPR.HAIR, app.hair, 'hair'));
    accs.filter((a) => a.p.layer === 'face').forEach(put);
    put(part(SPR.HAT, app.hat, 'hat'));
    accs.filter((a) => !a.p.layer).forEach(put); // hats given as extras
    const tool = part(SPR.TOOL, app.tool, 'tool');
    const fr = tool.p.frames[f % 2];
    stamp(G, fr.rows, OX + SPR.HAND[0] - fr.ax, OY + SPR.HAND[1] - fr.ay, colourOf(tool.colour));
    if (fr.rows.length) G[OY + SPR.HAND[1]][OX + SPR.HAND[0]] = skin[0];
    if (f % 2 === 1 && tool.p.bob) {
      for (let r = OY + 16; r >= 1; r--) G[r] = G[r - 1].slice();
      G[0] = Array(FW).fill(null);
    }
    return shape(G, String(app.body || 'average'));
  }

  // Body types change the composed figure: tall (+2 rows), short (-2 rows), stout (+2 columns).
  function shape(G, body) {
    const mods = body.split(/[\s,+]+/);
    const row = (r) => G[r].slice();
    const empty = () => Array(G[0].length).fill(null);
    if (mods.includes('tall')) G = [...G.slice(2, 25), row(24), ...G.slice(25, 28), row(27), ...G.slice(28)];
    if (mods.includes('short')) G = [empty(), empty(), ...G.slice(0, 24), ...G.slice(25, 27), ...G.slice(28)];
    if (mods.includes('stout')) {
      G = G.map((r, i) => (i >= OY + 11 ? [...r.slice(0, 15), r[14], ...r.slice(15, 18), r[17], ...r.slice(18)] : [null, ...r, null]));
    }
    return G;
  }

  function gridToCanvas(G) {
    const h = G.length, w = G[0].length;
    const c = canvas(w, h);
    const x = c.getContext('2d');
    const img = x.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
      const v = G[y][i];
      if (!v) continue;
      const [r, g, b] = rgb(v);
      const o = (y * w + i) * 4;
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  const spriteCache = new Map();
  function villagerSprite(app) {
    const key = JSON.stringify(app);
    let s = spriteCache.get(key);
    if (!s) {
      const g0 = composeGrid(app, 0), g1 = composeGrid(app, 1);
      let top = 0;
      while (top < g0.length && g0[top].every((v) => !v)) top++;
      const tool = part(SPR.TOOL, app.tool, 'tool').p;
      s = { frames: [gridToCanvas(g0), gridToCanvas(g1)], w: g0[0].length, h: g0.length, top, rate: tool.rate, glow: tool.glow };
      spriteCache.set(key, s);
    }
    return s;
  }

  const petCache = new Map();
  function petSprite(spec) {
    let s = petCache.get(spec);
    if (!s) {
      const pt = part(SPR.PET, spec, 'pet');
      const a = LH.fam(pt.colour === 'grey' && pt.p.accent ? pt.p.accent : pt.colour);
      const of = (ch) => SPR.FIXED[ch] || (ch === 'A' ? a[0] : ch === 'a' ? a[1] : null);
      const frames = pt.p.frames.map((rows) => {
        const w = Math.max(...rows.map((r) => r.length));
        const G = Array.from({ length: rows.length }, () => Array(w).fill(null));
        stamp(G, rows, 0, 0, of);
        return gridToCanvas(G);
      });
      s = { frames, w: frames[0].width, h: frames[0].height };
      petCache.set(spec, s);
    }
    return s;
  }

  // Moving about: every villager has their own day, a loop of short walks around the yard and the path
  // in front of their home (any direction, never into the house), each followed by a stop where they
  // work (their tool's action), look around or just stand. About 3 in 10 are busy at home and only take
  // a step or two now and then. The loop ends where it starts, so it repeats without a jump.
  // Deterministic in t (seeded per id). Returns { dx, dy (pixels from the door), walk, face }.
  const plans = new Map();
  function dayPlan(id) {
    let p = plans.get(id);
    if (p) return p;
    const r = C.rng(C.hashStr('walk:' + id));
    const busy = r() < 0.3;
    const n = busy ? 2 + Math.floor(r() * 2) : 4 + Math.floor(r() * 4);
    const legs = [];
    let x = 0, y = 0, face = r() < 0.5 ? -1 : 1, total = 0;
    for (let i = 0; i < n; i++) {
      const last = i === n - 1;
      const reach = busy ? 0.8 : 1.2 + r() * 1.6; // tiles
      let x1 = last ? 0 : Math.round((r() * 2 - 1) * reach * T);
      const y1 = last ? 0 : Math.round(r() * (busy ? 0.4 : 1.3) * T);
      if (!last && Math.abs(x1 - x) + Math.abs(y1 - y) < 6) x1 = x + (x1 >= x ? 8 : -8);
      const walk = Math.hypot(x1 - x, y1 - y) / (10 + r() * 6); // seconds, at 10-16 px/s
      const stop = busy ? 4 + r() * 6 : r() < 0.35 ? 3 + r() * 5 : 0.8 + r() * 2.2;
      if (x1 !== x) face = x1 > x ? 1 : -1;
      legs.push({ x0: x, y0: y, x1, y1, walk, stop, face, look: r() < 0.45, start: total });
      total += walk + stop;
      x = x1; y = y1;
    }
    p = { legs, total, phase: r() * total };
    plans.set(id, p);
    return p;
  }
  function stroll(id, t) {
    const p = dayPlan(String(id));
    const q = (((t + p.phase) % p.total) + p.total) % p.total;
    let leg = p.legs[0];
    for (const l of p.legs) if (q >= l.start) leg = l;
    const lt = q - leg.start;
    if (lt < leg.walk) {
      const e = lt / leg.walk;
      return { dx: C.lerp(leg.x0, leg.x1, e), dy: C.lerp(leg.y0, leg.y1, e), walk: true, face: leg.face };
    }
    // stopped: working or standing; now and then a look over the shoulder
    const s = (lt - leg.walk) / leg.stop;
    const face = leg.look && s > 0.35 && s < 0.65 ? -leg.face : leg.face;
    return { dx: leg.x1, dy: leg.y1, walk: false, face };
  }

  // Daily work (map.WORKS): a loop of walking out along a route between the houses (map.route), working
  // at one or more stops (hauling a trap, casting, hoeing...), walking home and resting by the door.
  // Haulers carry a plank on the way out. Deterministic in t (seeded per id). Points are world pixels.
  const workPlans = new WeakMap();
  function workPlan(world, v) {
    let per = workPlans.get(world);
    if (!per) { per = new Map(); workPlans.set(world, per); }
    const key = v.id + '|' + (v.work || '') + '|' + (v.job || '') + '|' + v.home.tileX + ',' + v.home.tileY;
    if (per.has(key)) return per.get(key);
    const spot = map.workSpot(world, v);
    let p = null;
    if (spot) {
      const r = C.rng(C.hashStr('work:' + v.id));
      const home = map.homeSpot(v);
      const speed = 13 + r() * 5; // px per second
      const legs = [];
      let total = 0, face = 1;
      const go = (pts, carry) => {
        for (let i = 1; i < pts.length; i++) {
          const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
          if (x1 !== x0) face = x1 > x0 ? 1 : -1;
          const walk = Math.hypot(x1 - x0, y1 - y0) / speed;
          legs.push({ x0, y0, x1, y1, walk, stop: 0, face, carry, start: total });
          total += walk;
        }
      };
      const stay = (x, y, s, work, f) => { legs.push({ x0: x, y0: y, x1: x, y1: y, walk: 0, stop: s, face: f, work, start: total }); total += s; };
      const out = map.route(world, home, spot.stops[0]);
      go(out, spot.work === 'haul');
      spot.stops.forEach((s, i) => {
        if (i) go([spot.stops[i - 1], s], false);
        const f = spot.work === 'patrol' ? (i ? -1 : 1) : spot.work === 'sweep' ? (i ? -1 : 1) : spot.face;
        stay(s[0], s[1], (spot.stops.length > 1 ? 5 : 9) + r() * 6, spot.work, f);
      });
      const last = spot.stops[spot.stops.length - 1];
      go(map.route(world, last, home), false);
      stay(home[0], home[1], 3 + r() * 4, null, face);
      p = { legs, total, phase: r() * total, spot, home };
    }
    per.set(key, p);
    return p;
  }
  function runPlan(p, t) {
    const q = (((t + p.phase) % p.total) + p.total) % p.total;
    let leg = p.legs[0];
    for (const l of p.legs) if (q >= l.start) leg = l;
    const lt = q - leg.start;
    if (lt < leg.walk) {
      const e = lt / leg.walk;
      return { x: C.lerp(leg.x0, leg.x1, e), y: C.lerp(leg.y0, leg.y1, e), walk: true, face: leg.face, carry: leg.carry };
    }
    return { x: leg.x1, y: leg.y1, walk: false, face: leg.face, work: leg.work, u: lt - leg.walk };
  }

  // What working looks like, drawn over the villager (x, y feet, head = head-top y, f facing, u seconds
  // into the stop). Returns how far the body dips (crouching, bending).
  const workDip = (w, u) => w === 'traps' || w === 'beachcomb' || w === 'garden' ? (Math.floor(u * 1.4) % 2) : w === 'farm' || w === 'chop' ? (Math.floor(u * 2.2) % 2) : 0;
  function drawWork(c, w, x, y, head, f, t, u, id) {
    const hx = x + f * 6, hy = y - 10; // about where the hands are
    if (w === 'traps') {
      // a wire trap on a rope: hauled up out of the water and lowered again
      const k = (u % 4) / 4, lift = Math.round(Math.sin(k * Math.PI) * 6);
      const tx = x + f * 10, ty = y - 4 - lift;
      rect(c, 'sand3', hx, hy, 1, ty - hy);
      rect(c, 'ink', tx - 4, ty - 5, 9, 6); rect(c, 'wood', tx - 3, ty - 4, 7, 4);
      for (let i = -3; i <= 3; i += 2) rect(c, 'sand2', tx + i, ty - 4, 1, 4);
      if (lift > 2) { px(c, 'foam', tx - 2, ty + 2 + (Math.floor(t * 8) % 3)); px(c, 'foam', tx + 2, ty + 1 + (Math.floor(t * 7) % 3)); }
      rect(c, 'foam', x - 6, y, 13, 1);
    } else if (w === 'fishing') {
      // a rod over the water; the float bobs, and now and then something bites
      const tipx = x + f * 13, tipy = y - 21;
      for (let i = 0; i < 9; i++) px(c, 'wood2', hx + Math.round(f * i * 0.8), hy - Math.round(i * 1.2));
      const bite = (u % 7) > 5.6;
      const fx = x + f * 20, fy = y - 13 + (bite ? 2 : Math.round(Math.sin(t * 2.5 + x) * 0.6));
      c.globalAlpha = 0.7;
      for (let i = 0; i <= 8; i++) px(c, 'cream', Math.round(C.lerp(tipx, fx, i / 8)), Math.round(C.lerp(tipy, fy, i / 8) + Math.sin((i / 8) * Math.PI) * 2));
      c.globalAlpha = 1;
      rect(c, 'ember', fx, fy - 1, 2, 2); px(c, 'white', fx, fy - 2);
      if (bite) { rect(c, 'foam', fx - 3, fy + 1, 2, 1); rect(c, 'foam', fx + 3, fy + 1, 2, 1); }
    } else if (w === 'beachcomb') {
      if ((u % 3) > 1.8) { px(c, 'white', x + f * 5, y - 2); px(c, 'rose', x + f * 6, y - 1); px(c, 'gold', x + f * 5, y - 6 - Math.floor(u * 4) % 2); }
    } else if (w === 'farm') {
      // a hoe going up and down, with a puff of earth when it lands
      const up = Math.floor(u * 2.2) % 2 === 0;
      const ex = x + f * (up ? 9 : 11), ey = up ? y - 15 : y;
      for (let i = 0; i <= 6; i++) px(c, 'wood2', Math.round(C.lerp(hx, ex, i / 6)), Math.round(C.lerp(hy, ey, i / 6)));
      rect(c, 'stone2', ex - (f < 0 ? 2 : 0), ey, 3, 1);
      if (!up) { px(c, 'wood3', ex - 2, ey - 2); px(c, 'wood2', ex + 2, ey - 3); px(c, 'wood3', ex + 1, ey - 1); }
    } else if (w === 'chop') {
      const up = Math.floor(u * 2.2) % 2 === 0;
      const ax = x + f * (up ? 4 : 10), ay = up ? head - 4 : y - 5;
      for (let i = 0; i <= 5; i++) px(c, 'wood2', Math.round(C.lerp(hx, ax, i / 5)), Math.round(C.lerp(hy, ay, i / 5)));
      rect(c, 'stone3', ax - 1, ay - 1, 3, 3);
      if (!up) { px(c, 'wood3', ax + f * 4, ay - 3); px(c, 'wood3', ax + f * 6, ay - 1); px(c, 'cream', ax - f * 2, ay - 4); }
    } else if (w === 'garden') {
      // a watering can and a trickle of drops
      rect(c, 'ink', hx - 1, hy - 1, 6, 5); rect(c, 'stone3', hx, hy, 4, 3); rect(c, 'stone3', hx + f * 4, hy - 1, 3, 1);
      for (let i = 0; i < 3; i++) px(c, 'foam', hx + f * 7, hy + 1 + ((Math.floor(t * 9) + i * 3) % 9));
    } else if (w === 'sweep') {
      const s = Math.round(Math.sin(u * 6) * 3);
      for (let i = 0; i <= 7; i++) px(c, 'wood2', hx + Math.round(i * 0.3 * f) + Math.round(s * i / 7), hy + i);
      rect(c, 'sand3', hx + f * 2 + s - 2, y - 2, 5, 2);
      if (Math.floor(u * 3) % 2) { c.globalAlpha = 0.5; px(c, 'sand2', hx + s + f * 6, y - 3); px(c, 'sand2', hx + s + f * 8, y - 5); c.globalAlpha = 1; }
    } else if (w === 'music') {
      // little notes floating up
      for (let i = 0; i < 2; i++) {
        const k = ((u * 0.6 + i * 0.5) % 1);
        const nx = x + f * 4 + Math.round(Math.sin(k * 6 + i) * 3) + i * 5, ny = head - 4 - Math.round(k * 14);
        c.globalAlpha = 1 - k;
        rect(c, 'ink', nx, ny, 2, 2); rect(c, 'ink', nx + 1, ny - 4, 1, 4);
        c.globalAlpha = 1;
      }
    } else if (w === 'laundry') {
      if (Math.floor(u * 1.2) % 2) rect(c, 'white', hx - 1, hy - 8, 4, 3);
    } else if (w === 'patrol') {
      // stops to look out, hand over the eyes
      if ((u % 4) > 1.5) rect(c, 'ink', x + f * 2, head + 4, 4, 1);
    }
  }
  // The things that stay at a work spot, working or not: trap buoys, a plank pile, a chopping block, a
  // washing line, flower beds, a stool.
  function drawWorkProps(c, spot, id, t) {
    const w = spot.work, [x, y] = spot.stops[0];
    const r = C.rng(C.hashStr('workprops:' + id));
    if (w === 'traps') {
      for (const [bx, by] of [[x + 6, y - 22], [x + 24, y - 18]]) {
        const b = Math.round(Math.sin(t * 2 + bx) * 1);
        rect(c, 'ink', bx - 2, by - 5 + b, 5, 5); rect(c, 'ember', bx - 1, by - 4 + b, 3, 3); px(c, 'white', bx - 1, by - 3 + b);
        rect(c, 'foam', bx - 3, by + b, 7, 1);
      }
      // a spare trap on the sand
      const sx = x - 12, sy = y + 10;
      rect(c, 'ink', sx - 4, sy - 6, 9, 6); rect(c, 'wood', sx - 3, sy - 5, 7, 4);
      for (let i = -3; i <= 3; i += 2) rect(c, 'sand2', sx + i, sy - 5, 1, 4);
    } else if (w === 'haul') {
      for (let i = 0; i < 3; i++) { rect(c, 'ink', x + 6 + i, y - 2 - i * 3, 18, 3); rect(c, i % 2 ? 'wood3' : 'wood', x + 7 + i, y - 1 - i * 3, 16, 2); }
    } else if (w === 'chop') {
      const bx = x + spot.face * 11;
      rect(c, 'ink', bx - 5, y - 6, 10, 6); rect(c, 'wood', bx - 4, y - 5, 8, 5); rect(c, 'wood3', bx - 4, y - 6, 8, 1); px(c, 'wood2', bx, y - 6);
      for (let i = 0; i < 3; i++) { rect(c, 'ink', bx - 18 * spot.face - 5, y - 3 - i * 3, 10, 3); rect(c, 'wood3', bx - 18 * spot.face - 4, y - 2 - i * 3, 8, 2); }
    } else if (w === 'laundry') {
      const x0 = x - 14, x1 = x + 14;
      rect(c, 'wood2', x0, y - 20, 1, 20); rect(c, 'wood2', x1, y - 20, 1, 20);
      for (let i = x0; i <= x1; i++) px(c, 'stone', i, y - 19 + Math.round(Math.sin(((i - x0) / (x1 - x0)) * Math.PI) * 1.5));
      const cols = ['white', 'cream', 'rose', 'teal', 'gold', 'plum'];
      for (let k = 0; k < 3; k++) {
        const cx = x0 + 3 + k * 8, cl = cols[Math.floor(r() * cols.length)];
        const sway = Math.round(Math.sin(t * 2.4 + k) * 1);
        rect(c, cl, cx + sway * 0.5, y - 18, 6, 7 + (k % 2)); rect(c, 'ink', cx, y - 19, 6, 1);
      }
    } else if (w === 'garden') {
      const bx = x + spot.face * 12;
      rect(c, 'wood2', bx - 7, y - 3, 14, 3); rect(c, 'wood4', bx - 6, y - 3, 12, 2);
      const cols = ['rose', 'gold', 'plum', 'white'];
      for (let i = 0; i < 4; i++) { rect(c, 'moss', bx - 5 + i * 3, y - 6, 1, 3); px(c, cols[(i + Math.floor(r() * 4)) % 4], bx - 5 + i * 3, y - 7); }
    } else if (w === 'music') {
      rect(c, 'ink', x - 4, y - 5, 8, 2); rect(c, 'wood3', x - 3, y - 5, 6, 1); rect(c, 'wood2', x - 3, y - 3, 1, 3); rect(c, 'wood2', x + 2, y - 3, 1, 3);
    }
  }

  // Animation frame (0/1) of a sprite at time t, phase-shifted per id so a crowd is not in sync.
  const animFrame = (id, rate, t) => Math.floor(t * rate + C.h2(C.hashStr(String(id)), 3) * 2) % 2;

  // Draws a villager with feet at (x, y). Returns head-top y.
  function drawVillager(c, app, id, x, y, t, lights, o = {}) {
    const s = villagerSprite(app);
    // walking (o.walk): quicker steps with a small bob; o.face -1 = facing left (mirrored)
    const f = o.frame != null ? o.frame : o.walk ? Math.floor(t * 6) % 2 : animFrame(id, s.rate, t);
    const bob = o.walk ? Math.floor(t * 6) % 2 : 0;
    c.globalAlpha = 0.28; rect(c, 'ink', x - 5, y - 1, 11, 2); c.globalAlpha = 1;
    const dx = Math.round(x - s.w / 2), dy = Math.round(y - s.h + 1) - bob + (o.dip || 0);
    if (o.face === -1) { c.save(); c.translate(dx * 2 + s.w, 0); c.scale(-1, 1); c.drawImage(s.frames[f], dx, dy); c.restore(); }
    else c.drawImage(s.frames[f], dx, dy);
    if (s.glow && lights) lights.push({ x: dx + OX + SPR.HAND[0] - 2 + s.glow[0] + (s.w - FW) / 2, y: dy + OY + SPR.HAND[1] + s.glow[1] + (s.h - FH), r: 12, kind: 'lamp' });
    if (app.pet) {
      const p = petSprite(app.pet);
      const pf = animFrame(id + 'pet', 1.3, t);
      c.globalAlpha = 0.28; rect(c, 'ink', x - 15 - p.w / 2 + 1, y - 1, p.w - 2, 2); c.globalAlpha = 1;
      c.drawImage(p.frames[pf], Math.round(x - 15 - p.w / 2), Math.round(y - p.h + 1));
    }
    return dy + s.top;
  }

  // ---------------------------------------------------------------- ground tiles
  const tileCache = new Map();
  function tileCanvas(type, variant) {
    const key = type + variant;
    let c = tileCache.get(key);
    if (c) return c;
    c = canvas(T, T);
    const g = c.getContext('2d');
    const r = C.rng(C.hashStr(key));
    const speck = (name, n) => { for (let i = 0; i < n; i++) px(g, name, Math.floor(r() * T), Math.floor(r() * T)); };
    if (type === 'grass' || type === 'rockgrass') {
      rect(g, 'grass', 0, 0, T, T);
      for (let i = 0; i < 7; i++) { const x = Math.floor(r() * 15), y = Math.floor(r() * 15); px(g, 'moss', x, y); px(g, 'moss', x + 1, y - 1); }
      if (variant === 3 && SEASON !== 'winter') { const x = 3 + Math.floor(r() * 10), y = 3 + Math.floor(r() * 10); px(g, ['rose', 'gold', 'white'][Math.floor(r() * 3)], x, y); px(g, 'moss2', x, y + 1); }
      if (SEASON === 'winter') for (let i = 0; i < 3; i++) { const x = Math.floor(r() * 13), y = Math.floor(r() * 15); px(g, 'moss2', x, y); px(g, 'moss', x + 1, y); px(g, 'moss', x + 2, y); } // little drifts
      if (type === 'rockgrass') { const x = 2 + Math.floor(r() * 9), y = 4 + Math.floor(r() * 8); rect(g, 'stone2', x, y + 1, 5, 3); rect(g, 'stone', x, y, 4, 3); rect(g, 'stone3', x + 1, y, 2, 1); }
    } else if (type === 'darkgrass') {
      rect(g, 'moss', 0, 0, T, T); speck('moss2', 14); speck('grass', 4);
    } else if (type === 'sand') {
      rect(g, 'sand', 0, 0, T, T); speck('sand2', 9); if (SEASON === 'winter') { speck('white', 10); speck('cream', 6); } if (variant === 2) { px(g, 'white', 6, 9); px(g, 'rose', 7, 9); }
    } else if (type === 'rock') {
      rect(g, 'stone2', 0, 0, T, T);
      for (let i = 0; i < 4; i++) { const x = Math.floor(r() * 12), y = Math.floor(r() * 12); rect(g, 'stone', x, y, 4, 3); rect(g, 'stone3', x, y, 3, 1); }
    } else if (type === 'path') {
      rect(g, 'sand2', 0, 0, T, T); speck('sand3', 8); speck('sand', 6);
    } else if (type === 'footpath' || type === 'footpath-dark') {
      const dark = type === 'footpath-dark';
      rect(g, dark ? 'moss' : 'grass', 0, 0, T, T);
      for (let i = 0; i < 6; i++) { const x = Math.floor(r() * 15), y = Math.floor(r() * 4); px(g, dark ? 'moss2' : 'moss', x, y); }
      for (let x = 0; x < T; x++) {
        const top = 6 + (r() < 0.3 ? 1 : 0) - (r() < 0.2 ? 1 : 0), bot = 13 - (r() < 0.3 ? 1 : 0);
        rect(g, 'sand2', x, top, 1, bot - top);
      }
      for (let i = 0; i < 5; i++) px(g, i % 2 ? 'sand3' : 'sand', Math.floor(r() * 16), 8 + Math.floor(r() * 4));
    } else if (type === 'stonepath' || type === 'stonepath-dark') { // upgrade "stonepaths": flagstones to the door
      rect(g, type === 'stonepath-dark' ? 'moss' : 'grass', 0, 0, T, T);
      rect(g, 'stone2', 0, 6, T, 7);
      for (let i = 0; i < 4; i++) { const x = i * 4 + (variant % 2) * 2 - 1; rect(g, 'stone', x + 1, 7, 3, 2); rect(g, 'stone', x, 10, 3, 2); px(g, 'stone3', x + 1, 7); }
      for (let x = 0; x < T; x++) { if (r() < 0.35) px(g, 'moss', x, 6); if (r() < 0.35) px(g, 'moss', x, 12); }
    } else if (type === 'road') { // upgrade "cobbles": the main roads are paved
      rect(g, 'stone2', 0, 0, T, T);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) { const ox = (y % 2) * 2 - 1; rect(g, (x + y + variant) % 3 ? 'stone' : 'stone3', x * 4 + ox, y * 4, 3, 3); }
      speck('sand2', 3);
    } else if (type === 'yard') {
      rect(g, 'sand2', 0, 0, T, T); speck('sand3', 6); speck('wood3', 5); speck('sand', 5);
    } else if (type === 'cobble') {
      rect(g, 'stone2', 0, 0, T, T);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const ox = (y % 2) * 2; rect(g, 'stone', x * 4 + ox, y * 4, 3, 3); px(g, 'stone3', x * 4 + ox, y * 4); }
    } else if (type === 'boards') {
      // the harbour deck (map.js rect x -7..7, y 0..3), redesigned 2026-11-13 (the user: "still the exact
      // same as from the start"). variant = "tx,ty": every tile knows where it sits in the deck, so the
      // deck is drawn as one piece: a dark frame with cut corners, planks of mixed lengths and tones with
      // staggered joints and nails, and a landing of crosswise boards in the middle under the board.
      const [tx, ty] = String(variant).split(',').map(Number);
      const X0 = -7 * T, X1 = 8 * T - 1, Y0 = 0, Y1 = 4 * T - 1;
      const LX0 = -1 * T + 4, LX1 = 3 * T - 5; // the landing
      const hh = (a, b, s) => C.h2(a, b, s);
      for (let ly = 0; ly < T; ly++) for (let lx = 0; lx < T; lx++) {
        const X = tx * T + lx, Y = ty * T + ly;
        const dl = X - X0, dr = X1 - X, dt = Y - Y0, db = Y1 - Y;
        // cut corners: sand shows through
        if (Math.min(dl, dr) + Math.min(dt, db) < 5) { px(g, hh(X, Y, 5) < 0.3 ? 'sand2' : 'sand', lx, ly); continue; }
        // the frame: a dark beam round the edge, a shadowed lip along the front
        if (db < 2) { px(g, db === 0 ? 'ink' : 'wood', lx, ly); continue; }
        if (dl < 2 || dr < 2 || dt < 1) { px(g, 'wood', lx, ly); continue; }
        let col;
        if (X >= LX0 && X <= LX1 && dt >= 3 && db >= 4) {
          // the landing: boards running front to back, edged by a dark rim
          if (X - LX0 < 1 || LX1 - X < 1 || dt === 3 || db === 4) col = 'wood';
          else {
            const bx = Math.floor((X - LX0 - 1) / 4), gap = (X - LX0 - 1) % 4 === 3;
            const tone = hh(bx, 77, 9);
            col = gap ? 'wood' : tone < 0.25 ? 'wood2' : (Y + bx * 5) % 13 === 0 ? 'wood' : 'wood3';
            if (!gap && (dt === 5 || db === 6) && (X - LX0) % 4 === 2) col = 'wood'; // nails at the board ends
          }
        } else {
          // planks along the deck, 4 px rows, each board 9-20 px long with its own tone
          const row = Math.floor((Y - 1) / 4), inRow = (Y - 1) % 4;
          if (inRow === 3) col = 'wood';
          else {
            // board joints: walk along the row from the left edge
            let x = X0 - Math.floor(hh(row, 3, 11) * 12), b = 0, len = 0;
            while (true) { len = 16 + Math.floor(hh(row, b, 13) * 18); if (x + len > X) break; x += len; b++; }
            const joint = X === x, tone = hh(row, b, 17);
            col = joint ? 'wood' : tone < 0.18 ? 'wood2' : tone > 0.9 ? 'sand3' : 'wood3';
            if (!joint && X === x + 2 && inRow === 1 && hh(row, b, 23) < 0.5) col = 'wood'; // a nail now and then
            if (!joint && col === 'wood3' && inRow === 1 && hh(Math.floor(X / 3), Y, 19) < 0.06) col = 'wood'; // grain
          }
        }
        px(g, col, lx, ly);
      }
      // mooring posts along the front edge
      for (const ptx of [-6, -2, 4, 7]) if (tx === ptx && ty === 3) { rect(g, 'ink', 5, 9, 5, 6); rect(g, 'wood', 6, 9, 3, 5); rect(g, 'wood3', 6, 9, 3, 1); }
    } else if (type === 'field') {
      // variant "crop-dir" (map.fieldKind). Rows every 4 px so they run on across tiles.
      const [crop, dir] = String(variant).split('-');
      const row = (i, col, w = 2) => dir === 'v' ? rect(g, col, i, 0, w, T) : rect(g, col, 0, i, T, w);
      const dot = (i, j, col) => dir === 'v' ? px(g, col, i, j) : px(g, col, j, i);
      if (SEASON === 'winter') { // winter: a snowed-over field, the furrows still showing, a little earth or stubble here and there
        rect(g, 'grass', 0, 0, T, T);
        for (let i = 2; i < T; i += 4) { row(i, 'moss', 1); for (let j = 0; j < T; j++) if (r() < 0.12) dot(i, j, crop === 'wheat' || crop === 'barley' ? 'sand2' : 'wood2'); }
      } else if (crop === 'wheat' || crop === 'barley') {
        rect(g, crop === 'wheat' ? 'gold' : 'sand', 0, 0, T, T);
        for (let i = 3; i < T; i += 4) row(i, crop === 'wheat' ? 'gold2' : 'sand2', 1);
        for (let k = 0; k < 10; k++) dot(Math.floor(r() * 4) * 4 + 1, Math.floor(r() * T), crop === 'wheat' ? 'lanternhi' : 'cream');
      } else if (crop === 'green') {
        rect(g, 'wood', 0, 0, T, T);
        for (let i = 1; i < T; i += 4) { row(i, 'moss2'); for (let j = (i * 3) % 3; j < T; j += 3) dot(i, j, 'grass'); }
      } else if (crop === 'cabbage') {
        rect(g, 'wood', 0, 0, T, T);
        for (let i = 1; i < T; i += 4) for (let j = 1; j < T; j += 4) { dot(i, j, 'moss'); dot(i + 1, j, 'moss'); dot(i, j + 1, 'moss2'); dot(i + 1, j + 1, 'grass'); }
      } else if (crop === 'lavender') {
        rect(g, 'wood', 0, 0, T, T);
        for (let i = 1; i < T; i += 4) { row(i, 'moss2'); for (let j = 0; j < T; j += 2) dot(i, j, 'plum'); }
      } else { // plowed
        rect(g, 'wood', 0, 0, T, T);
        for (let i = 2; i < T; i += 4) row(i, 'wood2', 1);
        for (let k = 0; k < 4; k++) px(g, 'wood3', Math.floor(r() * T), Math.floor(r() * T));
      }
    } else {
      rect(g, 'ink', 0, 0, T, T);
    }
    if (SEASON === 'winter' && ['path', 'road', 'cobble', 'yard', 'rock'].includes(type)) { speck('white', 14); speck('foam2', 8); }
    if (SEASON === 'winter' && (type === 'footpath' || type === 'footpath-dark' || type === 'stonepath' || type === 'stonepath-dark')) for (let i = 0; i < 8; i++) px(g, i % 3 ? 'white' : 'foam2', Math.floor(r() * T), 6 + Math.floor(r() * 7));
    tileCache.set(key, c);
    return c;
  }

  // Water tile with moving waves and shore foam.
  // (round Hollow Isle the depth counts from the isle's shore: map.isleDist)
  const waterBase = (tx, ty) => { const d = Math.min(map.coastY(tx) - ty, map.isleDist(tx, ty)); return d <= 1 ? 'sea3' : d <= 3 ? 'sea2' : 'sea'; };
  function drawWater(c, tx, ty, t) {
    const coast = map.coastY(tx);
    const d = Math.min(coast - ty, map.isleDist(tx, ty));
    const base = waterBase(tx, ty);
    const hi = d <= 1 ? 'foam' : d <= 3 ? 'sea3' : 'sea2';
    const x0 = tx * T, y0 = ty * T;
    rect(c, base, x0, y0, T, T);
    // dither into the band above so depth changes are soft
    const above = waterBase(tx, ty - 1);
    if (above !== base) for (let x = 0; x < T; x++) {
      const k = 2 + Math.floor(7 * C.vnoise((x0 + x) * 0.12, ty, 8));
      for (let y = 0; y < k; y++) if (bayer(x0 + x, y0 + y) < (k - y) / (k + 1)) px(c, above, x0 + x, y0 + y);
    }
    for (const side of [-1, 1]) {
      if (map.isLand(tx + side, ty)) continue;
      const nb = waterBase(tx + side, ty);
      if (nb === base) continue;
      for (let y = 0; y < T; y++) {
        const k = 2 + Math.floor(6 * C.vnoise(tx, (y0 + y) * 0.12, 9 + side));
        for (let i = 0; i < k; i++) { const x = side < 0 ? i : T - 1 - i; if (bayer(x0 + x, y0 + y) < (k - i) / (k + 1)) px(c, nb, x0 + x, y0 + y); }
      }
    }
    for (let i = 0; i < 2; i++) {
      const hx = C.h2(tx, ty, 21 + i);
      if (Math.sin(t * 1.3 + hx * 6.283) < -0.3) continue;
      const wx = (((hx * 16 + t * (i ? 3 : -2)) % 16) + 16) % 16;
      rect(c, hi, x0 + Math.floor(wx), y0 + 3 + i * 8 + Math.floor(C.h2(tx, ty, 9) * 3), 3, 1);
    }
    // foam along land below and beside
    const landBelow = map.isLand(tx, ty + 1);
    if (landBelow) {
      const e = 2 + Math.round(1.4 * Math.sin(t * 1.7 + tx * 0.9));
      for (let x = 0; x < T; x++) {
        const top = T - e - (C.h2(tx * 16 + x, 1, 3) < 0.3 ? 1 : 0);
        rect(c, 'foam', x0 + x, y0 + top, 1, T - top);
        px(c, 'foam2', x0 + x, y0 + T - 1);
      }
    }
    for (const side of [-1, 1]) {
      if (!map.isLand(tx + side, ty)) continue;
      const e = 2 + Math.round(Math.sin(t * 1.7 + ty));
      rect(c, 'foam', side < 0 ? x0 : x0 + T - e, y0, e, T);
    }
  }

  // ---------------------------------------------------------------- trees and props
  // Bushes (2026-11-11, user: a little variety on the map, spread very thin): shrub (round, green), berry
  // (with red or blue berries), flower (in bloom), fern (forest floor), heather (low, purple; the coast),
  // gorse (spiky, yellow flowers; the coast). Autumn turns the shrubs and berry bushes warmer.
  function drawBush(c, x, y, kind, seed, t) {
    if (SEASON === 'winter') return snowy(c, x - 10, y - 14, 20, 16, (g) => drawBush0(g, x, y, kind, seed, t), 2);
    return drawBush0(c, x, y, kind, seed, t);
  }
  function drawBush0(c, x, y, kind, seed, t) {
    const m = (n) => ((seed % n) + n) % n; // seeds can be negative (tiles left of 0)
    c.globalAlpha = 0.22; rect(c, 'ink', x - 5, y - 1, 10, 2); c.globalAlpha = 1;
    const autumn = SEASON === 'autumn' || SEASON === 'winter';
    if (kind === 'fern') {
      const k = autumn && m(2) ? ['lantern2', 'gold2'] : ['moss', 'moss2'];
      for (const [dx, h, s2] of [[-4, 5, -1], [-2, 7, -1], [0, 8, 0], [2, 7, 1], [4, 5, 1]]) for (let i = 0; i < h; i++) px(c, i % 2 ? k[1] : k[0], x + dx + Math.round(s2 * i / 3), y - i);
      return;
    }
    if (kind === 'heather') {
      for (let i = -4; i <= 4; i++) { const h = 3 - Math.floor(Math.abs(i) / 2); rect(c, 'ink', x + i, y - h - 1, 1, h + 1); rect(c, i % 2 ? 'plum' : 'moss2', x + i, y - h, 1, h); if (!autumn && m(3) === ((-i % 3) + 3) % 3) px(c, 'rose', x + i, y - h); }
      return;
    }
    if (kind === 'gorse') {
      leafy(c, [[x, y - 4, 5, 3.5]], ['moss', 'moss2', 'pine'], seed, 0.05);
      for (let i = 0; i < (autumn ? 2 : 6); i++) px(c, 'gold', x - 4 + Math.floor(C.h2(seed, i, 31) * 9), y - 7 + Math.floor(C.h2(i, seed, 32) * 5));
      return;
    }
    const cols = autumn && kind !== 'flower' ? [['gold', 'lantern', 'lantern2'], ['lantern', 'ember', 'ember2'], ['moss', 'moss2', 'pine']][m(3)] : ['moss', 'moss2', 'pine'];
    leafy(c, [[x - 2, y - 4, 4, 3.5], [x + 2, y - 4, 4, 3.5], [x, y - 6, 3.5, 3]], cols, seed, 0.05);
    if (kind === 'berry' && SEASON !== 'winter') { const b = m(2) ? 'ember' : 'sea2'; for (let i = 0; i < 4; i++) px(c, b, x - 4 + Math.floor(C.h2(seed, i, 33) * 9), y - 7 + Math.floor(C.h2(i, seed, 34) * 5)); }
    if (kind === 'flower' && !autumn) { const f = ['rose', 'white', 'gold', 'plum'][m(4)]; for (let i = 0; i < 5; i++) px(c, f, x - 4 + Math.floor(C.h2(seed, i, 35) * 9), y - 8 + Math.floor(C.h2(i, seed, 36) * 6)); }
  }

  // Trees (2026-11-11, user: more kinds of trees). kind: pine, spruce (tall, slim, dark), windswept
  // (a pine bent by the sea wind), round (a leafy tree; every third one has fruit), oak (big and wide),
  // birch (white bark, small light crown), maple (a lobed crown), poplar (tall and narrow), willow
  // (drooping), dead (bare branches). The leaf colours come from leafCols, so seasons can change them.
  const LEAVES = {
    round: ['grass', 'moss', 'moss2'], oak: ['moss', 'moss2', 'pine'], birch: ['moss', 'moss', 'moss2'],
    maple: ['grass', 'moss', 'moss2'], poplar: ['moss', 'moss2', 'pine'], willow: ['grass', 'moss', 'moss2'],
  };
  // Seasons (2026-11-11): world.story.season (set by apply.mjs from the episode's date: map.seasonFor) or
  // the render option o.season. Autumn: the leafy trees turn gold, orange, red or brown (each tree its own
  // colour; a few stay green), leaves lie under them and blow across the screen. The pines stay green.
  let SEASON = null;
  const AUTUMN = {
    maple: [['ember', 'ember', 'ember2'], ['lantern', 'ember', 'ember2']],
    birch: [['gold', 'gold', 'gold2'], ['gold', 'gold2', 'lantern2']],
    oak: [['lantern', 'wood3', 'wood'], ['gold2', 'lantern2', 'wood'], ['lantern', 'lantern2', 'wood'], ['moss', 'moss2', 'pine']],
    poplar: [['gold', 'gold2', 'lantern2']],
    willow: [['gold', 'grass', 'moss'], ['gold', 'gold2', 'moss2']],
    round: [['gold', 'lantern', 'lantern2'], ['lantern', 'ember', 'ember2'], ['gold', 'gold2', 'lantern2'], ['lantern', 'lantern2', 'ember2'], ['grass', 'moss', 'moss2']],
  };
  const DECIDUOUS = new Set(['round', 'oak', 'birch', 'maple', 'poplar', 'willow']);
  const leafCols = (kind, seed = 0) => {
    if (SEASON === 'autumn' && AUTUMN[kind]) { const a = AUTUMN[kind]; return a[(((seed * 7) % a.length) + a.length) % a.length]; }
    return LEAVES[kind] || LEAVES.round;
  };
  // a crown of leaves made of one or more overlapping ellipses [cx, cy, rx, ry], drawn as ONE shape:
  // one dark outline round the whole, lit at the top-left, shaded at the bottom-right, the edge a little
  // bumpy (lumpy) so it is never a perfect disc
  function leafy(c, parts, cols, seed, lumpy = 0.12) {
    const [hi, mid, lo] = cols;
    const inside = (x, y) => parts.some(([cx, cy, rx, ry], i) => {
      const dx = x - cx, dy = y - cy, a = Math.atan2(dy, dx);
      return Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry)) <= 1 + lumpy * Math.sin(a * 5 + seed + i * 2);
    });
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [cx, cy, rx, ry] of parts) { x0 = Math.min(x0, cx - rx - 2); x1 = Math.max(x1, cx + rx + 2); y0 = Math.min(y0, cy - ry - 2); y1 = Math.max(y1, cy + ry + 2); }
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, sx = (x1 - x0) / 2, sy = (y1 - y0) / 2;
    for (let y = Math.round(y0); y <= y1; y++) for (let x = Math.round(x0); x <= x1; x++) {
      if (!inside(x, y)) continue;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      const lit = (x - mx) / sx + (y - my) / sy;
      px(c, edge ? 'ink' : lit < -0.55 ? hi : lit > 0.6 ? lo : mid, x, y);
    }
    // a few lighter leaf clumps on the lit side
    for (let i = 0; i < 4; i++) { const r = C.h2(seed, i, 77), q = C.h2(i, seed, 78); const x = Math.round(mx - sx * 0.6 + r * sx * 0.9), y = Math.round(my - sy * 0.6 + q * sy * 0.9); if (inside(x, y) && inside(x + 1, y)) { px(c, hi, x, y); px(c, hi, x + 1, y); } }
  }
  const crown = (c, cx, cy, rx, ry, cols, seed, lumpy) => leafy(c, [[cx, cy, rx, ry]], cols, seed, lumpy);
  // Winter (2026-11-29): snow on the tops of things. draw(g) draws the thing into a scratch canvas (world
  // coordinates, box x0,y0,w,h); every pixel whose upper neighbour is empty is a top edge, and the snow
  // lies just under its outline, deep pixels thick (thinner now and then), its lower row a cool shadow.
  // Thin lines (1 px, nothing under them) keep their colour. Outside winter it just draws.
  let snowCv = null, snowG = null;
  const INK = [27, 23, 36];
  function snowy(c, x0, y0, w, h, draw, deep = 3) {
    if (SEASON !== 'winter') return draw(c);
    x0 = Math.floor(x0); y0 = Math.floor(y0); w = Math.ceil(w); h = Math.ceil(h);
    if (!snowCv || snowCv.width < w || snowCv.height < h) { snowCv = canvas(Math.max(w, snowCv ? snowCv.width : 0), Math.max(h, snowCv ? snowCv.height : 0)); snowG = snowCv.getContext('2d', { willReadFrequently: true }); }
    const g = snowG;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, w, h);
    g.setTransform(1, 0, 0, 1, -x0, -y0);
    draw(g);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const img = g.getImageData(0, 0, w, h), d = img.data;
    const A = (x, y) => (y < 0 || y >= h ? 0 : d[(y * w + x) * 4 + 3]);
    const ink = (x, y) => { const i = (y * w + x) * 4; return d[i] === INK[0] && d[i + 1] === INK[1] && d[i + 2] === INK[2]; };
    const SN = rgb('white'), SH = rgb('foam2');
    const marks = [], top = new Int32Array(w).fill(1e6);
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if (A(x, y) >= 200) { top[x] = y; break; }
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
      if (A(x, y) < 200 || A(x, y - 1) >= 128) continue;
      const steep = y === top[x] ? Math.max(x > 0 ? Math.abs(top[x - 1] - y) : 0, x < w - 1 ? Math.abs(top[x + 1] - y) : 0) : 0;
      if (steep > 3) continue;
      let s0 = y;
      while (s0 < y + 3 && A(x, s0) >= 200 && ink(x, s0)) s0++;
      if (A(x, s0) < 200 || A(x, s0 + 1) < 200 || ink(x, s0)) continue;
      const k = Math.min(steep >= 3 ? 1 : steep === 2 ? 2 : deep, deep - (C.h2(x0 + x, 7, 97) < 0.3 ? 1 : 0));
      for (let j = 0; j < k; j++) { const yy = s0 + j; if (A(x, yy) < 200 || ink(x, yy)) break; marks.push(x, yy, j === k - 1 && k >= 3 ? 1 : 0); }
    }
    for (let m = 0; m < marks.length; m += 3) { const i = (marks[m + 1] * w + marks[m]) * 4, q = marks[m + 2] ? SH : SN; d[i] = q[0]; d[i + 1] = q[1]; d[i + 2] = q[2]; }
    g.putImageData(img, 0, 0);
    c.drawImage(snowCv, 0, 0, w, h, x0, y0, w, h);
  }
  // Winter: a leafy tree stands bare. Branches fan out from the trunk over where its crown would be
  // (cx, cy, rx, ry), with twigs at the ends and a line of snow along the branches.
  function bareCrown(c, x, base, cx, cy, rx, ry, seed, n, cols = ['wood2', 'wood4']) {
    const h = (i, k) => C.h2(seed, i, k);
    rect(c, 'ink', x - 1, cy + 1, 1, base - cy - 1); // the trunk runs up into the crown
    rect(c, cols[0], x, cy, 1, base - cy);
    const line = (ax, ay, bx, by, cl, snow) => {
      const len = Math.max(Math.abs(bx - ax), Math.abs(by - ay)) || 1;
      for (let i = 0; i <= len; i++) {
        const px2 = Math.round(ax + (bx - ax) * i / len), py2 = Math.round(ay + (by - ay) * i / len);
        px(c, cl, px2, py2);
        if (snow && i > 1 && Math.abs(bx - ax) > Math.abs(by - ay) * 0.6 && C.h2(px2, py2, 98) < 0.6) px(c, 'white', px2, py2 - 1);
      }
    };
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / Math.max(1, n - 1) - 0.5) * Math.PI * 0.95 + (h(i, 1) - 0.5) * 0.35;
      const sy = cy + ry * (0.15 + h(i, 2) * 0.45);
      const ex = cx + Math.cos(a) * rx, ey = cy + Math.sin(a) * ry;
      line(x, sy, ex, ey, cols[0], true);
      line(x + (ex > x ? 1 : -1), sy, (x + ex) / 2 + (ex > x ? 1 : -1), (sy + ey) / 2, cols[0], false);
      for (const s2 of [-1, 1]) { const b = a + s2 * (0.5 + h(i, 3 + s2) * 0.3), l = 3 + Math.floor(h(i, 5 + s2) * 3); line(ex, ey, ex + Math.cos(b) * l, ey + Math.sin(b) * l, cols[1], false); }
      const mx = (x + ex) / 2, my = (sy + ey) / 2, b = a + (h(i, 7) < 0.5 ? -0.7 : 0.7);
      line(mx, my, mx + Math.cos(b) * 4, my + Math.sin(b) * 4, cols[1], false);
    }
  }
  function drawTree(c, x, y, kind, seed, t) {
    return drawTree0(c, x, y, kind, seed, t);
  }
  function drawTree0(c, x, y, kind, seed, t) {
    // x,y = trunk base
    const wide = kind === 'oak' || kind === 'willow' ? 9 : kind === 'poplar' || kind === 'birch' ? 4 : 6;
    c.globalAlpha = 0.25; rect(c, 'ink', x - wide, y - 1, wide * 2, 2); c.globalAlpha = 1;
    const sway = Math.round(Math.sin(t * 0.8 + seed) * 0.6);
    if (SEASON === 'winter' && DECIDUOUS.has(kind)) { // bare in winter
      const B = { round: [8, 14, 8, 7, 5], oak: [9, 18, 13, 9, 7], birch: [14, 19, 6, 8, 5], maple: [12, 16, 10, 6, 6], poplar: [6, 20, 4, 13, 5], willow: [10, 17, 10, 6, 6] }[kind];
      const [trunk, up, rx, ry, n] = B;
      if (kind === 'birch') { rect(c, 'ink', x - 2, y - 14, 4, 14); rect(c, 'white', x - 1, y - 14, 2, 14); for (let i = 2; i < 14; i += 4) px(c, 'ink', x - 1 + (i % 8 ? 1 : 0), y - i); }
      else { const w2 = kind === 'oak' ? 3 : 2; rect(c, 'ink', x - w2, y - trunk, w2 * 2, trunk); rect(c, 'wood', x - w2 + 1, y - trunk, w2 * 2 - 2, trunk); rect(c, 'wood2', x + w2 - 2, y - trunk, 1, trunk); }
      bareCrown(c, x, y - trunk, x + sway, y - up, rx, ry, seed, n + 2, kind === 'birch' ? ['stone2', 'wood2'] : ['wood4', 'wood2']);
      if (kind === 'willow') for (let i = -8; i <= 8; i += 3) { const len = 6 + ((i * 7 + seed) % 4 + 4) % 4; for (let k = 0; k < len; k++) px(c, 'sand3', x + i + sway, y - 19 + Math.abs(i) / 3 + k); }
      return;
    }
    if (SEASON === 'autumn' && DECIDUOUS.has(kind)) { // leaves on the ground
      const lc = leafCols(kind, seed);
      for (let i = 0; i < 7; i++) px(c, lc[i % 2], x - wide - 2 + Math.floor(C.h2(seed, i, 41) * (wide * 2 + 4)), y - 1 + Math.floor(C.h2(i, seed, 42) * 4));
    }
    if (kind === 'pine' || kind === 'spruce') {
      const tall = kind === 'spruce';
      rect(c, 'ink', x - 2, y - 5, 4, 5); rect(c, 'wood2', x - 1, y - 5, 2, 5);
      const tiers = tall ? [[5, 0], [5, 5], [4, 10], [3, 15], [2, 19], [1, 22]] : [[7, 0], [6, 6], [4, 11], [2, 15]];
      for (const [w, dy] of tiers) {
        const yy = y - 6 - dy;
        for (let r = 0; r < 7; r++) {
          const half = Math.max(0, w - Math.floor(r * w / 7));
          rect(c, 'ink', x - half - 1 + (r < 3 ? sway : 0), yy - r, half * 2 + 2, 1);
          rect(c, r < 2 ? 'pine2' : tall && r > 4 ? 'pine2' : 'pine', x - half + (r < 3 ? sway : 0), yy - r, half * 2, 1);
        }
        px(c, tall ? 'pine' : 'moss2', x - 2, yy - 3);
        if (SEASON === 'winter') for (let r = 1; r < 7; r++) { // snow along the tier's upper slopes
          const half = Math.max(0, w - Math.floor(r * w / 7)), sw2 = r < 3 ? sway : 0;
          if (half < 1) continue;
          rect(c, 'white', x - half + sw2, yy - r, Math.min(2, half), 1); rect(c, r % 2 ? 'white' : 'foam2', x + half - Math.min(2, half) + sw2, yy - r, Math.min(2, half), 1);
          if (r === 6 || half <= 2) rect(c, 'white', x - half + sw2, yy - r, half * 2, 1);
        }
      }
    } else if (kind === 'windswept') { // a sea pine, bent inland by the wind, its crown in flat clouds
      const lean = seed % 2 ? 1 : -1;
      for (let i = 0; i < 13; i++) { const xx = x + Math.round(lean * (i * i) / 36); rect(c, 'ink', xx - 2, y - i - 1, 4, 1); rect(c, i % 4 === 0 ? 'wood' : 'wood2', xx - 1, y - i - 1, 2, 1); }
      const tx = x + lean * 5 + sway, ty = y - 15;
      leafy(c, [[tx, ty + 1, 8, 3.2], [tx + lean * 4, ty - 4, 6.5, 3], [tx + lean * 7, ty - 8, 4, 2.6]], ['moss2', 'pine', 'pine2'], seed, 0.04);
    } else if (kind === 'dead') { // a bare, grey old tree
      rect(c, 'ink', x - 2, y - 16, 4, 16); rect(c, 'stone2', x - 1, y - 16, 2, 16); px(c, 'stone', x - 1, y - 10);
      for (const [dx, h, s] of [[-1, 11, -1], [1, 14, 1], [0, 16, -1]]) for (let i = 0; i < 6; i++) px(c, i < 5 ? 'stone2' : 'ink', x + dx + s * i, y - h - Math.round(i * 0.7));
      for (let i = 0; i < 4; i++) px(c, 'stone2', x + 4 + i, y - 18 - i);
    } else if (kind === 'birch') { // white bark with black marks, a small light crown
      rect(c, 'ink', x - 2, y - 14, 4, 14); rect(c, 'white', x - 1, y - 14, 2, 14);
      for (let i = 2; i < 14; i += 4) px(c, 'ink', x - 1 + (i % 8 ? 1 : 0), y - i);
      leafy(c, [[x + sway, y - 19, 6, 8], [x + sway + 3, y - 15, 4.5, 4.5]], leafCols('birch', seed), seed, 0.06);
    } else if (kind === 'poplar') { // tall and narrow
      rect(c, 'ink', x - 2, y - 6, 4, 6); rect(c, 'wood', x - 1, y - 6, 2, 6);
      crown(c, x + sway, y - 19, 4, 13, leafCols('poplar', seed), seed, 0.03);
    } else if (kind === 'oak') { // big, wide, with a thick trunk
      rect(c, 'ink', x - 3, y - 9, 6, 9); rect(c, 'wood', x - 2, y - 9, 4, 9); rect(c, 'wood2', x + 1, y - 9, 1, 9);
      px(c, 'wood2', x - 4, y - 1); px(c, 'wood2', x + 3, y - 1);
      leafy(c, [[x + sway, y - 16, 12, 7], [x - 5 + sway, y - 21, 7, 5], [x + 5 + sway, y - 20, 6, 5]], leafCols('oak', seed), seed, 0.06);
      if (seed % 4 === 1) for (const [dx, dy] of [[-6, -15], [4, -13], [7, -19]]) px(c, 'wood3', x + dx + sway, y + dy); // acorns
    } else if (kind === 'maple') { // three round lobes
      rect(c, 'ink', x - 2, y - 12, 4, 12); rect(c, 'wood', x - 1, y - 12, 2, 12); // up into the crown (no gap between the lobes)
      const cols = leafCols('maple', seed);
      leafy(c, [[x - 5 + sway, y - 13, 5, 4], [x + 5 + sway, y - 13, 5, 4], [x + sway, y - 18, 6, 5]], cols, seed, 0.04);
    } else if (kind === 'willow') { // a round top with long hanging strands
      rect(c, 'ink', x - 2, y - 10, 4, 10); rect(c, 'wood2', x - 1, y - 10, 2, 10);
      const [hi, mid, lo] = leafCols('willow', seed);
      crown(c, x + sway, y - 17, 10, 6, [hi, mid, lo], seed, 0.04);
      for (let i = -9; i <= 9; i += 2) {
        const len = 8 + ((i * 7 + seed) % 4 + 4) % 4, s2 = Math.round(Math.sin(t * 1.1 + i + seed) * 0.7);
        for (let k = 0; k < len; k++) px(c, k === len - 1 ? 'ink' : k % 3 === 0 ? lo : mid, x + i + sway + (k > len / 2 ? s2 : 0), y - 13 + k);
      }
    } else { // round (the old leafy tree; every third one has fruit)
      rect(c, 'ink', x - 2, y - 7, 4, 7); rect(c, 'wood', x - 1, y - 7, 2, 7);
      const cx = x + sway, cy = y - 14;
      const R = 8;
      const [hi, mid, lo] = leafCols('round', seed);
      for (let yy = -R; yy <= R; yy++) for (let xx = -R; xx <= R; xx++) {
        const d = Math.sqrt(xx * xx + yy * yy * 1.15);
        if (d > R) continue;
        const name = d > R - 1 ? 'ink' : (xx + yy < -4 ? hi : xx + yy > 5 ? lo : mid);
        px(c, name, cx + xx, cy + yy);
      }
      if (seed % 3 === 0) { px(c, 'ember', cx - 3, cy + 1); px(c, 'ember', cx + 2, cy - 3); px(c, 'ember', cx + 4, cy + 3); }
    }
  }

  const PROPS = {
    lamppost(c, x, y, o, t, L) {
      rect(c, 'ink', x - 1, y - 18, 3, 18); rect(c, 'wood2', x, y - 18, 1, 18);
      rect(c, 'ink', x - 3, y - 25, 7, 8); rect(c, 'lantern', x - 2, y - 24, 5, 6); rect(c, 'lanternhi', x - 1, y - 23, 3, 3);
      L.push({ x: x + 0.5, y: y - 21, r: 16, kind: 'lamp' });
    },
    barrel(c, x, y) {
      rect(c, 'ink', x - 5, y - 11, 10, 11); rect(c, 'wood', x - 4, y - 10, 8, 10); rect(c, 'wood3', x - 3, y - 10, 2, 10);
      rect(c, 'stone2', x - 4, y - 8, 8, 1); rect(c, 'stone2', x - 4, y - 3, 8, 1); rect(c, 'wood2', x - 4, y - 11, 8, 1);
    },
    crate(c, x, y) {
      rect(c, 'ink', x - 6, y - 11, 12, 11); rect(c, 'wood3', x - 5, y - 10, 10, 9); rect(c, 'wood', x - 5, y - 6, 10, 1);
      for (let i = 0; i < 9; i++) px(c, 'wood', x - 5 + i, y - 10 + i);
    },
    rowboat(c, x, y, o, t) {
      // on land (the story pulled it up the beach): no bobbing, no water around it (2026-11-11)
      if (map.isLand(Math.floor(x / T), Math.floor(y / T))) {
        c.globalAlpha = 0.25; rect(c, 'ink', x - 10, y, 20, 2); c.globalAlpha = 1;
        rect(c, 'ink', x - 10, y - 7, 20, 7); rect(c, 'wood', x - 9, y - 6, 18, 5); rect(c, 'wood3', x - 9, y - 6, 18, 1);
        rect(c, 'wood2', x - 7, y - 5, 14, 2); rect(c, 'wood3', x - 1, y - 5, 2, 2);
        return;
      }
      const b = Math.round(Math.sin(t * 1.6 + x) * 1);
      rect(c, 'sea', x - 11, y - 1, 22, 2);
      rect(c, 'ink', x - 10, y - 7 + b, 20, 7); rect(c, 'wood', x - 9, y - 6 + b, 18, 5); rect(c, 'wood3', x - 9, y - 6 + b, 18, 1);
      rect(c, 'wood2', x - 7, y - 5 + b, 14, 2); rect(c, 'wood3', x - 1, y - 5 + b, 2, 2);
      rect(c, 'foam', x - 12, y + b, 3, 1); rect(c, 'foam', x + 9, y - b, 3, 1);
    },
    buoy(c, x, y, o, t) {
      if (map.isLand(Math.floor(x / T), Math.floor(y / T))) { // on land: still, no foam
        rect(c, 'ink', x - 3, y - 7, 6, 7); rect(c, 'ember', x - 2, y - 6, 4, 5); rect(c, 'white', x - 2, y - 4, 4, 1);
        return;
      }
      const b = Math.round(Math.sin(t * 2 + x) * 1);
      rect(c, 'ink', x - 3, y - 7 + b, 6, 7); rect(c, 'ember', x - 2, y - 6 + b, 4, 5); rect(c, 'white', x - 2, y - 4 + b, 4, 1);
      rect(c, 'foam', x - 4, y + b, 8, 1);
    },
    netrack(c, x, y) {
      rect(c, 'wood2', x - 9, y - 14, 2, 14); rect(c, 'wood2', x + 7, y - 14, 2, 14); rect(c, 'wood2', x - 9, y - 14, 18, 1);
      for (let yy = -13; yy < -3; yy++) for (let xx = -7; xx < 7; xx++) if ((xx + yy) % 3 === 0 || (xx - yy) % 3 === 0) px(c, 'sand2', x + xx, y + yy);
    },
    plankpile(c, x, y) {
      for (let i = 0; i < 4; i++) { rect(c, 'ink', x - 10 + i, y - 3 - i * 3, 20, 3); rect(c, i % 2 ? 'wood3' : 'wood', x - 9 + i, y - 2 - i * 3, 18, 2); }
    },
    sawhorse(c, x, y) {
      rect(c, 'wood2', x - 6, y - 7, 1, 7); rect(c, 'wood2', x + 5, y - 7, 1, 7); rect(c, 'ink', x - 8, y - 9, 16, 3); rect(c, 'wood3', x - 7, y - 8, 14, 1);
    },
    bench(c, x, y) {
      rect(c, 'ink', x - 8, y - 6, 16, 3); rect(c, 'wood3', x - 7, y - 5, 14, 1); rect(c, 'wood2', x - 6, y - 3, 1, 3); rect(c, 'wood2', x + 5, y - 3, 1, 3);
    },
    board(c, x, y, o, t, L, world) {
      rect(c, 'ink', x - 12, y - 22, 2, 22); rect(c, 'ink', x + 10, y - 22, 2, 22);
      rect(c, 'wood2', x - 11, y - 22, 1, 22); rect(c, 'wood2', x + 11, y - 22, 1, 22);
      rect(c, 'ink', x - 14, y - 26, 28, 16); rect(c, 'wood', x - 13, y - 25, 26, 14); rect(c, 'wood2', x - 14, y - 27, 28, 2);
      const n = Math.min(14, (world.villagers || []).length + 3);
      for (let i = 0; i < n; i++) {
        const r = C.rng(i + 7);
        rect(c, i % 3 ? 'cream' : 'white', x - 12 + (i % 7) * 3.6, y - 24 + Math.floor(i / 7) * 6 + Math.floor(r() * 2), 3, 4);
      }
    },
    // A wooden sign a viewer asked for. o.text is shown on the website; here it is suggested by
    // short pen strokes (pixel text this small would not be readable). o.color tints the board.
    // Redesigned 2026-11-14 (the user: "they look like big billboards"; they were 21x12 boards on a
    // 16 px pole, bigger than a villager): now a small board at chest height, in one of three shapes
    // picked per sign (a two-plank board, an arrow pointing the way, a board hanging from an arm),
    // with nails, a seam and a tuft of grass at the foot of the post.
    sign(c, x, y, o) {
      const r = C.rng(C.hashStr(o.text || o.name || 'sign'));
      const [b1, b2] = o.color ? LH.fam(o.color, 'tan') : ['wood3', 'wood'];
      const kind = Math.floor(r() * 3), dir = r() < 0.5 ? -1 : 1;
      const cells = new Set(), key = (a, b) => a + ',' + b;
      const fill = (x0, y0, w, h) => { for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) cells.add(key(xx, yy)); };
      let top, x0, x1; // the board's first row and its inner left/right edge (for the pen strokes)
      if (kind === 2) { // hanging from an arm on a taller post
        rect(c, 'ink', x - 1, y - 19, 3, 19); rect(c, 'wood2', x, y - 19, 1, 19);
        const ax = dir > 0 ? x + 1 : x - 9;
        rect(c, 'ink', ax, y - 20, 9, 3); rect(c, 'wood2', ax, y - 19, 8 + (dir > 0 ? 0 : 1), 1);
        x0 = dir > 0 ? x + 2 : x - 9; x1 = x0 + 7; top = y - 14;
        px(c, 'stone2', x0 + 1, y - 16); px(c, 'stone2', x1 - 1, y - 16); px(c, 'stone2', x0 + 1, y - 15); px(c, 'stone2', x1 - 1, y - 15);
        fill(x0, top, 8, 5); cells.delete(key(x0, top + 4)); cells.delete(key(x1, top + 4));
      } else {
        rect(c, 'ink', x - 1, y - 11, 3, 11); rect(c, 'wood2', x, y - 11, 1, 11);
        top = y - 16; x0 = x - 6; x1 = x + 6;
        fill(x0, top, 13, 6);
        if (kind === 1) { // an arrow: one end pointed
          const tip = dir > 0 ? x1 + 1 : x0 - 1;
          for (let i = 0; i < 6; i++) { const len = [0, 1, 2, 2, 1, 0][i]; for (let k = 0; k < len; k++) cells.add(key(tip + dir * k, top + i)); }
          cells.delete(key(dir > 0 ? x0 : x1, top)); cells.delete(key(dir > 0 ? x0 : x1, top + 5));
        } else { cells.delete(key(x0, top)); cells.delete(key(x1, top)); cells.delete(key(x0, top + 5)); cells.delete(key(x1, top + 5)); }
      }
      // ink outline round the board, then the wood: a seam between two planks and a darker bottom edge
      for (const k of cells) { const [a, b] = k.split(',').map(Number); for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!cells.has(key(a + sx, b + sy))) px(c, 'ink', a + sx, b + sy); }
      const rows = kind === 2 ? 5 : 6;
      for (const k of cells) { const [a, b] = k.split(',').map(Number); const row = b - top; px(c, row === rows - 1 || (kind !== 2 && row === 3) ? b2 : b1, a, b); }
      // nails and the pen strokes (one or two short lines of "writing")
      px(c, 'ink', x0 + 1, top + 1); px(c, 'ink', x1 - 1, top + 1);
      const lines = kind === 2 ? [top + 2] : [top + 1, top + 4];
      for (const ly of lines) {
        let xx = x0 + (ly === top + 1 ? 3 : 2); const xe = x1 - (ly === top + 1 ? 3 : 2);
        while (xx < xe) { const len = 1 + Math.floor(r() * 3); rect(c, 'wood4', xx, ly, Math.min(len, xe - xx), 1); xx += len + 1; }
      }
      // grass at the foot of the post
      px(c, 'moss', x - 2, y - 1); px(c, 'moss2', x - 2, y - 2); px(c, 'moss', x + 2, y - 1); px(c, 'grass', x + 3, y - 2);
    },
    // A flag a viewer asked for: o.color (and o.color2) from the colour families, o.pattern plain,
    // stripes, half, cross or dot. The cloth waves.
    flag(c, x, y, o, t) {
      rect(c, 'ink', x - 1, y - 30, 3, 30); rect(c, 'stone3', x, y - 30, 1, 30); px(c, 'gold', x, y - 31);
      const c1 = LH.fam(o.color || 'red')[0], c2 = LH.fam(o.color2 || 'white')[0];
      const pat = o.pattern || 'plain';
      for (let i = 0; i < 14; i++) {
        const wave = Math.round(Math.sin(t * 4 + i * 0.6 + x) * (i / 14) * 1.5);
        const top = y - 29 + wave;
        rect(c, 'ink', x + 2 + i, top - 1, 1, 11);
        for (let r = 0; r < 9; r++) {
          const second = pat === 'stripes' ? r >= 3 && r < 6 : pat === 'half' ? i >= 7 : pat === 'cross' ? r === 4 || i === 5 : pat === 'dot' ? (i - 6) ** 2 + (r - 4) ** 2 < 6 : false;
          px(c, second ? c2 : c1, x + 2 + i, top + r);
        }
      }
    },
    dock(c, x, y, o) {
      // x,y = top-left of the pier (world px), o.len in tiles, going north from the quay
      const len = (o.len || 4) * T;
      for (let yy = 0; yy < len; yy += 12) { rect(c, 'ink', x + 1, y - yy - 2, 3, 6); rect(c, 'ink', x + 20, y - yy - 2, 3, 6); rect(c, 'wood2', x + 2, y - yy - 2, 1, 6); rect(c, 'wood2', x + 21, y - yy - 2, 1, 6); }
      rect(c, 'ink', x, y - len, 24, len);
      for (let yy = 0; yy < len - 1; yy += 3) { rect(c, 'wood3', x + 1, y - len + 1 + yy, 22, 2); px(c, 'wood', x + 4 + ((yy * 7) % 15), y - len + 1 + yy); }
    },
    // ---- added 2026-11-14 (expansion run, viewers' ideas) ----
    // A horse, side on, facing east; its tail swishes and now and then it grazes. o.color (coat, a colour
    // family, default brown), o.color2 (mane and tail), o.saddle (a colour family: a saddle blanket).
    // o.hitched (set by the cart) keeps its head up.
    horse(c, x, y, o, t) {
      const [h1, h2] = o.color ? LH.fam(o.color, 'brown') : ['wood', 'wood2'];
      const mane = o.color2 ? LH.fam(o.color2, 'dark')[0] : 'wood4';
      const graze = !o.hitched && Math.floor(t * 0.4 + x * 0.13) % 3 === 0;
      const sw = Math.round(Math.sin(t * 3 + x) * 1);
      for (let i = 0; i < 7; i++) px(c, mane, x - 10 + (i > 3 ? sw : 0), y - 13 + i); // the tail
      for (const lx of [x - 7, x - 4, x + 3, x + 6]) { rect(c, 'ink', lx - 1, y - 8, 3, 8); rect(c, h2, lx, y - 7, 1, 6); }
      rect(c, 'ink', x - 9, y - 15, 18, 8); rect(c, h1, x - 8, y - 14, 16, 6); rect(c, h2, x - 8, y - 9, 16, 1);
      if (o.saddle) { rect(c, 'ink', x - 3, y - 16, 7, 4); rect(c, LH.fam(o.saddle, 'red')[0], x - 2, y - 15, 5, 2); }
      if (graze) {
        rect(c, 'ink', x + 6, y - 14, 5, 9); rect(c, h1, x + 7, y - 13, 3, 8); rect(c, mane, x + 6, y - 13, 1, 6);
        rect(c, 'ink', x + 8, y - 6, 7, 5); rect(c, h1, x + 9, y - 5, 5, 3); px(c, h2, x + 13, y - 3); px(c, 'ink', x + 10, y - 5);
        px(c, 'grass', x + 14, y - 1); px(c, 'moss', x + 12, y);
      } else {
        rect(c, 'ink', x + 5, y - 21, 5, 9); rect(c, h1, x + 6, y - 20, 3, 8); rect(c, mane, x + 5, y - 20, 1, 7);
        rect(c, 'ink', x + 7, y - 23, 8, 5); rect(c, h1, x + 8, y - 22, 6, 3); px(c, h2, x + 13, y - 20); px(c, 'ink', x + 9, y - 22);
        rect(c, 'ink', x + 7, y - 25, 2, 2);
      }
    },
    // A two-wheeled wooden cart. o.load: hay, logs, barrels or fish (default empty); o.horse: true hitches a
    // horse in front (o.horseColor, a colour family).
    cart(c, x, y, o, t) {
      if (o.horse) PROPS.horse(c, x + 21, y, { color: o.horseColor, hitched: true }, t);
      rect(c, 'wood2', x + 6, y - 11, 11, 1); rect(c, 'wood2', x + 6, y - 9, 11, 1); // the shafts
      const load = o.load || '';
      if (load === 'hay') { blob(c, 'gold', x - 2, y - 16, 8, 4); for (let i = 0; i < 6; i++) px(c, 'gold2', x - 8 + i * 3, y - 17 + (i % 2) * 2); }
      else if (load === 'logs') for (let i = 0; i < 3; i++) { const ly = y - 19 - (i === 1 ? 2 : 0), lx = x - 9 + i * 5; rect(c, 'ink', lx, ly, 6, 6); rect(c, 'wood3', lx + 1, ly + 1, 4, 4); px(c, 'wood', lx + 2, ly + 2); }
      else if (load === 'barrels') for (const bx of [x - 6, x + 2]) { rect(c, 'ink', bx - 3, y - 20, 7, 9); rect(c, 'wood', bx - 2, y - 19, 5, 8); rect(c, 'stone2', bx - 2, y - 17, 5, 1); }
      else if (load === 'fish') for (let i = 0; i < 4; i++) { const fx = x - 8 + i * 4, fy = y - 15 - (i % 2); rect(c, 'ink', fx, fy, 4, 3); px(c, 'fog', fx + 1, fy + 1); px(c, 'fog3', fx + 2, fy + 1); }
      rect(c, 'ink', x - 11, y - 13, 19, 6); rect(c, 'wood3', x - 10, y - 12, 17, 4); rect(c, 'wood', x - 10, y - 10, 17, 1); rect(c, 'wood2', x - 10, y - 9, 17, 1);
      for (const sx of [x - 11, x + 6]) rect(c, 'ink', sx, y - 17, 2, 5);
      const wx = x - 3, wy = y - 5; // the wheel
      for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2; px(c, 'ink', wx + Math.round(Math.cos(a) * 5), wy + Math.round(Math.sin(a) * 5)); px(c, 'wood2', wx + Math.round(Math.cos(a) * 4), wy + Math.round(Math.sin(a) * 4)); }
      for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 4 + 0.2; for (let r = -3; r <= 3; r++) px(c, 'wood', wx + Math.round(Math.cos(a) * r), wy + Math.round(Math.sin(a) * r)); }
      rect(c, 'ink', wx - 1, wy - 1, 3, 3); px(c, 'wood3', wx, wy);
    },
    // A shark (a water object, map.WATER_PROPS): a grey fin circling with its shadow under the water.
    // o.boat: true = tamed, pulling a rowboat on a rope. On land (onLand): a shark in a water tub.
    shark(c, x, y, o, t) {
      const fin = (fx, fy) => {
        px(c, 'ink', fx, fy - 7);
        for (let r = 0; r < 6; r++) { const w = 1 + Math.floor(r * 0.7); rect(c, 'ink', fx - 1, fy - 6 + r, w + 2, 1); rect(c, r > 3 ? 'stone2' : 'stone', fx, fy - 6 + r, w, 1); }
        px(c, 'stone3', fx, fy - 5);
      };
      if (map.isLand(Math.floor(x / T), Math.floor(y / T))) {
        rect(c, 'ink', x - 9, y - 8, 18, 8); rect(c, 'wood', x - 8, y - 6, 16, 5); rect(c, 'wood3', x - 8, y - 6, 1, 5); rect(c, 'stone2', x - 8, y - 4, 16, 1);
        rect(c, 'sea2', x - 8, y - 7, 16, 1);
        fin(x + Math.round(Math.sin(t * 1.5 + x) * 4), y - 7);
        return;
      }
      if (o.boat) {
        const b = Math.round(Math.sin(t * 2.2 + x) * 1);
        PROPS.rowboat(c, x - 10, y, {}, t);
        for (let i = 0; i <= 8; i++) px(c, 'sand2', x + 1 + i, y - 4 + Math.round(i * 0.3) + (i > 4 ? b : 0)); // the rope
        c.globalAlpha = 0.35; rect(c, 'night', x + 8, y - 1 + b, 16, 3); c.globalAlpha = 1;
        fin(x + 13, y + b);
        for (let i = 0; i < 4; i++) { px(c, 'foam', x + 7 - i * 2, y + 1 + b - (i % 2)); px(c, 'foam2', x + 18 + i, y + b); }
        return;
      }
      const a = t * 0.9 + x, sx = x + Math.round(Math.cos(a) * 8), sy = y + Math.round(Math.sin(a) * 2);
      c.globalAlpha = 0.35; rect(c, 'night', sx - 8, sy - 1, 16, 3); c.globalAlpha = 1;
      fin(sx, sy);
      rect(c, 'foam', sx - 2, sy + 1, 7, 1); px(c, 'foam2', sx - 3, sy); px(c, 'foam2', sx + 5, sy);
    },
    // A small bunker: a grassy mound with a stone front, a sturdy door (o.color) and an air pipe.
    bunker(c, x, y, o) {
      blob(c, 'moss2', x, y - 6, 12, 6); blob(c, 'moss', x - 2, y - 8, 8, 3, null); blob(c, 'pine', x + 3, y - 2, 8, 2, null);
      for (let i = 0; i < 6; i++) { px(c, 'grass', x - 9 + i * 4, y - 9 + (i % 3) * 2); px(c, 'grass', x - 9 + i * 4, y - 10 + (i % 3) * 2); }
      for (const sx of [x - 11, x + 8]) { rect(c, 'ink', sx, y - 4, 5, 4); rect(c, 'sand2', sx + 1, y - 3, 3, 2); } // sandbags
      rect(c, 'ink', x + 4, y - 15, 3, 7); rect(c, 'stone2', x + 5, y - 14, 1, 6); rect(c, 'ink', x + 3, y - 16, 5, 2); // the air pipe
      rect(c, 'ink', x - 6, y - 9, 11, 9); rect(c, 'stone', x - 5, y - 8, 9, 8); rect(c, 'stone3', x - 5, y - 8, 9, 1);
      rect(c, 'ink', x - 3, y - 6, 5, 6); rect(c, o.color ? LH.fam(o.color, 'grey')[0] : 'stone2', x - 2, y - 5, 3, 5); px(c, 'gold', x, y - 3);
    },
    // A food stall with a striped awning (o.color, default red) over a counter. o.food: shawarma (default: a
    // turning spit by a glowing grill), soup (a steaming pot) or fish (fish on a grill).
    foodstall(c, x, y, o, t, L) {
      const a1 = o.color ? LH.fam(o.color, 'red')[0] : 'ember';
      for (const p of [x - 11, x + 9]) { rect(c, 'ink', p, y - 22, 3, 22); rect(c, 'wood2', p + 1, y - 21, 1, 21); }
      const food = o.food || 'shawarma';
      if (food === 'soup') {
        rect(c, 'ink', x - 5, y - 15, 10, 7); rect(c, 'stone2', x - 4, y - 14, 8, 6); rect(c, 'lantern2', x - 4, y - 14, 8, 1);
        for (let i = 0; i < 3; i++) { const ph = (t * 0.7 + i / 3) % 1; px(c, i % 2 ? 'fog2' : 'fog', x - 2 + i * 2 + Math.round(Math.sin(ph * 6) * 1), y - 16 - Math.round(ph * 6)); }
      } else if (food === 'fish') {
        rect(c, 'ink', x - 7, y - 11, 14, 2);
        for (let i = 0; i < 3; i++) { rect(c, 'ink', x - 6 + i * 4, y - 14, 4, 3); px(c, 'fog', x - 5 + i * 4, y - 13); px(c, 'wood3', x - 4 + i * 4, y - 13); }
        px(c, Math.floor(t * 8) % 2 ? 'ember' : 'lantern', x - 2, y - 10);
      } else {
        rect(c, 'ink', x - 1, y - 21, 2, 3); px(c, 'stone3', x - 1, y - 21);
        for (let r = 0; r < 8; r++) { const hw = 3 - Math.floor(r / 3); rect(c, 'ink', x - hw - 1, y - 18 + r, hw * 2 + 2, 1); rect(c, (r + Math.floor(t * 4)) % 2 ? 'wood3' : 'lantern2', x - hw, y - 18 + r, hw * 2, 1); }
        rect(c, 'ink', x + 4, y - 19, 3, 10); rect(c, Math.floor(t * 6) % 2 ? 'ember' : 'lantern', x + 5, y - 18, 1, 8);
        if (L) L.push({ x: x + 5.5, y: y - 14, r: 10, kind: 'lamp' });
      }
      rect(c, 'ink', x - 12, y - 9, 24, 9); rect(c, 'wood', x - 11, y - 8, 22, 8); rect(c, 'wood3', x - 11, y - 8, 22, 1); rect(c, 'wood2', x - 11, y - 4, 22, 1);
      rect(c, 'cream', x - 9, y - 10, 3, 1); rect(c, 'cream', x + 6, y - 10, 3, 1);
      rect(c, 'ink', x - 13, y - 27, 26, 6);
      for (let i = 0; i < 24; i++) rect(c, Math.floor(i / 3) % 2 ? 'white' : a1, x - 12 + i, y - 26, 1, 4);
      for (let i = 0; i < 8; i++) { rect(c, 'ink', x - 12 + i * 3, y - 21, 3, 2); rect(c, i % 2 ? 'white' : a1, x - 11 + i * 3, y - 21, 1, 1); }
    },
    // ---- added 2026-11-18 (idea build) ----
    // A small stone commercial harbour for two boats (a water object, map.WATER_PROPS): seen from above, a
    // stone quay along the front with two arms and a middle pier round two berths; a boat moored in each
    // (bobbing, a rope to a bollard): a wheelhouse boat west, a cargo boat with crates and a furled sail
    // east. Crates and a barrel on the quay, a red and a green harbour light on the arm heads (lit at night).
    // o.boats: 0, 1 or 2 boats in their berths (default 2); o.color (a colour family) paints the hulls.
    stoneharbour(c, x, y, o, t, L) {
      const X = Math.round(x), Y = Math.round(y);
      const [h1, h2] = o.color ? LH.fam(o.color, 'brown') : ['wood', 'wood2'];
      const nb = o.boats == null ? 2 : Math.max(0, Math.min(2, Math.floor(o.boats)));
      const f = Math.floor(t * 3);
      // the basin water, a shade under the east side of each wall, a few ripples
      rect(c, 'sea2', X - 23, Y - 28, 46, 19);
      rect(c, 'sea', X - 22, Y - 28, 2, 18); rect(c, 'sea', X + 5, Y - 24, 2, 14);
      for (let i = 0; i < 6; i++) px(c, 'sea3', X - 18 + i * 7 + ((f + i) % 3), Y - 25 + ((i * 5 + f) % 12));
      // the boats (drawn before the walls, so the quay overlaps their sterns)
      const boat = (bx, k) => {
        const b = Math.round(Math.sin(t * 1.6 + X * 0.3 + k * 2.1) * 1), top = Y - 27 + b;
        for (let r = 0; r < 15; r++) {
          const hw = Math.min(5, 1 + r);
          rect(c, 'ink', bx - hw, top + r, hw * 2, 1);
          if (hw > 1) rect(c, h1, bx - hw + 1, top + r, hw * 2 - 2, 1);
          if (hw > 2 && r > 2) rect(c, 'wood3', bx - hw + 2, top + r, hw * 2 - 4, 1);
        }
        rect(c, 'ink', bx - 5, top + 15, 10, 1); rect(c, h2, bx - 4, top + 14, 8, 1);
        px(c, 'foam', bx - 6, top + 9 - b); px(c, 'foam', bx + 5, top + 11 - b); px(c, 'foam2', bx - 6, top + 12 - b);
        if (k === 0) { // a wheelhouse with a window
          rect(c, 'ink', bx - 3, top + 6, 6, 7); rect(c, 'white', bx - 2, top + 7, 4, 5); rect(c, 'stone3', bx - 2, top + 11, 4, 1);
          rect(c, 'ember', bx - 2, top + 7, 4, 1); rect(c, 'sea3', bx - 1, top + 9, 2, 1);
        } else { // cargo: two crates and a short mast with a furled sail
          for (const [cx, cy] of [[bx - 3, top + 9], [bx, top + 10]]) { rect(c, 'ink', cx, cy, 4, 4); rect(c, 'wood3', cx + 1, cy + 1, 2, 2); }
          rect(c, 'ink', bx - 1, top - 1, 3, 9); rect(c, 'wood2', bx, top, 1, 8);
          rect(c, 'ink', bx - 1, top + 3, 5, 3); rect(c, 'cream', bx, top + 4, 3, 1);
        }
        return b;
      };
      const bobs = [];
      if (nb >= 1) bobs[0] = boat(X - 14, 0);
      if (nb >= 2) bobs[1] = boat(X + 13, 1);
      // stone: an outline, a lighter top, a highlight on the west edge and block joints
      const slab = (x0, y0, w, h) => {
        rect(c, 'ink', x0 - 1, y0 - 1, w + 2, h + 2); rect(c, 'stone', x0, y0, w, h);
        rect(c, 'stone3', x0, y0, 1, h); rect(c, 'stone2', x0 + w - 1, y0, 1, h);
      };
      slab(X - 30, Y - 28, 7, 19); slab(X + 24, Y - 28, 7, 19); slab(X - 3, Y - 24, 7, 15); // the arms and the middle pier
      for (let yy = Y - 24; yy < Y - 10; yy += 5) { rect(c, 'stone2', X - 29, yy, 5, 1); rect(c, 'stone2', X + 25, yy, 5, 1); rect(c, 'stone2', X - 2, yy + 2, 5, 1); }
      slab(X - 31, Y - 31, 9, 4); slab(X + 23, Y - 31, 9, 4); // round arm heads
      rect(c, 'stone3', X - 30, Y - 31, 7, 1); rect(c, 'stone3', X + 24, Y - 31, 7, 1);
      // the front quay: top and the wall face above the water
      rect(c, 'ink', X - 31, Y - 10, 63, 11); rect(c, 'stone', X - 30, Y - 9, 61, 5); rect(c, 'stone3', X - 30, Y - 9, 61, 1);
      rect(c, 'stone2', X - 30, Y - 4, 61, 4);
      for (let i = 0; i < 10; i++) { px(c, 'ink', X - 28 + i * 6, Y - 4); px(c, 'ink', X - 28 + i * 6, Y - 3); px(c, 'ink', X - 25 + i * 6, Y - 2); px(c, 'ink', X - 25 + i * 6, Y - 1); }
      for (let i = 0; i < 12; i++) px(c, 'stone2', X - 27 + i * 5, Y - 7 + (i % 2));
      for (let i = 0; i < 16; i++) if ((i + f) % 4) px(c, i % 3 ? 'foam' : 'foam2', X - 31 + i * 4, Y + 1);
      // bollards and the mooring ropes
      for (const bx of [X - 17, X - 10, X + 9, X + 16]) { rect(c, 'ink', bx, Y - 9, 2, 3); px(c, 'stone3', bx, Y - 9); }
      if (nb >= 1) { const b = bobs[0]; px(c, 'sand2', X - 18, Y - 13 + b); px(c, 'sand2', X - 17, Y - 12 + b); px(c, 'sand2', X - 17, Y - 11); px(c, 'sand2', X - 17, Y - 10); }
      if (nb >= 2) { const b = bobs[1]; px(c, 'sand2', X + 17, Y - 13 + b); px(c, 'sand2', X + 17, Y - 12 + b); px(c, 'sand2', X + 17, Y - 11); px(c, 'sand2', X + 17, Y - 10); }
      // cargo on the quay: a barrel west, two crates east
      rect(c, 'ink', X - 29, Y - 13, 5, 7); rect(c, 'wood', X - 28, Y - 12, 3, 5); rect(c, 'stone2', X - 28, Y - 10, 3, 1); rect(c, 'wood3', X - 28, Y - 12, 1, 5);
      rect(c, 'ink', X + 21, Y - 13, 7, 7); rect(c, 'wood3', X + 22, Y - 12, 5, 5); rect(c, 'wood', X + 22, Y - 10, 5, 1);
      rect(c, 'ink', X + 24, Y - 18, 6, 6); rect(c, 'wood3', X + 25, Y - 17, 4, 4); px(c, 'wood', X + 26, Y - 15);
      // harbour lights on the arm heads: red west, green east (they stand on the heads, 1 px into the stone)
      for (const [lx, lc] of [[X - 29, 'ember'], [X + 25, 'moss']]) {
        rect(c, 'ink', lx, Y - 36, 5, 6); rect(c, 'white', lx + 1, Y - 32, 3, 2); rect(c, lc, lx + 1, Y - 35, 3, 2);
        if (L) L.push({ x: lx + 2.5, y: Y - 34, r: 10, kind: 'lamp' });
      }
      // surf on the outer walls and at the harbour mouth
      for (let i = 0; i < 4; i++) {
        const w = (f + i) % 2;
        px(c, 'foam', X - 33, Y - 26 + i * 5 + w); px(c, 'foam', X - 32, Y - 25 + i * 5 + w); px(c, 'foam', X + 32, Y - 24 + i * 5 - w); px(c, 'foam', X + 33, Y - 23 + i * 5 - w);
        px(c, i % 2 ? 'foam2' : 'foam', X - 20 + i * 12 + w, Y - 30);
      }
    },
  };
  // ---- added 2026-11-21 (expansion run, viewers' ideas) ----
  // A cast-iron furnace (the HVAC installer's showpiece for winter): a stove on short feet with a glowing
  // fire door (lit at night), a flue pipe with smoke and a coal scuttle. o.color (a colour family) paints the iron.
  PROPS.furnace = function (c, x, y, o, t, L) {
    const [b1, b2] = o.color ? LH.fam(o.color, 'grey') : ['stone2', 'stone'];
    rect(c, 'ink', x - 6, y - 3, 2, 3); rect(c, 'ink', x + 4, y - 3, 2, 3); // feet
    rect(c, 'ink', x + 1, y - 31, 5, 15); rect(c, 'stone2', x + 2, y - 30, 3, 14); rect(c, 'stone', x + 2, y - 30, 1, 14); // the flue
    rect(c, 'ink', x, y - 33, 7, 2);
    for (let i = 0; i < 3; i++) { const ph = (t * 0.6 + i / 3) % 1; px(c, i % 2 ? 'fog' : 'fog2', x + 3 + Math.round(Math.sin(ph * 6 + i) * 2), y - 35 - Math.round(ph * 12)); }
    rect(c, 'ink', x - 7, y - 16, 14, 13); rect(c, b1, x - 6, y - 15, 12, 11); rect(c, b2, x + 4, y - 15, 2, 11); // the body
    rect(c, 'ink', x - 8, y - 18, 16, 3); rect(c, 'stone3', x - 7, y - 17, 14, 1); // the top plate
    const f = Math.floor(t * 6) % 3;
    rect(c, 'ink', x - 4, y - 12, 8, 6); rect(c, f ? 'ember' : 'lantern', x - 3, y - 11, 6, 4); px(c, 'lanternhi', x - 2 + (f % 2), y - 9);
    rect(c, 'ink', x - 1, y - 11, 1, 4); rect(c, 'ink', x + 1, y - 11, 1, 4); // the grate bars
    rect(c, 'ink', x + 8, y - 5, 5, 5); rect(c, 'wood2', x + 9, y - 4, 3, 4); px(c, 'ink', x + 10, y - 6); px(c, 'ink', x + 9, y - 5); // coal scuttle
    if (L) L.push({ x: x + 0.5, y: y - 9, r: 12, kind: 'lamp' });
  };
  // Diving: a dive float with a red flag (a white stripe) bobbing on the water, bubbles rising beside it and
  // now and then a diver surfacing with a mask and a snorkel. o.color (a colour family) = the diver's hood.
  // A water object (map.WATER_PROPS); on land (onLand) the diving gear: a brass helmet on a crate.
  PROPS.diver = function (c, x, y, o, t) {
    const hood = o.color ? LH.fam(o.color, 'navy')[0] : 'sea';
    if (map.isLand(Math.floor(x / T), Math.floor(y / T))) {
      rect(c, 'ink', x - 6, y - 8, 12, 8); rect(c, 'wood3', x - 5, y - 7, 10, 7); rect(c, 'wood', x - 5, y - 4, 10, 1);
      blob(c, 'gold2', x, y - 13, 5, 5); rect(c, 'gold', x - 3, y - 17, 3, 2);
      rect(c, 'ink', x - 2, y - 15, 5, 4); rect(c, 'sea3', x - 1, y - 14, 3, 2); px(c, 'foam2', x - 1, y - 14);
      return;
    }
    const b = Math.round(Math.sin(t * 2 + x) * 1);
    rect(c, 'ink', x - 4, y - 5 + b, 8, 5); rect(c, 'white', x - 3, y - 4 + b, 6, 3); rect(c, 'foam', x - 5, y + b, 10, 1);
    rect(c, 'ink', x - 1, y - 18 + b, 1, 13);
    rect(c, 'ink', x, y - 18 + b, 9, 7); rect(c, 'ember', x + 1, y - 17 + b, 7, 5);
    for (let i = 0; i < 7; i++) px(c, 'white', x + 1 + i, y - 17 + b + Math.floor((i * 5) / 7));
    const cyc = (t * 0.25 + x * 0.01) % 1, dx = x - 13;
    if (cyc > 0.6) { // the diver comes up for air
      rect(c, 'ink', dx - 3, y - 7, 6, 7); rect(c, hood, dx - 2, y - 6, 4, 5);
      rect(c, 'ink', dx - 2, y - 5, 4, 2); rect(c, 'foam', dx - 1, y - 5, 2, 1);
      rect(c, 'gold', dx + 3, y - 10, 1, 6); px(c, 'ember', dx + 3, y - 11);
      rect(c, 'foam', dx - 5, y, 10, 1); px(c, 'foam2', dx - 6, y - 1); px(c, 'foam2', dx + 5, y - 1);
    } else for (let k = 0; k < 3; k++) { // bubbles from below
      const ph = (t * 0.9 + k / 3) % 1;
      px(c, k % 2 ? 'foam2' : 'foam', dx - 2 + k * 2, y - Math.round(ph * 3));
      if (ph > 0.7) px(c, 'foam', dx - 3 + k * 2, y);
    }
  };
  // Magic flowers from the wizard's woods: a patch of glowing flowers with sparkles drifting up (they glow
  // at night). o.color (a colour family) = the petals, alternating with pale foam petals.
  PROPS.magicflowers = function (c, x, y, o, t, L) {
    const p1 = o.color ? LH.fam(o.color, 'purple')[0] : 'plum', p2 = 'foam';
    const FL = [[-8, 4], [-5, 6], [-2, 5], [1, 7], [4, 5], [7, 6], [9, 4]];
    FL.forEach(([fx, h], k) => {
      const X = x + fx, Y = y - (k % 2);
      rect(c, 'moss2', X, Y - h, 1, h); px(c, 'moss', X + 1, Y - 2);
      const col = k % 2 ? p2 : p1;
      px(c, col, X - 1, Y - h - 1); px(c, col, X + 1, Y - h - 1); px(c, col, X, Y - h - 2); px(c, col, X, Y - h);
      px(c, Math.floor(t * 2 + k) % 2 ? 'lanternhi' : 'gold', X, Y - h - 1);
    });
    for (let k = 0; k < 4; k++) {
      const ph = (t * 0.7 + k / 4) % 1, sx = x - 8 + ((k * 5 + Math.floor(t * 0.7 + k / 4) * 3) % 18);
      if (ph < 0.9) px(c, ph < 0.5 ? 'lanternhi' : 'foam2', sx, y - 8 - Math.round(ph * 10));
    }
    px(c, 'grass', x - 10, y - 1); px(c, 'grass', x + 11, y - 1); px(c, 'moss', x - 4, y);
    if (L) L.push({ x: x + 0.5, y: y - 5, r: 14, kind: 'lamp' });
  };
  // A fruit tree: o.fruit "apple" (default, red) or "pear" (yellow-green); o.young: true = a sapling tied to a
  // stake (just planted), with a first fruit or two.
  PROPS.fruittree = function (c, x, y, o) {
    const pear = o.fruit === 'pear', fc = pear ? 'gold' : 'ember', fh = pear ? 'grass' : 'rose';
    if (o.young) {
      rect(c, 'ink', x + 3, y - 14, 2, 14); rect(c, 'wood3', x + 3, y - 13, 1, 13); // the stake
      rect(c, 'ink', x - 1, y - 10, 3, 10); rect(c, 'wood', x, y - 9, 1, 9);
      blob(c, 'moss', x, y - 13, 4, 3); px(c, 'grass', x - 2, y - 15); px(c, 'grass', x + 1, y - 14);
      px(c, 'sand2', x + 1, y - 6); px(c, 'sand2', x + 2, y - 6); // the tie
      px(c, fc, x - 2, y - 12); px(c, fc, x + 2, y - 11);
      px(c, 'wood2', x - 2, y); px(c, 'wood2', x + 2, y); px(c, 'wood4', x, y); // fresh earth
      return;
    }
    rect(c, 'ink', x - 2, y - 14, 5, 14); rect(c, 'wood', x - 1, y - 13, 3, 13); rect(c, 'wood2', x + 1, y - 13, 1, 13);
    blob(c, 'moss', x, y - 21, 9, 7); blob(c, 'grass', x - 2, y - 23, 5, 3, null); blob(c, 'moss2', x + 3, y - 18, 5, 3, null);
    for (const [dx, dy] of [[-6, -21], [-3, -17], [1, -25], [4, -20], [6, -24], [-1, -21], [3, -16]]) {
      if (pear) { px(c, fc, x + dx, y + dy); rect(c, fc, x + dx, y + dy + 1, 2, 2); px(c, 'gold2', x + dx + 1, y + dy + 2); }
      else { rect(c, fc, x + dx, y + dy, 2, 2); px(c, fh, x + dx, y + dy); }
    }
    px(c, fc, x + 5, y - 1); px(c, fc, x + 6, y - 1); // a fallen one in the grass
  };
  // A sheep, side on, facing east; now and then it grazes. o.color (a colour family) = the wool (default
  // white); o.shorn: true = freshly shorn (its wool went to the ship's sails), pale and thin.
  PROPS.sheep = function (c, x, y, o, t) {
    const [w1, w2] = o.color ? LH.fam(o.color, 'white') : ['white', 'stone3'];
    const graze = Math.floor(t * 0.5 + x * 0.17) % 3 === 0;
    for (const lx of [x - 5, x - 2, x + 2, x + 5]) rect(c, 'ink', lx, y - 5, 1, 5);
    if (o.shorn) { rect(c, 'ink', x - 7, y - 10, 14, 6); rect(c, 'cream', x - 6, y - 9, 12, 4); rect(c, 'sand2', x - 6, y - 6, 12, 1); px(c, 'cream', x - 8, y - 9); }
    else {
      blob(c, w1, x - 1, y - 9, 7, 4);
      for (let i = 0; i < 5; i++) { px(c, w2, x - 6 + i * 3, y - 7 + (i % 2)); px(c, w2, x - 5 + i * 3, y - 11 + (i % 2)); }
      px(c, w2, x - 9, y - 10);
    }
    if (graze) {
      rect(c, 'ink', x + 5, y - 7, 5, 5); rect(c, 'stone2', x + 6, y - 6, 3, 3); px(c, 'ink', x + 4, y - 7);
      px(c, 'grass', x + 10, y - 1); px(c, 'moss', x + 9, y);
    } else {
      rect(c, 'ink', x + 5, y - 14, 5, 6); rect(c, 'stone2', x + 6, y - 13, 3, 4); px(c, 'white', x + 8, y - 12);
      px(c, 'ink', x + 4, y - 13); px(c, 'stone2', x + 4, y - 12);
    }
  };
  // ---- added 2026-12-05 (idea build) ----
  // A wooden dock built at the shore: a rowboat with o.dock: true (in the water, not onLand) is moored beside
  // a plank walkway on posts that runs from the beach out to a wider landing, with a bollard and the mooring
  // rope, a coiled rope, a crate and a lantern post at the far corner (lit at night). The walkway goes to the
  // side where the water reaches furthest in. Rowboats without o.dock are drawn exactly as before.
  const rowboatPlain = PROPS.rowboat;
  PROPS.rowboat = function (c, x, y, o, t, L, world) {
    if (!o || !o.dock || map.isLand(Math.floor(x / T), Math.floor(y / T))) return rowboatPlain(c, x, y, o, t, L, world);
    const X = Math.round(x), Y = Math.round(y);
    const s = map.coastY(Math.floor((X + 16) / T)) >= map.coastY(Math.floor((X - 16) / T)) ? 1 : -1;
    const WL = s > 0 ? X + 12 : X - 20, HL = s > 0 ? X + 8 : X - 28; // walkway (9 wide) and landing (21 wide) left edges
    const yS = Math.max(map.coastY(Math.floor((WL + 4) / T)) * T + 5, Y + 4); // the walkway's foot, on the sand
    const wet = (qx, qy) => !map.isLand(Math.floor(qx / T), Math.floor(qy / T));
    const deck = (x0, y0, w, h) => { // planks across, dark gaps between them (like the founding piers)
      rect(c, 'ink', x0 - 1, y0 - 1, w + 2, h + 2);
      for (let k = 0; k < h - 1; k += 3) { rect(c, 'wood3', x0, y0 + k, w, 2); px(c, 'wood', x0 + 1 + ((k * 7) % (w - 2)), y0 + k); }
    };
    const post = (qx, qy, h) => {
      rect(c, 'ink', qx, qy, 3, h); rect(c, 'wood2', qx + 1, qy, 1, h - 1);
      if (wet(qx + 1, qy + h)) { px(c, 'foam', qx - 1, qy + h); px(c, (Math.floor(t * 3) + qx) % 2 ? 'foam' : 'foam2', qx + 3, qy + h); }
    };
    // the walkway on its posts, from the landing down to the beach
    for (let yy = Y - 10; yy < yS - 4; yy += 10) { post(WL - 3, yy, 5); post(WL + 9, yy, 5); }
    deck(WL, Y - 14, 9, yS - (Y - 14));
    // the landing: legs into the water, a dark front face, the plank top
    post(s > 0 ? HL + 14 : HL + 4, Y - 12, 6); post(s > 0 ? HL + 18 : HL, Y - 12, 6); // (beside the walkway, never on it)
    rect(c, 'ink', HL - 1, Y - 13, 23, 3); rect(c, 'wood4', HL, Y - 12, 21, 1);
    deck(HL, Y - 22, 21, 9);
    // on the landing: a bollard by the boat, a coiled rope, a crate, a lantern post at the far corner
    const BX = s > 0 ? HL + 2 : HL + 17, LX = s > 0 ? HL + 16 : HL, KX = s > 0 ? HL + 11 : HL + 5, RX = s > 0 ? HL + 7 : HL + 11;
    rect(c, 'ink', BX, Y - 19, 2, 4); px(c, 'stone3', BX, Y - 19);
    rect(c, 'sand2', RX, Y - 20, 3, 1); rect(c, 'sand2', RX, Y - 17, 3, 1); rect(c, 'sand2', RX - 1, Y - 19, 1, 2); rect(c, 'sand2', RX + 3, Y - 19, 1, 2); px(c, 'wood2', RX + 1, Y - 18);
    rect(c, 'ink', KX, Y - 21, 5, 5); rect(c, 'wood', KX + 1, Y - 20, 3, 3); px(c, 'wood3', KX + 1, Y - 20);
    rect(c, 'ink', LX + 1, Y - 32, 3, 16); rect(c, 'wood2', LX + 2, Y - 31, 1, 14);
    rect(c, 'ink', LX, Y - 36, 5, 5); rect(c, 'lantern', LX + 1, Y - 35, 3, 3); px(c, 'lanternhi', LX + 2, Y - 34);
    if (L) L.push({ x: LX + 2.5, y: Y - 34, r: 12, kind: 'lamp' });
    // the boat alongside, and its rope up to the bollard
    rowboatPlain(c, x, y, o, t, L, world);
    const b = Math.round(Math.sin(t * 1.6 + x) * 1), r0 = s > 0 ? X + 8 : X - 9;
    for (let i = 0; i <= 5; i++) px(c, 'sand2', Math.round(r0 + ((BX + 1 - r0) * i) / 5), Math.round(Y - 6 + b * (1 - i / 5) - 10 * (i / 5)));
  };

  // ---------------------------------------------------------------- landmarks
  function drawLighthouse(c, x, y, t, L) {
    // x,y = base centre
    rect(c, 'ink', x - 12, y - 4, 24, 5); rect(c, 'stone', x - 11, y - 3, 22, 3); rect(c, 'stone3', x - 11, y - 3, 22, 1);
    const H = 52;
    for (let i = 0; i < H; i++) {
      const w = Math.round(8 - (i / H) * 3);
      const band = Math.floor(i / 9) % 2 ? 'ember' : 'white';
      rect(c, 'ink', x - w - 1, y - 4 - i, w * 2 + 2, 1);
      rect(c, band, x - w, y - 4 - i, w * 2, 1);
      rect(c, band === 'white' ? 'stone3' : 'ember2', x + w - 3, y - 4 - i, 3, 1);
    }
    rect(c, 'ink', x - 3, y - 13, 6, 9); rect(c, 'wood2', x - 2, y - 12, 4, 8);
    rect(c, 'ink', x - 2, y - 30, 4, 5); rect(c, 'night', x - 1, y - 29, 2, 3);
    const top = y - 4 - H;
    rect(c, 'ink', x - 9, top - 2, 18, 3); rect(c, 'stone2', x - 8, top - 1, 16, 1);
    rect(c, 'ink', x - 6, top - 10, 12, 9); rect(c, 'lanternhi', x - 5, top - 9, 10, 7); rect(c, 'ink', x - 1, top - 9, 1, 7);
    for (let i = 0; i < 6; i++) rect(c, 'ink', x - 6 + i, top - 11 - i, 12 - i * 2, 1), rect(c, 'ember', x - 5 + i, top - 11 - i, Math.max(0, 10 - i * 2), 1);
    px(c, 'ink', x, top - 18);
    L.push({ x, y: top - 6, r: 26, kind: 'lighthouse' });
    return { lampX: x, lampY: top - 6 };
  }

  // The ship on its slipway, side view, bow to the east. x,y = stern end of the keel, bottom.
  // ---- landmarks (map.LANDMARKS): big story changes to the map. x0, y0 = top-left pixel of the
  // footprint (w x h tiles); drawn from the footprint's bottom edge up, so tall ones rise above it.
  // stage 0 = just found; 1+ = explored / in use (lights, tools); see the skill.
  function blob(c, col, cx, cy, rx, ry, outline = 'ink') { // filled pixel ellipse
    for (let yy = -ry; yy <= ry; yy++) {
      const hw = Math.round(rx * Math.sqrt(Math.max(0, 1 - (yy / ry) ** 2)));
      if (outline) rect(c, outline, cx - hw - 1, cy + yy, hw * 2 + 3, 1);
      rect(c, col, cx - hw, cy + yy, hw * 2 + 1, 1);
    }
  }
  const glow = (lights, x, y, r = 14) => { if (lights) lights.push({ x, y, r, kind: 'lamp' }); };
  const LANDMARK_DRAW = {
    cave(c, x0, y0, l, t, lights) {
      const cx = x0 + 24, by = y0 + 32;
      blob(c, 'stone2', cx, by - 14, 24, 16); blob(c, 'stone', cx - 4, by - 18, 17, 11, null);
      for (let i = 0; i < 14; i++) px(c, 'moss', cx - 14 + i * 2, by - 29 + (i % 3));
      rect(c, 'moss2', cx - 10, by - 30, 20, 2);
      for (let yy = 0; yy < 15; yy++) { const hw = Math.round(8 * Math.sqrt(1 - ((15 - yy) / 16) ** 2)) + 1; rect(c, 'ink', cx - hw, by - 16 + yy, hw * 2, 1); }
      rect(c, 'stone3', cx - 18, by - 22, 3, 2); rect(c, 'stone3', cx + 10, by - 26, 4, 2);
      if ((l.stage || 0) >= 1) { rect(c, 'wood2', cx + 11, by - 12, 1, 12); rect(c, 'lantern', cx + 10, by - 15, 3, 3); glow(lights, cx + 11, by - 14); }
      if ((l.stage || 0) >= 2) { rect(c, 'wood', cx - 10, by - 17, 2, 17); rect(c, 'wood', cx + 8, by - 17, 2, 17); rect(c, 'wood3', cx - 10, by - 18, 20, 2); }
      if ((l.stage || 0) >= 3) { const f = Math.floor(t * 2) % 2; px(c, f ? 'gold' : 'lanternhi', cx - 1, by - 8); glow(lights, cx, by - 8, 10); }
    },
    ruins(c, x0, y0, l, t, lights) {
      const by = y0 + 48;
      const wall = (x, y, w, h) => { rect(c, 'ink', x - 1, y - 1, w + 2, h + 1); rect(c, 'stone', x, y, w, h); for (let yy = y + 3; yy < y + h; yy += 4) rect(c, 'stone2', x, yy, w, 1); rect(c, 'stone3', x, y, w, 1); };
      wall(x0 + 2, by - 22, 14, 22); wall(x0 + 2, by - 30, 6, 8); wall(x0 + 30, by - 18, 16, 18); wall(x0 + 40, by - 26, 6, 8);
      wall(x0 + 16, by - 8, 14, 8);
      rect(c, 'ink', x0 + 18, by - 34, 12, 2); rect(c, 'stone3', x0 + 18, by - 35, 12, 1); wall(x0 + 18, by - 32, 3, 24); wall(x0 + 27, by - 32, 3, 10);
      for (let i = 0; i < 9; i++) { const r = C.h2(i, l.tileX, 91); rect(c, i % 2 ? 'stone2' : 'stone', x0 + 4 + Math.floor(r * 40), by - 3 + (i % 3), 3, 2); }
      for (let i = 0; i < 6; i++) px(c, 'moss', x0 + 4 + i * 7, by - 22 + (i % 3) * 4);
      if ((l.stage || 0) >= 1) { rect(c, 'wood2', x0 + 33, by - 34, 1, 16); rect(c, 'wood2', x0 + 43, by - 34, 1, 8); rect(c, 'wood3', x0 + 32, by - 34, 13, 1); }
      if ((l.stage || 0) >= 2) { rect(c, 'lantern', x0 + 22, by - 12, 3, 3); glow(lights, x0 + 23, by - 11); }
    },
    // Barold's cargo ship stuck on rocks, turned into a shop (2026-11-14, The Wreck Shop): a tilted hull,
    // broken mast with a torn sail, a striped awning over a counter cut into the side, a coin sign, nailed-shut
    // crates and a barrel. 1 a lamp on the awning and a lit counter; 2 a pennant on the mast; 3 bunting to the bow.
    wreckshop(c, x0, y0, l, t, lights) {
      const by = y0 + 48, st = l.stage || 0;
      blob(c, 'sand2', x0 + 24, by - 4, 25, 5, null); // wet sand under it
      const L = x0 + 1, R = x0 + 44, tops = {}, bots = {};
      for (let x = L; x <= R; x++) { // the hull, side on, tipped bow-up on the rocks
        const u = (x - L) / (R - L), top = Math.round(by - 27 - u * 9), base = by - 9 - u * 7;
        let bot = u > 0.55 ? base - ((u - 0.55) / 0.45) ** 1.6 * (base - top - 1) : base;
        if (u < 0.08) bot -= (0.08 - u) * 40;
        bot = Math.round(bot); tops[x] = top; bots[x] = bot;
        rect(c, 'ink', x, top - 1, 1, bot - top + 3);
        for (let y = top; y <= bot; y++) {
          const r = y - top, near = bot - y;
          rect(c, r < 2 ? 'wood3' : near < 2 ? 'wood4' : r % 4 === 1 ? 'wood2' : 'wood', x, y, 1, 1);
        }
        if ((x * 7) % 5 === 0 && bot - top > 4) px(c, 'moss', x, bot - 1); // weed and barnacles on the waterline
      }
      rect(c, 'ink', L - 1, tops[L], 1, bots[L] - tops[L] + 1);
      for (let i = 0; i < 7; i++) px(c, i < 6 ? 'wood2' : 'ink', R + 1 + i, tops[R] - 1 - Math.round(i * 0.6)); // the bowsprit
      for (const [hx, hy] of [[x0 + 6, by - 21], [x0 + 37, by - 28]]) { rect(c, 'ink', hx, hy, 3, 3); px(c, 'wood3', hx + 1, hy - 1); }
      rect(c, 'ink', x0 + 9, by - 13, 3, 2); px(c, 'ink', x0 + 10, by - 14); // a hole stove in by the rocks
      blob(c, 'stone', x0 + 38, by - 9, 8, 6); blob(c, 'stone2', x0 + 46, by - 5, 4, 3); // the rock it is stuck on, under the raised bow
      blob(c, 'stone2', x0 + 3, by - 4, 4, 3);
      px(c, 'stone3', x0 + 35, by - 13); px(c, 'stone3', x0 + 36, by - 13); px(c, 'stone3', x0 + 41, by - 11);
      // the broken mast leaning back, a spar and a torn sail
      const mb = tops[x0 + 25];
      for (let i = 0; i < 17; i++) { const mx = x0 + 25 - Math.round(i * 0.2); rect(c, 'ink', mx - 1, mb - 1 - i, 4, 1); rect(c, 'wood2', mx, mb - 1 - i, 2, 1); }
      const mt = mb - 18;
      px(c, 'ink', x0 + 21, mt); px(c, 'wood2', x0 + 22, mt + 1); // splintered top
      rect(c, 'ink', x0 + 15, mt + 3, 14, 3); rect(c, 'wood', x0 + 16, mt + 4, 12, 1);
      for (let r = 0; r < 8; r++) { const w = 10 - r - (r % 3 === 2 ? 2 : 0); rect(c, 'ink', x0 + 15, mt + 6 + r, w + 2, 1); rect(c, r % 3 ? 'cream' : 'fog2', x0 + 16, mt + 6 + r, w, 1); }
      // the shop: a hatch cut in the hull side with goods on a shelf and a counter, a striped awning over it
      rect(c, 'ink', x0 + 15, by - 26, 15, 9); rect(c, 'wood4', x0 + 16, by - 25, 13, 7); rect(c, 'wood2', x0 + 16, by - 22, 13, 1);
      const goods = ['teal', 'gold', 'rose', 'foam', 'lantern', 'plum'];
      for (let i = 0; i < 6; i++) rect(c, goods[i], x0 + 17 + i * 2, by - 25 + (i % 2), 1, 3 - (i % 2));
      rect(c, 'ink', x0 + 14, by - 18, 17, 3); rect(c, 'wood3', x0 + 15, by - 18, 15, 2);
      px(c, 'fog', x0 + 17, by - 19); px(c, 'fog', x0 + 18, by - 19); px(c, 'fog3', x0 + 19, by - 19); // a fish
      rect(c, 'teal', x0 + 23, by - 21, 1, 3); px(c, 'teal2', x0 + 23, by - 22); // a bottle
      rect(c, 'wood4', x0 + 26, by - 20, 2, 2); px(c, 'wood4', x0 + 28, by - 19); px(c, 'ember', x0 + 27, by - 21); // the boot (and its crab)
      for (let x = x0 + 13; x <= x0 + 31; x++) {
        const s = Math.floor((x - x0 - 13) / 3) % 2 ? 'cream' : 'ember';
        rect(c, 'ink', x, by - 31, 1, 5); rect(c, s, x, by - 30, 1, 3);
        if ((x - x0 - 13) % 3 === 1) { px(c, s, x, by - 27); px(c, 'ink', x, by - 26); }
      }
      // the shop sign on a post: a gold coin
      rect(c, 'ink', x0 + 31, by - 13, 3, 13); rect(c, 'wood2', x0 + 32, by - 13, 1, 12);
      rect(c, 'ink', x0 + 28, by - 19, 9, 7); rect(c, 'wood3', x0 + 29, by - 18, 7, 5);
      rect(c, 'gold', x0 + 31, by - 17, 3, 3); px(c, 'gold2', x0 + 33, by - 15);
      // crates from the hold, nailed shut, and a barrel
      const crate = (x, y, s) => { rect(c, 'ink', x - 1, y - 1, s + 2, s + 2); rect(c, 'wood', x, y, s, s); rect(c, 'wood3', x, y, s, 1);
        for (let k = 1; k < s - 1; k++) { px(c, 'wood2', x + k, y + k); px(c, 'wood2', x + s - 1 - k, y + k); }
        px(c, 'stone3', x, y); px(c, 'stone3', x + s - 1, y); px(c, 'stone3', x, y + s - 1); px(c, 'stone3', x + s - 1, y + s - 1); };
      crate(x0 + 4, by - 8, 6); crate(x0 + 11, by - 7, 5); crate(x0 + 6, by - 13, 5);
      rect(c, 'ink', x0 + 20, by - 9, 6, 8); rect(c, 'wood', x0 + 21, by - 8, 4, 6); rect(c, 'wood3', x0 + 21, by - 8, 1, 6);
      rect(c, 'stone2', x0 + 21, by - 7, 4, 1); rect(c, 'stone2', x0 + 21, by - 4, 4, 1);
      if (st >= 1) {
        rect(c, 'ink', x0 + 30, by - 27, 3, 4); rect(c, 'lantern', x0 + 31, by - 26, 1, 2); glow(lights, x0 + 31, by - 25, 12);
        glow(lights, x0 + 22, by - 22, 9);
      }
      if (st >= 2) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', x0 + 21, mt - 2, 1, 3); rect(c, 'ember', x0 + 22, mt - 2, 4, 1); rect(c, 'gold', x0 + 22, mt - 1 + w, 6, 1); }
      if (st >= 3) for (let i = 0; i <= 11; i++) { const x = x0 + 24 + i * 2, y = mt + 3 + Math.round(i * 1.2 + Math.sin(i / 11 * Math.PI) * 3); px(c, ['rose', 'gold', 'teal'][i % 3], x, y); }
    },
    stones(c, x0, y0, l, t, lights) {
      const cx = x0 + 24, cy = y0 + 30;
      blob(c, 'moss2', cx, cy, 20, 9, null);
      const lit = (l.stage || 0) >= 1;
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + 0.4, sx = Math.round(cx + Math.cos(a) * 18), sy = Math.round(cy + Math.sin(a) * 8);
        const h = 10 + (i % 3) * 3;
        rect(c, 'ink', sx - 3, sy - h - 1, 6, h + 1); rect(c, 'stone', sx - 2, sy - h, 4, h); rect(c, 'stone3', sx - 2, sy - h, 1, h);
        if (lit) { px(c, Math.sin(t * 2 + i) > 0 ? 'sea3' : 'foam', sx, sy - h + 3); }
      }
      rect(c, 'ink', cx - 6, cy - 3, 12, 5); rect(c, 'stone2', cx - 5, cy - 2, 10, 3);
      if (lit) glow(lights, cx, cy - 6, 18);
    },
    mine(c, x0, y0, l, t, lights) {
      const cx = x0 + 16, by = y0 + 32;
      blob(c, 'stone2', cx, by - 10, 17, 12); blob(c, 'stone', cx - 3, by - 13, 11, 7, null);
      rect(c, 'ink', cx - 7, by - 16, 14, 16);
      rect(c, 'wood', cx - 9, by - 18, 3, 18); rect(c, 'wood', cx + 6, by - 18, 3, 18); rect(c, 'wood3', cx - 10, by - 20, 20, 3);
      rect(c, 'stone3', cx - 5, by - 2, 1, 4); rect(c, 'stone3', cx + 4, by - 2, 1, 4);
      for (let i = 0; i < 3; i++) rect(c, 'wood2', cx - 6, by - 1 + i * 2, 12, 1);
      if ((l.stage || 0) >= 1) { rect(c, 'ink', cx + 10, by - 6, 9, 6); rect(c, 'stone2', cx + 11, by - 5, 7, 3); rect(c, 'stone3', cx + 11, by - 7, 7, 2); }
      if ((l.stage || 0) >= 2) { rect(c, 'lantern', cx - 1, by - 22, 3, 3); glow(lights, cx, by - 21); }
      if ((l.stage || 0) >= 3) { rect(c, 'ink', cx - 5, by - 8, 10, 6); rect(c, 'stone2', cx - 4, by - 7, 8, 4); rect(c, 'stone', cx - 4, by - 7, 8, 1); rect(c, 'ink', cx - 4, by - 2, 2, 2); rect(c, 'ink', cx + 2, by - 2, 2, 2); px(c, 'stone3', cx - 3, by - 9); px(c, 'gold', cx - 1, by - 9); px(c, 'stone3', cx + 1, by - 10); px(c, Math.floor(t * 3) % 2 ? 'lanternhi' : 'gold', cx + 2, by - 9); for (let i = 0; i < 9; i++) px(c, 'wood3', cx - 13 + Math.floor(i / 3), by - 1 - i); rect(c, 'ink', cx - 14, by - 12, 7, 2); rect(c, 'stone3', cx - 13, by - 12, 5, 1); } // added 2026-11-21: stage 3 a mine cart of ore on the rails and a pickaxe at the entrance
    },
    tower(c, x0, y0, l, t, lights) {
      const cx = x0 + 16, by = y0 + 30;
      rect(c, 'ink', cx - 11, by - 52, 22, 52); rect(c, 'stone', cx - 10, by - 51, 20, 51); rect(c, 'stone3', cx - 10, by - 51, 3, 51); rect(c, 'stone2', cx + 6, by - 51, 4, 51);
      for (let yy = by - 47; yy < by; yy += 6) rect(c, 'stone2', cx - 10, yy, 20, 1);
      for (let i = 0; i < 5; i++) rect(c, 'night', cx - 10 + i * 4 + (i % 2), by - 55 + (i % 3) * 2, 3, 4 + (i % 2) * 3); // broken top
      rect(c, 'ink', cx - 3, by - 38, 6, 8); rect(c, 'ink', cx - 3, by - 10, 6, 10);
      if ((l.stage || 0) >= 1) { rect(c, 'lanternhi', cx - 2, by - 37, 4, 6); glow(lights, cx, by - 34, 16); }
      for (let i = 0; i < 4; i++) px(c, 'moss', cx - 9 + i * 5, by - 20 + i * 3);
    },
    shrine(c, x0, y0, l, t, lights) {
      const cx = x0 + 16, by = y0 + 30;
      rect(c, 'ink', cx - 11, by - 5, 22, 5); rect(c, 'stone2', cx - 10, by - 4, 20, 3);
      rect(c, 'ink', cx - 7, by - 18, 14, 13); rect(c, 'stone', cx - 6, by - 17, 12, 12); rect(c, 'ink', cx - 3, by - 13, 6, 8);
      for (let r = 0; r < 6; r++) { rect(c, 'ink', cx - 10 + r, by - 24 + r, 20 - r * 2, 1); } rect(c, 'ember2', cx - 9, by - 23, 18, 4);
      const f = Math.floor(t * 6) % 2;
      px(c, f ? 'lanternhi' : 'gold', cx, by - 10); px(c, 'cream', cx, by - 9); glow(lights, cx, by - 10, (l.stage || 0) >= 1 ? 18 : 10);
      if ((l.stage || 0) >= 1) for (let i = 0; i < 3; i++) px(c, ['rose', 'gold', 'white'][i], cx - 8 + i * 8, by - 6);
    },
    pond(c, x0, y0, l, t) {
      const cx = x0 + 24, cy = y0 + 18;
      blob(c, 'sea2', cx, cy, 22, 10, 'sand2'); blob(c, 'sea', cx + 2, cy + 2, 14, 5, null);
      const r = Math.floor(t * 1.5) % 6; rect(c, 'sea3', cx - 6 + r, cy - 3, 4, 1); rect(c, 'foam', cx + 6 - r, cy + 3, 3, 1);
      for (let i = 0; i < 5; i++) { rect(c, 'moss2', x0 + 2 + i * 2, cy - 4 - (i % 2) * 2, 1, 6); px(c, 'wood2', x0 + 2 + i * 2, cy - 5 - (i % 2) * 2); }
      if ((l.stage || 0) >= 1) { rect(c, 'wood', cx + 12, cy - 2, 12, 3); rect(c, 'wood2', cx + 12, cy + 1, 1, 4); rect(c, 'wood2', cx + 22, cy + 1, 1, 4); }
    },
    garden(c, x0, y0, l, t) {
      const by = y0 + 30;
      rect(c, 'wood2', x0 + 1, by - 22, 46, 1); rect(c, 'wood2', x0 + 1, by - 2, 46, 1);
      for (let x = x0 + 1; x <= x0 + 46; x += 5) rect(c, 'wood', x, by - 24, 1, 24);
      for (let row = 0; row < 3; row++) {
        rect(c, 'wood4', x0 + 4, by - 19 + row * 6, 40, 3);
        for (let i = 0; i < 9; i++) { const k = (i + row + (l.stage || 0)) % 4; px(c, 'moss', x0 + 6 + i * 4, by - 20 + row * 6); px(c, ['rose', 'gold', 'white', 'ember'][k], x0 + 6 + i * 4, by - 21 + row * 6); }
      }
      // added 2026-12-14 (idea build, idea UgzADlr2IzrTxEhOHhV4AaABAg: a seed-planting robot for the farmers, built by Wolf):
      // stages 4-6 = the robot's garden (no village has a garden landmark, so nothing old changes). 4 Cosi, a friendly scrap
      // robot on tracks (grey box body with a blinking chest light, a head with two lit eyes and a smile turned the way it
      // rolls, a blinking antenna, a seed hopper on its back), rolls up and down the front row dropping seeds into the soil;
      // 5 three seed sacks by the east fence; 6 a small yellow helper robot with a watering spout works the middle row.
      if ((l.stage || 0) >= 4) {
        const st = l.stage, lights = arguments[5], gl = (x, y, r) => { if (lights) glow(lights, x, y, r); };
        const u = (t * 0.22) % 2, p = u < 1 ? u : 2 - u, dir = u < 1 ? 1 : -1;
        if (st >= 5) for (const [sx, sy] of [[x0 + 37, by - 3], [x0 + 42, by - 3], [x0 + 39, by - 8]]) {
          rect(c, 'ink', sx, sy - 7, 5, 7); rect(c, 'sand2', sx + 1, sy - 6, 3, 5); rect(c, 'cream', sx + 1, sy - 6, 1, 4);
          px(c, 'wood2', sx + 2, sy - 8); px(c, 'moss', sx + 2, sy - 4); px(c, 'moss2', sx + 3, sy - 4);
        }
        if (st >= 6) { // the helper, one row further back, rolling the other way
          const hd = -dir, hx = x0 + 10 + Math.round((1 - p) * 18), hy = by - 10;
          const sp = hd > 0 ? hx + 6 : hx - 1;
          rect(c, 'ink', sp, hy - 6, 2, 2);
          for (let i = 0; i < 2; i++) { const ph = (t * 1.8 + i / 2) % 1; px(c, 'sea3', sp + (hd > 0 ? 1 : 0) + hd * Math.round(ph * 2), hy - 4 + Math.round(ph * 3)); }
          rect(c, 'ink', hx, hy - 3, 7, 3); rect(c, 'stone2', hx + 1, hy - 2, 5, 1);
          rect(c, 'ink', hx + 1, hy - 8, 5, 6); rect(c, 'gold', hx + 2, hy - 7, 3, 4); rect(c, 'gold2', hx + 2, hy - 4, 3, 1);
          rect(c, 'ink', hx + 1, hy - 12, 5, 5); rect(c, 'gold', hx + 2, hy - 11, 3, 3);
          px(c, 'sea3', hx + 2, hy - 10); px(c, 'sea3', hx + 4, hy - 10); gl(hx + 3, hy - 10, 5);
          px(c, 'ink', hx + 3, hy - 13); px(c, Math.floor(t * 3 + 1) % 2 ? 'ember' : 'ember2', hx + 3, hy - 14);
        }
        const rx = x0 + 8 + Math.round(p * 16), fy = by - 4, bx = dir > 0 ? rx - 2 : rx + 9;
        for (let i = 0; i < 3; i++) { const ph = (t * 1.5 + i / 3) % 1; px(c, 'wood2', bx + (dir > 0 ? 1 : 2), fy - 6 + Math.round(ph * 3)); } // seeds falling
        rect(c, 'ink', bx, fy - 13, 4, 7); rect(c, 'sand2', bx + 1, fy - 12, 2, 5); px(c, 'wood2', bx + 1, fy - 12); px(c, 'gold', bx + 2, fy - 12); // seed hopper
        rect(c, 'ink', rx, fy - 4, 11, 4); rect(c, 'stone2', rx + 1, fy - 3, 9, 2); // tracks
        for (let i = 0; i < 3; i++) px(c, 'stone3', rx + 1 + (((i * 3 + Math.floor(t * 6) * dir) % 9) + 9) % 9, fy - 3);
        rect(c, 'ink', rx + 1, fy - 12, 9, 9); rect(c, 'stone3', rx + 2, fy - 11, 7, 7); rect(c, 'stone', rx + 2, fy - 6, 7, 2); // body
        rect(c, 'ink', rx + 4, fy - 10, 3, 3); px(c, Math.floor(t * 2) % 2 ? 'moss' : 'gold', rx + 5, fy - 9); // chest light
        px(c, 'ink', rx + 5, fy - 13);
        rect(c, 'ink', rx + 2, fy - 19, 7, 6); rect(c, 'stone3', rx + 3, fy - 18, 5, 4); // head
        const ex = dir > 0 ? rx + 5 : rx + 3;
        px(c, 'sea3', ex, fy - 17); px(c, 'sea3', ex + 2, fy - 17); gl(ex + 1, fy - 17, 6);
        px(c, 'ink', ex, fy - 16); px(c, 'ink', ex + 1, fy - 15); px(c, 'ink', ex + 2, fy - 16); // a smile
        rect(c, 'ink', rx + 5, fy - 22, 1, 3);
        const blink = Math.floor(t * 3) % 2; px(c, blink ? 'lanternhi' : 'ember', rx + 5, fy - 23); if (blink) gl(rx + 5, fy - 23, 6);
      }
    },
    campfire(c, x0, y0, l, t, lights) {
      const cx = x0 + 16, cy = y0 + 22;
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; rect(c, 'stone', Math.round(cx + Math.cos(a) * 6) - 1, Math.round(cy + Math.sin(a) * 3) - 1, 3, 2); }
      const f = Math.floor(t * 8) % 3;
      rect(c, 'ember', cx - 2, cy - 4 - f, 5, 4 + f); rect(c, 'lantern', cx - 1, cy - 6 - f, 3, 5); px(c, 'lanternhi', cx, cy - 7 - (f % 2));
      glow(lights, cx, cy - 4, 22);
      rect(c, 'ink', cx - 15, cy + 3, 9, 4); rect(c, 'wood', cx - 14, cy + 4, 7, 2); rect(c, 'ink', cx + 6, cy - 9, 9, 4); rect(c, 'wood', cx + 7, cy - 8, 7, 2);
      if ((l.stage || 0) >= 1) { rect(c, 'ink', cx + 7, cy + 3, 9, 4); rect(c, 'wood', cx + 8, cy + 4, 7, 2); }
      // added 2026-12-12 (expansion run, idea 18103718681377772: a yearly Twigs Day supper for the whole village): stages
      // 4-6 set a long feast table behind the fire. 4 the table under a white cloth with plates, and a high-backed plum
      // chair with a gold star at the east end for the guest of honour; 5 the supper on it (a loaf, a wheel of cheese, a
      // roast chicken that steams, apples, a pear and nuts); 6 three candles flicker on it and a string of lanterns runs
      // from the banner pole to the guest's chair.
      if ((l.stage || 0) >= 4) {
        const st = l.stage, ty = cy - 17;
        rect(c, 'ink', cx + 16, ty - 8, 4, 15); rect(c, 'plum', cx + 17, ty - 7, 2, 13); rect(c, 'plum2', cx + 18, ty - 7, 1, 13); px(c, 'gold', cx + 17, ty - 6); px(c, 'gold2', cx + 18, ty - 6);
        rect(c, 'ink', cx + 14, ty + 1, 5, 3); rect(c, 'plum', cx + 15, ty + 2, 3, 1); rect(c, 'wood2', cx + 15, ty + 4, 1, 3);
        rect(c, 'ink', cx - 14, ty - 2, 29, 7); rect(c, 'white', cx - 13, ty - 1, 27, 3); rect(c, 'cream', cx - 13, ty + 2, 27, 2);
        for (const lx of [cx - 12, cx + 12]) { rect(c, 'ink', lx - 1, ty + 5, 3, 3); rect(c, 'wood2', lx, ty + 5, 1, 3); }
        for (let i = 0; i < 5; i++) rect(c, 'stone3', cx - 11 + i * 5, ty, 2, 1);
        if (st >= 5) {
          rect(c, 'ink', cx - 12, ty - 3, 6, 3); rect(c, 'wood3', cx - 11, ty - 2, 4, 2); px(c, 'gold', cx - 10, ty - 2); // a loaf
          rect(c, 'ink', cx - 5, ty - 3, 5, 3); rect(c, 'gold', cx - 4, ty - 2, 3, 2); px(c, 'gold2', cx - 2, ty - 1); // cheese
          rect(c, 'ink', cx, ty - 4, 7, 4); rect(c, 'wood3', cx + 1, ty - 3, 5, 2); rect(c, 'wood', cx + 2, ty - 2, 3, 1); px(c, 'cream', cx, ty - 5); px(c, 'cream', cx + 6, ty - 5); // roast chicken
          for (let i = 0; i < 2; i++) { const ph = (t * 0.7 + i / 2) % 1; px(c, 'fog2', cx + 3 + Math.round(Math.sin(ph * 6 + i)), ty - 6 - Math.round(ph * 5)); }
          px(c, 'ember', cx + 8, ty - 1); px(c, 'ember', cx + 9, ty - 2); px(c, 'ember2', cx + 9, ty - 1); px(c, 'gold', cx + 10, ty - 2); px(c, 'moss', cx + 10, ty - 3); // apples, a pear
          px(c, 'wood2', cx + 12, ty - 1); px(c, 'wood', cx + 13, ty - 1); px(c, 'wood2', cx + 12, ty - 2); // nuts
        }
        if (st >= 6) {
          for (const [k, x] of [[0, cx - 13], [1, cx - 6], [2, cx + 7]]) { rect(c, 'white', x, ty - 4, 1, 3); px(c, Math.floor(t * 5 + k) % 2 ? 'lanternhi' : 'lantern', x, ty - 5); glow(lights, x, ty - 5, 8); }
          const xa = x0 - 4, ya = y0 + 6, xb = cx + 17, yb = ty - 9, n = xb - xa;
          for (let k = 0; k <= n; k++) {
            const x = xa + k, y = Math.round(ya + (yb - ya) * k / n + Math.sin(k / n * Math.PI) * 4);
            if (k % 6 === 3) { px(c, 'lanternhi', x, y + 1); glow(lights, x, y + 1, 6); } else px(c, 'ink', x, y);
          }
        }
      }
    },
    pit(c, x0, y0, l, t, lights) {
      const cx = x0 + 16, cy = y0 + 18;
      blob(c, 'wood4', cx, cy, 13, 8, 'stone2'); blob(c, 'ink', cx, cy + 1, 9, 5, null);
      for (let i = 0; i < 7; i++) rect(c, i % 2 ? 'stone' : 'stone2', cx - 14 + i * 4, cy + 7 + (i % 2), 3, 2);
      if ((l.stage || 0) >= 1) { rect(c, 'wood', cx + 2, cy - 10, 1, 14); rect(c, 'wood', cx + 6, cy - 10, 1, 14); for (let yy = cy - 8; yy < cy + 4; yy += 3) rect(c, 'wood3', cx + 2, yy, 5, 1); }
      if ((l.stage || 0) >= 2) { rect(c, 'lantern', cx - 2, cy - 1, 2, 2); glow(lights, cx - 1, cy, 10); }
      // added 2026-11-30 (idea build, UgzODYmvkz7p1HRVs3Z4AaABAg): stages 4-6 turn the pit into the rats' sewers (Mist, the
      // Rat Czar). 4 a brick tunnel mouth in the back wall with water trickling out, a grey rat on the front rim and one on
      // top of the arch; 5 a round iron manhole cover in front with a third rat sitting on it; 6 the rat on the arch wears a
      // gold crown and a wedge of cheese waits on the rim.
      if ((l.stage || 0) >= 4) {
        const st = l.stage, ax = cx - 7, yb = cy - 2;
        const rat = (x, y, dir, move, crown, k) => { // a small grey rat, feet on row y, facing dir (1 = east)
          x += Math.round(Math.sin(t * 1.5 + k * 2) * move);
          const P = (dx, dy, col) => px(c, col, x + dx * dir, y + dy);
          rect(c, 'ink', x - 3, y - 4, 7, 4); rect(c, 'stone2', x - 2, y - 3, 5, 2); rect(c, 'stone3', x - 1, y - 3, 3, 1);
          P(4, -3, 'ink'); P(4, -2, 'stone2'); P(4, -1, 'ink'); P(5, -2, 'rose'); P(2, -3, 'ink'); P(2, -5, 'rose');
          P(-4, -1, 'rose'); P(-5, -2, 'rose'); P(-6, -2, 'rose'); P(-2, 0, 'ink'); P(2, 0, 'ink');
          if (crown) { P(1, -5, 'gold'); P(2, -5, 'ember'); P(3, -5, 'gold'); P(1, -6, 'gold'); P(3, -6, 'gold'); }
        };
        rect(c, 'ink', ax - 6, yb - 11, 13, 11); rect(c, 'ink', ax - 5, yb - 13, 11, 2); rect(c, 'ink', ax - 4, yb - 14, 9, 1); // the brick arch
        rect(c, 'stone', ax - 5, yb - 11, 11, 11); rect(c, 'stone', ax - 4, yb - 13, 9, 2); rect(c, 'stone3', ax - 4, yb - 13, 3, 1);
        for (const yy of [yb - 10, yb - 7, yb - 4]) rect(c, 'stone2', ax - 5, yy, 11, 1);
        for (const [jx, jy] of [[-3, -12], [2, -12], [-4, -9], [4, -9], [-5, -6], [5, -6], [-4, -3], [4, -3]]) px(c, 'stone2', ax + jx, yb + jy);
        rect(c, 'ink', ax - 3, yb - 7, 7, 7); rect(c, 'ink', ax - 2, yb - 8, 5, 1); rect(c, 'night', ax - 2, yb - 6, 5, 5); rect(c, 'night', ax - 1, yb - 7, 3, 1); // the tunnel mouth
        rect(c, 'stone3', ax - 1, yb - 10, 3, 2); // keystone
        const f = Math.floor(t * 4) % 3; // water running out and down into the pit
        rect(c, 'sea2', ax - 2, yb - 2, 5, 2); rect(c, 'sea2', ax - 1, yb, 3, 3); px(c, 'sea3', ax - 1 + f, yb - 2); px(c, 'sea3', ax, yb + f);
        px(c, 'foam', ax - 2, yb + 3); px(c, 'foam', ax + 2, yb + 3); px(c, f === 1 ? 'foam' : 'sea3', ax, yb + 3);
        if (st >= 5) { // the manhole cover and a rat sitting on it
          blob(c, 'stone2', cx + 12, cy + 11, 4, 2); rect(c, 'ink', cx + 9, cy + 11, 7, 1); rect(c, 'ink', cx + 12, cy + 9, 1, 5); px(c, 'stone3', cx + 10, cy + 10);
          rat(cx + 12, cy + 9, -1, 0, false, 2);
        }
        if (st >= 6) { rect(c, 'ink', cx + 2, cy + 4, 5, 4); rect(c, 'gold', cx + 3, cy + 5, 3, 2); px(c, 'gold2', cx + 4, cy + 5); px(c, 'gold2', cx + 5, cy + 6); } // cheese
        rat(cx - 5, cy + 8, 1, 1, false, 1);
        rat(ax, yb - 15, -1, 0, st >= 6, 0);
      }
    },
    clearing(c, x0, y0, l) { // the trees are gone (stumps are drawn where they stood); a log pile in the middle
      const cx = x0 + 8, by = y0 + 14;
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3 - i; j++) { const lx = cx - 7 + j * 5 + i * 2, ly = by - 4 - i * 3; rect(c, 'ink', lx - 1, ly - 1, 6, 4); rect(c, 'wood', lx, ly, 4, 2); px(c, 'wood3', lx + 1, ly); }
      if ((l.stage || 0) >= 1) { rect(c, 'wood2', cx + 9, by - 9, 1, 9); rect(c, 'stone3', cx + 7, by - 10, 5, 2); } // an axe in a stump
    },
    statue(c, x0, y0, l, t) {
      const cx = x0 + 8, by = y0 + 15;
      rect(c, 'ink', cx - 6, by - 6, 12, 6); rect(c, 'stone2', cx - 5, by - 5, 10, 4);
      rect(c, 'ink', cx - 4, by - 26, 8, 20); rect(c, 'stone', cx - 3, by - 25, 6, 19); rect(c, 'stone3', cx - 3, by - 25, 2, 19);
      rect(c, 'ink', cx - 3, by - 32, 6, 6); rect(c, 'stone', cx - 2, by - 31, 4, 4);
      if ((l.stage || 0) >= 1) { px(c, 'rose', cx - 4, by - 7); px(c, 'gold', cx + 3, by - 7); }
    },
    // ---- added 2026-11-07 (rewards for the like goals and more story places) ----
    beacon(c, x0, y0, l, t, lights) { // a stone pillar with an iron fire basket; stage 1+ it burns
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 11, by - 6, 22, 6); rect(c, 'stone2', cx - 10, by - 5, 20, 4); rect(c, 'stone', cx - 10, by - 5, 20, 1);
      for (let i = 0; i < 35; i++) {
        const w = Math.round(7 - (i / 35) * 2);
        rect(c, 'ink', cx - w - 1, by - 6 - i, w * 2 + 2, 1);
        rect(c, i % 6 === 5 ? 'stone2' : 'stone', cx - w, by - 6 - i, w * 2, 1);
        rect(c, 'stone3', cx - w, by - 6 - i, 2, 1);
      }
      const ty = by - 41;
      rect(c, 'ink', cx - 9, ty - 2, 18, 3); rect(c, 'stone2', cx - 8, ty - 1, 16, 1);
      rect(c, 'ink', cx - 7, ty - 9, 14, 1); rect(c, 'ink', cx - 6, ty - 3, 12, 1);
      for (let k = 0; k < 5; k++) rect(c, 'ink', cx - 7 + k * 3, ty - 9, 1, 7);
      if (st < 1) { rect(c, 'wood', cx - 5, ty - 6, 10, 2); rect(c, 'wood2', cx - 4, ty - 5, 8, 1); }
      else {
        const f = Math.floor(t * 8) % 3;
        rect(c, 'ember', cx - 5, ty - 7 - f, 10, 5 + f); rect(c, 'lantern', cx - 3, ty - 10 - f, 6, 6); rect(c, 'lanternhi', cx - 1, ty - 12 - (f % 2), 2, 4);
        glow(lights, cx, ty - 8, 40);
      }
      if (st >= 2) { rect(c, 'ink', cx - 2, by - 14, 4, 8); rect(c, 'wood2', cx - 1, by - 13, 2, 7); }
      if (st >= 3) for (const lx of [cx - 9, cx + 8]) { rect(c, 'lantern', lx, by - 9, 2, 2); glow(lights, lx + 1, by - 8, 10); }
    },
    windmill(c, x0, y0, l, t, lights) { // sails turn from stage 1 (with cloth); 2 flour sacks; 3 a lit window
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      for (let i = 0; i < 36; i++) {
        const hw = Math.round(9 - (i / 36) * 3);
        rect(c, 'ink', cx - hw - 1, by - i, hw * 2 + 2, 1);
        rect(c, i % 4 === 3 ? 'wood2' : 'wood3', cx - hw, by - i, hw * 2, 1);
        rect(c, 'wood', cx + hw - 3, by - i, 3, 1);
      }
      rect(c, 'ink', cx - 3, by - 10, 6, 10); rect(c, 'wood2', cx - 2, by - 9, 4, 9);
      const ty = by - 36;
      for (let r = 0; r < 7; r++) { rect(c, 'ink', cx - 8 + r, ty - r, 16 - r * 2, 1); if (r > 0) rect(c, 'ember2', cx - 7 + r, ty - r, 14 - r * 2, 1); }
      if (st >= 3) { rect(c, 'lanternhi', cx - 1, by - 24, 3, 3); glow(lights, cx, by - 23, 12); }
      const hx = cx, hy = ty - 2, a0 = st >= 1 ? t * 1.2 : 0.4;
      for (let k = 0; k < 4; k++) {
        const a = a0 + (k * Math.PI) / 2, ca = Math.cos(a), sa = Math.sin(a), pa = Math.cos(a + Math.PI / 2), pb = Math.sin(a + Math.PI / 2);
        for (let r = 3; r <= 22; r++) {
          px(c, 'wood2', hx + ca * r, hy + sa * r);
          if (st >= 1 && r >= 7) for (let o = 1; o <= 4; o++) px(c, o === 4 || r === 22 ? 'sand2' : 'cream', hx + ca * r + pa * o, hy + sa * r + pb * o);
          else if (r >= 7 && r % 3 === 0) for (let o = 1; o <= 4; o++) px(c, 'wood', hx + ca * r + pa * o, hy + sa * r + pb * o);
        }
      }
      rect(c, 'ink', hx - 1, hy - 1, 3, 3); px(c, 'stone3', hx, hy);
      if (st >= 2) for (const sx of [cx + 9, cx + 14]) { rect(c, 'ink', sx, by - 6, 5, 6); rect(c, 'cream', sx + 1, by - 5, 3, 5); px(c, 'sand2', sx + 2, by - 6); }
    },
    well(c, x0, y0, l, t, lights) { // stone well with a little roof and a bucket
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0;
      rect(c, 'ink', cx - 6, by - 8, 12, 8); rect(c, 'stone', cx - 5, by - 7, 10, 7); rect(c, 'stone2', cx - 5, by - 4, 10, 1); rect(c, 'stone2', cx - 1, by - 7, 1, 3);
      rect(c, 'ink', cx - 7, by - 10, 14, 3); rect(c, 'stone3', cx - 6, by - 9, 12, 1); rect(c, 'night', cx - 4, by - 9, 8, 1);
      rect(c, 'wood2', cx - 6, by - 21, 1, 12); rect(c, 'wood2', cx + 5, by - 21, 1, 12);
      for (let r = 0; r < 5; r++) { rect(c, 'ink', cx - 8 + r, by - 21 - r, 16 - r * 2, 1); if (r < 4) rect(c, 'ember2', cx - 7 + r, by - 21 - r, 14 - r * 2, 1); }
      rect(c, 'wood', cx - 5, by - 17, 10, 1);
      for (let yy = by - 16; yy < by - 13; yy++) px(c, 'ink', cx, yy);
      rect(c, 'ink', cx - 1, by - 13, 3, 3); px(c, 'wood', cx, by - 12);
      if (st >= 1) { rect(c, 'lantern', cx + 6, by - 15, 2, 2); glow(lights, cx + 7, by - 14, 10); }
      if (st >= 2) { px(c, 'rose', cx - 7, by - 1); px(c, 'gold', cx - 5, by); px(c, 'rose', cx + 6, by); px(c, 'white', cx + 7, by - 1); }
    },
    festival(c, x0, y0, l, t, lights) { // three poles with a string of flags (stage 0) or lanterns (1+);
      const by = y0 + 30, st = l.stage || 0; // 2 a small stage; 3 tables
      const poles = [x0 + 2, x0 + 24, x0 + 45], top = by - 28;
      for (const p of poles) { rect(c, 'ink', p - 1, top - 1, 3, 29); rect(c, 'wood2', p, top, 1, 28); px(c, 'gold', p, top - 2); }
      const COLS = ['ember', 'gold', 'rose', 'teal', 'sea3', 'cream'];
      let n = 0;
      for (let k = 0; k < 2; k++) {
        const a = poles[k], b = poles[k + 1];
        for (let x = a + 1; x < b; x++) px(c, 'stone2', x, top + Math.round(Math.sin(((x - a) / (b - a)) * Math.PI) * 5));
        for (let x = a + 4; x < b - 2; x += 5) {
          const y = top + Math.round(Math.sin(((x - a) / (b - a)) * Math.PI) * 5) + 1, col = COLS[n++ % COLS.length];
          if (st >= 1) {
            const sw = Math.round(Math.sin(t * 2 + n) * 0.6);
            px(c, 'ink', x + sw, y); rect(c, col, x - 1 + sw, y + 1, 3, 3); px(c, 'lanternhi', x + sw, y + 2);
            if (n % 3 === 0) glow(lights, x, y + 2, 12);
          } else { rect(c, col, x - 1, y, 3, 1); px(c, col, x, y + 1); }
        }
      }
      if (st >= 2) {
        rect(c, 'ink', x0 + 13, by - 9, 22, 9); rect(c, 'wood', x0 + 14, by - 8, 20, 8); rect(c, 'wood3', x0 + 14, by - 8, 20, 2);
        for (let x = x0 + 16; x < x0 + 34; x += 5) rect(c, 'wood2', x, by - 6, 1, 6);
      }
      if (st >= 3) for (const tx of [x0 + 2, x0 + 37]) { rect(c, 'ink', tx - 1, by - 6, 11, 3); rect(c, 'wood3', tx, by - 5, 9, 1); rect(c, 'wood2', tx, by - 3, 1, 3); rect(c, 'wood2', tx + 8, by - 3, 1, 3); px(c, 'cream', tx + 3, by - 6); px(c, 'ember', tx + 5, by - 6); }
      // added 2026-11-28 (expansion run, ideas 18119983766043727 + 18441511273199644): stages 4-6 make it a tournament
      // ground. 4 two knights in armour (red and blue) duel with swords on the stage, steel clashing; 5 tournament banners
      // on the outer poles and painted shields on the stage front; 6 a gold trophy cup on the east table, the red knight
      // raises the sword in victory and the blue knight kneels.
      if (st >= 4) {
        const won = st >= 6, sy = by - 9;
        const knight = (x, dir, col, col2, k) => {
          const kneel = won && k === 1, top = sy - (kneel ? 8 : 11), hx = x + dir * 3, hy = top + 5;
          rect(c, 'ink', x - 2, top, 5, sy - top);
          rect(c, 'stone3', x - 1, top + 1, 3, 2); px(c, 'ink', x + dir, top + 2);
          px(c, 'ink', x, top - 1); px(c, col, x, top - 2); px(c, col, x - dir, top - 2);
          rect(c, col, x - 1, top + 3, 3, kneel ? 3 : 4); px(c, col2, x, top + 4);
          if (kneel) rect(c, 'stone', x - 1, sy - 2, 3, 1); else { rect(c, 'stone', x - 1, sy - 3, 1, 3); rect(c, 'stone', x + 1, sy - 3, 1, 3); }
          rect(c, 'ink', x - dir * 3 - 1, top + 3, 3, 5); rect(c, col, x - dir * 3, top + 4, 1, 3);
          px(c, 'ink', x + dir * 2, hy);
          const f = Math.floor(t * 3 + k * 1.5) % 2;
          if (won && k === 0) { for (let i = 1; i <= 6; i++) px(c, i === 6 ? 'lanternhi' : 'stone3', hx, hy - i); px(c, 'gold', hx - 1, hy - 1); px(c, 'gold', hx + 1, hy - 1); }
          else if (kneel) { for (let i = 1; i <= 4; i++) px(c, 'stone3', hx, hy + i); px(c, 'gold', hx - 1, hy); px(c, 'gold', hx + 1, hy); }
          else if (f) { for (let i = 1; i <= 5; i++) px(c, 'stone3', hx + dir * i, hy - 1); px(c, 'gold', hx, hy - 2); px(c, 'gold', hx, hy); }
          else { for (let i = 1; i <= 5; i++) px(c, 'stone3', hx + dir * Math.ceil(i / 2), hy - i); px(c, 'gold', hx - 1, hy); px(c, 'gold', hx + 1, hy); }
        };
        knight(x0 + 18, 1, 'ember', 'gold', 0); knight(x0 + 29, -1, 'sea2', 'white', 1);
        if (!won && Math.floor(t * 3) % 2 !== Math.floor(t * 3 + 1.5) % 2) { px(c, 'lanternhi', x0 + 24, sy - 9); px(c, 'gold', x0 + 23, sy - 8); px(c, 'gold', x0 + 25, sy - 8); }
        if (st >= 5) {
          [[x0 + 3, 'ember'], [x0 + 40, 'sea2']].forEach(([bx, col], i) => {
            const w = Math.round(Math.sin(t * 2.5 + i) * 1);
            rect(c, 'ink', bx - 1, by - 21, 7, 9); rect(c, col, bx, by - 20, 5, 7); rect(c, 'gold', bx, by - 20, 5, 1);
            px(c, 'gold', bx + 2, by - 17 + w); px(c, 'ink', bx + 2, by - 12); px(c, col, bx + 1, by - 12); px(c, col, bx + 3, by - 12);
          });
          [[x0 + 18, 'ember'], [x0 + 23, 'teal'], [x0 + 28, 'sea2']].forEach(([sx, col]) => { rect(c, 'ink', sx - 1, by - 7, 4, 5); rect(c, col, sx, by - 6, 2, 3); px(c, 'gold', sx, by - 6); });
        }
        if (won) {
          rect(c, 'gold2', x0 + 43, by - 7, 3, 1); px(c, 'gold', x0 + 44, by - 8);
          rect(c, 'ink', x0 + 42, by - 12, 5, 4); rect(c, 'gold', x0 + 43, by - 11, 3, 2); px(c, 'lanternhi', x0 + 43, by - 11); px(c, 'gold2', x0 + 45, by - 10);
          px(c, 'ink', x0 + 41, by - 11); px(c, 'ink', x0 + 47, by - 11);
          glow(lights, x0 + 44, by - 10, 10);
        }
      }
    },
    greenhouse(c, x0, y0, l, t, lights) { // glass house with plants; stage 1 fuller and a lamp; 2 pots outside
      const by = y0 + 30, st = l.stage || 0, x = x0 + 3, w = 42;
      rect(c, 'ink', x, by - 6, w, 6); rect(c, 'stone', x + 1, by - 5, w - 2, 5); rect(c, 'stone2', x + 1, by - 2, w - 2, 1);
      rect(c, 'ink', x, by - 24, w, 18); rect(c, 'foam', x + 1, by - 23, w - 2, 17);
      for (let r = 0; r < 8; r++) { rect(c, 'ink', x + r, by - 25 - r, w - r * 2, 1); if (r < 7) rect(c, r % 2 ? 'foam2' : 'foam', x + r + 1, by - 25 - r, w - r * 2 - 2, 1); }
      for (let i = 0; i < 10; i++) { const k = C.h2(i, l.tileX, 7); px(c, k > 0.5 ? 'moss2' : 'moss', x + 3 + i * 4, by - 9 - Math.floor(k * 3)); px(c, 'moss', x + 4 + i * 4, by - 8); if (st >= 1) px(c, ['rose', 'gold', 'ember'][i % 3], x + 3 + i * 4, by - 12 - Math.floor(k * 2)); }
      for (let xx = x + 6; xx < x + w; xx += 7) rect(c, 'wood2', xx, by - 24, 1, 18);
      rect(c, 'wood2', x, by - 15, w, 1);
      rect(c, 'ink', x + 18, by - 16, 6, 10); rect(c, 'wood', x + 19, by - 15, 4, 9);
      for (let i = 0; i < 4; i++) px(c, 'white', x + 4 + i * 11, by - 21 + (i % 2));
      if (st >= 1) { rect(c, 'lanternhi', x + 30, by - 20, 2, 2); glow(lights, x + 31, by - 19, 16); }
      if (st >= 2) for (const ppx of [x - 3, x + w + 1]) { rect(c, 'ink', ppx - 1, by - 4, 5, 4); rect(c, 'ember2', ppx, by - 3, 3, 3); px(c, 'moss', ppx + 1, by - 5); px(c, 'rose', ppx + 1, by - 6); }
    },
    observatory(c, x0, y0, l, t, lights) { // a stone drum with a dome and a telescope aimed at the fog
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 12, by - 20, 24, 20); rect(c, 'stone', cx - 11, by - 19, 22, 19); rect(c, 'stone3', cx - 11, by - 19, 3, 19); rect(c, 'stone2', cx + 7, by - 19, 4, 19);
      for (let yy = by - 15; yy < by; yy += 5) rect(c, 'stone2', cx - 11, yy, 22, 1);
      for (let yy = -9; yy <= 0; yy++) {
        const hw = Math.round(12 * Math.sqrt(1 - (yy / 9) ** 2));
        rect(c, 'ink', cx - hw - 1, by - 21 + yy, hw * 2 + 3, 1); rect(c, 'stone3', cx - hw, by - 21 + yy, hw * 2 + 1, 1); rect(c, 'stone', cx + Math.round(hw * 0.4), by - 21 + yy, Math.max(0, hw - Math.round(hw * 0.4)), 1);
      }
      // the dome's slit (warm light inside from stage 1)
      rect(c, 'ink', cx - 3, by - 30, 6, 10); rect(c, st >= 1 ? 'lantern' : 'night', cx - 2, by - 29, 4, 9);
      if (st >= 1) { rect(c, 'lanternhi', cx - 1, by - 27, 2, 5); glow(lights, cx, by - 26, 14); }
      // a brass telescope (2026-11-11, user: the old one was a thin stick): a fat tube widening towards
      // the lens, two dark bands, a glass lens at the end and a little eyepiece at the back
      // drawn pixel by pixel as one straight tube: u along it (0 eyepiece .. L lens), v across it
      const L = st >= 2 ? 19 : 15, ox = cx + 2, oy = by - 24, dx = -Math.cos(0.75), dy = -Math.sin(0.75);
      const rad = (u) => 1.6 + (u / L) * 1.6; // widens towards the lens
      const cell = (x, y) => { const rx = x + 0.5 - ox, ry = y + 0.5 - oy; return [rx * dx + ry * dy, -rx * dy + ry * dx]; };
      for (let y = oy - L - 5; y <= oy + 5; y++) for (let x = ox - L - 5; x <= ox + 5; x++) {
        const [u, v] = cell(x, y), r = rad(Math.max(0, Math.min(L, u)));
        if (u < -1 || u > L + 1 || Math.abs(v) > r + 1) continue;
        if (u < 0 || u > L || Math.abs(v) > r) { px(c, 'ink', x, y); continue; }
        const band = (u > 3 && u < 4.4) || (u > L - 4 && u < L - 2.6);
        const col = u > L - 1.2 ? (v < -r + 1.3 && u > L - 1 ? 'white' : 'sea2') // the lens
          : band ? 'wood2' : v < -r + 1 ? 'lanternhi' : v > r - 1 ? 'gold2' : 'gold';
        px(c, col, x, y);
      }
      rect(c, 'ink', cx - 3, by - 9, 6, 9); rect(c, 'wood2', cx - 2, by - 8, 4, 8);
      if (st >= 3) for (let i = 0; i < 4; i++) px(c, Math.sin(t * 3 + i * 2) > 0 ? 'white' : 'lanternhi', cx - 20 - i * 6, by - 48 - (i % 2) * 5);
    },
    fountain(c, x0, y0, l, t, lights) { // a round basin with running water; 1 coins in it; 2 lamps
      const cx = x0 + 16, cy = y0 + 22, st = l.stage || 0;
      blob(c, 'stone2', cx, cy, 14, 6); blob(c, 'sea2', cx, cy - 1, 11, 4, null); rect(c, 'stone3', cx - 13, cy - 5, 26, 1);
      const r = Math.floor(t * 2) % 5; rect(c, 'sea3', cx - 7 + r, cy - 2, 3, 1); rect(c, 'foam', cx + 4 - r, cy + 1, 2, 1);
      if (st >= 1) for (let i = 0; i < 3; i++) px(c, Math.sin(t * 4 + i * 2) > 0.3 ? 'lanternhi' : 'gold', cx - 6 + i * 5, cy + (i % 2));
      rect(c, 'ink', cx - 2, cy - 15, 4, 13); rect(c, 'stone3', cx - 1, cy - 14, 2, 12);
      rect(c, 'ink', cx - 6, cy - 17, 12, 3); rect(c, 'stone', cx - 5, cy - 16, 10, 1);
      for (let k = 0; k < 8; k++) {
        const ph = (t * 1.4 + k / 8) % 1, side = k % 2 ? 1 : -1;
        px(c, k % 3 ? 'foam' : 'foam2', cx + side * (3 + ph * 8), cy - 17 + Math.round(ph * ph * 16 - ph * 3));
      }
      px(c, 'foam2', cx, cy - 18 - (Math.floor(t * 6) % 2));
      if (st >= 2) for (const lx of [x0 + 1, x0 + 30]) { rect(c, 'ink', lx, cy - 12, 1, 14); rect(c, 'lantern', lx - 1, cy - 14, 3, 3); glow(lights, lx, cy - 13, 12); }
    },
    belltower(c, x0, y0, l, t, lights) { // a wooden frame tower with a bell; 1 a roof; 2 the bell polished; 3 a lantern
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 10, by - 40, 4, 40); rect(c, 'wood', cx - 9, by - 40, 2, 40); rect(c, 'ink', cx + 6, by - 40, 4, 40); rect(c, 'wood', cx + 7, by - 40, 2, 40);
      for (const yy of [by - 12, by - 26]) for (let i = 0; i < 13; i++) { px(c, 'wood2', cx - 7 + i, yy - i); px(c, 'wood2', cx - 7 + i, yy - 13 + i); }
      rect(c, 'ink', cx - 11, by - 41, 22, 3); rect(c, 'wood3', cx - 10, by - 40, 20, 1);
      const sw = st >= 1 ? Math.round(Math.sin(t * 3) * 1.5) : 0, bell = st >= 2 ? ['gold', 'gold2'] : ['teal', 'teal2'];
      rect(c, 'ink', cx - 4 + sw, by - 38, 8, 8); rect(c, bell[0], cx - 3 + sw, by - 37, 6, 6); rect(c, bell[1], cx + 1 + sw, by - 37, 2, 6); rect(c, 'ink', cx - 5 + sw, by - 31, 10, 1); px(c, 'ink', cx + sw * 2, by - 30);
      if (st >= 1) for (let r = 0; r < 7; r++) { rect(c, 'ink', cx - 12 + r, by - 42 - r, 24 - r * 2, 1); if (r < 6) rect(c, 'ember', cx - 11 + r, by - 42 - r, 22 - r * 2, 1); }
      if (st >= 3) { rect(c, 'lantern', cx + 10, by - 22, 2, 3); glow(lights, cx + 11, by - 21, 12); }
    },
    treehouse(c, x0, y0, l, t, lights) { // a big tree with a platform and a ladder; 1 a hut; 2 a lit window; 3 a swing
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 4, by - 30, 8, 30); rect(c, 'wood', cx - 3, by - 30, 6, 30); rect(c, 'wood2', cx + 1, by - 30, 2, 30); rect(c, 'ink', cx - 6, by - 2, 12, 2);
      blob(c, 'moss2', cx, by - 40, 15, 11); blob(c, 'moss', cx - 3, by - 43, 10, 7, null);
      for (let i = 0; i < 8; i++) px(c, 'grass', cx - 9 + i * 3, by - 47 + (i % 3) * 3);
      rect(c, 'ink', cx - 13, by - 25, 26, 3); rect(c, 'wood3', cx - 12, by - 24, 24, 1);
      rect(c, 'wood2', cx + 8, by - 22, 1, 22); rect(c, 'wood2', cx + 12, by - 22, 1, 22);
      for (let yy = by - 20; yy < by; yy += 4) rect(c, 'wood3', cx + 8, yy, 5, 1);
      if (st >= 1) {
        rect(c, 'ink', cx - 11, by - 35, 13, 10); rect(c, 'wood', cx - 10, by - 34, 11, 9);
        for (let r = 0; r < 4; r++) rect(c, 'ink', cx - 12 + r, by - 36 - r, 15 - r * 2, 1), rect(c, 'ember2', cx - 11 + r, by - 36 - r, Math.max(0, 13 - r * 2), 1);
        rect(c, st >= 2 ? 'lanternhi' : 'ink', cx - 7, by - 31, 3, 3);
        if (st >= 2) glow(lights, cx - 6, by - 30, 12);
      }
      if (st >= 3) { const s = Math.round(Math.sin(t * 2) * 2); for (let yy = by - 21; yy < by - 6; yy++) { px(c, 'stone2', cx - 9 + Math.round(s * (yy - by + 21) / 15), yy); px(c, 'stone2', cx - 4 + Math.round(s * (yy - by + 21) / 15), yy); } rect(c, 'wood3', cx - 9 + s, by - 6, 6, 1); }
    },
    balloon(c, x0, y0, l, t, lights) { // a striped balloon: stage 0 laid out flat; 1 up on its rope; 2 the burner lit
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      if (st < 1) {
        blob(c, 'ember', cx - 2, by - 5, 12, 3); for (let x = cx - 12; x < cx + 9; x += 4) rect(c, 'cream', x, by - 7, 1, 5);
        rect(c, 'ink', cx + 9, by - 8, 8, 7); rect(c, 'wood3', cx + 10, by - 7, 6, 5); rect(c, 'wood', cx + 10, by - 5, 6, 1);
        return;
      }
      const bob = Math.round(Math.sin(t * 1.3) * 2), ey = by - 46 + bob;
      rect(c, 'wood2', cx + 13, by - 4, 2, 4);
      for (let i = 0; i < 18; i++) px(c, 'stone2', cx + 4 + i * 0.5, by - 10 + bob + i * 0.4);
      for (let yy = -14; yy <= 14; yy++) {
        const hw = Math.round(12 * Math.sqrt(1 - (yy / 15) ** 2) * (yy > 6 ? 1 - (yy - 6) / 16 : 1));
        rect(c, 'ink', cx - hw - 1, ey + yy, hw * 2 + 3, 1);
        for (let xx = -hw; xx <= hw; xx++) px(c, Math.floor((xx + 12) / 4) % 2 ? 'cream' : 'ember', cx + xx, ey + yy);
      }
      for (let yy = -12; yy <= 10; yy++) px(c, 'white', cx - 7, ey + yy);
      const bt = by - 14 + bob;
      for (let yy = ey + 13; yy < bt; yy++) { const f = (yy - ey - 13) / Math.max(1, bt - ey - 13); px(c, 'wood2', cx - 6 + f * 2, yy); px(c, 'wood2', cx + 6 - f * 2, yy); }
      rect(c, 'ink', cx - 5, bt, 10, 8); rect(c, 'wood3', cx - 4, bt + 1, 8, 6); rect(c, 'wood', cx - 4, bt + 3, 8, 1);
      if (st >= 2) { const f = Math.floor(t * 8) % 2; rect(c, f ? 'lantern' : 'lanternhi', cx - 1, bt - 3, 2, 3); glow(lights, cx, bt - 3, 14); } // the flame sits on the basket rim
    },
    fishracks(c, x0, y0, l, t, lights) { // drying racks with fish; 1 more fish and a salt barrel; 2 a smoker
      const by = y0 + 14, st = l.stage || 0;
      for (const rx of [x0 + 2, x0 + 25]) {
        rect(c, 'wood2', rx, by - 14, 1, 14); rect(c, 'wood2', rx + 20, by - 14, 1, 14);
        rect(c, 'wood', rx, by - 14, 21, 1); rect(c, 'wood', rx, by - 8, 21, 1);
        for (let k = 0; k < (st >= 1 ? 6 : 4); k++) for (const row of [by - 13, by - 7]) {
          const fx = rx + 2 + k * 3, sw = Math.round(Math.sin(t * 2 + k + row) * 0.4);
          rect(c, 'stone3', fx + sw, row, 2, 4); px(c, 'stone', fx + 1 + sw, row + 1); px(c, 'stone2', fx + sw, row + 4);
        }
      }
      if (st >= 1) { rect(c, 'ink', x0 + 21, by - 6, 5, 6); rect(c, 'wood', x0 + 22, by - 5, 3, 5); rect(c, 'white', x0 + 22, by - 6, 3, 1); }
      if (st >= 2) {
        rect(c, 'ink', x0 + 44, by - 10, 6, 10); rect(c, 'stone', x0 + 45, by - 9, 4, 9);
        for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog' : 'fog2', x0 + 46 + Math.round(Math.sin(ph * 6 + i) * 2), by - 12 - Math.round(ph * 14)); }
      }
    },
    orchard(c, x0, y0, l, t, lights) { // six young fruit trees; stage 1 fruit; 2 bigger, baskets; 3 full grown
      const st = l.stage || 0, size = 5 + Math.min(st, 3);
      for (let j = 0; j < 2; j++) for (let i = 0; i < 3; i++) {
        const tx = x0 + 8 + i * 16, ty = y0 + 20 + j * 21; // rows 21 apart: a back trunk never ends 1 px over a front crown
        rect(c, 'ink', tx - 1, ty - 10, 3, 10); rect(c, 'wood2', tx, ty - 10, 1, 10); // trunk runs up into the crown (no gap)
        blob(c, 'moss2', tx, ty - 8 - size, size, size - 1); blob(c, 'moss', tx - 1, ty - 9 - size, size - 2, size - 3, null);
        if (st >= 1) for (let k = 0; k < 4 + st; k++) px(c, (i + j) % 2 ? 'ember' : 'gold', tx - size + 1 + Math.floor(C.h2(i * 7 + j, k, l.tileX) * (size * 2 - 1)), ty - 8 - size - size + 2 + Math.floor(C.h2(k, i + j * 3, 5) * (size * 2 - 2)));
      }
      if (st >= 2) for (const [bx, byy] of [[x0 + 15, y0 + 22], [x0 + 31, y0 + 42]]) { rect(c, 'ink', bx - 1, byy - 4, 7, 4); rect(c, 'wood3', bx, byy - 3, 5, 3); px(c, 'ember', bx + 1, byy - 4); px(c, 'gold', bx + 3, byy - 4); }
    },
    gate(c, x0, y0, l, t, lights) { // a stone arch; 1 a lantern under it; 2 ivy; 3 a name plaque
      const by = y0 + 14, st = l.stage || 0;
      for (const gx of [x0 + 2, x0 + 23]) { rect(c, 'ink', gx - 1, by - 28, 9, 28); rect(c, 'stone', gx, by - 27, 7, 27); rect(c, 'stone3', gx, by - 27, 2, 27); for (let yy = by - 23; yy < by; yy += 5) rect(c, 'stone2', gx, yy, 7, 1); }
      for (let x = x0 + 1; x <= x0 + 31; x++) {
        const top = by - 32 - Math.round(Math.sin(((x - x0 - 1) / 30) * Math.PI) * 5);
        rect(c, 'ink', x, top - 1, 1, 7); rect(c, (x - x0) % 6 === 0 ? 'stone2' : 'stone', x, top, 1, 5); px(c, 'stone3', x, top);
      }
      rect(c, 'ink', x0 + 14, by - 39, 5, 6); rect(c, st >= 3 ? 'gold' : 'stone3', x0 + 15, by - 38, 3, 4);
      if (st >= 1) { px(c, 'ink', x0 + 16, by - 31); rect(c, 'lantern', x0 + 15, by - 30, 3, 3); glow(lights, x0 + 16, by - 28, 12); }
      if (st >= 2) for (let i = 0; i < 10; i++) px(c, i % 3 ? 'moss' : 'moss2', x0 + 1 + (i % 2) * 28 + Math.floor(i / 4), by - 26 + i * 2);
    },
    maypole(c, x0, y0, l, t, lights) { // a tall pole with ribbons that turn; 1 a flower crown; 2 lanterns
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0;
      rect(c, 'ink', cx - 1, by - 34, 3, 34); rect(c, 'cream', cx, by - 34, 1, 34);
      rect(c, 'ink', cx - 2, by - 37, 5, 4); rect(c, 'gold', cx - 1, by - 36, 3, 2);
      const COLS = ['ember', 'sea3', 'gold', 'rose'];
      for (let k = 0; k < 4; k++) for (let i = 1; i <= 11; i++) {
        const a = t * 1.5 + (k * Math.PI) / 2 + i * 0.25;
        px(c, COLS[k], cx + Math.round(Math.cos(a) * i * 0.9), by - 33 + i * 3);
      }
      if (st >= 1) for (let i = 0; i < 5; i++) px(c, i % 2 ? 'rose' : 'white', cx - 2 + i, by - 38);
      if (st >= 2) for (const lx of [cx - 7, cx + 7]) { rect(c, 'ink', lx, by - 10, 1, 10); rect(c, 'lantern', lx - 1, by - 12, 3, 3); glow(lights, lx, by - 11, 10); }
    },
    boat(c, x0, y0, l, t, lights) { // a boat being built on trestles: 0 keel and ribs; 1 planked; 2 painted; 3 a mast
      const cx = x0 + 24, by = y0 + 28, st = l.stage || 0;
      for (const tx of [x0 + 10, x0 + 36]) { rect(c, 'ink', tx - 1, by - 9, 4, 9); rect(c, 'wood2', tx, by - 9, 2, 9); }
      rect(c, 'ink', x0 + 3, by - 11, 42, 3); rect(c, 'wood', x0 + 4, by - 10, 40, 1);
      if (st < 1) {
        for (let k = 0; k < 7; k++) { const rx = x0 + 8 + k * 5, h = 7 - Math.abs(k - 3); for (let yy = 0; yy < h + 2; yy++) px(c, 'wood3', rx - Math.round(Math.abs(k - 3) * yy / 8), by - 11 - yy); }
        rect(c, 'wood3', x0 + 42, by - 20, 2, 10);
      } else {
        for (let r = 0; r < 11; r++) { // the hull side: a curved stern on the left, a sharper bow on the right
          const xs = x0 + 3 + Math.round(r * r * 0.12), xe = x0 + 46 - Math.round(r * r * 0.22), y = by - 21 + r;
          rect(c, 'ink', xs - 1, y, xe - xs + 2, 1);
          rect(c, st >= 2 && r === 2 ? 'teal' : r === 0 ? 'wood3' : r % 3 === 2 ? 'wood2' : 'wood', xs, y, xe - xs, 1);
        }
        rect(c, 'ink', x0 + 15, by - 10, 19, 1);
        rect(c, 'ink', x0 + 44, by - 23, 3, 5); rect(c, 'wood3', x0 + 45, by - 22, 1, 3);
        if (st >= 2) { rect(c, 'white', x0 + 34, by - 16, 6, 1); px(c, 'gold', x0 + 8, by - 17); }
        if (st >= 3) { rect(c, 'ink', cx - 1, by - 46, 3, 28); rect(c, 'wood2', cx, by - 46, 1, 28); rect(c, 'ink', cx - 9, by - 42, 18, 4); rect(c, 'cream', cx - 8, by - 41, 16, 2); }
      }
      for (let i = 0; i < 4; i++) px(c, 'wood3', x0 + 12 + i * 7 + (i % 2), by + 1);
    },
    // added 2026-11-10 (by hand, at the user's request: more landmarks)
    bandstand(c, x0, y0, l, t, lights) { // a round bandstand: 0 bare posts on a deck; 1 a striped roof; 2 bunting and lamps; 3 music
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 15, by - 6, 30, 6); rect(c, 'wood', cx - 14, by - 5, 28, 5); rect(c, 'wood3', cx - 14, by - 5, 28, 1);
      for (let x = cx - 12; x < cx + 13; x += 4) rect(c, 'wood2', x, by - 3, 1, 3);
      for (const x of [cx - 13, cx - 5, cx + 4, cx + 12]) { rect(c, 'ink', x - 1, by - 24, 3, 19); rect(c, 'cream', x, by - 23, 1, 18); }
      rect(c, 'ink', cx - 14, by - 11, 28, 1); rect(c, 'cream', cx - 13, by - 11, 26, 1);
      if (st >= 1) {
        for (let r = 0; r < 10; r++) {
          const hw = 17 - Math.round(r * 1.6);
          rect(c, 'ink', cx - hw - 1, by - 25 - r, hw * 2 + 3, 1);
          for (let xx = -hw; xx <= hw; xx++) px(c, Math.floor((xx + 18) / 4) % 2 ? 'cream' : 'ember', cx + xx, by - 25 - r);
        }
        rect(c, 'ink', cx - 1, by - 38, 3, 4); px(c, 'gold', cx, by - 38);
      } else rect(c, 'ink', cx - 15, by - 25, 30, 2);
      if (st >= 2) {
        const COLS = ['gold', 'sea3', 'rose', 'moss'];
        for (let x = cx - 16, n = 0; x <= cx + 16; x += 3, n++) { px(c, COLS[n % 4], x, by - 24 + (n % 2)); }
        for (const lx of [cx - 18, cx + 17]) { rect(c, 'ink', lx, by - 12, 1, 12); rect(c, 'lantern', lx - 1, by - 14, 3, 3); glow(lights, lx, by - 13, 12); }
      }
      if (st >= 3) for (let i = 0; i < 3; i++) {
        const ph = (t * 0.5 + i / 3) % 1, nx = cx - 6 + i * 6 + Math.round(Math.sin(ph * 6) * 2), ny = by - 40 - Math.round(ph * 14);
        rect(c, 'ink', nx, ny - 3, 1, 4); rect(c, 'ink', nx - 2, ny, 2, 2); px(c, 'ink', nx + 1, ny - 3);
      }
    },
    hotspring(c, x0, y0, l, t, lights) { // a steaming pool in a ring of rocks: 1 a deck and towels; 2 lamps; 3 a little bath hut
      const cx = x0 + 24, cy = y0 + 20, st = l.stage || 0;
      blob(c, 'stone2', cx, cy, 20, 8); blob(c, 'stone', cx - 2, cy - 2, 17, 6, null); blob(c, 'sea3', cx, cy, 15, 5); blob(c, 'foam', cx - 2, cy - 1, 10, 3, null);
      for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; rect(c, 'stone3', cx + Math.round(Math.cos(a) * 18) - 1, cy + Math.round(Math.sin(a) * 7) - 1, 3, 2); }
      const b = Math.floor(t * 3) % 6; px(c, 'foam2', cx - 6 + b, cy + 1); px(c, 'foam2', cx + 5 - b, cy - 2);
      for (let i = 0; i < 7; i++) {
        const ph = (t * 0.35 + i / 7) % 1, sx = cx - 12 + i * 4 + Math.round(Math.sin(ph * 5 + i) * 2);
        px(c, ph < 0.5 ? 'foam2' : 'fog2', sx, cy - 4 - Math.round(ph * 18)); if (ph < 0.6) px(c, 'foam2', sx + 1, cy - 5 - Math.round(ph * 18));
      }
      if (st >= 1) {
        rect(c, 'ink', x0 + 1, cy + 6, 14, 5); rect(c, 'wood3', x0 + 2, cy + 7, 12, 2); rect(c, 'wood', x0 + 2, cy + 9, 12, 1);
        rect(c, 'ink', x0 + 4, cy + 4, 5, 3); rect(c, 'white', x0 + 5, cy + 5, 3, 1); rect(c, 'ink', x0 + 9, cy + 4, 5, 3); rect(c, 'rose', x0 + 10, cy + 5, 3, 1);
      }
      if (st >= 2) for (const lx of [x0 + 2, x0 + 45]) { rect(c, 'ink', lx, cy - 10, 1, 14); rect(c, 'lantern', lx - 1, cy - 12, 3, 3); glow(lights, lx, cy - 11, 12); }
      if (st >= 3) {
        const hx = x0 + 36, hb = y0 + 31;
        rect(c, 'ink', hx - 1, hb - 10, 12, 10); rect(c, 'wood', hx, hb - 9, 10, 9); rect(c, 'wood2', hx + 4, hb - 6, 3, 6);
        for (let r = 0; r < 4; r++) rect(c, 'ink', hx - 2 + r, hb - 11 - r, 14 - r * 2, 1), rect(c, 'teal', hx - 1 + r, hb - 11 - r, Math.max(0, 12 - r * 2), 1);
      }
    },
    wreck(c, x0, y0, l, t, lights) { // an old wreck half sunk in a sand dune: 1 a ladder and a lamp; 2 lived in (door, lit window); 3 a flag and a chimney
      const by = y0 + 30, st = l.stage || 0;
      for (let r = 0; r < 12; r++) { // the hull, tipped over, bow up on the right
        const xs = x0 + 3 + Math.round(r * r * 0.1), xe = x0 + 44 - Math.round(r * 0.6), y = by - 18 + r - Math.round((12 - r) * 0.2);
        rect(c, 'ink', xs - 1, y, xe - xs + 2, 1);
        rect(c, r % 3 === 1 ? 'wood4' : r === 0 ? 'wood' : 'wood2', xs, y, xe - xs, 1);
      }
      for (let k = 0; k < 4; k++) { const gx = x0 + 10 + k * 8 + (k % 2) * 2; rect(c, 'ink', gx, by - 16 + (k % 2), 3, 3 + (k % 2)); }
      for (let k = 0; k < 4; k++) rect(c, 'wood2', x0 + 8 + k * 9, by - 23 + (k % 2), 1, 6);
      rect(c, 'ink', x0 + 43, by - 26, 4, 10); rect(c, 'wood', x0 + 44, by - 25, 2, 8);
      for (let i = 0; i < 20; i++) px(c, 'wood2', x0 + 20 + Math.round(i * 0.55), by - 18 - i); // the broken mast
      for (let yy = 0; yy <= 9; yy++) { // the dune that buries the lower hull, flat on top, ragged at the ends
        const hw = Math.min(25, 12 + yy * 2) + Math.round(C.h2(yy, l.tileX, 51) * 2), y = by - 10 + yy;
        rect(c, 'ink', x0 + 24 - hw - 1, y, hw * 2 + 2, 1); rect(c, yy < 2 ? 'sand' : yy > 7 ? 'sand2' : 'sand', x0 + 24 - hw, y, hw * 2, 1);
      }
      rect(c, 'sand', x0 + 13, by - 11, 22, 1);
      for (let i = 0; i < 5; i++) px(c, 'sand3', x0 + 8 + i * 8, by - 5 + (i % 2));
      px(c, 'moss', x0 + 12, by - 7); px(c, 'moss', x0 + 30, by - 6); px(c, 'stone3', x0 + 6, by - 2);
      if (st >= 1) {
        for (let yy = by - 17; yy < by - 2; yy++) { px(c, 'wood3', x0 + 4, yy); px(c, 'wood3', x0 + 7, yy); }
        for (let yy = by - 15; yy < by - 2; yy += 3) rect(c, 'wood3', x0 + 4, yy, 4, 1);
        rect(c, 'ink', x0 + 38, by - 22, 3, 3); px(c, 'lantern', x0 + 39, by - 21); glow(lights, x0 + 39, by - 21, 12);
      }
      if (st >= 2) { rect(c, 'ink', x0 + 24, by - 13, 6, 11); rect(c, 'teal', x0 + 25, by - 12, 4, 10); px(c, 'gold', x0 + 28, by - 7); rect(c, 'lanternhi', x0 + 34, by - 14, 3, 3); glow(lights, x0 + 35, by - 13, 10); }
      if (st >= 3) {
        rect(c, 'ink', x0 + 14, by - 26, 4, 8); rect(c, 'stone', x0 + 15, by - 25, 2, 7);
        for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog' : 'fog2', x0 + 16 + Math.round(Math.sin(ph * 6 + i) * 2), by - 28 - Math.round(ph * 12)); }
        rect(c, 'ink', x0 + 30, by - 39, 1, 21); const w = Math.round(Math.sin(t * 3) * 1);
        rect(c, 'ember', x0 + 31, by - 38, 6, 2); rect(c, 'gold', x0 + 31, by - 36 + w, 6, 2);
      }
    },
    wishtree(c, x0, y0, l, t, lights) { // a huge old tree hung with ribbons: 1 many more ribbons; 2 lanterns; 3 a ring bench
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 6, by - 22, 12, 22); rect(c, 'wood', cx - 5, by - 22, 10, 22); rect(c, 'wood2', cx + 1, by - 22, 4, 22); rect(c, 'wood4', cx - 2, by - 14, 2, 4);
      for (const [dx, k] of [[-9, -1], [9, 1]]) for (let i = 0; i < 8; i++) px(c, 'wood2', cx + k * 4 + Math.round(dx * i / 8), by - 20 - i);
      rect(c, 'ink', cx - 9, by - 2, 18, 2); rect(c, 'wood', cx - 8, by - 2, 4, 1); rect(c, 'wood', cx + 5, by - 2, 4, 1);
      const WT = SEASON === 'autumn' ? ['ember2', 'lantern2', 'lantern', 'gold'] : SEASON === 'winter' ? ['pine', 'moss2', 'foam2', 'white'] : ['pine', 'moss2', 'moss', 'grass'];
      blob(c, WT[0], cx, by - 34, 20, 12); blob(c, WT[1], cx - 2, by - 37, 16, 9, null); blob(c, WT[2], cx - 5, by - 40, 9, 5, null);
      for (let i = 0; i < 10; i++) px(c, WT[3], cx - 14 + i * 3, by - 41 + (i % 3) * 3);
      const COLS = ['ember', 'gold', 'rose', 'sea3', 'white', 'plum', 'teal', 'cream'];
      const n = st >= 1 ? 12 : 5;
      for (let i = 0; i < n; i++) {
        const rx = cx - 17 + Math.floor(C.h2(i, l.tileX, 61) * 34), ry = by - 26 + Math.floor(C.h2(i, l.tileY, 62) * 4), len = 3 + (i % 3);
        for (let k = 0; k < len; k++) px(c, COLS[i % COLS.length], rx + Math.round(Math.sin(t * 2 + i + k * 0.5) * (k / 3)), ry + k);
      }
      if (st >= 2) for (let i = 0; i < 4; i++) { const lx = cx - 14 + i * 9, ly = by - 25 + (i % 2) * 2; px(c, 'ink', lx + 1, ly - 1); rect(c, 'lantern', lx, ly, 3, 3); px(c, 'lanternhi', lx + 1, ly + 1); glow(lights, lx + 1, ly + 1, 12); }
      if (st >= 3) { rect(c, 'ink', cx - 13, by - 5, 26, 4); rect(c, 'wood3', cx - 12, by - 4, 24, 1); rect(c, 'wood', cx - 12, by - 3, 24, 1); for (const x of [cx - 11, cx + 10]) rect(c, 'wood2', x, by - 2, 1, 2); }
    },
    oven(c, x0, y0, l, t, lights) { // a stone bread oven: 1 a fire and smoke; 2 a table with loaves; 3 a roof over it
      const cx = x0 + 14, by = y0 + 30, st = l.stage || 0;
      rect(c, 'ink', cx - 13, by - 8, 26, 8); rect(c, 'stone', cx - 12, by - 7, 24, 7); rect(c, 'stone2', cx - 12, by - 4, 24, 1);
      for (let yy = -11; yy <= 0; yy++) { const hw = Math.round(12 * Math.sqrt(1 - (yy / 12) ** 2)); rect(c, 'ink', cx - hw - 1, by - 8 + yy, hw * 2 + 3, 1); rect(c, yy < -8 ? 'stone3' : 'sand2', cx - hw, by - 8 + yy, hw * 2 + 1, 1); }
      for (let i = 0; i < 6; i++) px(c, 'sand3', cx - 8 + i * 3, by - 14 + (i % 2) * 3);
      for (let yy = 0; yy < 7; yy++) { const hw = Math.round(4 * Math.sqrt(1 - ((7 - yy) / 8) ** 2)) + 1; rect(c, 'ink', cx - hw, by - 15 + yy, hw * 2, 1); }
      rect(c, 'ink', cx + 5, by - 24, 4, 6); rect(c, 'stone2', cx + 6, by - 23, 2, 5);
      if (st >= 1) {
        const f = Math.floor(t * 8) % 3;
        rect(c, 'ember', cx - 3, by - 11, 6, 3); rect(c, f ? 'lantern' : 'lanternhi', cx - 2, by - 12 + (f % 2), 4, 2); glow(lights, cx, by - 11, 16);
        for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog' : 'fog2', cx + 7 + Math.round(Math.sin(ph * 6 + i) * 2), by - 26 - Math.round(ph * 14)); }
      }
      if (st >= 2) { const tx = x0 + 22; rect(c, 'ink', tx - 1, by - 8, 10, 3); rect(c, 'wood3', tx, by - 7, 8, 1); rect(c, 'wood2', tx, by - 5, 1, 5); rect(c, 'wood2', tx + 7, by - 5, 1, 5); for (const bx of [tx + 1, tx + 4]) { rect(c, 'ink', bx - 1, by - 11, 4, 3); rect(c, 'wood3', bx, by - 10, 2, 2); px(c, 'sand', bx, by - 10); } }
      if (st >= 3) { for (const px0 of [cx - 15, cx + 15]) rect(c, 'wood2', px0, by - 26, 1, 26); for (let r = 0; r < 5; r++) rect(c, 'ink', cx - 18 + r, by - 27 - r, 36 - r * 2, 1), rect(c, 'ember2', cx - 17 + r, by - 27 - r, Math.max(0, 34 - r * 2), 1); }
    },
    lookout(c, x0, y0, l, t, lights) { // a wooden lookout tower on four legs: 1 a roof; 2 a lantern; 3 a flag and someone keeping watch
      const cx = x0 + 16, by = y0 + 30, st = l.stage || 0, top = by - 36;
      for (const [a, b] of [[cx - 12, cx - 8], [cx + 12, cx + 8]]) for (let yy = 0; yy <= 36; yy++) { const x = Math.round(a + (b - a) * (yy / 36)); rect(c, 'ink', x - 1, by - yy, 3, 1); px(c, 'wood', x, by - yy); }
      for (const yy of [by - 10, by - 22]) { const hw = Math.round(11 - ((by - yy) / 36) * 4); rect(c, 'wood2', cx - hw, yy, hw * 2, 1); for (let i = 0; i < hw * 2; i++) px(c, 'wood2', cx - hw + i, yy - 10 + Math.round((i / (hw * 2)) * 10)); }
      for (let yy = by - 34; yy < by; yy += 3) rect(c, 'wood3', cx - 1, yy, 3, 1);
      rect(c, 'ink', cx - 12, top - 1, 24, 4); rect(c, 'wood3', cx - 11, top, 22, 1); rect(c, 'wood', cx - 11, top + 1, 22, 1);
      for (let x = cx - 11; x <= cx + 10; x += 3) rect(c, 'wood2', x, top - 6, 1, 5); rect(c, 'ink', cx - 12, top - 7, 24, 2); rect(c, 'wood3', cx - 11, top - 7, 22, 1);
      if (st >= 3) { rect(c, 'ink', cx + 2, top - 13, 5, 7); rect(c, 'sea2', cx + 3, top - 9, 3, 3); rect(c, 'skin2', cx + 3, top - 12, 3, 3); rect(c, 'ink', cx - 2, top - 11, 5, 1); }
      if (st >= 1) { for (const px0 of [cx - 11, cx + 10]) rect(c, 'wood2', px0, top - 18, 1, 12); for (let r = 0; r < 6; r++) rect(c, 'ink', cx - 14 + r, top - 19 - r, 28 - r * 2, 1), rect(c, 'ember', cx - 13 + r, top - 19 - r, Math.max(0, 26 - r * 2), 1); }
      if (st >= 2) { rect(c, 'lantern', cx - 9, top - 16, 2, 3); glow(lights, cx - 8, top - 15, 16); }
      if (st >= 3) { rect(c, 'ink', cx, top - 34, 1, 10); const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'gold', cx + 1, top - 33, 5, 2); rect(c, 'ember', cx + 1, top - 31 + w, 5, 1); }
    },
    apiary(c, x0, y0, l, t, lights) { // straw beehives on a bench: 1 more hives; 2 a honey stall; 3 flowers all round
      const by = y0 + 14, st = l.stage || 0;
      rect(c, 'ink', x0 + 1, by - 5, 46, 3); rect(c, 'wood3', x0 + 2, by - 4, 44, 1);
      for (const x of [x0 + 3, x0 + 23, x0 + 44]) rect(c, 'wood2', x, by - 2, 1, 2);
      const hives = st >= 1 ? [6, 15, 24, 33] : [9, 21, 33], R = st >= 1 ? 3 : 4;
      for (const hx of hives) {
        const x = x0 + hx;
        for (let r = 0; r < 8; r++) { const hw = Math.round(R * Math.sqrt(1 - ((7 - r) / 8) ** 2)); rect(c, 'ink', x - hw - 1, by - 13 + r, hw * 2 + 3, 1); rect(c, r % 2 ? 'gold2' : 'gold', x - hw, by - 13 + r, hw * 2 + 1, 1); }
        rect(c, 'ink', x, by - 7, 1, 2);
      }
      for (let i = 0; i < 5; i++) { const bt = t * 2.5 + i * 1.7; px(c, 'ink', x0 + 24 + Math.round(Math.sin(bt) * 20), by - 16 + Math.round(Math.cos(bt * 1.4) * 4)); }
      if (st >= 2) { const sx = x0 + 40; for (let k = 0; k < 3; k++) { rect(c, 'ink', sx + k * 3 - 1 - 2, by - 10, 3, 4); px(c, 'gold', sx + k * 3 - 2, by - 9); px(c, 'lantern', sx + k * 3 - 2, by - 8); } }
      if (st >= 3) for (let i = 0; i < 12; i++) { const fx = x0 + 1 + i * 4, fy = by + 1 + (i % 2); px(c, 'moss2', fx, fy + 1); px(c, ['rose', 'white', 'plum', 'gold'][i % 4], fx, fy); }
    },
    maze(c, x0, y0, l, t, lights) { // a hedge maze: 0 young low hedges; 1 grown; 2 a gold statue in the middle; 3 lanterns at the way in
      const st = l.stage || 0, N = 5, S = 9, mx = x0 + 1, my = y0 + 3, k = st >= 1 ? ['pine', 'moss2'] : ['moss2', 'moss'], th = st >= 1 ? 3 : 2;
      rect(c, 'sand', mx, my, N * S + 1, N * S + 1);
      const hw = (x, y, w) => { rect(c, 'ink', x - 1, y - th, w + 2, th + 2); rect(c, k[0], x, y - th + 1, w, th); rect(c, k[1], x, y - th + 1, w, 1); };
      const vw = (x, y, h) => { rect(c, 'ink', x - 1, y - th, 4, h + th + 1); rect(c, k[0], x, y - th + 1, 2, h + th - 1); };
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const north = j > 0 && (i === N - 1 || C.h2(i + l.tileX * 3, j + l.tileY * 5, 71) < 0.5);
        if (j > 0 && !north) hw(mx + i * S, my + j * S, S);
        if (i < N - 1 && (j === 0 || north)) vw(mx + (i + 1) * S - 1, my + j * S, S);
      }
      hw(mx, my, N * S + 1); vw(mx - 1, my, N * S); vw(mx + N * S - 1, my, N * S);
      const gate = mx + 2 * S;
      hw(mx, my + N * S, 2 * S); hw(gate + S, my + N * S, 2 * S + 1);
      if (st >= 2) { const sx = mx + 2 * S + 4, sy = my + 3 * S - 1; rect(c, 'ink', sx - 2, sy - 9, 5, 10); rect(c, 'gold', sx - 1, sy - 8, 3, 6); rect(c, 'gold2', sx, sy - 8, 1, 6); rect(c, 'stone', sx - 2, sy - 2, 5, 2); }
      if (st >= 3) for (const lx of [gate - 2, gate + S + 1]) { rect(c, 'ink', lx, my + N * S - 10, 1, 12); rect(c, 'lantern', lx - 1, my + N * S - 12, 3, 3); glow(lights, lx, my + N * S - 11, 12); }
    },
    sundial(c, x0, y0, l, t, lights) { // a stone sundial whose shadow turns: 1 a ring of flowers; 2 a gold dial
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0;
      rect(c, 'ink', cx - 4, by - 9, 8, 9); rect(c, 'stone', cx - 3, by - 8, 6, 8); rect(c, 'stone3', cx - 3, by - 8, 2, 8); rect(c, 'ink', cx - 5, by - 1, 10, 1);
      rect(c, 'ink', cx - 7, by - 13, 14, 5); rect(c, st >= 2 ? 'gold' : 'stone3', cx - 6, by - 12, 12, 3);
      const a = t * 0.4; for (let r = 1; r <= 5; r++) px(c, 'stone2', cx + Math.round(Math.cos(a) * r), by - 11 + Math.round(Math.sin(a) * r * 0.3));
      rect(c, 'ink', cx - 1, by - 16, 1, 4); px(c, 'ink', cx, by - 14);
      if (st >= 1) for (let i = 0; i < 8; i++) { const fa = (i / 8) * Math.PI * 2, fx = cx + Math.round(Math.cos(fa) * 7), fy = by - 1 + Math.round(Math.sin(fa) * 2); px(c, 'moss2', fx, fy + 1); px(c, ['rose', 'gold', 'white', 'plum'][i % 4], fx, fy); }
    },
    totem(c, x0, y0, l, t, lights) { // a carved pole of faces with wings on top: 1 painted; 2 eyes that glow at night; 3 ribbons
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0;
      const P = st >= 1 ? [['ember', 'ember2'], ['teal', 'teal2'], ['gold', 'gold2']] : [['wood3', 'wood'], ['wood', 'wood2'], ['wood3', 'wood']];
      for (let k = 0; k < 3; k++) {
        const y = by - 10 - k * 10, [a, b] = P[k];
        rect(c, 'ink', cx - 5, y - 1, 10, 11); rect(c, a, cx - 4, y, 8, 10); rect(c, b, cx + 2, y, 2, 10);
        rect(c, st >= 2 ? 'lanternhi' : 'ink', cx - 3, y + 3, 2, 2); rect(c, st >= 2 ? 'lanternhi' : 'ink', cx + 1, y + 3, 2, 2);
        rect(c, 'ink', cx - 2, y + 7, 4, 1); if (k === 1) rect(c, 'ink', cx - 1, y + 5, 2, 2);
      }
      if (st >= 2) glow(lights, cx, by - 22, 14);
      const wy = by - 34;
      rect(c, 'ink', cx - 12, wy - 1, 24, 4); rect(c, st >= 1 ? 'sea3' : 'wood3', cx - 11, wy, 22, 2); px(c, 'ink', cx - 12, wy - 2); px(c, 'ink', cx + 11, wy - 2);
      rect(c, 'ink', cx - 3, wy - 5, 6, 5); rect(c, st >= 1 ? 'ember' : 'wood', cx - 2, wy - 4, 4, 4);
      if (st >= 3) for (let i = 0; i < 2; i++) { const s = i ? 1 : -1; for (let k = 0; k < 7; k++) px(c, i ? 'rose' : 'gold', cx + s * (12 + Math.round(Math.sin(t * 3 + k * 0.6) * 1)), wy + 2 + k); }
    },
    // added 2026-11-14 (idea build, a viewer's idea): a guild hall that takes villagers' requests. A
    // half-timbered hall with a plum roof, a gold shield sign in the gable and double doors; beside it a
    // request board under a little roof with paper notes pinned on. 1 lit windows, a door lantern, more
    // notes; 2 the guild master (grey hair, white beard, plum robe) pinning up a request; 3 the board full
    // with a gold seal on a finished request and a guild flag on the roof.
    guildhall(c, x0, y0, l, t, lights) {
      const by = y0 + 32, st = l.stage || 0, L = x0 + 2, W = 29, cx = L + 14, wt = by - 17;
      rect(c, 'ink', L - 1, by - 4, W + 2, 4); rect(c, 'stone', L, by - 3, W, 3); rect(c, 'stone3', L, by - 3, W, 1); // stone plinth
      rect(c, 'ink', L - 1, wt - 1, W + 2, 14); rect(c, 'cream', L, wt, W, 13); // the walls
      for (const x of [L, L + 7, L + 21, L + W - 1]) rect(c, 'wood2', x, wt, 1, 13); // timber frame
      rect(c, 'wood2', L, wt, W, 1); rect(c, 'wood2', L, wt + 5, W, 1);
      for (const wx of [L + 1, L + 22]) { // a window each side, lit from stage 1
        rect(c, 'ink', wx, wt + 7, 5, 5); rect(c, st >= 1 ? 'lanternhi' : 'night', wx + 1, wt + 8, 3, 3);
        rect(c, 'wood2', wx + 2, wt + 8, 1, 3); rect(c, 'wood2', wx + 1, wt + 9, 3, 1);
        if (st >= 1) glow(lights, wx + 2, wt + 9, 10); else px(c, 'fog2', wx + 1, wt + 8);
      }
      rect(c, 'ink', cx - 4, by - 15, 9, 11); rect(c, 'wood', cx - 3, by - 14, 7, 10); rect(c, 'wood2', cx, by - 14, 1, 10); // double doors
      px(c, 'ink', cx - 3, by - 14); px(c, 'ink', cx + 3, by - 14); px(c, 'gold', cx - 1, by - 9); px(c, 'gold', cx + 1, by - 9);
      for (let r = 0; r < 12; r++) { // the gable roof, plum shingles
        const hw = Math.max(1, Math.round(17 - r * 1.4)), y = wt - 2 - r;
        rect(c, 'ink', cx - hw - 1, y, hw * 2 + 3, 1); rect(c, r % 3 === 2 ? 'plum2' : 'plum', cx - hw, y, hw * 2 + 1, 1);
      }
      rect(c, 'ink', cx - 1, wt - 14, 3, 1);
      rect(c, 'ink', cx - 5, wt - 12, 11, 9); rect(c, 'wood3', cx - 4, wt - 11, 9, 7); // the guild sign: a gold shield
      rect(c, 'gold', cx - 2, wt - 10, 5, 3); rect(c, 'gold', cx - 1, wt - 7, 3, 1); px(c, 'gold', cx, wt - 6);
      rect(c, 'gold2', cx + 1, wt - 10, 2, 3); px(c, 'gold2', cx + 1, wt - 7); rect(c, 'ember', cx - 2, wt - 10, 5, 1);
      if (st >= 1) { px(c, 'ink', cx + 5, by - 14); rect(c, 'lantern', cx + 5, by - 13, 2, 3); glow(lights, cx + 6, by - 12, 12); }
      // the request board: two posts, a little roof, paper notes pinned on
      const bx = x0 + 37;
      for (const p of [bx, bx + 9]) { rect(c, 'ink', p - 1, by - 17, 3, 17); rect(c, 'wood2', p, by - 17, 1, 17); }
      rect(c, 'ink', bx - 2, by - 19, 14, 2); rect(c, 'ember2', bx - 1, by - 18, 12, 1);
      rect(c, 'ink', bx + 1, by - 21, 8, 2); rect(c, 'ember2', bx + 2, by - 20, 6, 1);
      rect(c, 'ink', bx - 1, by - 16, 12, 10); rect(c, 'wood3', bx, by - 15, 10, 8); rect(c, 'wood', bx, by - 11, 10, 1);
      const slots = [[1, 14], [7, 10], [4, 14], [1, 10], [7, 14], [4, 10]], n = st >= 2 ? 6 : st >= 1 ? 5 : 3;
      for (let i = 0; i < n; i++) {
        const [dx, dy] = slots[i], nx = bx + dx, ny = by - dy;
        rect(c, i % 2 ? 'white' : 'cream', nx, ny, 2, 3); px(c, 'stone', nx, ny + 2); px(c, i % 2 ? 'teal' : 'ember', nx, ny);
      }
      if (st >= 3) { px(c, 'gold', bx + 5, by - 8); px(c, 'gold2', bx + 4, by - 8); }
      if (st >= 2) { // the guild master pinning up a request
        const gx = x0 + 33;
        rect(c, 'ink', gx - 1, by - 15, 5, 15);
        rect(c, 'stone3', gx, by - 14, 3, 1); rect(c, 'skin2', gx, by - 13, 3, 1); px(c, 'ink', gx + 2, by - 13); rect(c, 'white', gx, by - 12, 3, 1);
        rect(c, 'plum', gx, by - 10, 3, 9); rect(c, 'plum2', gx + 2, by - 10, 1, 9); rect(c, 'gold', gx, by - 6, 3, 1);
        px(c, 'skin2', gx + 3, by - 9); rect(c, 'white', gx + 3, by - 11, 2, 2);
      }
      if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx, wt - 21, 1, 9); rect(c, 'plum', cx + 1, wt - 20, 6, 2); rect(c, 'gold', cx + 1, wt - 18 + w, 6, 1); }
      // added 2026-11-28 (expansion run, idea UgxUcclA0_ZP-biP6jp4AaABAg): stages 4-6 make it a craft guild that keeps
      // the makers' prices, quality and standards. 4 the guild's mark (a dark anvil) on the gold shield and a red wax
      // quality seal hanging under the sign; 5 an anvil with a red-hot bar under the request board, and every request
      // note carries the guild's gold stamp; 6 plum and gold guild bunting from the gable to the board.
      if (st >= 4) {
        rect(c, 'ink', cx - 2, wt - 9, 5, 1); px(c, 'ink', cx, wt - 8); rect(c, 'ink', cx - 1, wt - 7, 3, 1);
        rect(c, 'ink', cx - 2, wt - 3, 5, 4); rect(c, 'ember', cx - 1, wt - 2, 3, 2); px(c, 'ember2', cx + 1, wt - 1); px(c, 'gold', cx - 1, wt - 2);
        px(c, 'ember', cx - 2, wt + 1); px(c, 'ember', cx + 2, wt + 1);
      }
      if (st >= 5) {
        rect(c, 'ink', bx + 2, by - 6, 6, 3); rect(c, 'stone3', bx + 3, by - 5, 4, 1); px(c, 'ember', bx + 4, by - 6); px(c, 'lantern', bx + 5, by - 6);
        rect(c, 'ink', bx + 3, by - 3, 4, 3); rect(c, 'stone2', bx + 4, by - 2, 2, 1);
        glow(lights, bx + 5, by - 6, 6);
        for (const [dx, dy] of slots) px(c, 'gold', bx + dx + 1, by - dy + 1);
      }
      if (st >= 6) for (let i = 0; i <= 12; i++) {
        const x = cx + 2 + i * 2, y = Math.round(wt - 13 + i * 0.75 + Math.sin((i / 12) * Math.PI) * 3);
        px(c, 'stone2', x, y); px(c, 'stone2', x + 1, y);
        if (i % 2 === 1) { px(c, i % 4 === 1 ? 'plum' : 'gold', x, y + 1); px(c, i % 4 === 1 ? 'plum' : 'gold', x + 1, y + 1); px(c, i % 4 === 1 ? 'plum' : 'gold', x, y + 2); }
      }
    },
    // ---- added 2026-11-14 (expansion run, viewers' ideas) ----
    // A town hall for the middle of the village: a pale stone hall with tall windows, two white columns by an
    // oak door, steps, a pediment and a clock tower whose minute hand turns. 1 lit windows and lanterns on the
    // columns; 2 plum banners on the columns and flower boxes under the windows; 3 a bell in the belfry and a flag.
    townhall(c, x0, y0, l, t, lights) {
      const cx = x0 + 24, by = y0 + 30, st = l.stage || 0, L = x0 + 3, W = 42, wt = by - 22;
      rect(c, 'ink', L - 1, wt - 1, W + 2, 21); rect(c, 'stone3', L, wt, W, 19); // the walls
      for (let yy = wt + 4; yy < by - 3; yy += 4) rect(c, 'stone', L, yy, W, 1);
      rect(c, 'stone', L + W - 3, wt, 3, 19);
      for (const wx of [L + 2, L + 8, L + 31, L + 37]) { // tall windows, lit from stage 1
        rect(c, 'ink', wx - 1, wt + 4, 5, 9); rect(c, st >= 1 ? 'lanternhi' : 'night', wx, wt + 5, 3, 7); rect(c, 'stone3', wx + 1, wt + 5, 1, 7);
        if (st >= 1) glow(lights, wx + 1, wt + 8, 9); else px(c, 'fog2', wx, wt + 5);
        if (st >= 2) { rect(c, 'ink', wx - 1, wt + 13, 5, 2); px(c, 'rose', wx, wt + 13); px(c, 'gold', wx + 2, wt + 13); }
      }
      rect(c, 'ink', cx - 11, by - 4, 22, 4); rect(c, 'stone3', cx - 10, by - 3, 20, 1); rect(c, 'stone', cx - 10, by - 2, 20, 1); rect(c, 'stone2', cx - 10, by - 1, 20, 1); // steps
      rect(c, 'ink', cx - 4, by - 15, 9, 11); rect(c, 'wood', cx - 3, by - 14, 7, 10); rect(c, 'wood2', cx, by - 14, 1, 10); // the door
      px(c, 'ink', cx - 3, by - 14); px(c, 'ink', cx + 3, by - 14); px(c, 'gold', cx - 1, by - 9); px(c, 'gold', cx + 1, by - 9);
      for (const p of [cx - 9, cx + 7]) { // two white columns
        rect(c, 'ink', p - 1, wt, 4, 18); rect(c, 'white', p, wt + 1, 2, 17); rect(c, 'stone3', p + 1, wt + 2, 1, 16);
        if (st >= 2) { rect(c, 'ink', p - 1, wt + 2, 4, 9); rect(c, 'plum', p, wt + 3, 2, 7); px(c, 'gold', p, wt + 5); px(c, 'gold', p + 1, wt + 5); px(c, 'ink', p, wt + 10); }
        if (st >= 1) { rect(c, 'ink', p - 1, by - 13, 4, 4); px(c, 'lantern', p, by - 12); px(c, 'lanternhi', p + 1, by - 12); px(c, 'lantern', p, by - 11); px(c, 'lantern', p + 1, by - 11); glow(lights, p + 1, by - 11, 12); }
      }
      rect(c, 'ink', L - 3, wt - 3, W + 6, 3); rect(c, 'white', L - 2, wt - 2, W + 4, 1); // the cornice
      for (let r = 0; r < 7; r++) { const hw = 15 - r * 2; rect(c, 'ink', cx - hw - 1, wt - 4 - r, hw * 2 + 3, 1); rect(c, r === 0 ? 'stone' : 'stone3', cx - hw, wt - 4 - r, hw * 2 + 1, 1); }
      const tt = wt - 30; // the clock tower
      rect(c, 'ink', cx - 6, tt, 13, 21); rect(c, 'stone3', cx - 5, tt + 1, 11, 20); rect(c, 'stone', cx + 3, tt + 1, 3, 20);
      rect(c, 'ink', cx - 3, tt + 2, 7, 5);
      if (st >= 3) { rect(c, 'gold', cx - 1, tt + 3, 3, 3); px(c, 'gold2', cx + 1, tt + 5); }
      rect(c, 'ink', cx - 4, tt + 8, 9, 9); rect(c, 'white', cx - 3, tt + 9, 7, 7);
      px(c, 'ink', cx, tt + 12); px(c, 'ink', cx, tt + 11); px(c, 'ink', cx, tt + 10);
      const ma = t * 0.6; for (let r = 1; r <= 3; r++) px(c, 'ink', cx + Math.round(Math.cos(ma) * r), tt + 12 + Math.round(Math.sin(ma) * r));
      for (let r = 0; r < 9; r++) { const hw = Math.max(0, 7 - Math.round(r * 0.85)); rect(c, 'ink', cx - hw - 1, tt - 1 - r, hw * 2 + 3, 1); rect(c, r % 3 === 2 ? 'sea' : 'sea2', cx - hw, tt - 1 - r, hw * 2 + 1, 1); }
      px(c, 'ink', cx, tt - 10); px(c, 'gold', cx, tt - 11);
      if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx, tt - 20, 1, 9); rect(c, 'ember', cx + 1, tt - 19, 6, 2); rect(c, 'gold', cx + 1, tt - 17 + w, 6, 1); }
    },
    // A sawmill by the shore: a water wheel in a mill race beside an open timber shed with a round saw blade
    // and a log on the bench. 1 the wheel turns, the blade spins and sawdust flies; 2 a stack of fresh planks;
    // 3 a lantern under the roof and a saw sign on top.
    sawmill(c, x0, y0, l, t, lights) {
      const by = y0 + 30, st = l.stage || 0, L = x0 + 18, W = 28, sx = L + 15, sy = by - 10;
      const wx = x0 + 9, wy = by - 11, a0 = st >= 1 ? t * 1.4 : 0.3;
      rect(c, 'ink', x0, by - 4, 19, 4); rect(c, 'sea2', x0 + 1, by - 3, 17, 3); rect(c, 'sea3', x0 + 1, by - 3, 17, 1); // the mill race
      rect(c, 'wood2', wx, wy, L - wx, 1); // the axle
      for (let i = 0; i < 48; i++) { const a = (i / 48) * Math.PI * 2; px(c, 'ink', wx + Math.round(Math.cos(a) * 9), wy + Math.round(Math.sin(a) * 9)); px(c, 'wood2', wx + Math.round(Math.cos(a) * 8), wy + Math.round(Math.sin(a) * 8)); }
      for (let k = 0; k < 8; k++) {
        const a = a0 + (k * Math.PI) / 4, ca = Math.cos(a), sa = Math.sin(a);
        for (let r = 1; r <= 7; r++) px(c, 'wood', wx + Math.round(ca * r), wy + Math.round(sa * r));
        rect(c, 'wood3', wx + Math.round(ca * 9) - 1, wy + Math.round(sa * 9) - 1, 2, 2);
      }
      rect(c, 'ink', wx - 1, wy - 1, 3, 3); px(c, 'stone3', wx, wy);
      if (st >= 1) for (let i = 0; i < 3; i++) { const ph = (t * 1.2 + i / 3) % 1; px(c, 'foam', wx - 8 + Math.round(ph * 16), by - 3); }
      rect(c, 'ink', L - 1, by - 21, W + 2, 21); rect(c, 'wood4', L, by - 20, W, 20); // the open shed, dark inside
      for (const p of [L, L + W - 2]) { rect(c, 'wood', p, by - 20, 2, 20); rect(c, 'wood2', p + 1, by - 20, 1, 20); }
      rect(c, 'wood2', L, by - 20, W, 2);
      for (let r = 0; r < 5; r++) { rect(c, 'ink', L - 3, by - 22 - r, W + 6 - r * 2, 1); rect(c, r % 2 ? 'wood2' : 'wood', L - 2, by - 22 - r, W + 4 - r * 2, 1); }
      blob(c, 'stone3', sx, sy, 5, 5); px(c, 'stone', sx + 1, sy + 1); px(c, 'stone', sx - 2, sy + 2); // the saw blade
      const sa0 = st >= 1 ? t * 10 : 0;
      for (let k = 0; k < 8; k++) { const a = sa0 + (k * Math.PI) / 4; px(c, 'stone2', sx + Math.round(Math.cos(a) * 4), sy + Math.round(Math.sin(a) * 4)); }
      rect(c, 'ink', sx - 1, sy - 1, 2, 2);
      rect(c, 'ink', L + 2, by - 10, W - 4, 3); rect(c, 'wood3', L + 3, by - 9, W - 6, 1); // the bench
      for (const lx of [L + 4, L + W - 5]) rect(c, 'wood2', lx, by - 7, 1, 7);
      rect(c, 'ink', L + 3, by - 14, 10, 4); rect(c, 'wood', L + 4, by - 13, 8, 2); rect(c, 'wood3', L + 3, by - 13, 1, 2); // the log
      if (st >= 1) for (let i = 0; i < 5; i++) { const ph = (t * 1.5 + i / 5) % 1; px(c, i % 2 ? 'sand' : 'sand2', sx + 3 + Math.round(ph * 7), sy - 2 - Math.round(Math.sin(ph * 3) * 4) + Math.round(ph * 8)); }
      if (st >= 2) { rect(c, 'ink', L + 15, by - 5, 12, 5); for (let r = 0; r < 4; r++) rect(c, r % 2 ? 'wood' : 'wood3', L + 16, by - 4 + r, 10, 1); }
      if (st >= 3) {
        px(c, 'ink', L + W - 6, by - 18); rect(c, 'ink', L + W - 7, by - 17, 3, 4); px(c, 'lanternhi', L + W - 6, by - 16); px(c, 'lantern', L + W - 6, by - 15); glow(lights, L + W - 6, by - 15, 12);
        px(c, 'wood2', L + 10, by - 27); px(c, 'wood2', L + 18, by - 27);
        rect(c, 'ink', L + 8, by - 33, 13, 6); rect(c, 'wood3', L + 9, by - 32, 11, 4); rect(c, 'stone3', L + 11, by - 31, 7, 2);
        for (let k = 0; k < 4; k++) px(c, 'ink', L + 11 + k * 2, by - 29);
      }
    },
    // A stone fox statue (a kitsune) on a plinth, three tails fanned up behind it. 1 a red bib; 2 a little
    // stone lantern and offerings; 3 foxfire: three pale flames circling it, glowing at night.
    foxstatue(c, x0, y0, l, t, lights) {
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0;
      rect(c, 'ink', cx - 6, by - 6, 12, 6); rect(c, 'stone2', cx - 5, by - 5, 10, 4); rect(c, 'stone', cx - 5, by - 5, 10, 1);
      const tails = [];
      for (let k = 0; k < 3; k++) for (let i = 0; i < 9; i++) tails.push([cx + 1 + k * 2 + Math.round(Math.sin((i / 8) * Math.PI) * 2), by - 8 - i - k * 2, i]);
      for (const [x, y] of tails) rect(c, 'ink', x - 1, y - 1, 4, 3);
      for (const [x, y, i] of tails) rect(c, i >= 7 ? 'white' : 'stone', x, y, 2, 1);
      rect(c, 'ink', cx - 5, by - 17, 9, 11); rect(c, 'stone', cx - 4, by - 16, 7, 10); rect(c, 'stone3', cx - 3, by - 15, 3, 8); // the body
      px(c, 'stone3', cx - 3, by - 7); px(c, 'stone3', cx, by - 7);
      rect(c, 'ink', cx - 5, by - 23, 9, 7); rect(c, 'stone', cx - 4, by - 22, 7, 5); rect(c, 'stone3', cx - 3, by - 19, 5, 2); // the head
      rect(c, 'ink', cx - 5, by - 26, 3, 3); px(c, 'stone', cx - 4, by - 24); rect(c, 'ink', cx + 1, by - 26, 3, 3); px(c, 'stone', cx + 2, by - 24);
      px(c, 'ink', cx - 3, by - 21); px(c, 'ink', cx + 1, by - 21); px(c, 'ink', cx - 1, by - 18);
      if (st >= 1) { rect(c, 'ember', cx - 4, by - 16, 7, 2); rect(c, 'ember', cx - 3, by - 14, 5, 1); px(c, 'ember2', cx - 1, by - 13); }
      if (st >= 2) {
        rect(c, 'ink', cx - 12, by - 10, 7, 2); rect(c, 'ink', cx - 11, by - 8, 5, 8); rect(c, 'stone', cx - 10, by - 7, 3, 7); rect(c, 'lanternhi', cx - 10, by - 6, 3, 2); glow(lights, cx - 9, by - 5, 10);
        px(c, 'rose', cx + 6, by - 1); px(c, 'white', cx + 7, by - 1); px(c, 'gold', cx + 7, by);
      }
      if (st >= 3) for (let i = 0; i < 3; i++) {
        const a = t * 1.2 + i * 2.1, fx = cx - 1 + Math.round(Math.cos(a) * 9), fy = by - 20 + Math.round(Math.sin(a) * 3);
        rect(c, 'foam', fx, fy, 2, 2); px(c, 'white', fx, fy); glow(lights, fx + 1, fy + 1, 8);
      }
    },
    // A stone warrior statue on a tall plinth: helmet, round shield, sword raised. 1 a red crest and a gold
    // shield boss; 2 a gold name plaque and flowers at the foot; 3 a gilded sword and two burning torches.
    warriorstatue(c, x0, y0, l, t, lights) {
      const cx = x0 + 8, by = y0 + 15, st = l.stage || 0, mt = st >= 3 ? ['gold', 'gold2'] : ['stone3', 'stone'];
      rect(c, 'ink', cx - 7, by - 8, 14, 8); rect(c, 'stone2', cx - 6, by - 7, 12, 6); rect(c, 'stone', cx - 6, by - 7, 12, 1);
      if (st >= 2) { rect(c, 'ink', cx - 3, by - 5, 6, 3); rect(c, 'gold', cx - 2, by - 4, 4, 1); for (let i = 0; i < 6; i++) { px(c, 'moss2', cx - 6 + i * 2 + (i > 2 ? 2 : 0), by + 1); px(c, ['rose', 'gold', 'white'][i % 3], cx - 6 + i * 2 + (i > 2 ? 2 : 0), by); } }
      rect(c, 'ink', cx - 4, by - 17, 8, 9); rect(c, 'stone', cx - 3, by - 16, 6, 8); rect(c, 'ink', cx, by - 13, 1, 5); // legs
      rect(c, 'ink', cx - 5, by - 27, 10, 11); rect(c, 'stone', cx - 4, by - 26, 8, 9); rect(c, 'stone3', cx - 4, by - 26, 2, 9); rect(c, 'stone2', cx - 4, by - 18, 8, 1); // body
      rect(c, 'ink', cx - 3, by - 33, 7, 7); rect(c, 'stone', cx - 2, by - 32, 5, 5); rect(c, 'stone3', cx - 2, by - 32, 5, 1); rect(c, 'ink', cx - 1, by - 30, 3, 1); // helmet
      rect(c, 'ink', cx - 1, by - 36, 3, 3); rect(c, st >= 1 ? 'ember' : 'stone', cx, by - 35, 1, 2);
      rect(c, 'ink', cx + 4, by - 31, 3, 7); rect(c, 'stone', cx + 5, by - 30, 1, 5); // the raised arm
      rect(c, 'ink', cx + 4, by - 44, 3, 13); rect(c, mt[0], cx + 5, by - 43, 1, 11); // the sword
      rect(c, 'ink', cx + 2, by - 33, 7, 2); rect(c, mt[1], cx + 3, by - 33, 5, 1);
      blob(c, 'stone', cx - 6, by - 21, 3, 4); px(c, st >= 1 ? 'gold' : 'stone3', cx - 6, by - 21); // the shield
      if (st >= 3) for (const lx of [cx - 11, cx + 10]) {
        const f = Math.floor(t * 8 + lx) % 2;
        rect(c, 'ink', lx, by - 12, 2, 12); rect(c, 'ember', lx, by - 15, 2, 3); px(c, f ? 'lantern' : 'lanternhi', lx, by - 16); glow(lights, lx + 1, by - 14, 12);
      }
    },
    // A chicken farm: a red-roofed coop on legs with a ramp, and a dirt run with hens that peck. 1 a lit nest
    // window and a third hen; 2 chicks and an egg basket; 3 a rooster crowing on the roof.
    henhouse(c, x0, y0, l, t, lights) {
      const by = y0 + 30, st = l.stage || 0, hx = x0 + 11;
      rect(c, 'sand2', x0 + 23, by - 9, 23, 8);
      for (let i = 0; i < 8; i++) px(c, 'sand3', x0 + 24 + Math.floor(C.h2(i, l.tileX, 81) * 21), by - 8 + (i % 4) * 2);
      rect(c, 'wood2', x0 + 22, by - 10, 25, 1); // the back rail
      const hen = (x, y, col, k) => {
        rect(c, 'ink', x - 3, y - 5, 7, 5); rect(c, col, x - 2, y - 4, 5, 3); rect(c, 'ink', x - 4, y - 7, 2, 3); px(c, col, x - 3, y - 6);
        const peck = Math.floor(t * 2.5 + k * 1.7) % 3 === 0, hy = peck ? y - 3 : y - 7, hxx = x + 3;
        rect(c, 'ink', hxx - 1, hy - 1, 4, 4); rect(c, col, hxx, hy, 2, 2); px(c, 'ember', hxx, hy - 1); px(c, 'gold', hxx + 3, hy + 1); px(c, 'ink', hxx + 1, hy);
        px(c, 'gold', x - 1, y); px(c, 'gold', x + 1, y);
      };
      const hens = [[x0 + 28, by - 2, 'white'], [x0 + 38, by - 4, 'wood3']];
      if (st >= 1) hens.push([x0 + 42, by - 1, 'white']);
      hens.forEach(([x, y, col], k) => hen(x, y, col, k));
      if (st >= 2) for (let i = 0; i < 3; i++) { const kx = x0 + 31 + i * 3 + Math.round(Math.sin(t * 3 + i) * 1); rect(c, 'ink', kx - 1, by - 3, 3, 3); px(c, 'gold', kx, by - 2); }
      for (let x = x0 + 22; x <= x0 + 46; x += 6) rect(c, 'wood2', x, by - 10, 1, 10); // the fence
      rect(c, 'wood2', x0 + 22, by - 1, 25, 1);
      for (const lx of [x0 + 4, x0 + 18]) rect(c, 'wood2', lx, by - 8, 1, 8); // the coop on legs
      rect(c, 'ink', x0 + 2, by - 20, 19, 13); rect(c, 'wood', x0 + 3, by - 19, 17, 11);
      for (let yy = by - 16; yy < by - 8; yy += 3) rect(c, 'wood2', x0 + 3, yy, 17, 1);
      rect(c, 'ink', x0 + 13, by - 15, 4, 6);
      rect(c, 'ink', x0 + 5, by - 17, 4, 4); rect(c, st >= 1 ? 'lanternhi' : 'night', x0 + 6, by - 16, 2, 2); if (st >= 1) glow(lights, x0 + 7, by - 15, 10);
      for (let i = 0; i < 7; i++) { px(c, 'ink', x0 + 15 + i, by - 7 + i); px(c, 'wood3', x0 + 15 + i, by - 8 + i); } // the ramp
      for (let r = 0; r < 6; r++) { const hw = 11 - r * 2; rect(c, 'ink', hx - hw - 1, by - 21 - r, hw * 2 + 3, 1); rect(c, r % 2 ? 'ember2' : 'ember', hx - hw, by - 21 - r, hw * 2 + 1, 1); }
      if (st >= 2) { rect(c, 'ink', x0 + 2, by - 5, 6, 4); rect(c, 'wood3', x0 + 3, by - 4, 4, 2); px(c, 'white', x0 + 4, by - 5); px(c, 'cream', x0 + 5, by - 5); }
      if (st >= 3) {
        const rx = hx, ry = by - 27, crow = Math.floor(t * 0.8) % 3 === 0;
        rect(c, 'ink', rx - 4, ry - 9, 3, 5); px(c, 'pine', rx - 3, ry - 8); px(c, 'teal', rx - 3, ry - 7);
        rect(c, 'ink', rx - 3, ry - 5, 7, 5); rect(c, 'ember', rx - 2, ry - 4, 5, 3); rect(c, 'gold', rx - 2, ry - 4, 2, 1);
        rect(c, 'ink', rx + 2, ry - 9, 4, 5); rect(c, 'white', rx + 3, ry - 8, 2, 3); px(c, 'ember', rx + 3, ry - 10); px(c, 'ember', rx + 4, ry - 10);
        px(c, 'gold', rx + 6, ry - 7); if (crow) px(c, 'gold', rx + 6, ry - 8); px(c, 'ink', rx + 4, ry - 8);
        px(c, 'gold', rx - 1, ry); px(c, 'gold', rx + 1, ry);
      }
      // added 2026-12-05 (expansion run, idea 17992135491072758: a bigger chicken farm, more eggs for all the new
      // people): stages 4-6. 4 the farm grows: a second lit nest window in the coop and a fourth hen (cream) in the
      // run; 5 an egg crate full of eggs between the coop's legs, ready for the village; 6 a golden egg on top of
      // the crate that glints (and glows a little at night).
      if (st >= 4) {
        rect(c, 'ink', x0 + 9, by - 17, 4, 4); rect(c, 'lanternhi', x0 + 10, by - 16, 2, 2); glow(lights, x0 + 11, by - 15, 10);
        hen(x0 + 33, by - 6, 'cream', 3);
      }
      if (st >= 5) {
        rect(c, 'ink', x0 + 8, by - 5, 7, 5); rect(c, 'wood3', x0 + 9, by - 4, 5, 3); rect(c, 'wood', x0 + 9, by - 2, 5, 1); px(c, 'wood2', x0 + 11, by - 3);
        for (const ex of [x0 + 9, x0 + 11, x0 + 13]) { px(c, 'white', ex, by - 7); px(c, 'cream', ex, by - 6); }
        px(c, 'cream', x0 + 10, by - 6); px(c, 'white', x0 + 12, by - 6);
      }
      if (st >= 6) {
        px(c, 'gold', x0 + 11, by - 8); px(c, 'gold', x0 + 11, by - 7); px(c, 'gold2', x0 + 11, by - 6);
        if (Math.floor(t * 2) % 3 === 0) px(c, 'lanternhi', x0 + 12, by - 8);
        glow(lights, x0 + 11, by - 7, 6);
      }
    },
    // Defences: a wall of sharpened stakes lashed with rope. 1 torches at both ends; 2 a small watchtower
    // behind the east end; 3 red banners on the wall and a guard in the tower.
    palisade(c, x0, y0, l, t, lights) {
      const by = y0 + 14, st = l.stage || 0;
      if (st >= 2) {
        const tx = x0 + 40;
        for (const p of [tx - 6, tx + 5]) { rect(c, 'ink', p - 1, by - 38, 3, 30); rect(c, 'wood2', p, by - 38, 1, 30); }
        rect(c, 'ink', tx - 8, by - 39, 17, 4); rect(c, 'wood3', tx - 7, by - 38, 15, 1); rect(c, 'wood', tx - 7, by - 37, 15, 1);
        for (let x = tx - 7; x <= tx + 7; x += 2) rect(c, 'wood2', x, by - 44, 1, 5);
        rect(c, 'ink', tx - 8, by - 45, 17, 2); rect(c, 'wood3', tx - 7, by - 45, 15, 1);
        for (const p of [tx - 7, tx + 7]) rect(c, 'wood2', p, by - 51, 1, 6);
        for (let r = 0; r < 6; r++) { rect(c, 'ink', tx - 9 + r, by - 52 - r, 19 - r * 2, 1); rect(c, 'ember2', tx - 8 + r, by - 52 - r, Math.max(0, 17 - r * 2), 1); }
        if (st >= 3) { rect(c, 'ink', tx - 2, by - 51, 5, 6); rect(c, 'stone3', tx - 1, by - 50, 3, 2); rect(c, 'skin2', tx - 1, by - 48, 3, 2); }
      }
      for (let x = x0; x <= x0 + 44; x += 4) { // the stakes
        const h = 18 + (((x - x0) / 4) % 2) * 2;
        rect(c, 'ink', x, by - h, 4, h); rect(c, 'wood', x + 1, by - h + 1, 2, h - 1); rect(c, 'wood2', x + 2, by - h + 3, 1, h - 3);
        rect(c, 'ink', x + 1, by - h - 2, 2, 2); px(c, 'wood3', x + 1, by - h - 1);
      }
      rect(c, 'sand2', x0, by - 13, 48, 1); rect(c, 'sand2', x0, by - 5, 48, 1); // the rope lashings
      if (st >= 1) for (const lx of [x0 + 1, x0 + 45]) {
        const f = Math.floor(t * 8 + lx) % 2;
        rect(c, 'ink', lx, by - 26, 2, 6); rect(c, 'ember', lx, by - 29, 2, 3); px(c, f ? 'lantern' : 'lanternhi', lx, by - 30); glow(lights, lx + 1, by - 27, 14);
      }
      if (st >= 3) for (const bx of [x0 + 10, x0 + 26]) { rect(c, 'ink', bx, by - 16, 6, 10); rect(c, 'ember', bx + 1, by - 15, 4, 8); rect(c, 'gold', bx + 1, by - 12, 4, 1); px(c, 'ink', bx + 2, by - 7); px(c, 'ink', bx + 3, by - 7); }
      // added 2026-12-05 (expansion run, ideas Ugxp_1obx3lzoWydAC14AaABAg + UgwZCLXxuE37RcUnqeF4AaABAg: defences, and
      // Uros wants to build them): stages 4-6. 4 a dry-stone footing under the stakes; 5 a heavy gate in the middle
      // (two oak leaves with iron bands and gold rings under a lintel); 6 a round red shield with a gold boss over the
      // gate (the defenders' mark) and a torch burning on each side of it.
      if (st >= 4) {
        rect(c, 'ink', x0 - 1, by - 4, 50, 4);
        for (let i = 0; i < 12; i++) { rect(c, i % 2 ? 'stone' : 'stone3', x0 + i * 4, by - 3, 3, 1); rect(c, i % 2 ? 'stone3' : 'stone', x0 + 2 + i * 4, by - 2, 3, 1); }
        rect(c, 'stone2', x0, by - 1, 48, 1);
      }
      const pgx = x0 + 17;
      if (st >= 5) {
        rect(c, 'ink', pgx - 1, by - 26, 10, 26); rect(c, 'wood3', pgx, by - 25, 8, 1); rect(c, 'wood2', pgx, by - 24, 8, 1);
        rect(c, 'wood', pgx, by - 23, 8, 23); rect(c, 'wood2', pgx + 3, by - 23, 1, 23); rect(c, 'ink', pgx + 4, by - 23, 1, 23);
        rect(c, 'stone2', pgx, by - 19, 8, 1); rect(c, 'stone2', pgx, by - 8, 8, 1);
        px(c, 'gold', pgx + 2, by - 13); px(c, 'gold', pgx + 6, by - 13);
      }
      if (st >= 6) {
        rect(c, 'ink', pgx + 1, by - 33, 6, 7); rect(c, 'ember', pgx + 2, by - 32, 4, 5); rect(c, 'ember2', pgx + 2, by - 28, 4, 1);
        rect(c, 'gold', pgx + 3, by - 31, 2, 2); px(c, 'gold2', pgx + 4, by - 30);
        for (const lx of [pgx - 4, pgx + 10]) {
          const f = Math.floor(t * 8 + lx) % 2;
          rect(c, 'ink', lx, by - 22, 2, 6); rect(c, 'ember', lx, by - 25, 2, 3); px(c, f ? 'lantern' : 'lanternhi', lx, by - 26); glow(lights, lx + 1, by - 23, 12);
        }
      }
    },
    // added 2026-11-16 (idea build, a viewer's idea): a hospital. A white two-storey hall with a teal roof, a
    // centre gable with a red cross on a white plate, glass double doors under a striped canopy, steps. 1 lit
    // windows and lamps by the door; 2 a doctor in a white coat with a bag, flower boxes; 3 a cross flag on top.
    hospital(c, x0, y0, l, t, lights) {
      const cx = x0 + 24, by = y0 + 30, st = l.stage || 0, L = x0 + 2, W = 44, wt = by - 24;
      rect(c, 'ink', L - 1, wt - 1, W + 2, 25); rect(c, 'white', L, wt, W, 24); // the walls
      rect(c, 'stone3', L + W - 3, wt, 3, 21); rect(c, 'stone3', L, wt + 11, W, 1);
      rect(c, 'ink', L - 1, by - 3, W + 2, 3); rect(c, 'stone', L, by - 2, W, 2); // the plinth
      for (const wx of [L + 2, L + 8, L + 34, L + 40]) for (const wy of [wt + 3, wt + 14]) { // two rows of windows
        rect(c, 'ink', wx - 1, wy - 1, 5, 6); rect(c, st >= 1 ? 'lanternhi' : 'night', wx, wy, 3, 4); rect(c, 'stone3', wx + 1, wy, 1, 4);
        if (st >= 1) glow(lights, wx + 1, wy + 2, 9); else px(c, 'fog2', wx, wy);
        if (st >= 2 && wy === wt + 3) { rect(c, 'ink', wx - 1, wy + 5, 5, 2); px(c, 'rose', wx, wy + 5); px(c, 'gold', wx + 2, wy + 5); }
      }
      rect(c, 'ink', L - 3, wt - 4, W + 6, 4); rect(c, 'teal', L - 2, wt - 3, W + 4, 1); rect(c, 'teal2', L - 2, wt - 2, W + 4, 1); // the roof
      rect(c, 'ink', cx - 10, wt - 9, 21, 30); rect(c, 'white', cx - 9, wt - 8, 19, 29); rect(c, 'stone3', cx + 7, wt - 8, 2, 29); // the entrance block
      for (let r = 0; r <= 10; r++) { const hw = 11 - r, y = wt - 9 - r; rect(c, 'ink', cx - hw - 1, y, hw * 2 + 3, 1); rect(c, r % 3 === 2 ? 'teal2' : 'teal', cx - hw, y, hw * 2 + 1, 1); }
      rect(c, 'ink', cx - 5, wt - 7, 11, 11); rect(c, 'white', cx - 4, wt - 6, 9, 9); // the sign: a red cross
      rect(c, 'ember', cx - 1, wt - 5, 3, 7); rect(c, 'ember', cx - 3, wt - 3, 7, 3);
      rect(c, 'ink', cx - 4, by - 15, 9, 12); rect(c, 'sea3', cx - 3, by - 14, 7, 11); rect(c, 'stone3', cx, by - 14, 1, 11); // glass doors
      px(c, 'foam', cx - 2, by - 13); px(c, 'foam', cx + 1, by - 13);
      rect(c, 'ink', cx - 7, by - 18, 15, 3); for (let i = 0; i < 13; i++) px(c, i % 2 ? 'white' : 'ember', cx - 6 + i, by - 17); // the canopy
      rect(c, 'ink', cx - 6, by - 3, 13, 3); rect(c, 'stone3', cx - 5, by - 2, 11, 1); rect(c, 'stone', cx - 5, by - 1, 11, 1); // steps
      if (st >= 1) for (const p of [cx - 8, cx + 8]) { rect(c, 'ink', p - 1, by - 13, 3, 4); px(c, 'lantern', p, by - 12); px(c, 'lanternhi', p, by - 11); glow(lights, p, by - 11, 12); }
      if (st >= 2) { // a doctor in a white coat with a bag
        const gx = x0 + 6;
        rect(c, 'ink', gx - 1, by - 15, 5, 15);
        rect(c, 'wood2', gx, by - 14, 3, 1); rect(c, 'skin2', gx, by - 13, 3, 2); px(c, 'ink', gx + 2, by - 13);
        rect(c, 'white', gx, by - 11, 3, 8); rect(c, 'stone3', gx + 2, by - 11, 1, 8); px(c, 'teal', gx + 1, by - 10); px(c, 'teal', gx + 1, by - 9);
        rect(c, 'sea2', gx, by - 3, 1, 2); rect(c, 'sea2', gx + 2, by - 3, 1, 2);
        rect(c, 'ink', gx + 3, by - 8, 4, 4); rect(c, 'ember', gx + 4, by - 7, 2, 2);
      }
      if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx, wt - 28, 1, 10); rect(c, 'ink', cx + 1, wt - 28 + w, 7, 6); rect(c, 'white', cx + 1, wt - 27 + w, 6, 4); rect(c, 'ember', cx + 3, wt - 27 + w, 2, 4); rect(c, 'ember', cx + 1, wt - 26 + w, 6, 2); }
      // added 2026-12-05 (expansion run, idea 18136679047671603: a health check for every villager): stages 4-6 are
      // the village health check. 4 two villagers queue east of the doors for their check-up; 5 a nurse in a white
      // cap with a red cross ticks them off on a clipboard; 6 everyone is checked: a gold-and-green laurel round the
      // cross sign and a gold "checked" sticker on each one in the queue (and the nurse).
      const hcQueue = [[x0 + 40, 'sea2', 'skin1', 'wood2'], [x0 + 44, 'moss', 'skin4', 'ink']];
      if (st >= 4) for (const [gx, coat, skin, hair] of hcQueue) {
        rect(c, 'ink', gx - 1, by - 14, 5, 14);
        rect(c, hair, gx, by - 13, 3, 1); rect(c, skin, gx, by - 12, 3, 2); px(c, 'ink', gx, by - 12);
        rect(c, coat, gx, by - 10, 3, 7); px(c, skin, gx - 1, by - 7);
        rect(c, 'wood2', gx, by - 3, 1, 2); rect(c, 'wood2', gx + 2, by - 3, 1, 2);
        if (st >= 6) px(c, 'gold', gx + 1, by - 9);
      }
      if (st >= 5) { // the nurse with a clipboard, facing the queue
        const nx = x0 + 34, tick = Math.floor(t * 1.5) % 2;
        rect(c, 'ink', nx - 1, by - 16, 5, 16);
        rect(c, 'white', nx, by - 15, 3, 1); px(c, 'ember', nx + 1, by - 15);
        rect(c, 'wood', nx, by - 14, 3, 1); rect(c, 'skin2', nx, by - 13, 3, 2); px(c, 'ink', nx + 2, by - 13);
        rect(c, 'sea3', nx, by - 11, 3, 8); rect(c, 'white', nx + 1, by - 10, 1, 6);
        rect(c, 'skin2', nx, by - 3, 1, 2); rect(c, 'skin2', nx + 2, by - 3, 1, 2);
        rect(c, 'ink', nx + 3, by - 10, 3, 5); rect(c, 'white', nx + 3, by - 9, 2, 3); px(c, 'moss', nx + 3 + tick, by - 9 + tick * 2);
        if (st >= 6) px(c, 'gold', nx + 1, by - 6);
      }
      if (st >= 6) for (let i = 0; i < 5; i++) {
        px(c, i % 2 ? 'gold' : 'moss', cx - 6, wt - 6 + i * 2); px(c, i % 2 ? 'gold' : 'moss', cx + 6, wt - 6 + i * 2);
        if (i < 4) { px(c, 'moss2', cx - 7, wt - 5 + i * 2); px(c, 'moss2', cx + 7, wt - 5 + i * 2); }
      }
    },
  };
  // added 2026-11-20 (idea build, a viewer's idea): a trading post at the start of a trade route to another
  // village. A market booth with a striped awning and goods on the counter (a sack, a jar, a roll of cloth),
  // a crate, a dirt road leaving east and a signpost with one arrow pointing down the road and one back home.
  // 1 a lantern on the signpost and one under the awning; 2 the merchant (wide hat, teal coat, coin pouch)
  // beside a covered wagon ready to leave; 3 a gold coin sign on the booth and a pennant on the signpost.
  LANDMARK_DRAW.tradepost = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, L = x0 + 2, W = 16, sx = x0 + 27;
    rect(c, 'sand3', x0 + 20, by - 5, 28, 5); rect(c, 'sand2', x0 + 21, by - 4, 27, 3); rect(c, 'sand3', x0 + 22, by - 3, 26, 1); // the road
    // the booth: dark inside, two posts, a counter with goods
    rect(c, 'ink', L - 1, by - 18, W + 2, 18); rect(c, 'wood4', L, by - 17, W, 17);
    for (const p of [L, L + W - 2]) { rect(c, 'wood', p, by - 17, 2, 17); rect(c, 'wood2', p + 1, by - 17, 1, 17); }
    rect(c, 'ink', L - 1, by - 8, W + 2, 8); rect(c, 'wood', L, by - 7, W, 7); rect(c, 'wood3', L, by - 7, W, 1);
    for (let x = L + 3; x < L + W - 1; x += 4) rect(c, 'wood2', x, by - 6, 1, 6);
    rect(c, 'ink', L + 1, by - 12, 5, 4); rect(c, 'sand', L + 2, by - 11, 3, 3); px(c, 'sand2', L + 4, by - 10); // a sack
    rect(c, 'ink', L + 6, by - 12, 4, 4); rect(c, 'teal', L + 7, by - 11, 2, 3); px(c, 'foam', L + 7, by - 11); // a jar
    rect(c, 'ink', L + 10, by - 11, 6, 3); rect(c, 'plum', L + 11, by - 10, 4, 1); px(c, 'plum2', L + 14, by - 10); // a roll of cloth
    rect(c, 'ink', L - 3, by - 23, W + 6, 6); // the striped awning with a fringe
    for (let i = 0; i < W + 4; i++) rect(c, Math.floor(i / 3) % 2 ? 'cream' : 'ember', L - 2 + i, by - 22, 1, 4);
    for (let i = 0; i < W + 4; i += 2) px(c, Math.floor(i / 3) % 2 ? 'cream' : 'ember', L - 2 + i, by - 17);
    if (st >= 1) { px(c, 'ink', L + 8, by - 17); rect(c, 'ink', L + 7, by - 16, 3, 3); px(c, 'lanternhi', L + 8, by - 15); glow(lights, L + 8, by - 15, 12); }
    if (st >= 3) { // a gold coin sign on top of the booth
      rect(c, 'ink', L + 4, by - 30, 9, 7); rect(c, 'wood3', L + 5, by - 29, 7, 5);
      rect(c, 'ink', L + 6, by - 28, 5, 3); rect(c, 'gold', L + 7, by - 28, 3, 3); px(c, 'gold2', L + 9, by - 26); px(c, 'gold2', L + 8, by - 27);
    }
    rect(c, 'ink', x0 + 20, by - 6, 6, 6); rect(c, 'wood3', x0 + 21, by - 5, 4, 4); rect(c, 'wood', x0 + 21, by - 3, 4, 1); px(c, 'wood2', x0 + 22, by - 4); // a crate
    if (st >= 2) { // a covered wagon on the road, ready to leave
      const wx = x0 + 34, hx = wx + 6;
      rect(c, 'ink', wx + 13, by - 7, 3, 1); rect(c, 'wood2', wx + 13, by - 6, 3, 1); // the shaft
      rect(c, 'ink', wx - 1, by - 9, 15, 4); rect(c, 'wood', wx, by - 8, 13, 2); rect(c, 'wood2', wx, by - 6, 13, 1);
      for (let r = 0; r < 8; r++) { const hw = Math.round(6.5 * Math.sqrt(1 - (r / 8) ** 2)), y = by - 10 - r; rect(c, 'ink', hx - hw - 1, y, hw * 2 + 3, 1); rect(c, 'cream', hx - hw, y, hw * 2 + 1, 1); }
      rect(c, 'ink', hx - 2, by - 18, 5, 1);
      rect(c, 'sand2', hx - 4, by - 14, 1, 4); rect(c, 'sand2', hx, by - 16, 1, 6); rect(c, 'sand2', hx + 4, by - 14, 1, 4);
      for (const wc of [wx + 3, wx + 10]) { blob(c, 'wood2', wc, by - 3, 3, 3); px(c, 'wood3', wc - 2, by - 3); px(c, 'wood3', wc + 2, by - 3); px(c, 'wood3', wc, by - 5); px(c, 'wood3', wc, by - 1); px(c, 'ink', wc, by - 3); }
    }
    // the signpost: one arrow down the road, one back home
    rect(c, 'ink', sx - 1, by - 25, 3, 25); rect(c, 'wood2', sx, by - 24, 1, 24); rect(c, 'ink', sx - 2, by - 26, 5, 1);
    const arrow = (x, y, w, dir) => {
      rect(c, 'ink', x - 1, y - 1, w + 2, 5); rect(c, 'wood3', x, y, w, 3);
      const e = dir > 0 ? x + w : x - 1, s = dir;
      rect(c, 'wood3', e, y, 1, 3); px(c, 'ink', e + s, y); px(c, 'wood3', e + s, y + 1); px(c, 'ink', e + s, y + 2); px(c, 'ink', e + 2 * s, y + 1);
      for (let i = 1; i < w - 1; i += 2) px(c, 'wood2', x + i, y + 1);
    };
    arrow(sx + 2, by - 22, 8, 1); arrow(sx - 5, by - 15, 4, -1);
    if (st >= 1) { rect(c, 'ink', sx - 1, by - 30, 3, 4); px(c, 'lanternhi', sx, by - 29); px(c, 'lantern', sx, by - 28); glow(lights, sx, by - 28, 12); }
    if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', sx, by - 38, 1, 8); rect(c, 'ink', sx + 1, by - 38 + w, 6, 4); rect(c, 'teal', sx + 1, by - 37 + w, 5, 2); px(c, 'gold', sx + 6, by - 37 + w); }
    if (st >= 2) { // the merchant: wide hat, teal coat, a coin pouch
      const gx = x0 + 31;
      rect(c, 'ink', gx - 1, by - 16, 5, 16); rect(c, 'wood2', gx, by - 15, 3, 1);
      rect(c, 'ink', gx - 2, by - 14, 7, 1); rect(c, 'wood2', gx - 1, by - 14, 5, 1);
      rect(c, 'skin2', gx, by - 13, 3, 2); px(c, 'ink', gx + 2, by - 13);
      rect(c, 'teal', gx, by - 11, 3, 8); rect(c, 'teal2', gx + 2, by - 11, 1, 8); rect(c, 'wood2', gx, by - 7, 3, 1);
      rect(c, 'wood2', gx, by - 3, 1, 2); rect(c, 'wood2', gx + 2, by - 3, 1, 2);
      rect(c, 'ink', gx + 3, by - 9, 3, 3); px(c, 'gold', gx + 4, by - 8);
    }
    // added 2026-12-05 (expansion run, ideas UgyKt2en95uvxjwTNdl4AaABAg (a commerce guild that taxes the visiting
    // merchants) and UgxwRTJJUjhjmljL2Fp4AaABAg (caravan guards for the trade routes)): stages 4-6. 4 the commerce
    // guild's tax: an iron-banded chest heaped with gold coins on the crate, and the guild's tax collector (plum coat,
    // gold chain, a ledger) at the counter; 5 two caravan guards (steel helmets, red tunics, blue shields, spears)
    // by the wagon; 6 a plum guild banner with a gold coin hanging from the booth's corner post.
    if (st >= 4) {
      rect(c, 'ink', x0 + 20, by - 10, 6, 5); rect(c, 'wood2', x0 + 21, by - 9, 4, 3); rect(c, 'stone2', x0 + 21, by - 8, 4, 1);
      px(c, 'gold', x0 + 21, by - 10); px(c, 'gold2', x0 + 22, by - 10); px(c, 'gold', x0 + 23, by - 10); px(c, 'gold2', x0 + 24, by - 10); px(c, 'gold', x0 + 22, by - 11); px(c, 'gold', x0 + 23, by - 11);
      if (Math.floor(t * 2) % 3 === 0) px(c, 'lanternhi', x0 + 23, by - 11);
      const gx = x0 + 13;
      rect(c, 'ink', gx - 1, by - 15, 5, 15);
      rect(c, 'plum2', gx, by - 14, 3, 1); rect(c, 'skin1', gx, by - 13, 3, 2); px(c, 'ink', gx, by - 13);
      rect(c, 'plum', gx, by - 11, 3, 8); rect(c, 'plum2', gx + 2, by - 11, 1, 8);
      px(c, 'gold', gx, by - 11); px(c, 'gold', gx + 1, by - 10); px(c, 'gold', gx + 2, by - 11);
      rect(c, 'wood2', gx, by - 3, 1, 2); rect(c, 'wood2', gx + 2, by - 3, 1, 2);
      rect(c, 'ink', gx + 3, by - 9, 3, 4); rect(c, 'cream', gx + 3, by - 8, 2, 2); px(c, 'ember', gx + 4, by - 8);
    }
    if (st >= 5) for (const [gx, skin] of [[x0 + 39, 'skin3'], [x0 + 45, 'skin1']]) { // the caravan guards
      rect(c, 'ink', gx - 1, by - 16, 5, 16);
      rect(c, 'stone3', gx, by - 15, 3, 2); px(c, 'stone', gx + 2, by - 14);
      rect(c, skin, gx, by - 13, 3, 2); px(c, 'ink', gx + 1, by - 13);
      rect(c, 'ember', gx, by - 11, 3, 8); rect(c, 'wood2', gx, by - 7, 3, 1);
      rect(c, 'stone2', gx, by - 3, 1, 2); rect(c, 'stone2', gx + 2, by - 3, 1, 2);
      rect(c, 'ink', gx + 2, by - 26, 3, 4); px(c, 'stone3', gx + 3, by - 25); px(c, 'stone3', gx + 3, by - 24); rect(c, 'wood2', gx + 3, by - 22, 1, 20); px(c, skin, gx + 3, by - 10);
      rect(c, 'ink', gx - 1, by - 10, 4, 5); rect(c, 'sea2', gx, by - 9, 2, 3); px(c, 'gold', gx, by - 8);
    }
    if (st >= 6) { const w = Math.round(Math.sin(t * 3) * 1);
      rect(c, 'ink', x0, by - 17, 5, 9 + w); rect(c, 'plum', x0 + 1, by - 16, 3, 7 + w); px(c, 'plum2', x0 + 3, by - 16);
      px(c, 'gold', x0 + 2, by - 13); px(c, 'gold2', x0 + 2, by - 12); px(c, 'ink', x0 + 2, by - 9 + w);
    }
  };
  // added 2026-11-21 (idea build, a viewer's idea): a small seaweed farm for nori (sushi). A wooden basin of
  // sea water with two float lines (red floats) and green seaweed fronds swaying up out of the water, and a
  // drying rack with dark nori sheets pegged on it. 1 a lantern on the rack and a basket of harvested
  // seaweed; 2 more seaweed, a second row of nori and a plate of sushi rolls on a stool; 3 a sushi-roll sign.
  LANDMARK_DRAW.seaweedfarm = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, rx = x0 + 31;
    // the basin
    rect(c, 'ink', x0 + 1, by - 14, 28, 14); rect(c, 'wood', x0 + 2, by - 13, 26, 12);
    rect(c, 'sea2', x0 + 3, by - 12, 24, 9); rect(c, 'sea', x0 + 3, by - 5, 24, 2);
    rect(c, 'wood2', x0 + 2, by - 3, 26, 1);
    const r = Math.floor(t * 1.5) % 8; px(c, 'sea3', x0 + 6 + r * 2, by - 8); px(c, 'foam', x0 + 22 - r * 2, by - 4);
    // two float lines with seaweed growing on them
    const fronds = st >= 2 ? [7, 10, 13, 16, 19, 22, 25] : [7, 13, 19, 25];
    [by - 10, by - 6].forEach((ry, row) => {
      rect(c, 'sand2', x0 + 3, ry, 24, 1);
      fronds.forEach((fx, k) => {
        const x = x0 + fx, h = 3 + ((k + row) % 2) + (st >= 2 ? 1 : 0), sw = Math.round(Math.sin(t * 2 + k + row * 2) * 0.7);
        for (let j = 1; j <= h; j++) { const xx = x + (j > 2 ? sw : 0); px(c, j === h ? 'grass' : 'moss2', xx, ry - j); if (j < h) px(c, 'moss', xx + 1, ry - j); }
        px(c, 'moss2', x + 1, ry - 2); px(c, 'pine', x, ry + 1);
      });
      for (let i = 0; i < 4; i++) { const fx = x0 + 5 + i * 6; rect(c, 'ember', fx, ry - 1, 2, 2); px(c, 'white', fx, ry - 1); }
    });
    // the drying rack with nori sheets
    for (const p of [rx, rx + 14]) { rect(c, 'ink', p - 1, by - 24, 3, 24); rect(c, 'wood2', p, by - 23, 1, 23); }
    for (const row of st >= 2 ? [by - 23, by - 15] : [by - 23]) {
      rect(c, 'wood', rx, row, 15, 1);
      for (let k = 0; k < 3; k++) {
        const fx = rx + 2 + k * 4;
        rect(c, 'pine2', fx, row + 1, 3, 5); px(c, 'pine', fx + 1, row + 2); px(c, 'pine', fx, row + 4); px(c, 'wood3', fx + 1, row);
      }
    }
    if (st >= 1) {
      rect(c, 'ink', rx - 1, by - 27, 3, 3); px(c, 'lanternhi', rx, by - 26); glow(lights, rx, by - 26, 12);
      const bx = x0 + 31; // a basket of harvested seaweed
      rect(c, 'ink', bx, by - 5, 7, 5); rect(c, 'wood3', bx + 1, by - 4, 5, 4); rect(c, 'wood', bx + 1, by - 2, 5, 1);
      rect(c, 'moss2', bx + 1, by - 6, 5, 1); px(c, 'pine', bx + 2, by - 7); px(c, 'moss', bx + 4, by - 7);
    }
    if (st >= 2) { // a plate of sushi rolls on a stool
      const sx = x0 + 39;
      rect(c, 'ink', sx - 1, by - 6, 9, 3); rect(c, 'white', sx, by - 5, 7, 1);
      rect(c, 'wood2', sx, by - 3, 1, 3); rect(c, 'wood2', sx + 6, by - 3, 1, 3);
      for (const kx of [sx, sx + 4]) { rect(c, 'pine2', kx, by - 9, 3, 3); px(c, 'white', kx + 1, by - 8); }
    }
    if (st >= 3) { // a sign on top of the rack: a sushi roll and a frond
      rect(c, 'ink', rx + 3, by - 29, 9, 6); rect(c, 'wood3', rx + 4, by - 28, 7, 4);
      rect(c, 'pine2', rx + 5, by - 28, 3, 3); px(c, 'white', rx + 6, by - 27);
      rect(c, 'moss2', rx + 9, by - 28, 1, 3); px(c, 'moss', rx + 10, by - 27);
    }
  };
  // added 2026-11-21 (expansion run, a viewer's idea): an inn. Two storeys: a stone ground floor with a door
  // and two windows, a cream timber-framed upper floor with three windows under a red roof, a chimney and a
  // hanging sign with a foaming mug. 1 lit windows, smoke and a lantern by the door; 2 a table with mugs
  // outside under the sign; 3 flower boxes under the upper windows and a gold pennant on the roof.
  LANDMARK_DRAW.inn = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, L = x0 + 4, W = 32, wt = by - 33, cx = L + 16;
    rect(c, 'ink', L + 25, wt - 13, 6, 10); rect(c, 'stone', L + 26, wt - 12, 4, 9); rect(c, 'stone3', L + 26, wt - 12, 1, 9); // the chimney
    if (st >= 1) for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog' : 'fog2', L + 28 + Math.round(Math.sin(ph * 6 + i) * 2), wt - 15 - Math.round(ph * 14)); }
    rect(c, 'ink', L - 1, wt - 1, W + 2, by - wt + 1);
    rect(c, 'cream', L, wt, W, 18); // the timber-framed upper floor
    for (const tx of [L, L + 10, L + 21, L + W - 1]) rect(c, 'wood2', tx, wt, 1, 18);
    rect(c, 'wood2', L, wt + 17, W, 1);
    rect(c, 'stone', L, wt + 18, W, by - wt - 18); rect(c, 'stone3', L, wt + 18, W, 1); // the stone ground floor
    for (let yy = wt + 21; yy < by - 1; yy += 4) rect(c, 'stone2', L, yy, W, 1);
    for (const wx of [L + 3, L + 14, L + 25]) {
      rect(c, 'ink', wx - 1, wt + 4, 6, 7); rect(c, st >= 1 ? 'lanternhi' : 'night', wx, wt + 5, 4, 5); rect(c, 'wood2', wx, wt + 7, 4, 1);
      if (st >= 1) glow(lights, wx + 2, wt + 7, 9); else px(c, 'fog2', wx, wt + 5);
      if (st >= 3) { rect(c, 'ink', wx - 1, wt + 11, 6, 2); px(c, 'rose', wx, wt + 11); px(c, 'gold', wx + 2, wt + 11); px(c, 'rose', wx + 3, wt + 11); }
    }
    for (const wx of [L + 3, L + 24]) { rect(c, 'ink', wx - 1, by - 12, 7, 6); rect(c, st >= 1 ? 'lantern' : 'night', wx, by - 11, 5, 4); rect(c, 'wood2', wx + 2, by - 11, 1, 4); if (st >= 1) glow(lights, wx + 2, by - 9, 9); }
    rect(c, 'ink', cx - 4, by - 13, 8, 13); rect(c, 'wood2', cx - 3, by - 12, 6, 12); rect(c, 'wood', cx - 3, by - 12, 6, 1); px(c, 'gold', cx + 1, by - 6); // the door
    rect(c, 'ink', cx - 5, by - 1, 10, 1);
    for (let r = 0; r <= 9; r++) { const hw = 20 - r * 2, y = wt - 1 - r; rect(c, 'ink', cx - hw - 1, y, hw * 2 + 2, 1); if (hw > 0) rect(c, r % 3 === 2 ? 'ember2' : 'ember', cx - hw, y, hw * 2, 1); } // the roof
    // the hanging sign: an arm off the east wall, a board with a foaming mug
    const sx = L + W + 1;
    rect(c, 'ink', L + W, by - 23, 9, 2); rect(c, 'wood2', L + W, by - 22, 8, 1);
    px(c, 'ink', sx + 2, by - 21); px(c, 'ink', sx + 6, by - 21);
    rect(c, 'ink', sx + 1, by - 20, 7, 7); rect(c, 'wood3', sx + 2, by - 19, 5, 5);
    rect(c, 'gold', sx + 3, by - 17, 2, 3); rect(c, 'white', sx + 3, by - 18, 2, 1); px(c, 'gold2', sx + 5, by - 16);
    if (st >= 1) { rect(c, 'ink', cx + 5, by - 14, 3, 4); px(c, 'lanternhi', cx + 6, by - 13); px(c, 'lantern', cx + 6, by - 12); glow(lights, cx + 6, by - 12, 12); }
    if (st >= 2) { // a table with mugs outside, under the sign
      const tx = x0 + 38;
      rect(c, 'ink', tx - 1, by - 7, 10, 3); rect(c, 'wood3', tx, by - 6, 8, 1);
      rect(c, 'wood2', tx, by - 4, 1, 4); rect(c, 'wood2', tx + 7, by - 4, 1, 4);
      for (const mx of [tx + 1, tx + 5]) { rect(c, 'ink', mx - 1, by - 10, 4, 3); rect(c, 'gold', mx, by - 9, 2, 2); px(c, 'white', mx, by - 10); }
    }
    if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx, wt - 18, 1, 8); rect(c, 'ink', cx + 1, wt - 18 + w, 6, 4); rect(c, 'gold', cx + 1, wt - 17 + w, 5, 2); }
  };
  // added 2026-11-22 (idea build, a viewer's idea): the smiths forge an anchor for the ship. An open-air smithy
  // yard: a stone hearth with a fire and a chimney hood that smokes, an anvil with a glowing piece, a smith
  // (leather apron) swinging a hammer with sparks, and the big anchor standing beside it. 0 the anchor is still
  // being made (shank and arms only, the crown red-hot); 1 finished: a ring and a crossbar, a lantern on the
  // chimney; 2 a chain from the ring to a pile on the ground, ready for the ship; 3 a gold ring and a pennant.
  LANDMARK_DRAW.anchorforge = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, ax = x0 + 39, gx = x0 + 16;
    // the hearth with its fire, the chimney hood
    rect(c, 'ink', x0 + 5, by - 27, 7, 13); rect(c, 'stone', x0 + 6, by - 26, 5, 12); rect(c, 'stone3', x0 + 6, by - 26, 1, 12);
    rect(c, 'ink', x0 + 3, by - 15, 11, 4); rect(c, 'stone2', x0 + 4, by - 14, 9, 2);
    rect(c, 'ink', x0 + 1, by - 11, 15, 11); rect(c, 'stone', x0 + 2, by - 10, 13, 10); rect(c, 'stone3', x0 + 2, by - 10, 13, 1); rect(c, 'stone2', x0 + 2, by - 3, 13, 1);
    rect(c, 'ink', x0 + 4, by - 9, 9, 5); rect(c, 'ember2', x0 + 5, by - 8, 7, 3); rect(c, 'ember', x0 + 5, by - 6, 7, 1);
    for (let i = 0; i < 4; i++) { const fx = x0 + 5 + i * 2, h = Math.sin(t * 9 + i * 2) > 0 ? 2 : 1; rect(c, 'lantern', fx, by - 6 - h, 1, h); if (h === 2) px(c, 'lanternhi', fx, by - 8); }
    glow(lights, x0 + 8, by - 7, 14);
    for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog3' : 'stone', x0 + 8 + Math.round(Math.sin(ph * 6 + i) * 2), by - 29 - Math.round(ph * 14)); }
    if (st >= 1) { rect(c, 'ink', x0 + 7, by - 23, 3, 4); px(c, 'lanternhi', x0 + 8, by - 22); px(c, 'lantern', x0 + 8, by - 21); glow(lights, x0 + 8, by - 21, 12); }
    if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', x0 + 8, by - 35, 1, 8); rect(c, 'ink', x0 + 9, by - 35 + w, 6, 4); rect(c, 'gold', x0 + 9, by - 34 + w, 5, 2); }
    // the anvil with a glowing piece on it
    rect(c, 'ink', x0 + 23, by - 7, 6, 4); rect(c, 'stone2', x0 + 24, by - 6, 4, 3);
    rect(c, 'ink', x0 + 21, by - 3, 10, 3); rect(c, 'stone2', x0 + 22, by - 2, 8, 1);
    rect(c, 'ink', x0 + 21, by - 10, 10, 4); rect(c, 'stone2', x0 + 22, by - 9, 8, 2); rect(c, 'stone3', x0 + 22, by - 9, 8, 1);
    rect(c, 'ink', x0 + 19, by - 9, 3, 2); rect(c, 'stone2', x0 + 20, by - 9, 2, 1);
    rect(c, 'ink', x0 + 24, by - 12, 5, 2); rect(c, 'lantern', x0 + 25, by - 11, 3, 1); px(c, 'lanternhi', x0 + 26, by - 11); glow(lights, x0 + 26, by - 11, 8);
    // the smith in a leather apron, swinging the hammer
    const down = Math.floor(t * 3) % 2 === 0;
    rect(c, 'ink', gx - 1, by - 16, 5, 16);
    rect(c, 'wood4', gx, by - 15, 3, 1); rect(c, 'skin2', gx, by - 14, 3, 2); px(c, 'ink', gx + 2, by - 14);
    rect(c, 'cream', gx, by - 12, 3, 8); rect(c, 'wood2', gx + 1, by - 11, 2, 7);
    rect(c, 'stone2', gx, by - 4, 1, 3); rect(c, 'stone2', gx + 2, by - 4, 1, 3);
    if (down) {
      rect(c, 'ink', gx + 3, by - 14, 5, 3); rect(c, 'skin2', gx + 3, by - 13, 2, 1); rect(c, 'wood2', gx + 5, by - 13, 2, 1);
      rect(c, 'ink', gx + 7, by - 15, 3, 4); rect(c, 'stone2', gx + 8, by - 14, 1, 2);
      px(c, 'lanternhi', x0 + 29, by - 14); px(c, 'lantern', x0 + 31, by - 16); px(c, 'lanternhi', x0 + 27, by - 17);
    } else {
      rect(c, 'ink', gx + 2, by - 18, 3, 6); rect(c, 'skin2', gx + 3, by - 17, 1, 4);
      rect(c, 'ink', gx + 2, by - 22, 3, 5); rect(c, 'wood2', gx + 3, by - 21, 1, 4);
      rect(c, 'ink', gx + 1, by - 24, 5, 3); rect(c, 'stone2', gx + 2, by - 23, 3, 1);
    }
    // the anchor: shank, curved arms with flukes; red-hot at stage 0, then a crossbar and a ring
    const arm = st >= 1 ? 'stone2' : 'ember', top = st >= 1 ? by - 25 : by - 22;
    const armY = (dx) => by - 3 - Math.round(dx * dx / 8), armH = (dx) => (Math.abs(dx) >= 5 ? 3 : 2);
    rect(c, 'ink', ax - 2, top - 1, 5, by - 3 - top + 1);
    for (let dx = -7; dx <= 7; dx++) rect(c, 'ink', ax + dx - 1, armY(dx) - 1, 3, armH(dx) + 2);
    for (const s of [-1, 1]) { const fx = ax + 7 * s, fy = armY(7); rect(c, 'ink', fx - 2, fy - 2, 5, 3); px(c, 'ink', fx, fy - 3); }
    rect(c, 'stone2', ax - 1, top, 3, by - 3 - top); rect(c, 'stone3', ax - 1, top, 1, by - 3 - top);
    for (let dx = -7; dx <= 7; dx++) rect(c, st < 1 && Math.abs(dx) <= 1 ? 'lantern' : arm, ax + dx, armY(dx), 1, armH(dx));
    for (const s of [-1, 1]) { const fx = ax + 7 * s, fy = armY(7); rect(c, arm, fx - 1, fy - 1, 3, 1); px(c, arm, fx, fy - 2); }
    if (st < 1) { px(c, 'lanternhi', ax, by - 3); glow(lights, ax, by - 4, 10); }
    if (st >= 2) { // a chain from the ring down to a pile on the ground (behind the crossbar)
      const pts = [];
      for (let k = 0; k <= 11; k++) pts.push([ax + 3 + Math.round(k * 6 / 11), by - 27 + Math.round(k * 24 / 11)]);
      for (const [x, y] of pts) rect(c, 'ink', x - 1, y, 3, 1);
      pts.forEach(([x, y], k) => px(c, k % 2 ? 'stone3' : 'stone', x, y));
      rect(c, 'ink', ax + 7, by - 4, 7, 4);
      for (let i = 0; i < 5; i++) { px(c, i % 2 ? 'stone3' : 'stone', ax + 8 + i, by - 3); px(c, i % 2 ? 'stone' : 'stone3', ax + 8 + i, by - 2); }
    }
    if (st >= 1) {
      rect(c, 'ink', ax - 9, by - 24, 3, 6); rect(c, 'ink', ax + 7, by - 24, 3, 6); rect(c, 'ink', ax - 8, by - 23, 17, 4);
      rect(c, 'stone2', ax - 8, by - 23, 1, 4); rect(c, 'stone2', ax + 8, by - 23, 1, 4);
      rect(c, 'stone2', ax - 7, by - 22, 15, 2); rect(c, 'stone3', ax - 7, by - 22, 15, 1);
      rect(c, 'ink', ax - 3, by - 31, 7, 7); rect(c, st >= 3 ? 'gold' : 'stone2', ax - 2, by - 30, 5, 5); px(c, st >= 3 ? 'lanternhi' : 'stone3', ax - 2, by - 30);
      rect(c, 'ink', ax - 1, by - 29, 3, 3);
    }
  };
  // added 2026-11-23 (idea build, a viewer's idea): stone pipes that carry a chimney's hot smoke along the
  // tents to keep them warm. A small stone cottage with a tall chimney on its east wall, smoke pouring out; a
  // stone pipe with collars leaves the chimney's foot and runs east along the ground right in front of the
  // tents, heat shimmering up from it. 0 one tent on the pipe; 1 a second tent, both tents glow warm inside
  // and the cottage window is lit; 2 a camper sits on the warm pipe with a steaming mug; 3 a gold plaque on
  // the chimney and a pennant on its cap.
  LANDMARK_DRAW.heatpipes = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, hx = x0 + 8;
    // the smoke: lots of it, hot and grey
    for (let i = 0; i < 6; i++) { const ph = (t * 0.6 + i / 6) % 1; rect(c, i % 2 ? 'fog' : 'stone3', x0 + 16 + Math.round(Math.sin(ph * 6 + i) * 2), by - 34 - Math.round(ph * 16), 2, 2); }
    // the cottage: stone walls, a door, a small window, a wooden roof
    rect(c, 'ink', x0 + 2, by - 12, 12, 12); rect(c, 'stone', x0 + 3, by - 11, 10, 11); rect(c, 'stone3', x0 + 3, by - 11, 10, 1);
    for (let yy = by - 8; yy < by - 1; yy += 3) rect(c, 'stone2', x0 + 3, yy, 10, 1);
    rect(c, 'ink', x0 + 4, by - 8, 4, 8); rect(c, 'wood2', x0 + 5, by - 7, 2, 7); px(c, 'gold', x0 + 6, by - 4);
    rect(c, 'ink', x0 + 9, by - 9, 4, 4); rect(c, st >= 1 ? 'lantern' : 'night', x0 + 10, by - 8, 2, 2);
    if (st >= 1) glow(lights, x0 + 11, by - 7, 9);
    for (let r = 0; r <= 6; r++) { const hw = 7 - r, y = by - 13 - r; rect(c, 'ink', hx - hw - 1, y, hw * 2 + 3, 1); rect(c, r % 2 ? 'wood2' : 'wood', hx - hw, y, hw * 2 + 1, 1); }
    // the chimney on the east wall
    rect(c, 'ink', x0 + 13, by - 28, 7, 28); rect(c, 'stone', x0 + 14, by - 27, 5, 27); rect(c, 'stone3', x0 + 14, by - 27, 1, 27);
    for (let yy = by - 24; yy < by - 1; yy += 3) rect(c, 'stone2', x0 + 15, yy, 4, 1);
    rect(c, 'ink', x0 + 12, by - 30, 9, 3); rect(c, 'stone3', x0 + 13, by - 29, 7, 1); px(c, 'ink', x0 + 16, by - 30);
    if (st >= 3) { // a gold plaque on the chimney, a pennant on its cap
      rect(c, 'ink', x0 + 14, by - 20, 5, 4); rect(c, 'gold', x0 + 15, by - 19, 3, 2); px(c, 'gold2', x0 + 17, by - 18);
      const w = Math.round(Math.sin(t * 3) * 1);
      rect(c, 'ink', x0 + 20, by - 38, 1, 8); rect(c, 'ink', x0 + 21, by - 38 + w, 6, 4); rect(c, 'gold', x0 + 21, by - 37 + w, 5, 2);
    }
    // the tents, sitting right behind the pipe
    const tent = (tx, a, b) => {
      for (let r = 0; r < 8; r++) { const half = Math.floor(r * 0.75) + 1, y = by - 13 + r; rect(c, 'ink', tx - half - 1, y, half * 2 + 3, 1); rect(c, a, tx - half, y, half, 1); rect(c, b, tx + 1, y, half, 1); }
      px(c, 'wood2', tx, by - 14);
      rect(c, st >= 1 ? 'lantern' : 'ink', tx - 1, by - 10, 3, 4);
      if (st >= 1) { px(c, 'lanternhi', tx, by - 9); glow(lights, tx, by - 8, 11); }
    };
    tent(x0 + 29, 'cream', 'sand2');
    if (st >= 1) tent(x0 + 40, 'teal', 'teal2');
    // the stone pipe: out of the chimney's foot, along the ground in front of the tents, with collars
    rect(c, 'ink', x0 + 19, by - 6, 28, 6); rect(c, 'stone', x0 + 20, by - 5, 26, 4); rect(c, 'stone3', x0 + 20, by - 5, 26, 1); rect(c, 'stone2', x0 + 20, by - 2, 26, 1);
    for (const jx of [x0 + 19, x0 + 27, x0 + 35, x0 + 43]) { rect(c, 'ink', jx, by - 7, 3, 8); rect(c, 'stone2', jx + 1, by - 6, 1, 6); }
    for (const gx of [x0 + 24, x0 + 32, x0 + 40]) { px(c, 'ember', gx, by - 4); px(c, 'ember', gx - 1, by - 3); if (st >= 1) glow(lights, gx, by - 4, 8); }
    // heat shimmering up from the pipe
    for (let i = 0; i < 5; i++) { const ph = (t * 0.8 + i / 5) % 1; px(c, 'fog2', x0 + 23 + i * 5 + Math.round(Math.sin(ph * 6 + i)), by - 9 - Math.round(ph * 6)); }
    if (st >= 2) { // a camper sitting on the warm pipe with a steaming mug
      const gx = x0 + 23;
      rect(c, 'ink', gx - 1, by - 15, 5, 9);
      rect(c, 'wood2', gx, by - 14, 3, 1); rect(c, 'skin2', gx, by - 13, 3, 2); px(c, 'ink', gx + 2, by - 13);
      rect(c, 'plum', gx, by - 11, 3, 4); rect(c, 'plum2', gx + 2, by - 11, 1, 4);
      rect(c, 'ink', gx, by - 7, 4, 5); rect(c, 'wood2', gx + 1, by - 6, 2, 3);
      rect(c, 'ink', gx + 3, by - 11, 3, 3); px(c, 'gold', gx + 4, by - 10);
      const ph = (t * 0.9) % 1; px(c, 'white', gx + 4, by - 13 - Math.round(ph * 4));
    }
  };
  // added 2026-11-24 (idea build, a viewer's idea): a beach motel for holiday guests. A long white single-storey
  // row of three guest rooms (coloured doors, windows) under a striped awning and a teal flat roof, a red
  // "MOTEL" sign on the roof, and a sandy patch with a striped beach umbrella and a towel. 1 the sign and the
  // windows light up; 2 a holiday guest in a sun hat on a deck chair under the umbrella; 3 flower boxes under
  // the windows and a gold pennant on the sign.
  LANDMARK_DRAW.motel = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, L = x0 + 2, W = 32, bw = by - 2, wt = bw - 13, cx = L + 16;
    // the sand: an apron in front and a patch for the umbrella
    rect(c, 'sand', x0 + 36, by - 7, 11, 1); rect(c, 'sand', x0 + 35, by - 6, 13, 5); rect(c, 'sand', x0, by - 1, 48, 2);
    for (const [sx, sy] of [[5, 0], [18, -1], [29, 0], [46, -3], [37, -6], [44, 0]]) px(c, 'sand2', x0 + sx, by + sy);
    // the building: white walls, three rooms
    rect(c, 'ink', L - 1, wt - 1, W + 2, bw - wt + 2); rect(c, 'white', L, wt, W, bw - wt);
    ['teal', 'rose', 'sea2'].forEach((dc, i) => {
      const rx = L + 1 + i * 10;
      rect(c, 'ink', rx, bw - 10, 5, 10); rect(c, dc, rx + 1, bw - 9, 3, 9); px(c, 'gold', rx + 3, bw - 5);
      rect(c, 'ink', rx + 5, bw - 9, 5, 5);
      rect(c, st >= 1 ? 'lanternhi' : 'sea3', rx + 6, bw - 8, 3, 3);
      if (st >= 1) glow(lights, rx + 7, bw - 7, 9); else px(c, 'foam', rx + 6, bw - 8);
      if (st >= 3) { rect(c, 'ink', rx + 5, bw - 4, 5, 2); px(c, 'rose', rx + 6, bw - 4); px(c, 'gold', rx + 7, bw - 4); px(c, 'rose', rx + 8, bw - 4); }
    });
    // the striped awning and the flat teal roof
    for (let x = L; x < L + W; x++) rect(c, Math.floor((x - L) / 3) % 2 ? 'white' : 'teal', x, wt, 1, 2);
    rect(c, 'ink', L, wt + 2, W, 1);
    rect(c, 'ink', L - 3, wt - 4, W + 6, 4); rect(c, 'teal', L - 2, wt - 3, W + 4, 2); rect(c, 'teal2', L - 2, wt - 2, W + 4, 1);
    // the MOTEL sign on two posts on the roof
    for (const p of [cx - 8, cx + 7]) { rect(c, 'ink', p - 1, wt - 6, 3, 3); px(c, 'wood2', p, wt - 6); px(c, 'wood2', p, wt - 5); }
    rect(c, 'ink', cx - 12, wt - 14, 25, 9); rect(c, 'ember', cx - 11, wt - 13, 23, 7); rect(c, 'ember2', cx - 11, wt - 7, 23, 1);
    const FONT = { M: ['1.1', '111', '111', '1.1', '1.1'], O: ['111', '1.1', '1.1', '1.1', '111'], T: ['111', '.1.', '.1.', '.1.', '.1.'], E: ['111', '1..', '11.', '1..', '111'], L: ['1..', '1..', '1..', '1..', '111'] };
    [...'MOTEL'].forEach((ch, k) => FONT[ch].forEach((row, j) => { for (let i = 0; i < 3; i++) if (row[i] === '1') px(c, st >= 1 ? 'lanternhi' : 'white', cx - 9 + k * 4 + i, wt - 12 + j); }));
    if (st >= 1) glow(lights, cx, wt - 10, 16);
    if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx + 10, wt - 22, 1, 8); rect(c, 'ink', cx + 11, wt - 22 + w, 6, 4); rect(c, 'gold', cx + 11, wt - 21 + w, 5, 2); }
    // a beach towel on the sand
    rect(c, 'ink', x0 + 36, by - 4, 5, 4); rect(c, 'rose', x0 + 37, by - 3, 3, 2); rect(c, 'white', x0 + 38, by - 3, 1, 2);
    // the beach umbrella: a white pole into a rose-and-white striped canopy
    const ux = x0 + 42, cy0 = by - 23;
    rect(c, 'ink', ux - 1, cy0 + 3, 3, by - cy0 - 3); rect(c, 'white', ux, cy0 + 3, 1, by - cy0 - 4);
    px(c, 'ink', ux, cy0 - 2); rect(c, 'ink', ux - 2, cy0 - 1, 5, 1);
    [2, 4, 6, 6].forEach((hw, r) => {
      rect(c, 'ink', ux - hw - 1, cy0 + r, hw * 2 + 3, 1);
      for (let x = ux - hw; x <= ux + hw; x++) px(c, Math.floor((x - ux + 7) / 3) % 2 ? 'white' : 'rose', x, cy0 + r);
    });
    rect(c, 'ink', ux - 7, cy0 + 4, 15, 1);
    if (st >= 2) { // a holiday guest in a sun hat on a deck chair
      const gx = x0 + 44;
      rect(c, 'ink', gx - 2, by - 4, 3, 3); rect(c, 'ink', gx + 2, by - 4, 3, 3); px(c, 'wood2', gx - 1, by - 3); px(c, 'wood2', gx + 3, by - 3);
      rect(c, 'ink', gx - 2, by - 7, 7, 4); rect(c, 'white', gx - 1, by - 6, 5, 1); rect(c, 'teal', gx - 1, by - 5, 5, 1);
      rect(c, 'ink', gx - 1, by - 12, 5, 6); rect(c, 'rose', gx, by - 11, 3, 4);
      rect(c, 'ink', gx - 1, by - 14, 5, 3); rect(c, 'skin2', gx, by - 14, 3, 2); px(c, 'ink', gx + 2, by - 13);
      rect(c, 'ink', gx - 2, by - 16, 7, 2); rect(c, 'gold', gx - 1, by - 15, 5, 1);
      rect(c, 'ink', gx - 1, by - 18, 5, 3); rect(c, 'gold', gx, by - 17, 3, 1);
    }
  };
  // added 2026-11-26 (idea build, a viewer's idea): social housing for the people in the beach tents. A terrace
  // of three small joined homes (cream, sand and fog walls; teal, red and blue doors; a window each) under one
  // long slate roof with three chimneys. 0 just built and still empty: dark windows, scaffolding at the east end;
  // 1 the windows light up and the chimneys smoke; 2 moving-in day: the middle door stands open and lit and a
  // camper from the tents arrives with a rolled-up bedroll; 3 flower boxes, a gold plaque and a gold pennant.
  LANDMARK_DRAW.rowhomes = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, L = x0 + 2, W = 38, wt = by - 16, cx = L + 18;
    const WALLS = ['cream', 'sand', 'fog2'], DOORS = ['teal', 'ember', 'sea2'];
    // the chimneys (drawn first, the roof covers their feet) and their smoke
    for (let i = 0; i < 3; i++) {
      const hx = L + i * 13 + 8;
      rect(c, 'ink', hx, wt - 12, 4, 8); rect(c, 'stone', hx + 1, wt - 11, 2, 7); px(c, 'stone3', hx + 1, wt - 11);
      if (st >= 1) for (let k = 0; k < 3; k++) { const ph = (t * 0.6 + k / 3 + i * 0.3) % 1; px(c, k % 2 ? 'fog' : 'fog2', hx + 2 + Math.round(Math.sin(ph * 6 + k + i) * 2), wt - 14 - Math.round(ph * 12)); }
    }
    // the walls: three homes side by side, ink lines between them
    rect(c, 'ink', L - 1, wt - 1, W + 2, by - wt + 1);
    for (let i = 0; i < 3; i++) {
      const hx = L + i * 13, open = st >= 2 && i === 1;
      rect(c, WALLS[i], hx, wt, 12, by - wt); rect(c, 'stone3', hx, by - 2, 12, 2);
      rect(c, 'ink', hx + 1, by - 11, 5, 11);
      if (open) { rect(c, 'lantern', hx + 2, by - 10, 3, 10); rect(c, 'lanternhi', hx + 3, by - 9, 1, 8); rect(c, DOORS[i], hx + 2, by - 10, 1, 10); glow(lights, hx + 3, by - 6, 12); }
      else { rect(c, DOORS[i], hx + 2, by - 10, 3, 10); px(c, 'gold', hx + 4, by - 5); }
      rect(c, 'ink', hx + 7, by - 12, 5, 6); rect(c, st >= 1 ? 'lanternhi' : 'night', hx + 8, by - 11, 3, 4); rect(c, 'wood2', hx + 8, by - 9, 3, 1);
      if (st >= 1) glow(lights, hx + 9, by - 9, 9); else px(c, 'fog2', hx + 8, by - 11);
      if (st >= 3) { rect(c, 'ink', hx + 7, by - 6, 5, 2); px(c, 'rose', hx + 8, by - 6); px(c, 'gold', hx + 9, by - 6); px(c, 'rose', hx + 10, by - 6); }
    }
    // one long slate roof over all three
    for (let r = 0; r < 8; r++) { const y = wt - 1 - r; rect(c, 'ink', L - 4 + r, y, W + 8 - 2 * r, 1); rect(c, r % 3 === 2 ? 'sea' : 'sea2', L - 3 + r, y, W + 6 - 2 * r, 1); }
    rect(c, 'ink', L + 4, wt - 9, W - 8, 1);
    if (st === 0) { // scaffolding still up at the east end
      for (const p of [x0 + 42, x0 + 46]) { rect(c, 'ink', p - 1, by - 20, 3, 20); rect(c, 'wood', p, by - 19, 1, 19); }
      for (const py of [by - 9, by - 17]) { rect(c, 'ink', x0 + 40, py, 8, 3); rect(c, 'wood3', x0 + 41, py + 1, 6, 1); }
    }
    if (st >= 2) { // a camper from the tents arrives with a rolled-up bedroll
      const gx = x0 + 43;
      rect(c, 'ink', gx - 1, by - 16, 5, 16);
      rect(c, 'wood2', gx, by - 15, 3, 1); rect(c, 'skin2', gx, by - 14, 3, 2); px(c, 'ink', gx, by - 14);
      rect(c, 'moss', gx, by - 12, 3, 6); rect(c, 'moss2', gx, by - 12, 1, 6);
      rect(c, 'wood2', gx, by - 6, 1, 5); rect(c, 'wood2', gx + 2, by - 6, 1, 5);
      rect(c, 'ink', gx + 2, by - 14, 5, 5); rect(c, 'cream', gx + 3, by - 13, 3, 3); rect(c, 'sand2', gx + 4, by - 13, 1, 3);
    }
    if (st >= 3) { // a gold plaque on the middle home, a pennant on the ridge
      rect(c, 'ink', L + 19, wt + 1, 6, 3); rect(c, 'gold', L + 20, wt + 2, 4, 1);
      const w = Math.round(Math.sin(t * 3) * 1);
      rect(c, 'ink', cx, wt - 17, 1, 9); rect(c, 'ink', cx + 1, wt - 17 + w, 6, 4); rect(c, 'gold', cx + 1, wt - 16 + w, 5, 2);
    }
  };
  // added 2026-11-27 (idea build, a viewer's idea): a restaurant. A cream single-storey dining room under a teal
  // roof with a red sign on the ridge (a white plate between a fork and a knife), a kitchen chimney, a door and a
  // big front window under a red-and-white striped awning, and a terrace with a table (red-and-white checked
  // cloth) and two chairs. 1 open: the window and the sign light up, the chimney smokes, a string of lights over
  // the terrace and a steaming bowl on the table; 2 the chef (tall white hat) steps out with a fish on a plate;
  // 3 a flower box under the window and a gold pennant on the sign.
  LANDMARK_DRAW.restaurant = function (c, x0, y0, l, t, lights) {
    const by = y0 + 30, st = l.stage || 0, L = x0 + 2, W = 28, wt = by - 17, cx = L + 14, sy = wt - 18, tx = x0 + 36;
    // the kitchen chimney (drawn first, the roof covers its foot) and its smoke
    rect(c, 'ink', cx + 10, wt - 13, 5, 11); rect(c, 'stone', cx + 11, wt - 12, 3, 10); px(c, 'stone3', cx + 11, wt - 12);
    if (st >= 1) for (let i = 0; i < 4; i++) { const ph = (t * 0.6 + i / 4) % 1; px(c, i % 2 ? 'fog' : 'fog2', cx + 12 + Math.round(Math.sin(ph * 6 + i) * 2), wt - 15 - Math.round(ph * 14)); }
    // the walls
    rect(c, 'ink', L - 1, wt - 1, W + 2, by - wt + 1);
    rect(c, 'cream', L, wt, W, by - wt); rect(c, 'stone3', L, by - 2, W, 2);
    // the door
    rect(c, 'ink', L + 2, by - 12, 7, 12); rect(c, 'wood2', L + 3, by - 11, 5, 11); rect(c, 'wood', L + 3, by - 11, 5, 1); px(c, 'gold', L + 7, by - 6);
    // the big front window
    rect(c, 'ink', L + 11, by - 12, 15, 9); rect(c, st >= 1 ? 'lantern' : 'night', L + 12, by - 11, 13, 7); rect(c, 'wood2', L + 18, by - 11, 1, 7);
    if (st >= 1) { rect(c, 'lanternhi', L + 13, by - 10, 4, 2); rect(c, 'lanternhi', L + 20, by - 10, 4, 2); glow(lights, L + 18, by - 8, 12); }
    else { px(c, 'fog2', L + 12, by - 11); px(c, 'fog2', L + 19, by - 11); }
    if (st >= 3) { rect(c, 'ink', L + 11, by - 3, 15, 2); for (let i = 0; i < 13; i++) px(c, i % 3 === 1 ? 'gold' : i % 3 === 0 ? 'rose' : 'moss', L + 12 + i, by - 3); }
    // the striped awning over the window
    rect(c, 'ink', L + 10, by - 16, 17, 1);
    for (let x = L + 10; x < L + 27; x++) { const col = Math.floor((x - L - 10) / 2) % 2 ? 'white' : 'ember'; rect(c, col, x, by - 15, 1, 2); if ((x - L - 10) % 2 === 0) px(c, col, x, by - 13); }
    // the teal roof
    for (let r = 0; r < 8; r++) { const hw = 17 - r * 2, y = wt - 1 - r; rect(c, 'ink', cx - hw - 1, y, hw * 2 + 2, 1); rect(c, r % 3 === 2 ? 'teal2' : 'teal', cx - hw, y, hw * 2, 1); }
    // the sign on the ridge: a white plate between a fork and a knife on red
    rect(c, 'ink', cx - 8, sy, 17, 10); rect(c, 'ember', cx - 7, sy + 1, 15, 8); rect(c, 'ember2', cx - 7, sy + 8, 15, 1);
    rect(c, 'white', cx - 1, sy + 2, 3, 1); rect(c, 'white', cx - 2, sy + 3, 5, 3); rect(c, 'white', cx - 1, sy + 6, 3, 1); px(c, 'fog2', cx, sy + 4);
    rect(c, 'white', cx - 6, sy + 2, 1, 2); rect(c, 'white', cx - 4, sy + 2, 1, 2); rect(c, 'white', cx - 6, sy + 4, 3, 1); rect(c, 'white', cx - 5, sy + 5, 1, 3);
    rect(c, 'white', cx + 4, sy + 2, 2, 3); px(c, 'ember', cx + 5, sy + 2); rect(c, 'white', cx + 4, sy + 5, 1, 3);
    if (st >= 1) glow(lights, cx, sy + 4, 14);
    if (st >= 3) { const w = Math.round(Math.sin(t * 3) * 1); rect(c, 'ink', cx, sy - 8, 1, 8); rect(c, 'ink', cx + 1, sy - 8 + w, 6, 4); rect(c, 'gold', cx + 1, sy - 7 + w, 5, 2); }
    // the terrace: two chairs and a table with a red-and-white checked cloth
    rect(c, 'ink', x0 + 31, by - 11, 3, 11); rect(c, 'wood2', x0 + 32, by - 10, 1, 10);
    rect(c, 'ink', x0 + 33, by - 6, 3, 6); rect(c, 'wood3', x0 + 33, by - 5, 2, 1); rect(c, 'wood2', x0 + 34, by - 4, 1, 4);
    rect(c, 'ink', x0 + 44, by - 11, 3, 11); rect(c, 'wood2', x0 + 45, by - 10, 1, 10);
    rect(c, 'ink', x0 + 42, by - 6, 3, 6); rect(c, 'wood3', x0 + 43, by - 5, 2, 1); rect(c, 'wood2', x0 + 43, by - 4, 1, 4);
    rect(c, 'ink', tx - 1, by - 9, 8, 4);
    for (let i = 0; i < 6; i++) { px(c, i % 2 ? 'white' : 'ember', tx + i, by - 8); px(c, i % 2 ? 'ember' : 'white', tx + i, by - 7); }
    rect(c, 'ink', tx, by - 5, 3, 5); rect(c, 'ink', tx + 3, by - 5, 3, 5); rect(c, 'wood2', tx + 1, by - 5, 1, 5); rect(c, 'wood2', tx + 4, by - 5, 1, 5);
    if (st >= 1) {
      // a steaming bowl on the table
      rect(c, 'ink', tx + 1, by - 11, 4, 2); rect(c, 'white', tx + 2, by - 11, 2, 1);
      for (let i = 0; i < 3; i++) { const ph = (t * 0.8 + i / 3) % 1; px(c, 'fog2', tx + 3 + Math.round(Math.sin(ph * 6 + i)), by - 13 - Math.round(ph * 6)); }
      // a string of lights from the roof corner to a post
      rect(c, 'ink', x0 + 47, by - 19, 1, 19);
      for (let k = 0; k <= 17; k++) {
        const x = x0 + 30 + k, y = by - 16 - Math.round(k * 3 / 17) + Math.round(Math.sin(k / 17 * Math.PI) * 2);
        if (k % 4 === 2) { px(c, 'lanternhi', x, y); glow(lights, x, y, 6); } else px(c, 'ink', x, y);
      }
    }
    if (st >= 2) { // the chef steps out of the door with a fish on a plate
      const gx = L + 4;
      rect(c, 'ink', gx - 1, by - 21, 5, 21); rect(c, 'ink', gx - 2, by - 24, 7, 4);
      rect(c, 'white', gx - 1, by - 23, 5, 2); rect(c, 'white', gx, by - 21, 3, 3);
      rect(c, 'skin2', gx, by - 18, 3, 2); px(c, 'ink', gx + 2, by - 18);
      rect(c, 'white', gx, by - 16, 3, 7); px(c, 'stone3', gx + 1, by - 15); px(c, 'stone3', gx + 1, by - 12);
      rect(c, 'stone2', gx, by - 9, 1, 8); rect(c, 'stone2', gx + 2, by - 9, 1, 8);
      rect(c, 'ink', gx + 3, by - 15, 6, 4); px(c, 'white', gx + 3, by - 13); rect(c, 'white', gx + 4, by - 13, 4, 1);
      rect(c, 'sea2', gx + 4, by - 14, 3, 1); px(c, 'sea2', gx + 7, by - 15);
    }
  };
  function drawLandmark(c, l, t, lights) {
    const fn = LANDMARK_DRAW[l.type];
    if (fn) fn(c, l.tileX * T, l.tileY * T, l, t, lights);
    if ((l.stage || 0) >= 4 && l.type !== 'clearing') landmarkDressing(c, l, t, lights);
  }
  // Stages 4-6 of any landmark: it has become a proper place of the village. 4: a banner on a pole;
  // 5: lanterns on both sides; 6: a rope fence with posts in front (a site people visit).
  function landmarkDressing(c, l, t, lights) {
    const s = LH.map.LANDMARKS[l.type];
    const x0 = l.tileX * T, w = Math.max(1, s.w) * T, by = (l.tileY + Math.max(1, s.h)) * T;
    const wave = Math.round(Math.sin(t * 3 + l.tileX) * 1);
    rect(c, 'ink', x0 - 5, by - 26, 2, 26); rect(c, 'wood2', x0 - 5, by - 26, 1, 26);
    for (let i = 0; i < 7; i++) rect(c, i % 2 ? 'gold' : 'ember', x0 - 3 + i, by - 25 + (i > 3 ? wave : 0), 1, 6);
    if ((l.stage || 0) >= 5) for (const lx of [x0 - 9, x0 + w + 4]) { rect(c, 'ink', lx, by - 14, 1, 14); rect(c, 'lantern', lx - 1, by - 16, 3, 3); glow(lights, lx, by - 15, 12); }
    if ((l.stage || 0) >= 6) {
      for (let x = x0 - 2; x <= x0 + w + 2; x += 8) { rect(c, 'wood2', x, by - 1, 2, 6); }
      for (let x = x0 - 2; x < x0 + w + 2; x++) px(c, 'sand2', x, by + 1 + Math.round(Math.sin((x - x0) / 8 * Math.PI) * 1));
    }
  }
  function drawStump(c, x, y) {
    rect(c, 'ink', x - 3, y - 4, 7, 4); rect(c, 'wood', x - 2, y - 3, 5, 3); rect(c, 'wood3', x - 2, y - 4, 5, 1); px(c, 'wood2', x, y - 4);
  }

  // One follower's tent (base centre x, y). k picks the shape, the cloth colour and details; every 9th
  // tent has a small campfire in front that glows at night. Shapes (2026-11-11): classic A-frame, dome,
  // bell tent with a pennant, and a lean-to tarp over a bedroll.
  const TENT_CLOTH = [['cream', 'sand2'], ['ember', 'ember2'], ['sea2', 'sea'], ['moss', 'moss2'], ['gold', 'gold2'], ['teal', 'teal2'], ['plum', 'plum2'], ['wood3', 'wood'], ['rose', 'rose2'], ['white', 'stone3']];
  const TENT_SHAPES = ['aframe', 'aframe', 'aframe', 'aframe', 'dome', 'dome', 'bell', 'bell', 'aframe', 'dome']; // lean-to removed 2026-11-11 (user didn't like it)
  // lit (world.story.tentLights, 2026-11-11, a viewer's idea): every tent without a campfire has a light,
  // kept low and varied so the beach does not turn into a row of poles: most glow from inside (a warm
  // door), some have a small lantern on the sand by the door, a few hang one from the ridge.
  function drawTent(c, x, y, k, t, lights, lit) {
    const [a, b] = TENT_CLOTH[C.hashStr('tent' + k) % TENT_CLOTH.length];
    const shape = TENT_SHAPES[C.hashStr('tentshape' + k) % TENT_SHAPES.length];
    const side = C.hashStr('tentside' + k) % 2 ? 1 : -1;
    x = Math.round(x); y = Math.round(y);
    let door = [x - 1, y - 4, 3, 4], ridge = [x, y - 9]; // door rect, the top point a lantern can hang from
    if (shape === 'aframe') {
      for (let r = 0; r < 8; r++) {
        const half = Math.floor(r * 0.75) + 1;
        rect(c, 'ink', x - half - 1, y - 8 + r, half * 2 + 3, 1);
        rect(c, a, x - half, y - 8 + r, half, 1);
        rect(c, b, x + 1, y - 8 + r, half, 1);
      }
      px(c, 'wood2', x, y - 9);
    } else if (shape === 'dome') {
      const R = 7, H = 7;
      for (let r = 0; r < H; r++) {
        const half = Math.round(R * Math.sqrt(1 - Math.pow((H - r - 0.5) / H, 2)));
        rect(c, 'ink', x - half - 1, y - H + r, half * 2 + 3, 1);
        rect(c, a, x - half, y - H + r, half + 1, 1);
        rect(c, b, x + 1, y - H + r, half, 1);
      }
      rect(c, 'ink', x - 3, y - H - 1, 7, 1); // top edge
      for (let r = 1; r < H - 1; r++) px(c, b, x - 3 + Math.round(r * 0.3), y - H + r); // seam
      door = [x - 1, y - 3, 3, 3]; ridge = [x, y - H - 1];
    } else if (shape === 'bell') {
      // cone roof on a short straight wall, a pole through the top with a little pennant
      for (let r = 0; r < 5; r++) {
        const half = r + 2;
        rect(c, 'ink', x - half - 1, y - 9 + r, half * 2 + 3, 1);
        rect(c, a, x - half, y - 9 + r, half, 1);
        rect(c, b, x + 1, y - 9 + r, half, 1);
      }
      rect(c, 'ink', x - 7, y - 4, 15, 4);
      rect(c, b, x - 6, y - 4, 13, 4); rect(c, a, x - 6, y - 4, 6, 1);
      rect(c, 'ink', x - 7, y - 4, 15, 1); rect(c, a, x - 6, y - 4, 13, 1);
      rect(c, 'wood2', x, y - 12, 1, 3);
      const fl = Math.floor(t * 2 + k) % 2;
      const pen = C.hashStr('tentpen' + k) % 2 ? 'ember' : 'gold';
      px(c, pen, x + 1, y - 12); px(c, pen, x + 2, y - 12 + fl); px(c, pen, x + 1, y - 11);
      ridge = [x - side * 4, y - 6];
    } else { // lean-to: a wide tarp sloping from a stick down to the sand, a bedroll in its shade
      const L = 12, x0 = x - side * 6;
      for (let i = 1; i < L; i++) { const xx = x0 + side * i; rect(c, 'ink', xx, y - 8 + Math.round(i * 6 / L) + 3, 1, Math.max(0, 5 - Math.round(i * 6 / L))); } // shade under the tarp
      const bx = x0 + side * 3 - (side > 0 ? 0 : 5);
      rect(c, 'ink', bx - 1, y - 3, 7, 3); rect(c, 'cream', bx, y - 2, 5, 2); rect(c, b, bx + (side > 0 ? 2 : 0), y - 2, 3, 2); // bedroll + blanket
      rect(c, 'ink', x0 - 1, y - 10, 3, 10); rect(c, 'wood2', x0, y - 9, 1, 9); // stick
      for (let i = 0; i <= L; i++) {
        const xx = x0 + side * i, yy = y - 9 + Math.round(i * 6 / L);
        px(c, 'ink', xx, yy - 1); px(c, a, xx, yy); px(c, a, xx, yy + 1); px(c, b, xx, yy + 2); px(c, 'ink', xx, yy + 3);
      }
      rect(c, 'wood2', x0 + side * (L + 1), y - 1, 1, 2); // peg
      door = null; ridge = [x0, y - 9];
    }
    if (door) rect(c, 'ink', ...door); // open flap
    if (k % 9 === 4) {
      const f = Math.floor(t * 8 + k) % 2, fx = x + 7 * side;
      rect(c, 'wood2', fx - 1, y - 1, 4, 1);
      px(c, f ? 'lantern' : 'gold', fx, y - 2); px(c, f ? 'gold' : 'lantern', fx + 1, y - 3 + f);
      if (lights) lights.push({ x: fx + 1, y: y - 2, r: 10, kind: 'lamp' });
      return;
    }
    if (!lit) return;
    const how = C.hashStr('tentlight' + k) % 10;
    const flick = Math.floor(t * 3 + k) % 7 ? 'lantern' : 'lanternhi';
    if (door && how < 5) { // glow from inside: a warm door
      const [dx, dy, dw, dh] = door;
      rect(c, 'gold', dx, dy + 1, dw, dh - 1); px(c, flick, dx + 1, dy + dh - 1);
      if (lights) lights.push({ x: dx + 1.5, y: dy + dh - 1, r: 6, kind: 'lamp' });
    } else if (how < 8 || !door) { // a small lantern on the sand beside the door
      const lx = x + side * (shape === 'leanto' ? 4 : 6);
      rect(c, 'ink', lx - 1, y - 3, 3, 3); px(c, flick, lx, y - 2);
      if (lights) lights.push({ x: lx + 0.5, y: y - 2, r: 7, kind: 'lamp' });
    } else { // hung from the ridge on a short cord
      const [rx, ry] = ridge, sw = Math.round(Math.sin(t * 1.7 + k) * 0.4);
      px(c, 'wood2', rx + side, ry + 1);
      rect(c, 'ink', rx + side * 2 - 1 + sw, ry + 2, 3, 3); px(c, flick, rx + side * 2 + sw, ry + 3);
      if (lights) lights.push({ x: rx + side * 2 + 0.5, y: ry + 3, r: 7, kind: 'lamp' });
    }
  }

  // so (the finale, 2026-12-19): { afloat: in the water (no cradle; the hull below the waterline is hidden,
  // a wake when she moves: so.speed), sails: 0..1 hoisted (default: by the planks), crew: [{ id, app }] on
  // deck, rock: 0..1 how much she rolls }
  function drawShip(c, planks, x, y, t, so) {
    if (so && so.afloat) {
      const L = 104, sink = so.sink != null ? so.sink : 11, wl = Math.round(y - sink), bob = Math.round(Math.sin(t * 1.3) * 1 * (so.rock != null ? so.rock : 1));
      c.save(); c.beginPath(); c.rect(x - 40, wl - 260, L + 80, 260 + bob); c.clip();
      drawShip(c, planks, x, y + bob, t, { ...so, afloat: false, noCradle: true });
      c.restore();
      // the waterline: foam along the hull, and a wake behind her when she moves
      for (let xx = x - 1; xx < x + L + 3; xx++) { const f = Math.sin(xx * 0.7 + t * 5) > 0.2; px(c, f ? 'foam' : 'sea3', xx, wl + bob); if (f && (xx + Math.floor(t * 8)) % 5 === 0) px(c, 'foam', xx, wl + bob + 1); }
      const sp = so.speed || 0;
      if (sp > 0) for (let i = 0; i < 26; i++) { const k = (i + t * 9 * sp) % 26, wx = x - 4 - k * 3, spread = Math.round(k * 0.35); if (C.h2(i, Math.floor(t * 6), 77) < 0.75) { px(c, 'foam', wx, wl + bob - spread); px(c, 'foam', wx, wl + bob + 1 + spread); } }
      return;
    }
    const st = map.shipStage(planks);
    const L = 104;
    // cradle and rails
    if (!(so && so.noCradle)) {
    rect(c, 'sand3', x - 6, y + 2, L + 12, 2); rect(c, 'wood2', x - 6, y + 2, L + 12, 1);
    for (let i = 0; i < 6; i++) { const bx = x + 8 + i * 17; rect(c, 'ink', bx - 1, y - 5, 7, 7); rect(c, 'wood', bx, y - 4, 5, 5); rect(c, 'wood3', bx, y - 4, 5, 1); }
    }
    if (st.index === 0) return;
    const full = (i) => (st.index > i ? 1 : st.index === i ? st.progress : 0);
    const u = (xx) => (xx - x) / L;
    const bottom = (xx) => y - 5 - 6 * Math.pow(Math.abs(2 * u(xx) - 1), 3) - 16 * C.smooth(0.82, 1.02, u(xx));
    const top = (xx) => y - 30 - 4 * Math.pow(Math.abs(2 * u(xx) - 1), 2) - 3 * C.smooth(0.8, 1, u(xx));
    // keel + posts
    rect(c, 'ink', x - 1, y - 8, L + 2, 4); rect(c, 'wood2', x, y - 7, L, 2);
    rect(c, 'ink', x - 1, y - 34, 4, 28); rect(c, 'wood2', x, y - 33, 2, 26); // sternpost
    // stem: follows the bow curve
    for (let xx = x + L - 18; xx <= x + L + 2; xx++) { const yy = Math.round(bottom(Math.min(xx, x + L - 3))); px(c, 'ink', xx, yy - 1); px(c, 'wood2', xx, yy); px(c, 'wood2', xx, yy + 1); px(c, 'ink', xx, yy + 2); }
    for (let yy = Math.round(top(x + L - 2)); yy < bottom(x + L - 3); yy++) { px(c, 'ink', x + L + 1, yy); px(c, 'wood2', x + L + 2, yy); px(c, 'ink', x + L + 3, yy); }
    // ribs
    const ribs = st.index > 2 ? 12 : st.index === 2 ? 2 + Math.floor(st.progress * 10) : 0;
    for (let i = 0; i < ribs; i++) {
      const xx = x + 8 + Math.round(i * (L - 22) / 11);
      const b = bottom(xx), tp = top(xx);
      rect(c, 'ink', xx - 1, tp - 1, 4, b - tp + 2);
      rect(c, 'wood', xx, tp, 2, b - tp); px(c, 'wood3', xx, tp);
    }
    // ribbands: thin battens along the hull so the skeleton reads as a boat
    if (st.index === 2 && ribs >= 4) {
      const last = x + 8 + Math.round((ribs - 1) * (L - 22) / 11);
      for (const k of [0, 0.45]) for (let xx = x + 2; xx <= Math.max(last + 2, x + L * 0.3); xx++) {
        const yy = Math.round(top(xx) + (bottom(xx) - top(xx)) * k);
        px(c, 'ink', xx, yy); px(c, 'wood3', xx, yy + 1);
      }
    }
    // hull planking from the keel up
    const hp = full(3);
    if (hp > 0) {
      for (let xx = x + 2; xx < x + L - 2; xx++) {
        const b = bottom(xx), tp = top(xx);
        const fillTo = b - (b - tp) * hp;
        for (let yy = Math.ceil(fillTo); yy < b; yy++) px(c, Math.floor((b - yy) / 3) % 2 ? 'wood3' : 'wood', xx, yy);
        px(c, 'ink', xx, Math.ceil(fillTo) - 1); px(c, 'ink', xx, Math.round(b));
        if (hp >= 1) px(c, 'wood2', xx, Math.round(tp) + 2);
      }
      if (hp >= 1) for (let i = 0; i < 4; i++) { const px0 = x + 26 + i * 16; rect(c, 'ink', px0 - 1, top(px0) + 6, 5, 5); rect(c, 'night', px0, top(px0) + 7, 3, 3); }
    }
    // the crew on deck (the finale), behind the rail
    if (so && so.crew) so.crew.forEach((m, i) => { const n = so.crew.length, cx0 = x + 12 + Math.round((i + 0.5) * (L - 26) / Math.max(1, n)); drawVillager(c, m.app, m.id, cx0, Math.round(top(cx0)) + 1, t, null, { face: 1 }); });
    // deck rail
    const dp = full(4);
    if (dp > 0) for (let xx = x + 2; xx < x + 2 + (L - 4) * dp; xx++) { px(c, 'ink', xx, Math.round(top(xx)) - 1); px(c, 'wood2', xx, Math.round(top(xx))); if ((xx - x) % 7 === 0) rect(c, 'wood2', xx, top(xx) - 4, 1, 4), px(c, 'ink', xx, top(xx) - 5); }
    // mast
    const mp = full(5);
    const mx = x + 48, mTop = top(mx) - 8 - 56 * mp;
    if (mp > 0) {
      rect(c, 'ink', mx - 2, mTop - 1, 5, top(mx) - mTop + 1); rect(c, 'wood2', mx - 1, mTop, 3, top(mx) - mTop); rect(c, 'wood', mx - 1, mTop, 1, top(mx) - mTop);
      if (mp >= 1) for (const yy of [mTop + 6, mTop + 26]) { rect(c, 'ink', mx - 20, yy - 1, 41, 3); rect(c, 'wood2', mx - 19, yy, 39, 1); }
    }
    // sails
    const hoist = so && so.sails != null ? so.sails : null; // the finale: sails furled on the yards (0) .. hoisted (1)
    const sp = hoist != null ? hoist : full(6);
    if (hoist != null && hoist < 1) for (const yy of [mTop + 6, mTop + 26]) { rect(c, 'ink', mx - 18, yy + 1, 37, 3); rect(c, 'cream', mx - 17, yy + 1, 35, 2); for (let k = -15; k < 18; k += 6) px(c, 'sand', mx + k, yy + 2); }
    if (sp > 0) {
      const n = hoist != null ? 2 : sp >= 1 ? 2 : sp > 0.5 ? 2 : 1;
      for (let s = 0; s < n; s++) {
        const y0 = mTop + 7 + s * 20, h = Math.max(1, Math.round((s === 0 ? 18 : 22) * (hoist != null ? hoist : 1)));
        const billow = Math.sin(t * 1.1 + s) * 1.2;
        for (let yy = 0; yy < h; yy++) {
          const bulge = Math.round(Math.sin((yy / h) * Math.PI) * (2.5 + billow));
          rect(c, 'ink', mx - 19 - bulge, y0 + yy, 39 + bulge * 2, 1);
          rect(c, yy % 6 === 5 ? 'sand' : 'cream', mx - 18 - bulge, y0 + yy, 37 + bulge * 2, 1);
        }
      }
    }
    // flag
    if (full(7) > 0) {
      const f = Math.floor(t * 4) % 2;
      rect(c, 'ink', mx, mTop - 12, 1, 12);
      for (let i = 0; i < 10; i++) rect(c, i < 5 ? 'ember' : 'ember2', mx + 1 + i, mTop - 12 + (f && i > 4 ? 1 : 0), 1, 5 - Math.floor(i / 4));
    }
    // a ladder while building
    if (st.index >= 2 && st.index < 6 && !(so && so.noCradle)) { for (let i = 0; i < 20; i++) { px(c, 'wood2', x + L - 30 + Math.floor(i / 3), y - 4 - i); px(c, 'wood2', x + L - 25 + Math.floor(i / 3), y - 4 - i); if (i % 4 === 0) rect(c, 'wood2', x + L - 30 + Math.floor(i / 3), y - 4 - i, 6, 1); } }
  }

  function drawGull(c, x, y, f) {
    if (f) { px(c, 'white', x - 2, y); px(c, 'white', x - 1, y - 1); px(c, 'stone3', x, y); px(c, 'white', x + 1, y - 1); px(c, 'white', x + 2, y); }
    else { px(c, 'white', x - 2, y - 1); px(c, 'white', x - 1, y); px(c, 'stone3', x, y); px(c, 'white', x + 1, y); px(c, 'white', x + 2, y - 1); }
  }

  // ---------------------------------------------------------------- fog wall
  // fast (website): the fog's noise is worked out once per 2x2 block (4x fewer noise calls; the
  // pixel-art dithering stays per pixel). Episodes use the exact per-pixel version.
  // fo (the finale, 2026-12-19): { y: the wall's row in tiles (world.story.fogY once the fog has lifted),
  // hole: { x, y, r } a clearing in world pixels (the fog parting round the ship) }
  function drawFog(c, x0, y0, w, h, t, fast, fo) {
    const fogTop = (fo && fo.y != null ? fo.y : map.FOG_Y) * T;
    const hole = fo && fo.hole;
    const holeAt = (wx, wy) => hole.r - Math.hypot(wx - hole.x, (wy - hole.y) * 1.5);
    const maxEdge = fogTop + 30;
    if (y0 > maxEdge + 50) return;
    const rows = Math.min(h, Math.ceil(maxEdge + 50 - y0));
    if (rows <= 0) return;
    const F2 = rgb('fog2'), F = rgb('fog'), F3 = rgb('fog3'), WH = rgb('white');
    const noiseAt = (wx, wy) => C.vnoise(wx * 0.03 + t * 0.22, wy * 0.05, 5) * 0.6 + C.vnoise(wx * 0.09 - t * 0.17, wy * 0.12 + t * 0.05, 6) * 0.4;
    if (fast) return drawFogHalf(c, x0, y0, w, rows, t, fogTop, noiseAt, [F2, F, F3, WH], hole && holeAt);
    const img = c.getImageData(0, 0, w, rows);
    const d = img.data;
    for (let xi = 0; xi < w; xi++) {
      const wx = x0 + xi;
      const edge = fogTop + 12 * Math.sin(wx * 0.021 + t * 0.12) + 7 * Math.sin(wx * 0.057 - t * 0.21) + 6 * C.vnoise(wx * 0.05 + t * 0.3, t * 0.1, 4);
      for (let yi = 0; yi < rows; yi++) {
        const wy = y0 + yi;
        let below = wy - edge;
        if (hole) { below = Math.max(below, holeAt(wx, wy)); if (below >= 40) continue; }
        if (below >= 40) break; // nothing below the wall's ragged edge in this column
        const n = noiseAt(wx, wy);
        let a;
        if (below < -26) a = 1;
        else if (below < 0) a = bayer(wx, wy) < (-below / 26) * 0.85 + 0.15 ? 1 : 0;
        else if (below < 40) a = n > 0.56 && bayer(wx, wy) < 0.45 * (1 - below / 40) ? 0.85 : 0;
        else a = 0;
        if (!a) continue;
        const deep = Math.min(1, Math.max(0, (-below - 26) / 140)); // whiter further into the wall
        const m = n + deep * 0.25;
        const cc = m > 0.56 ? WH : m > 0.3 ? F2 : below > -34 && m < 0.22 ? F3 : F;
        const o = (yi * w + xi) * 4;
        d[o] = d[o] * (1 - a) + cc[0] * a; d[o + 1] = d[o + 1] * (1 - a) + cc[1] * a; d[o + 2] = d[o + 2] * (1 - a) + cc[2] * a;
      }
    }
    c.putImageData(img, 0, 0);
  }
  // The same fog at half resolution (website): every value is worked out for 2x2 pixels at once into
  // a small see-through layer, which is then stretched over the scene (a quarter of the work).
  let fogLayer = null;
  function drawFogHalf(c, x0, y0, w, rows, t, fogTop, noiseAt, [F2, F, F3, WH], holeAt) {
    const w2 = Math.ceil(w / 2) + 1, r2 = Math.ceil(rows / 2) + 1, ox = x0 & 1, oy = y0 & 1; // even world pixels
    if (!fogLayer || fogLayer.width !== w2 || fogLayer.height !== r2) fogLayer = canvas(w2, r2);
    const g = fogLayer.getContext('2d');
    const img = g.createImageData(w2, r2), d = img.data;
    for (let xi = 0; xi < w2; xi++) {
      const wx = x0 - ox + xi * 2;
      const edge = fogTop + 12 * Math.sin(wx * 0.021 + t * 0.12) + 7 * Math.sin(wx * 0.057 - t * 0.21) + 6 * C.vnoise(wx * 0.05 + t * 0.3, t * 0.1, 4);
      for (let yi = 0; yi < r2; yi++) {
        const wy = y0 - oy + yi * 2;
        let below = wy - edge;
        if (holeAt) { below = Math.max(below, holeAt(wx, wy)); if (below >= 40) continue; }
        if (below >= 40) break;
        const n = noiseAt(wx, wy);
        let a;
        if (below < -26) a = 1;
        else if (below < 0) a = bayer(wx >> 1, wy >> 1) < (-below / 26) * 0.85 + 0.15 ? 1 : 0;
        else a = n > 0.56 && bayer(wx >> 1, wy >> 1) < 0.45 * (1 - below / 40) ? 0.85 : 0;
        if (!a) continue;
        const m = n + Math.min(1, Math.max(0, (-below - 26) / 140)) * 0.25;
        const cc = m > 0.56 ? WH : m > 0.3 ? F2 : below > -34 && m < 0.22 ? F3 : F;
        const o = (yi * w2 + xi) * 4;
        d[o] = cc[0]; d[o + 1] = cc[1]; d[o + 2] = cc[2]; d[o + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    c.imageSmoothingEnabled = false;
    c.drawImage(fogLayer, -ox, -oy, w2 * 2, r2 * 2);
  }

  // ---------------------------------------------------------------- Hollow Isle (the finale, 2026-12-19)
  // map.ISLE: the second island behind the fog. stage = map.isleStage(world.isle.stones): 0 ruins, 1 the old
  // houses repaired, 2 the orchard blooms, 3 a bridge across the bay, 4 the lamp's top floor.
  // A ruined cottage of the first harbor: stone walls with a broken top, rafters, no roof, a dark window and a
  // door in the same paint as Morten's lighthouse door. x0, y0 = top-left pixel of its 2x2 tiles.
  function drawRuin(c, x0, y0, seed, t) {
    const by = y0 + 2 * T - 2, L = x0 + 2, W = 28, H = 17;
    rect(c, 'ink', L - 1, by - H - 1, W + 2, H + 2);
    for (let yy = 0; yy < H; yy++) rect(c, yy % 4 === 3 ? 'stone2' : 'stone', L, by - H + yy, W, 1);
    for (let i = 0; i < 6; i++) px(c, 'stone3', L + 2 + ((i * 7 + seed) % (W - 4)), by - H + 2 + ((i * 5) % (H - 4)));
    // the broken top: bites out of the wall line
    for (let x = 0; x < W; x++) { const bite = Math.floor(C.h2(x >> 2, seed, 71) * 6); for (let k = 0; k < bite - 2; k++) px(c, 'ink', L + x, by - H + k); }
    // two bare rafters of the old gable
    for (let i = 0; i < 9; i++) { px(c, 'ink', L + 6 + i, by - H - 1 - i); px(c, 'wood2', L + 7 + i, by - H - 1 - i); px(c, 'ink', L + W - 7 - i, by - H - 1 - i); px(c, 'wood2', L + W - 8 - i, by - H - 1 - i); }
    // door (lighthouse paint) and a dark window
    rect(c, 'ink', L + 5, by - 11, 8, 11); rect(c, 'wood2', L + 6, by - 10, 6, 10); rect(c, 'wood', L + 6, by - 10, 1, 10); px(c, 'gold', L + 10, by - 5);
    rect(c, 'ink', L + 17, by - 12, 7, 6); rect(c, 'night', L + 18, by - 11, 5, 4); px(c, 'fog3', L + 19, by - 10);
    // moss and a fallen stone
    for (let i = 0; i < 5; i++) px(c, 'moss', L + 1 + ((i * 11 + seed * 3) % (W - 2)), by - 1 - (i % 2));
    rect(c, 'ink', L + W + 1, by - 3, 4, 3); rect(c, 'stone', L + W + 2, by - 2, 2, 1);
  }
  // The great lamp tower on the east hill. lit: 0..1; tall: the top floor (season 2). Returns the lamp.
  function drawLampTower(c, cx, by, t, lit, tall, lights) {
    const H = 88 + (tall ? 18 : 0);
    rect(c, 'ink', cx - 18, by - 5, 36, 6); rect(c, 'stone2', cx - 17, by - 4, 34, 4); rect(c, 'stone3', cx - 17, by - 4, 34, 1);
    for (let i = 0; i < H; i++) {
      const w = Math.round(13 - (i / H) * 4);
      rect(c, 'ink', cx - w - 1, by - 5 - i, w * 2 + 2, 1);
      rect(c, i % 6 === 5 ? 'night' : 'stone2', cx - w, by - 5 - i, w * 2, 1);
      rect(c, 'stone', cx + w - 4, by - 5 - i, 4, 1);
      if (i % 6 === 2) for (let k = -w + 3; k < w - 2; k += 6) px(c, 'night', cx + k + (i % 12 === 2 ? 3 : 0), by - 5 - i);
    }
    rect(c, 'ink', cx - 4, by - 18, 9, 13); rect(c, 'wood2', cx - 3, by - 17, 7, 12); rect(c, 'wood', cx - 3, by - 17, 1, 12); // its door, the same paint again
    rect(c, 'ink', cx - 2, by - 44, 5, 7); rect(c, lit > 0.5 ? 'lantern' : 'night', cx - 1, by - 43, 3, 5);
    const top = by - 5 - H;
    if (tall) { // the top floor: a gallery with a rail
      rect(c, 'ink', cx - 14, top - 1, 28, 3); rect(c, 'stone3', cx - 13, top, 26, 1);
      for (let k = -12; k <= 12; k += 3) rect(c, 'ink', cx + k, top - 5, 1, 4);
      rect(c, 'ink', cx - 13, top - 6, 26, 1);
    } else { rect(c, 'ink', cx - 12, top - 1, 24, 3); rect(c, 'stone', cx - 11, top, 22, 1); }
    // the lamp room: big glass, dark until it is lit
    const g0 = top - 16;
    rect(c, 'ink', cx - 9, g0, 18, 15);
    rect(c, lit > 0 ? 'lanternhi' : 'night', cx - 8, g0 + 1, 16, 13);
    if (lit > 0 && lit < 1) for (let yy = 0; yy < 13; yy++) for (let xx = 0; xx < 16; xx++) if (bayer(xx, yy) > lit) px(c, 'night', cx - 8 + xx, g0 + 1 + yy);
    if (!lit) { px(c, 'fog3', cx - 5, g0 + 3); px(c, 'fog3', cx - 4, g0 + 4); px(c, 'fog3', cx + 4, g0 + 8); }
    rect(c, 'ink', cx - 1, g0 + 1, 1, 13); rect(c, 'ink', cx - 9, g0 + 7, 18, 1);
    for (let i = 0; i < 8; i++) rect(c, 'ink', cx - 10 + i, g0 - 1 - i, 20 - i * 2, 1), rect(c, 'stone2', cx - 9 + i, g0 - 1 - i, Math.max(0, 18 - i * 2), 1);
    rect(c, 'ink', cx, g0 - 13, 1, 5);
    const lamp = { x: cx, y: g0 + 7 };
    if (lit > 0 && lights) lights.push({ x: lamp.x, y: lamp.y, r: Math.round(30 + 30 * lit), kind: 'greatlamp', lit });
    return lamp;
  }
  // a fruit tree of the old orchard: bare and grey until it blooms (stage 2)
  function drawOrchardTree(c, x, y, seed, t, bloom) {
    rect(c, 'ink', x - 2, y - 9, 4, 9); rect(c, bloom ? 'wood2' : 'stone2', x - 1, y - 8, 2, 8);
    if (!bloom) { for (let i = 0; i < 7; i++) { const a = -2.8 + i * 0.47, len = 6 + (i % 3) * 2; for (let k = 1; k < len; k++) { const bx = x + Math.round(Math.cos(a) * k), by = y - 9 + Math.round(Math.sin(a) * k * 1.2); px(c, 'ink', bx, by - 1); px(c, k > len - 3 ? 'stone3' : 'stone2', bx, by); } } return; }
    const sw = Math.round(Math.sin(t * 0.8 + seed) * 0.5);
    for (let yy = -8; yy <= 8; yy++) { const hw = Math.round(9 * Math.sqrt(1 - (yy / 9) ** 2)); rect(c, 'ink', x - hw - 1 + sw, y - 17 + yy, hw * 2 + 3, 1); rect(c, yy > 3 ? 'moss2' : 'moss', x - hw + sw, y - 17 + yy, hw * 2 + 1, 1); }
    for (let i = 0; i < 12; i++) px(c, i % 3 ? 'white' : 'rose', x - 7 + C.h2(i, seed, 81) * 14 + sw, y - 24 + C.h2(i, seed, 82) * 12);
  }
  // The Keeper: a gentle giant, shy (he stoops and looks down), in a long coat and the giant knitted mittens.
  // x, y = between his feet. o: { face: 1|-1, hands: 'down'|'up' (held out, for the cat), peek: 0..1 }
  function drawKeeper(c, x, y, t, o = {}) {
    const f = o.face || 1, breathe = Math.round(Math.sin(t * 1.4) * 0.6), up = o.hands === 'up';
    const R = (col, dx, dy, w, h) => rect(c, col, f > 0 ? x + dx : x - dx - w, y + dy, w, h);
    // boots and legs
    R('ink', -9, -5, 8, 5); R('ink', 1, -5, 8, 5); R('wood4', -8, -4, 6, 3); R('wood4', 2, -4, 6, 3);
    // the long coat (moss green, patched)
    R('ink', -13, -38 + breathe, 26, 34 - breathe);
    R('moss2', -12, -37 + breathe, 24, 32 - breathe); R('moss', -12, -37 + breathe, 8, 32 - breathe);
    R('ink', 0, -30 + breathe, 1, 25); for (let i = 0; i < 4; i++) R('gold', 2, -28 + i * 6 + breathe, 1, 1);
    R('sand2', 5, -16, 4, 4); R('ink', 5, -16, 4, 1); // a patch
    R('wood2', -12, -20, 24, 2); // belt
    // head: round, stooped forward a little, big grey beard, small kind eyes, a knitted cap
    const hx = 2, hy = -52 + breathe;
    R('ink', hx - 9, hy - 1, 18, 17); R('skin2', hx - 8, hy, 16, 15);
    R('stone3', hx - 9, hy + 7, 18, 12); R('ink', hx - 9, hy + 18, 18, 1); R('white', hx - 7, hy + 8, 3, 9); R('stone3', hx - 4, hy + 15, 8, 3);
    R('ink', hx + 1, hy + 4, 2, 2); R('ink', hx + 6, hy + 4, 2, 2); // eyes, looking down
    R('skin2s', hx + 4, hy + 7, 3, 2); // nose
    R('ink', hx - 9, hy - 6, 18, 7); R('ember', hx - 8, hy - 5, 16, 6); R('ember2', hx - 8, hy - 1, 16, 1); R('cream', hx - 1, hy - 8, 3, 3);
    // arms and the giant mittens (red, like the one that washed ashore)
    if (up) { R('ink', -15, -36 + breathe, 6, 12); R('moss2', -14, -35 + breathe, 4, 10); R('ink', 9, -36 + breathe, 6, 12); R('moss2', 10, -35 + breathe, 4, 10);
      R('ink', -6, -27 + breathe, 22, 8); R('ember', -5, -26 + breathe, 20, 6); R('ember2', -5, -22 + breathe, 20, 1); R('white', -5, -26 + breathe, 20, 1); }
    else { R('ink', -16, -35 + breathe, 5, 22); R('moss2', -15, -34 + breathe, 3, 20); R('ink', 11, -35 + breathe, 5, 22); R('moss2', 12, -34 + breathe, 3, 20);
      R('ink', -17, -14, 7, 8); R('ember', -16, -13, 5, 6); R('white', -16, -13, 5, 1); R('ink', 10, -14, 7, 8); R('ember', 11, -13, 5, 6); R('white', 11, -13, 5, 1); }
    return { headY: y - 58, handsY: y - 27 + breathe, handsX: x + f * 5 };
  }
  // The isle as objects (painted back to front with the rest of the scene). io: { lit, keeper: { x, y, ...drawKeeper opts } | null }
  function isleObjects(add, c, world, t, lights, io, busy) {
    const I = map.ISLE, isle = world.isle || {}, st = map.isleStage(isle.stones);
    for (const [hx, hy] of map.ISLE_RUINS) {
      for (let dx = -1; dx < 3; dx++) for (let dy = -1; dy < 3; dy++) busy.add((hx + dx) + ',' + (hy + dy));
      const seed = (hx * 7 + hy * 13) & 63;
      if (st >= 1) { const lay = { dx: 0, dy: 0, door: 0, seed: C.hashStr('ruin' + hx + ',' + hy) }; add((hy + 2) * T - 1, () => snowy(c, hx * T - 32, hy * T - 64, 128, 112, (g) => LH.bld.drawBuilding(g, hx * T, hy * T, LH.bld.spec('cottage', 'house', lay), t, lights, lay), 4)); }
      else add((hy + 2) * T - 1, () => snowy(c, hx * T - 8, hy * T - 24, 48, 60, (g) => drawRuin(g, hx * T, hy * T, seed, t), 3));
    }
    const [tx, ty] = I.tower;
    for (let dx = -1; dx < 4; dx++) for (let dy = -1; dy < 3; dy++) busy.add((tx + dx) + ',' + (ty + dy));
    const lit = io.lit != null ? io.lit : isle.lit ? 1 : 0;
    add((ty + 2) * T, () => snowy(c, tx * T - 24, ty * T - 140, 96, 176, (g) => drawLampTower(g, (tx + 1.5) * T, (ty + 2) * T, t, lit, st >= 4, lights), 4));
    const [o0, o1, o2, o3] = map.ISLE_ORCHARD;
    for (let x = o0; x <= o2; x++) for (let y = o1; y <= o3; y++) busy.add(x + ',' + y);
    for (let x = o0; x <= o2; x += 2) for (let y = o1; y <= o3; y += 2) { const px0 = x * T + 8 + (y % 4 ? 8 : 0), py0 = y * T + 12; if (px0 < (o2 + 1) * T) add(py0, () => drawOrchardTree(c, px0, py0, x * 5 + y, t, st >= 2)); }
    // the old pier into the bay, and (stage 3) the bridge across the bay's mouth
    const [pxT, pyT] = I.pier, pX = pxT * T + 2, pTop = pyT * T;
    add(pTop + 3 * T, () => { for (let yy = 0; yy < 3 * T; yy++) { rect(c, 'ink', pX - 1, pTop + yy, 14, 1); rect(c, yy % 4 === 3 ? 'wood2' : 'wood3', pX, pTop + yy, 12, 1); } for (let k = 0; k < 3; k++) { rect(c, 'ink', pX - 2, pTop + 10 + k * 16, 3, 7); rect(c, 'ink', pX + 11, pTop + 10 + k * 16, 3, 7); } });
    if (st >= 3) {
      const by = -35 * T + 4, x0 = Math.round((I.bay[0] - I.bay[2] - 0.5) * T), x1 = Math.round((I.bay[0] + I.bay[2] + 0.5) * T);
      add(by + 6, () => { rect(c, 'ink', x0, by - 1, x1 - x0, 6); for (let x = x0 + 1; x < x1 - 1; x++) rect(c, x % 4 === 0 ? 'wood2' : 'wood3', x, by, 1, 4); for (let x = x0 + 4; x < x1; x += 12) rect(c, 'ink', x, by + 4, 2, 6); for (let x = x0; x < x1; x++) if (x % 3 === 0) px(c, 'wood2', x, by - 4); rect(c, 'wood2', x0, by - 3, x1 - x0, 1); });
    }
    if (io.keeper) { const k = io.keeper; add(k.y, () => { const r = drawKeeper(c, k.x, k.y, t, k); if (k.cat) { const s = petSprite('cat'); c.drawImage(s.frames[animFrame('the-cat', 0.7, t)], Math.round(r.handsX - s.w / 2), Math.round(r.handsY - s.h + 3)); } }); }
    else if (isle.keeper && !io.noKeeper) { const kx = (tx + 1.5) * T - 26, ky = (ty + 2) * T + 12; add(ky, () => drawKeeper(c, kx, ky, t, { face: -1 })); } // (the cat lives with him now, but wanders: episodes place it)
  }
  // far islands on the horizon once the fog has lifted (seeds for season 3: never explained)
  function drawHorizon(c, fogY, bx0, bw, t) {
    const y = (fogY + 5) * T;
    for (const [cx, w, h] of [[-26 * T, 70, 14], [4 * T, 40, 9], [30 * T, 96, 18], [52 * T, 34, 7]]) {
      if (cx + w < bx0 || cx - w > bx0 + bw) continue;
      for (let yy = 0; yy < h; yy++) { const hw = Math.round(w * Math.sqrt(1 - (yy / h) ** 1.4) / 2); rect(c, yy < h / 2 ? 'fog3' : 'stone3', cx - hw, y - yy, hw * 2, 1); }
      rect(c, 'fog', cx - w / 2 - 4, y + 1, w + 8, 1);
    }
  }

  // ---------------------------------------------------------------- the scene
  let buf = null;

  // Is there a tree on tile (tx, ty)? { x, y, kind } (base pixel), { stump } inside a clearing, or null.
  function treeAt(tx, ty, busy, cleared, districts) {
    if (busy.has(tx + ',' + ty)) return null;
    const g = map.ground(tx, ty, districts);
    if (g !== 'grass' && g !== 'darkgrass' && g !== 'rockgrass') return null;
    if (map.isIsle(tx, ty)) { // Hollow Isle: spruce and old dead trees, a wood on the north slope, few near the lane
      const n = C.vnoise(tx / 5, ty / 5, 16), dens = ty < -47 ? 0.12 + n * 0.45 : ty < -44 ? 0.05 + n * 0.12 : 0.03;
      if (C.h2(tx, ty, 11) >= dens) return null;
      return { x: tx * T + 8 + Math.round((C.h2(tx, ty, 23) - 0.5) * 10), y: ty * T + 10 + Math.round(C.h2(tx, ty, 24) * 6), kind: C.h2(tx, ty, 25) < 0.25 ? 'dead' : C.h2(tx, ty, 25) < 0.8 ? 'spruce' : 'pine' };
    }
    if (ty < map.coastY(tx) + 3) return null;
    if (map.RESERVED.some((r) => tx >= r[0] - 1 && tx <= r[2] + 1 && ty >= r[1] - 1 && ty <= r[3] + 1)) return null;
    const dist = map.biomeAt(tx, ty, districts);
    // natural woods (2026-11-10, user: the forest was an even grid of pines): the density follows smooth
    // noise, so trees stand in thick groves with glades between them, thinning out towards the edge of
    // the forest; each tree sits anywhere in its tile, and the forest mixes in some round trees
    const n = C.vnoise(tx / 6, ty / 6, 14) * 0.7 + C.vnoise(tx / 2.2, ty / 2.2, 15) * 0.3;
    const dens = dist === 'forest' ? Math.max(0, Math.min(0.85, (n - 0.18) * 1.25)) : dist === 'cliffs' || dist === 'lighthouse' ? 0.06 : 0.04 + Math.max(0, n - 0.55) * 0.5;
    if (C.h2(tx, ty, 11) >= dens) {
      // bushes (2026-11-11, user: a little variety, spread very thin): where no tree stands
      const bd = dist === 'forest' ? 0.035 : dist === 'cliffs' || dist === 'fogbeach' ? 0.03 : 0.016;
      if (C.h2(tx, ty, 21) >= bd || cleared.has(tx + ',' + ty)) return null;
      const r = C.h2(tx, ty, 22);
      const bush = dist === 'forest' ? (r < 0.6 ? 'fern' : r < 0.85 ? 'shrub' : 'berry')
        : dist === 'cliffs' || dist === 'fogbeach' ? (r < 0.5 ? 'heather' : r < 0.8 ? 'gorse' : 'shrub')
        : r < 0.4 ? 'shrub' : r < 0.6 ? 'berry' : r < 0.85 ? 'flower' : 'fern';
      return { x: tx * T + 8 + Math.round((C.h2(tx, ty, 23) - 0.5) * 10), y: ty * T + 10 + Math.round(C.h2(tx, ty, 24) * 6), bush };
    }
    // the kind of tree (2026-11-11, user: more kinds): each area has its own mix
    const r = C.h2(tx, ty, 12);
    const pick = (mix) => { let acc = 0; for (const [k, w] of mix) { acc += w; if (r < acc) return k; } return mix[mix.length - 1][0]; };
    const kind = dist === 'forest' ? (n > 0.7 ? (r < 0.75 ? 'pine' : 'spruce') : pick([['pine', 0.5], ['spruce', 0.2], ['birch', 0.1], ['oak', 0.1], ['round', 0.1]]))
      : dist === 'cliffs' ? pick([['spruce', 0.5], ['pine', 0.3], ['dead', 0.08], ['birch', 0.12]])
      : dist === 'fogbeach' ? pick([['spruce', 0.45], ['pine', 0.35], ['dead', 0.2]])
      : dist === 'farms' ? pick([['oak', 0.3], ['round', 0.3], ['poplar', 0.2], ['maple', 0.1], ['willow', 0.1]])
      : pick([['round', 0.3], ['oak', 0.17], ['birch', 0.15], ['maple', 0.15], ['pine', 0.15], ['poplar', 0.05], ['willow', 0.03]]);
    const x = tx * T + 8 + Math.round((C.h2(tx, ty, 13) - 0.5) * 12), y = ty * T + 10 + Math.round(C.h2(tx, ty, 16) * 8);
    return cleared.has(tx + ',' + ty) ? { x, y, stump: true } : { x, y, kind };
  }
  const TREE_PAD = 48; // tree pieces reach this far above their tiles (tall pines)
  // ...and this far left, right and below (2026-11-14: crowns of trees on a piece's edge were cut off
  // straight down when zoomed far out on the website; the widest crown reaches ~14 px from the trunk)
  const TREE_PAD_X = 32, TREE_PAD_B = 8;

  // Website ground cache (renderWorld o.fast): the land never changes for a given world, so it is
  // drawn once into 32x32-tile pieces (with every home's paths and plots, not only the ones on
  // screen), plus a list of the water tiles in each piece, which are still drawn every frame.
  let groundCaches = new WeakMap();
  // Winding lanes (2026-11-10, user: roads were straight lines on a grid). Roads and footpaths stay on
  // the same tiles (walking and placement are unchanged) but each path tile is drawn as a narrower band
  // that wanders a little and changes width, joined to its neighbours, with a soft ragged edge; every
  // door gets its own short path down to the lane. Tiles are composed once and cached.
  const LANES = ['path', 'road', 'footpath', 'footpath-dark', 'stonepath', 'stonepath-dark'];
  const laneCache = new Map(), pixCache = new Map(), spurCache = new WeakMap();
  function tilePixels(type, variant) {
    const k = type + '|' + variant;
    let d = pixCache.get(k);
    if (!d) { d = tileCanvas(type, variant).getContext('2d').getImageData(0, 0, T, T).data; pixCache.set(k, d); }
    return d;
  }
  // door paths: for each tile, the doors whose path crosses it ({x, y0}: door x, house front y)
  function doorSpurs(world) {
    let m = spurCache.get(world.villagers);
    if (m) return m;
    m = new Map();
    const put = (tx, ty, sp) => { const k = tx + ',' + ty; if (!m.has(k)) m.set(k, []); m.get(k).push(sp); };
    for (const v of worldIndex(world).housed) {
      const hx = v.home.tileX, hy = v.home.tileY;
      const { x, y: y0 } = LH.bld.doorOf(v, world.districts || map.DISTRICTS); // the drawn door (2026-11-16)
      const sp = { x, y0, s: C.h2(hx, hy, 91) * 6.28 };
      // where the door path ends: the lane in front, or the road one row further down when no lane
      // may run in front (map.frontPathOK)
      const dt = Math.floor(x / T), toRoad = !map.frontPathOK(dt, hy + 2) && map.isRoad(dt, hy + 3);
      for (const tx of new Set([Math.floor((x - 5) / T), dt, Math.floor((x + 5) / T)])) { put(tx, hy + 1, sp); put(tx, hy + 2, sp); if (toRoad) put(tx, hy + 3, sp); }
    }
    spurCache.set(world.villagers, m);
    return m;
  }
  const isRoadLane = (g) => g === 'path' || g === 'road';
  // stone paths and paved roads look lived in (the user, 2026-11-13: one style, natural wear instead of
  // the same tile everywhere). Decided per world pixel, so no two stretches look alike: moss and grass in
  // the joints, stones missing (bare earth), polished worn patches where people walk most, a bigger slab
  // here and there, and grass creeping over the edges.
  const RGB = {};
  const rgbOf = (n) => RGB[n] || (RGB[n] = [1, 3, 5].map((k) => parseInt(col(n).slice(k, k + 2), 16)));
  function wearAt(o, i, wx, wy, edge, bandRow, dark) {
    const X = Math.floor(wx), Y = Math.floor(wy);
    const same = (n) => { const c = rgbOf(n); return o[i] === c[0] && o[i + 1] === c[1] && o[i + 2] === c[2]; };
    const wear = C.vnoise(X / 18, Y / 18, 91); // 0..1, how trodden this stretch is
    // grass creeping over the edge
    if (edge < 1.3 && C.h2(X, Y, 73) < 0.45) return rgbOf(dark ? 'moss2' : C.h2(X, Y, 74) < 0.5 ? 'moss' : 'grass');
    // a missing stone: bare earth
    const cx = Math.floor(X / 4), cy = Math.floor(Y / 4);
    if (C.h2(cx, cy, 75) < 0.022 + wear * 0.035) return rgbOf(C.h2(X, Y, 76) < 0.25 ? 'sand3' : 'sand2');
    // a bigger slab now and then (on the door lanes it spans the band; on roads a 7x6 block)
    const sx = Math.floor(X / 7), sy = bandRow >= 0 ? 0 : Math.floor(Y / 6);
    if (C.h2(sx, sy + 900, 77) < 0.06) {
      const lx = ((X % 7) + 7) % 7, ly = bandRow >= 0 ? bandRow - 7 : ((Y % 6) + 6) % 6, h = bandRow >= 0 ? 4 : 5;
      if (bandRow < 0 || (bandRow >= 7 && bandRow <= 11)) return rgbOf(lx === 6 || ly === h ? 'stone2' : ly === 0 ? 'stone3' : 'stone');
    }
    // moss in the joints
    if (same('stone2') && C.h2(X, Y, 78) < 0.10 + (1 - wear) * 0.18) return rgbOf(dark ? 'moss2' : 'moss');
    // polished, light stones where it is most trodden
    if (same('stone') && wear > 0.62 && C.h2(X, Y, 79) < (wear - 0.62) * 2.2) return rgbOf('stone3');
    return null;
  }
  // centre line of a horizontal lane in tile row ty at world x (and of a vertical one in column tx at y)
  const laneMidY = (wx, ty, road) => ty * T + 8 + (road ? 1.6 : 2.8) * Math.sin(wx * 0.09 + ty * 1.7) + (road ? 0.6 : 1) * Math.sin(wx * 0.27 + ty * 0.6);
  const laneMidX = (wy, tx, road) => tx * T + 8 + (road ? 1.6 : 2.8) * Math.sin(wy * 0.09 + tx * 1.3) + (road ? 0.6 : 1) * Math.sin(wy * 0.23 + tx * 0.8);
  const laneHalf = (w, k, road) => (road ? 5.2 : 3.6) + (road ? 0.8 : 0.9) * Math.sin(w * 0.15 + k * 2.1);
  // Stone <-> dirt (2026-11-14, user: "they just swap px to px full stop"). The stone paths and paved
  // roads reach out from the centre in a circle (map.upgradeCovers), but a tile was either all stone or
  // all dirt, so the edge ran along tile lines. Now every pixel of a lane is stone or dirt by its own
  // distance to that circle, through a ragged band about seven tiles wide: on the stone side stones go
  // missing in clumps (bare earth), on the dirt side a few loose stones lie about. The same happens
  // where a stone lane joins a dirt one (or the other way round), over about a tile either side.
  const PAVED = { footpath: ['stonepaths', 'stonepath'], 'footpath-dark': ['stonepaths', 'stonepath-dark'], path: ['cobbles', 'road'] };
  const DIRT = { stonepath: 'footpath', 'stonepath-dark': 'footpath-dark', road: 'path' };
  const FADE = 4, JOIN = 12; // half the width of the circle's band (tiles), and of a junction's (px)
  const isStone = (q) => q === 'road' || q === 'cobble' || (q || '').startsWith('stonepath');
  const upgradeEdge = (reach, wx, wy) => reach - Math.hypot(wx / T - 0.5 - map.UPGRADE_CENTRE[0], (wy / T - 0.5 - map.UPGRADE_CENTRE[1]) * 1.2);
  const spurTile = (world, g, base, tx, ty, reach) => laneTile(world, g, base, tx, ty, null, reach);
  function laneTile(world, g, base, tx, ty, gAt, reach) {
    const only = !gAt; // a grass tile that only a door path crosses
    const lane = (x, y) => !only && LANES.includes(gAt(x, y));
    const nL = lane(tx - 1, ty), nR = lane(tx + 1, ty), nU = lane(tx, ty - 1), nD = lane(tx, ty + 1);
    const spurs = doorSpurs(world).get(tx + ',' + ty) || [];
    const variant = Math.floor(C.h2(tx, ty, 1) * 4);
    // the stone / dirt pair this lane belongs to, and how far the tile is from the edge of the paving
    const stoneG = DIRT[g] ? g : PAVED[g] && PAVED[g][1], dirtG = DIRT[g] || (PAVED[g] ? g : null);
    const rch = stoneG && reach ? reach[(PAVED[dirtG] || [])[0]] || 0 : 0;
    const radial = stoneG && rch > 0 && Math.abs(upgradeEdge(rch, tx * T + 8, ty * T + 8)) < FADE + 1.2;
    const mine = isStone(g);
    // neighbours of the other material: [dx, dy, its type]
    const joins = only ? [] : [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([sx, sy]) => [sx, sy, gAt(tx + sx, ty + sy)]).filter(([, , q]) => (LANES.includes(q) || q === 'cobble') && isStone(q) !== mine);
    const fading = !!stoneG && (radial || joins.length > 0);
    const key = (radial ? 'f' + rch.toFixed(1) + '|' : '') + (joins.length ? 'j' + joins.map((q) => q.join(':')).join(',') + '|' : '') + tx + ',' + ty + '|' + g + '|' + base + '|' + (+only) + (+nL) + (+nR) + (+nU) + (+nD) + '|' + spurs.map((p) => p.x + ':' + p.y0).join(',');
    let cv = laneCache.get(key);
    if (cv) return cv;
    const road = isRoadLane(g);
    const G = tilePixels(base, variant);
    const PS = fading ? tilePixels(stoneG, variant) : null, PD = fading ? tilePixels(dirtG, variant) : null;
    const STONE2 = rgbOf('stone2'), dark = g.endsWith('-dark');
    let P = tilePixels(g, variant), worn = g === 'road' || g.startsWith('stonepath');
    cv = canvas(T, T);
    const ctx = cv.getContext('2d'), img = ctx.createImageData(T, T), o = img.data;
    const horiz = nL || nR || !(nU || nD), vert = nU || nD;
    const strip = g.startsWith('footpath') || g.startsWith('stonepath');
    for (let ly = 0; ly < T; ly++) for (let lx = 0; lx < T; lx++) {
      const wx = tx * T + lx + 0.5, wy = ty * T + ly + 0.5;
      let d = -Infinity; // how far inside the lane this pixel is (px), > 0 = on the lane
      if (!only && horiz) {
        const my = laneMidY(wx, ty, road), hw = laneHalf(wx, ty, road);
        let dd = hw - Math.abs(wy - my);
        const cx = vert ? laneMidX(wy, tx, road) : tx * T + 8;
        if (!nL && wx < cx) dd = Math.min(dd, hw - (cx - wx)); // rounded end on the left
        if (!nR && wx > cx) dd = Math.min(dd, hw - (wx - cx));
        d = Math.max(d, dd);
      }
      if (!only && vert) {
        const mx = laneMidX(wy, tx, road), hw = laneHalf(wy, tx, road);
        let dd = hw - Math.abs(wx - mx);
        const cy = horiz ? laneMidY(wx, ty, road) : ty * T + 8;
        if (!nU && wy < cy) dd = Math.min(dd, hw - (cy - wy));
        if (!nD && wy > cy) dd = Math.min(dd, hw - (wy - cy));
        d = Math.max(d, dd);
      }
      for (const sp of spurs) { // a door's own path, from the house front down to the lane, wandering
        const end = only ? Infinity : laneMidY(sp.x, ty, road);
        if (wy < sp.y0 - 1 || wy > end) continue;
        const k = wy - sp.y0, cx = sp.x + 2.2 * Math.sin(k * 0.22 + sp.s) * Math.min(1, k / 6);
        d = Math.max(d, 2.3 + 0.6 * Math.sin(wy * 0.37 + sp.s) - Math.abs(wx - cx));
      }
      const rag = (C.h2(Math.floor(wx), Math.floor(wy), 47) - 0.5) * 1.4;
      const on = d + rag > 0;
      // footpath and flagstone tiles only hold the path in their middle rows (7-11): sample those, so
      // a lane that wanders up or down, or a door path, is path all the way
      const i = (ly * T + lx) * 4, j = strip ? ((7 + (((ly - 7) % 5) + 5) % 5) * T + lx) * 4 : i;
      if (on && fading) {
        // stone or dirt here? p = how sure we are this is paved; whole stones (4x3 cells) drop out
        // together, in clumps (value noise), so the edge is a scatter, not a line
        const X = Math.floor(wx), Y = Math.floor(wy);
        let p = radial ? Math.min(1, Math.max(0, 0.5 + upgradeEdge(rch, wx, wy) / (2 * FADE))) : mine ? 1 : 0;
        for (const [sx, sy, q] of joins) {
          // distance to where the other lane comes in through that tile edge
          const e = sx < 0 ? wx - tx * T : sx > 0 ? (tx + 1) * T - wx : sy < 0 ? wy - ty * T : (ty + 1) * T - wy;
          const mid = sx ? laneMidY(sx < 0 ? tx * T : (tx + 1) * T, ty, isRoadLane(q)) : laneMidX(sy < 0 ? ty * T : (ty + 1) * T, tx, isRoadLane(q));
          const along = Math.max(0, Math.abs((sx ? wy : wx) - mid) - (q === 'cobble' ? 99 : 4));
          const qq = 0.5 + Math.hypot(e, along) / (2 * JOIN);
          p = mine ? Math.min(p, qq) : Math.max(p, 1 - qq);
        }
        let z = C.vnoise(X / 5, Y / 5, 93) * 0.5 + C.h2(Math.floor(X / 4), Math.floor(Y / 3), 94) * 0.5;
        z = z < 0.5 ? 2 * z * z : 1 - 2 * (1 - z) * (1 - z); // spread evenly over 0..1, so the fade uses the whole band
        const joint = PS[j] === STONE2[0] && PS[j + 1] === STONE2[1] && PS[j + 2] === STONE2[2];
        const stone = z < (joint ? p * p : p); // the joints go first, so out in the dirt lie loose stones
        P = stone ? PS : PD; worn = stone;
      }
      if (on) {
        o[i] = P[j]; o[i + 1] = P[j + 1]; o[i + 2] = P[j + 2];
        if (worn) { const w = wearAt(o, i, wx, wy, d + rag, strip ? 7 + (((ly - 7) % 5) + 5) % 5 : -1, dark); if (w) { o[i] = w[0]; o[i + 1] = w[1]; o[i + 2] = w[2]; } }
      } else { o[i] = G[i]; o[i + 1] = G[i + 1]; o[i + 2] = G[i + 2]; }
      o[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    laneCache.set(key, cv);
    return cv;
  }

  // Soft borders between kinds of land (2026-11-10): where grass, forest grass, rocky grass and sand
  // meet, each tile lets the other kind creep in for a few pixels in ragged clumps, so areas run into
  // each other instead of meeting on a straight tile edge. Composed once per tile and cached.
  const BLEND = ['grass', 'darkgrass', 'rockgrass', 'sand', 'field'];
  const tileVariant = (g, x, y) => g === 'field' ? map.fieldKind(x, y) : g === 'boards' ? x + ',' + y : Math.floor(C.h2(x, y, 1) * 4);
  const blendCache = new Map();
  function blendTile(g, tx, ty, gAt) {
    const nb = [[0, -1], [0, 1], [-1, 0], [1, 0]].map(([sx, sy]) => { const n = gAt(tx + sx, ty + sy); return BLEND.includes(n) && n !== g ? n : null; });
    if (!nb.some(Boolean)) return null;
    const variant = tileVariant(g, tx, ty);
    const key = tx + ',' + ty + '|' + g + '|' + variant + '|' + nb.join(',');
    let cv = blendCache.get(key);
    if (cv) return cv;
    const own = tilePixels(g, variant);
    const other = nb.map((n, i) => n && tilePixels(n, tileVariant(n, tx + [0, 0, -1, 1][i], ty + [-1, 1, 0, 0][i])));
    cv = canvas(T, T);
    const ctx = cv.getContext('2d'), img = ctx.createImageData(T, T), o = img.data;
    const reach = (n) => (n === 'sand' || g === 'sand' ? 7 : 9);
    for (let ly = 0; ly < T; ly++) for (let lx = 0; lx < T; lx++) {
      const wx = tx * T + lx, wy = ty * T + ly;
      let src = own;
      const z = C.vnoise(wx / 2.6, wy / 2.6, 71) * 0.75 + C.h2(wx, wy, 72) * 0.25;
      let best = 0;
      nb.forEach((n, i) => {
        if (!n) return;
        const dist = [ly, T - 1 - ly, lx, T - 1 - lx][i] + 0.5;
        const pull = 0.55 - dist / reach(n);
        if (pull > best && z < pull) { best = pull; src = other[i]; }
      });
      const k = (ly * T + lx) * 4;
      o[k] = src[k]; o[k + 1] = src[k + 1]; o[k + 2] = src[k + 2]; o[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    blendCache.set(key, cv);
    return cv;
  }

  // A ragged coastline (2026-11-10): on a water tile next to the beach the sand creeps in for a few
  // pixels in uneven clumps (rounder in the inside corners), with a line of foam along it, so the coast
  // is no longer a staircase of tiles. Drawn over the water; cached per tile.
  const shoreCache = new Map();
  function shoreTile(tx, ty, gAt) {
    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
    const sand = dirs.map(([sx, sy]) => gAt(tx + sx, ty + sy) === 'sand');
    if (!sand.some(Boolean)) return null;
    const key = tx + ',' + ty + '|' + sand.map((b) => +b).join('');
    if (shoreCache.has(key)) return shoreCache.get(key);
    const S = tilePixels('sand', Math.floor(C.h2(tx, ty, 1) * 4));
    const on = new Uint8Array(T * T);
    for (let ly = 0; ly < T; ly++) for (let lx = 0; lx < T; lx++) {
      const wx = tx * T + lx, wy = ty * T + ly;
      const z = C.vnoise(wx / 3.2, wy / 3.2, 81) * 0.8 + C.h2(wx, wy, 82) * 0.2;
      let pull = -1;
      dirs.forEach(([sx, sy], i) => {
        if (!sand[i]) return;
        const ex = sx < 0 ? lx + 0.5 : sx > 0 ? T - 0.5 - lx : 0, ey = sy < 0 ? ly + 0.5 : sy > 0 ? T - 0.5 - ly : 0;
        const dist = sx && sy ? Math.hypot(ex, ey) : ex + ey;
        pull = Math.max(pull, (sx && sy ? 0.42 : 0.6) - dist / 10);
      });
      // inside corners (sand on two sides) fill in further, so the coast rounds off
      if ((sand[0] || sand[1]) && (sand[2] || sand[3])) pull += 0.12;
      if (z < pull) on[ly * T + lx] = 1;
    }
    let cv = null;
    if (on.some(Boolean)) {
      cv = canvas(T, T);
      const ctx = cv.getContext('2d'), img = ctx.createImageData(T, T), o = img.data;
      const FOAM = [236, 244, 240];
      for (let ly = 0; ly < T; ly++) for (let lx = 0; lx < T; lx++) {
        const i = ly * T + lx, k = i * 4;
        if (on[i]) { o[k] = S[k]; o[k + 1] = S[k + 1]; o[k + 2] = S[k + 2]; o[k + 3] = 255; continue; }
        const near = (lx > 0 && on[i - 1]) || (lx < T - 1 && on[i + 1]) || (ly > 0 && on[i - T]) || (ly < T - 1 && on[i + T]);
        if (near) { o[k] = FOAM[0]; o[k + 1] = FOAM[1]; o[k + 2] = FOAM[2]; o[k + 3] = 150; }
      }
      ctx.putImageData(img, 0, 0);
    }
    shoreCache.set(key, cv);
    return cv;
  }

  function groundCacheFor(world, districts, openDistricts, makeGroundAt, landTile) {
    let gc = groundCaches.get(world);
    if (gc) return gc;
    const paths = new Set(), busy = new Set();
    const mark = (s, x, y) => s.add(x + ',' + y);
    const { occupied, housed } = worldIndex(world);
    for (const v of housed) {
      const hx = v.home.tileX, hy = v.home.tileY;
      for (let dx = -1; dx < 4; dx++) for (let dy = -1; dy < 4; dy++) mark(busy, hx + dx, hy + dy);
    }
    for (const k of map.homePaths(world)) paths.add(k); // the footpath network (map.homePaths)
    for (const b of world.buildings || []) for (let dx = -1; dx < (b.w || 2) + 1; dx++) for (let dy = -1; dy < (b.h || 2) + 1; dy++) mark(busy, b.tileX + dx, b.tileY + dy);
    for (const p of world.props || []) if (p.by != null) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) mark(busy, Math.floor(p.x) + dx, Math.floor(p.y) + dy); // a tile around it too (2026-11-11: a tree overlapped a rowboat)
    const cleared = new Set();
    for (const l of world.landmarks || []) {
      const s = map.LANDMARKS[l.type];
      if (!s) continue;
      if (l.type === 'clearing') {
        const r = map.clearingRadius(l);
        for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) if (dx * dx + dy * dy <= r * r) mark(cleared, l.tileX + dx, l.tileY + dy);
        mark(busy, l.tileX, l.tileY);
      } else for (let dx = -1; dx <= s.w; dx++) for (let dy = -1; dy <= s.h; dy++) mark(busy, l.tileX + dx, l.tileY + dy);
    }
    // the commons (wells, gardens) that get decorated near homes keep trees away too
    const { near } = worldIndex(world);
    const seen = new Set();
    for (const v of housed) for (let ty = v.home.tileY - 8; ty <= v.home.tileY + 8; ty++) for (let tx = v.home.tileX - 8; tx <= v.home.tileX + 8; tx++) {
      const k = tx + ',' + ty;
      if (seen.has(k)) continue;
      seen.add(k);
      if (map.isCommon(tx, ty) && near(tx, ty) && map.commonFree(world, tx, ty)) for (let dx = -1; dx < 4; dx++) for (let dy = -1; dy < 4; dy++) mark(busy, tx + dx, ty + dy);
    }
    const gAt = makeGroundAt(paths, busy);
    const N = 32, pieces = new Map(), treePieces = new Map();
    gc = {
      // the trees of a piece, drawn once (no sway), reaching TREE_PAD pixels above it; null if none
      trees(cx, cy, districts) {
        const k = cx + ',' + cy;
        if (treePieces.has(k)) return treePieces.get(k);
        let cv = null, g2 = null;
        for (let ty = cy * N; ty < (cy + 1) * N; ty++) for (let tx = cx * N; tx < (cx + 1) * N; tx++) {
          const tr = treeAt(tx, ty, busy, cleared, districts);
          if (!tr) continue;
          if (!cv) { cv = canvas(N * T + 2 * TREE_PAD_X, N * T + TREE_PAD + TREE_PAD_B); g2 = cv.getContext('2d'); g2.translate(-cx * N * T + TREE_PAD_X, -cy * N * T + TREE_PAD); }
          if (tr.stump) drawStump(g2, tr.x, tr.y); else if (tr.bush) drawBush(g2, tr.x, tr.y, tr.bush, tx * 31 + ty, 0); else drawTree(g2, tr.x, tr.y, tr.kind, tx * 31 + ty, 0);
        }
        treePieces.set(k, cv);
        return cv;
      },
      piece(cx, cy) {
        const k = cx + ',' + cy;
        let p = pieces.get(k);
        if (p) return p;
        const cv = canvas(N * T, N * T), g2 = cv.getContext('2d'), water = [];
        for (let ty = cy * N; ty < (cy + 1) * N; ty++) for (let tx = cx * N; tx < (cx + 1) * N; tx++) if (!landTile(g2, gAt, tx, ty, cx * N * T, cy * N * T)) { water.push([tx, ty]); const sh = shoreTile(tx, ty, gAt); if (sh) g2.drawImage(sh, tx * T - cx * N * T, ty * T - cy * N * T); }
        p = { canvas: cv, water };
        pieces.set(k, p);
        return p;
      },
    };
    groundCaches.set(world, gc);
    return gc;
  }

  // Per-world data that does not change between frames, built once per villager list:
  // occupied plots, villagers with a home, and near(tx, ty) = "a home within 8 tiles" (buckets of 9).
  const indexCache = new WeakMap();
  function worldIndex(world) {
    let ix = indexCache.get(world.villagers);
    if (ix) return ix;
    const occupied = new Set(), housed = [], buckets = new Map();
    for (const v of world.villagers) {
      if (!v.home || v.home.tileX == null) continue;
      const hx = v.home.tileX, hy = v.home.tileY;
      occupied.add(hx + ',' + hy);
      housed.push(v);
      const k = Math.floor(hx / 9) + ',' + Math.floor(hy / 9);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push([hx, hy]);
    }
    const near = (tx, ty) => {
      const bx = Math.floor(tx / 9), by = Math.floor(ty / 9);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const b = buckets.get((bx + i) + ',' + (by + j));
        if (b && b.some(([hx, hy]) => Math.abs(hx - tx) <= 8 && Math.abs(hy - ty) <= 8)) return true;
      }
      return false;
    };
    ix = { occupied, housed, near };
    indexCache.set(world.villagers, ix);
    return ix;
  }

  // A change shown while it happens (episode "reveal", 2026-11-14): the thing is built from the ground up.
  // rv: { p: 0..1 how far the build is, from: the landmark's earlier stage, or null when nothing stood there }
  // draw(stage) draws it (stage undefined = as it is now). x0..x1 / base: its footprint in world px.
  function revealDraw(c, rv, x0, x1, base, tall, t, draw) {
    if (rv.from != null) draw(rv.from);
    if (!(rv.p > 0)) return;
    const top = Math.round(base + 10 - rv.p * (tall + 10));
    c.save();
    c.beginPath(); c.rect(x0 - 28, top, x1 - x0 + 56, base + 14 - top); c.clip();
    draw();
    c.restore();
    // sawdust along the edge where it is being built
    const k = Math.floor(t * 14);
    for (let i = 0; i < 9; i++) {
      const dx = x0 - 6 + C.h2(i, k, 71) * (x1 - x0 + 12), dy = top - 1 - Math.floor(C.h2(i, k, 72) * 4);
      px(c, i % 3 ? 'sand' : 'cream', dx, dy);
    }
  }

  // opts: { world, cam: {x, y, z}, t, tod, planks?, hide?: Set of villager ids, cat?: [x, y] }
  // Returns { actors: [{ id, name, crew, x, y, headY, sx, sy, sHead }], toScreen(x, y) }.
  let cacheSeason;
  function renderWorld(ctx, o) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    const { world, cam, t } = o;
    SEASON = o.season || (world.story && world.story.season) || null;
    const XMAS = (o.xmas !== undefined ? o.xmas : world.story && world.story.xmas) || null; // Christmas decorations (map.xmasFor)
    LH.bld.setXmas(XMAS);
    if (SEASON !== cacheSeason) { // the ground caches were drawn for another season
      if (cacheSeason !== undefined) { for (const m of [tileCache, pixCache, laneCache, blendCache]) m.clear(); for (const k in RGB) delete RGB[k]; groundCaches = new WeakMap(); }
      cacheSeason = SEASON;
    }
    const tod = LH.TOD[o.tod || 'day'];
    const z = cam.z;
    const vw = W / z, vh = H / z;
    const x0 = cam.x - vw / 2, y0 = cam.y - vh / 2;
    const bx0 = Math.floor(x0), by0 = Math.floor(y0);
    const bw = Math.ceil(vw) + 2, bh = Math.ceil(vh) + 2;
    if (!buf || buf.width !== bw || buf.height !== bh) buf = canvas(bw, bh);
    const c = buf.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    rect(c, 'night', 0, 0, bw, bh);
    c.setTransform(1, 0, 0, 1, -bx0, -by0);

    const districts = world.districts || map.DISTRICTS;
    const openDistricts = map.unlocked(world);
    const tx0 = Math.floor(bx0 / T) - 1, tx1 = Math.floor((bx0 + bw) / T) + 1;
    const ty0 = Math.floor(by0 / T) - 1, ty1 = Math.floor((by0 + bh) / T) + 3;

    // occupied tiles (homes, fronts, buildings, commons) keep trees away; paths join the doors
    const busy = new Set();
    const paths = new Set();
    // village upgrades (map.UPGRADES): unlocked by the villager count, and each one only reaches as far
    // from the centre as the village has grown since (map.upgradeReach), so they spread outward
    const up = map.upgrades(world);
    const reach = {};
    for (const u of map.UPGRADES) reach[u.id] = map.upgradeReach(world, u.id);
    const has = (id, x, y) => map.upgradeCovers(reach[id], x, y);
    const homes = [];
    const mark = (set, x, y) => set.add(x + ',' + y);
    const { occupied, housed, near } = worldIndex(world);
    const yards = [];
    const plot = (hx, hy, home) => {
      for (let dx = -1; dx < 4; dx++) for (let dy = -1; dy < 4; dy++) mark(busy, hx + dx, hy + dy);
      if (!home) return;
      yards.push([hx, hy]);
    };
    for (const v of housed) {
      const hx = v.home.tileX, hy = v.home.tileY;
      if (hx < tx0 - 5 || hx > tx1 + 2 || hy < ty0 - 3 || hy > ty1 + 2) continue;
      plot(hx, hy, v);
      homes.push(v);
    }
    for (const k of map.homePaths(world)) paths.add(k); // the footpath network (map.homePaths)
    for (const b of world.buildings || []) for (let dx = -1; dx < (b.w || 2) + 1; dx++) for (let dy = -1; dy < (b.h || 2) + 1; dy++) mark(busy, b.tileX + dx, b.tileY + dy);
    // no tree grows on an object a viewer placed
    for (const p of world.props || []) if (p.by != null) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) mark(busy, Math.floor(p.x) + dx, Math.floor(p.y) + dy); // a tile around it too (2026-11-11: a tree overlapped a rowboat)
    // landmarks keep trees off their footprint (and a tile around it); a clearing turns the trees in
    // its circle into stumps
    const cleared = new Set();
    for (const l of world.landmarks || []) {
      const s = map.LANDMARKS[l.type];
      if (!s) continue;
      if (l.type === 'clearing') {
        const r = map.clearingRadius(l);
        for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) if (dx * dx + dy * dy <= r * r) mark(cleared, l.tileX + dx, l.tileY + dy);
        mark(busy, l.tileX, l.tileY);
      } else for (let dx = -1; dx <= s.w; dx++) for (let dy = -1; dy <= s.h; dy++) mark(busy, l.tileX + dx, l.tileY + dy);
    }
    const commons = [];
    for (let ty = ty0 - 3; ty <= ty1 + 2; ty++) for (let tx = tx0 - 3; tx <= tx1 + 1; tx++) {
      if (!map.isCommon(tx, ty) || !map.commonFree(world, tx, ty)) continue;
      if (!near(tx, ty)) continue;
      plot(tx, ty, false);
      commons.push([tx, ty]);
    }

    // ground
    const GRASSY = ['grass', 'darkgrass', 'rockgrass', 'field'];
    const makeGroundAt = (pathSet, busySet) => (tx, ty) => {
      const g = map.ground(tx, ty, districts);
      if (g === 'cobble' && !openDistricts.includes('market')) return map.isRoad(tx, ty) ? 'path' : 'grass'; // the high street runs on through the closed market
      if (g === 'path' && map.isRoad(tx, ty) && has('cobbles', tx, ty)) return 'road';
      if (GRASSY.includes(g) && pathSet.has(tx + ',' + ty)) return has('stonepaths', tx, ty) ? (g === 'darkgrass' ? 'stonepath-dark' : 'stonepath') : g === 'darkgrass' ? 'footpath-dark' : 'footpath';
      if (g === 'field' && busySet.has(tx + ',' + ty)) return 'grass';
      return g;
    };
    // one land tile (not water) with its soft edges, drawn into g2 (whose origin is world pixel ox, oy)
    const landTile = (g2, gAt, tx, ty, ox, oy) => {
      if (SEASON !== 'winter') return landTile0(g2, gAt, tx, ty, ox, oy);
      REMAP = SNOW_GROUND;
      try { return landTile0(g2, gAt, tx, ty, ox, oy); } finally { REMAP = null; }
    };
    const landTile0 = (g2, gAt, tx, ty, ox, oy) => {
      const g = gAt(tx, ty);
      if (g === 'sea' || g === 'shallow') return false;
      if (LANES.includes(g) || (GRASSY.includes(g) && g !== 'field' && doorSpurs(world).has(tx + ',' + ty))) {
        // winding lanes (laneTile): a lane tile, or a grass tile a door path crosses
        const isLane = LANES.includes(g);
        const base = isLane ? (g.endsWith('-dark') ? 'darkgrass' : 'grass') : g;
        const below = [gAt(tx, ty + 1), gAt(tx - 1, ty + 1), gAt(tx + 1, ty + 1), gAt(tx, ty + 2)].find((q) => LANES.includes(q) && !isRoadLane(q));
        const spurType = isLane ? g : below || (has('stonepaths', tx, ty) ? 'stonepath' : 'footpath');
        g2.drawImage(isLane ? laneTile(world, g, base, tx, ty, gAt, reach) : spurTile(world, spurType, base, tx, ty, reach), tx * T - ox, ty * T - oy);
        return true;
      }
      const soft = BLEND.includes(g) && blendTile(g, tx, ty, gAt);
      if (soft) { g2.drawImage(soft, tx * T - ox, ty * T - oy); return true; }
      g2.drawImage(tileCanvas(g, g === 'field' ? map.fieldKind(tx, ty) : g === 'boards' ? tx + ',' + ty : Math.floor(C.h2(tx, ty, 1) * 4)), tx * T - ox, ty * T - oy);
      if (g === 'cobble') {
        // the market square is a rounded patch, not a rectangle (2026-11-10): grass outside a soft,
        // slightly ragged oval over the reserved area, with a few loose stones along the edge
        for (let yy = 0; yy < T; yy++) for (let xx = 0; xx < T; xx++) {
          const wx = tx * T + xx + 0.5, wy = ty * T + yy + 0.5;
          const e = Math.abs((wx - 16) / 64) ** 2.6 + Math.abs((wy - 224) / 32) ** 2.6 + (C.h2(wx >> 1, wy >> 1, 61) - 0.5) * 0.14;
          if (e > 1) px(g2, C.h2(wx, wy, 62) < 0.12 ? 'moss' : 'grass', wx - 0.5 - ox, wy - 0.5 - oy);
          else if (e > 0.9 && C.h2(wx >> 1, wy >> 1, 63) < 0.25) px(g2, 'grass', wx - 0.5 - ox, wy - 0.5 - oy);
        }
        return true;
      }
      if (g !== 'path' && g !== 'field') return true;
      // soft grass edges where the path (or a field) meets grass; a field's edge is deeper and more
      // ragged, so fields read as patches of land, not tiles
      const deep = g === 'field' ? [0.9, 0.65, 0.4, 0.18, 0.06] : [0.75, 0.4, 0.12];
      for (const [sx, sy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const n = gAt(tx + sx, ty + sy);
        if (!GRASSY.includes(n) || (g === 'field' && n === 'field')) continue;
        const fill = n === 'darkgrass' ? 'moss' : 'grass';
        for (let i = 0; i < T; i++) for (let d = 0; d < deep.length; d++) {
          if (C.h2(tx * T + i, ty * T + d * 7 + sx * 3 + sy * 5, 41) > deep[d]) continue;
          const xx = sx === 0 ? i : sx < 0 ? d : T - 1 - d;
          const yy = sy === 0 ? i : sy < 0 ? d : T - 1 - d;
          px(g2, fill, tx * T + xx - ox, ty * T + yy - oy);
        }
      }
      return true;
    };
    if (o.fast) {
      // website: the land is drawn once per world into 32x32-tile pieces and reused every frame; only
      // the water (it moves) is drawn each frame
      const GC = groundCacheFor(world, districts, openDistricts, makeGroundAt, landTile);
      const CH = 32 * T;
      for (let cy = Math.floor(ty0 * T / CH); cy <= Math.floor((ty1 + 1) * T / CH); cy++) for (let cx = Math.floor(tx0 * T / CH); cx <= Math.floor((tx1 + 1) * T / CH); cx++) {
        const piece = GC.piece(cx, cy);
        for (const [wx, wy] of piece.water) if (wx >= tx0 && wx <= tx1 && wy >= ty0 && wy <= ty1) drawWater(c, wx, wy, t);
        c.drawImage(piece.canvas, cx * CH, cy * CH);
      }
    } else {
      const groundAt = makeGroundAt(paths, busy);
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) if (!landTile(c, groundAt, tx, ty, 0, 0)) { drawWater(c, tx, ty, t); const sh = shoreTile(tx, ty, groundAt); if (sh) c.drawImage(sh, tx * T, ty * T); }
    }
    // the finale (2026-12-19): where the fog wall stands (world.story.fogY once it has lifted; o.fog in the
    // finale's own shots), and the far islands that show on the horizon once it has
    const fogY = o.fog && o.fog.y != null ? o.fog.y : world.story && world.story.fogY != null ? world.story.fogY : null;
    if (fogY != null && fogY < map.FOG_Y) drawHorizon(c, fogY, bx0, bw, t);

    // objects, painted back to front
    const objs = [];
    const lights = [];
    const add = (y, fn) => objs.push({ y, fn });
    for (const v of homes) {
      const hy = (v.home.tileY + 2) * T - 1 + map.homeLayout(v.home).dy;
      const rvh = o.reveal && o.reveal.homes && o.reveal.homes.get(v.id); // a newcomer's home, built as they arrive (episode format 2)
      const hx0 = v.home.tileX * T - 48, hy0 = v.home.tileY * T - 96;
      const dh = () => snowy(c, hx0, hy0, 144, 144, (g) => LH.bld.drawHome(g, v, districts, t, lights), 4);
      if (rvh) add(hy, () => revealDraw(c, rvh, v.home.tileX * T - 6, (v.home.tileX + 3) * T, hy + 1, 112, t, dh));
      else add(hy, dh);
    }
    // garden fences (map.UPGRADES 'fences', rebuilt 2026-11-10): not every home, about one in three (LH.bld.gardenHome, 2026-11-13), and
    // never across a path. A fenced home turns its side yard (right of the house) into a small flower or
    // vegetable bed with a picket fence round it, sized to the gap that is really free there: the house
    // and its neighbour are measured as drawn (roof, annex, signs, plaques), roads and their lamps and
    // viewers' objects are kept clear, and a home whose gap is too narrow simply gets no fence.
    // The 3 homes nearest the centre that have room always get one, so the unlock is visible straight
    // away (2026-11-10, user: start with 2-3 gardens, then spread outward as the village grows).
    const pens = [], fencedYard = new Set();
    if (up.has('fences')) {
      const all = worldIndex(world).housed;
      const homeAt = new Map(all.map((v) => [v.home.tileX + ',' + v.home.tileY, v]));
      const penFor = (v) => {
        const hx = v.home.tileX, hy = v.home.tileY;
        const yb = hy * T + 13, yf = hy * T + 29;
        const yd = LH.bld.yardOf(hx, hy, map.districtAt(hx + 1, hy + 1, districts));
        if (!['garden', 'bush', 'none', 'laundry', 'hay', 'tree'].includes(yd.k)) return null;
        const nb = homeAt.get((hx + 4) + ',' + hy);
        let x0 = homeExtent(v, districts)[1] + 3, x1 = (nb ? homeExtent(nb, districts)[0] : (hx + 4) * T + 1) - 3;
        for (let tx = hx + 2; tx <= hx + 4; tx++) for (const ty of [hy, hy + 1]) if (map.isRoad(tx, ty)) x1 = Math.min(x1, tx * T - 5);
        if (x1 - x0 > 24) { const m = (x0 + x1) >> 1; x0 = m - 12; x1 = m + 12; }
        if (x1 - x0 < 13) return null;
        if ((world.props || []).some((p) => p.y * T > yb - 6 && p.y * T < yf + 12 && p.x * T > x0 - 12 && p.x * T < x1 + 12)) return null;
        return { x0, x1, yb, yf, hx, hy, veg: yd.k === 'garden' || yd.k === 'hay' };
      };
      // the first ones: the 3 roomiest-enough homes nearest the centre (computed over the whole village,
      // not just what is in view, and cached per world state)
      const fkey = all.length + '|' + (world.props || []).length;
      let first = firstFences.get(world);
      if (!first || first.key !== fkey) {
        const [cx, cy] = map.UPGRADE_CENTRE;
        const byDist = all.slice().sort((p, q) => Math.hypot(p.home.tileX + 3 - cx, (p.home.tileY + 1 - cy) * 1.2) - Math.hypot(q.home.tileX + 3 - cx, (q.home.tileY + 1 - cy) * 1.2));
        const ids = new Set();
        for (const v of byDist) { if (ids.size >= 3) break; if (penFor(v)) ids.add(v.home.tileX + ',' + v.home.tileY); }
        first = { key: fkey, ids };
        firstFences.set(world, first);
      }
      for (const v of homes) {
        const hx = v.home.tileX, hy = v.home.tileY, id = hx + ',' + hy;
        if (!first.ids.has(id) && (!LH.bld.gardenHome(hx, hy) || !has('fences', hx + 3, hy + 1))) continue;
        const pen = penFor(v);
        if (!pen) continue;
        pens.push(pen);
        fencedYard.add(id);
      }
    }
    for (const [hx, hy] of yards) if (!fencedYard.has(hx + ',' + hy)) add(hy * T + 22, () => snowy(c, hx * T - 32, hy * T - 40, 128, 96, (g) => LH.bld.drawYard(g, hx, hy, map.districtAt(hx + 1, hy + 1, districts), t), 2));
    if (openDistricts.includes('market') && bx0 < 5 * T + 40 && bx0 + bw > -3 * T - 40 && by0 < 16 * T + 20 && by0 + bh > 11 * T) {
      if (SEASON !== 'winter') LH.bld.marketSquare(add, c, t, lights);
      else { // winter: each stall drawn through snowy; the stalls draw on whatever cx points at
        let cur = c;
        const cx = new Proxy({}, { get: (_, k) => { const v = cur[k]; return typeof v === 'function' ? v.bind(cur) : v; }, set: (_, k, v) => { cur[k] = v; return true; } });
        LH.bld.marketSquare((y, fn) => add(y, () => snowy(c, -6 * T, y - 56, 14 * T, 60, (g) => { cur = g; try { fn(); } finally { cur = c; } }, 3)), cx, t, lights);
      }
    }
    for (const [tx, ty] of commons) add(ty * T + 26, () => snowy(c, tx * T - 24, ty * T - 48, 96, 96, (g) => LH.bld.drawCommon(g, tx, ty, map.districtAt(tx + 1, ty + 1, districts), t, lights), 4));
    for (const b of world.buildings || []) {
      const bx = b.tileX * T, by = b.tileY * T;
      if (bx < bx0 - 200 || bx > bx0 + bw + 200 || by < by0 - 120 || by > by0 + bh + 120) continue;
      if (b.type === 'lighthouse') add(by + 2 * T, () => drawLighthouse(c, bx + T, by + 2 * T, t, lights));
      else if (b.type === 'house') {
        const lay = { dx: 0, dy: 0, door: b.door || 0, seed: C.hashStr(b.id || b.type) };
        add(by + 2 * T - 1, () => snowy(c, bx - 32, by - 64, 128, 112, (g) => LH.bld.drawBuilding(g, bx, by, LH.bld.spec(b.style || 'hut', b.kind || 'house', lay), t, lights, lay), 4));
      }
    }
    const ship = world.ship || { planks: 0 };
    const planks = o.planks != null ? o.planks : ship.planks;
    // the finale: o.ship { x, y, afloat, sails, crew } moves the ship (the launch); once launched
    // (ship.launched) the slipway holds Bram's second ship (ship.second planks) and The Wanderer is moored at
    // Hollow Isle's pier once the fog has lifted (world.story.fogY), else she is away at sea
    const os = o.ship || (ship.launched ? { away: true } : null);
    if (ship.x != null && !os) add(ship.y + 3, () => drawShip(c, planks, ship.x, ship.y, t));
    else if (ship.x != null) {
      const atSlip = !os.away && os.x === ship.x && os.y === ship.y && !os.afloat;
      if (!atSlip) add(ship.y + 3, () => drawShip(c, ship.launched ? ship.second || 0 : 0, ship.x, ship.y, t));
      const moor = os.away && ship.launched && fogY != null ? { x: (map.ISLE.pier[0] + 1) * T + 4, y: (map.ISLE.bay[1] + 0.6) * T, afloat: true, sails: 0 } : null;
      const at = os.away ? moor : os;
      if (at) add(at.y + 3, () => drawShip(c, 1000, at.x, at.y, t, at));
    }
    for (const p of world.props || []) {
      const fn = PROPS[p.type];
      if (!fn) throw new Error('unknown prop ' + p.type);
      const x = p.x * T, y = p.y * T;
      if (x < bx0 - 120 || x > bx0 + bw + 120 || y < by0 - 120 || y > by0 + bh + 140) continue;
      const rvp = o.reveal && o.reveal.props && o.reveal.props.get(p);
      if (rvp) add(y, () => revealDraw(c, rvp, x - 12, x + 12, y, 36, t, () => fn(c, x, y, p, t, lights, world)));
      else if (p.type === 'dock' || map.WATER_PROPS.includes(p.type)) add(p.type === 'dock' ? y - (p.len || 4) * T : y, () => fn(c, x, y, p, t, lights, world));
      else add(y, () => snowy(c, x - 56, y - 88, 112, 96, (g) => fn(g, x, y, p, t, lights, world), 3));
    }
    // village upgrades (map.UPGRADES): street lamps and planters along the main roads, but only as far
    // as people live (so they spread as the village grows) (the garden fences are laid out above)
    if (up.size && housed.length) {
      let hx0 = Infinity, hx1 = -Infinity, hy1 = -Infinity;
      for (const v of housed) { hx0 = Math.min(hx0, v.home.tileX); hx1 = Math.max(hx1, v.home.tileX + 2); hy1 = Math.max(hy1, v.home.tileY + 2); }
      const inView = (x, y) => x >= bx0 - 40 && x <= bx0 + bw + 40 && y >= by0 - 20 && y <= by0 + bh + 60;
      const free = (tx, ty) => !busy.has(tx + ',' + ty) && !map.isRoad(tx, ty) && !map.RESERVED.some((r) => tx >= r[0] && tx <= r[2] && ty >= r[1] && ty <= r[3]);
      // lamps stand on the edge of the road itself (the verge is usually someone's garden): along the
      // south side of the coast road every 5 tiles, and both sides of the high street, alternating
      const doorAt = (tx, ty) => paths.has(tx + ',' + ty);
      if (up.has('lamps')) {
        const spots = [];
        for (let x = Math.max(-42, hx0 - 2); x <= Math.min(34, hx1 + 2); x++) if (((x % 5) + 5) % 5 === 3 && x !== 2 && !doorAt(x, 6) && has('lamps', x, 5)) spots.push([x * T + 8, 6 * T, x]);
        for (let y = 8; y <= Math.min(40, hy1 + 2); y += 4) if (has('lamps', 2, y)) spots.push([y % 8 ? 3 * T + 1 : 2 * T - 1, y * T + 10]);
        for (const [x, y] of spots) if (inView(x, y)) add(y, () => snowy(c, x - 8, y - 32, 16, 34, (g) => { PROPS.lamppost(g, x, y, {}, t, lights); if (XMAS) { for (let i = 0; i < 14; i += 2) px(g, i % 4 ? 'moss' : 'pine', x + (i % 4 ? 1 : -1), y - 3 - i); px(g, 'ember', x - 1, y - 18); px(g, 'ember', x + 1, y - 18); px(g, 'ember2', x, y - 17); px(g, 'ember', x - 1, y - 16); px(g, 'ember', x + 1, y - 16); } }, 2));
      }
      if (up.has('planters')) {
        for (let y = 10; y <= Math.min(40, hy1 + 2); y += 4) {
          const x = y % 8 ? 2 * T - 6 : 3 * T + 6, yy = y * T + 8; // opposite the lamps
          if (!inView(x, yy) || !has('planters', 2, y)) continue;
          if ((y / 6 | 0) % 2) add(yy, () => PROPS.bench(c, x, yy));
          else add(yy, () => { rect(c, 'ink', x - 7, yy - 6, 14, 6); rect(c, 'wood', x - 6, yy - 5, 12, 4); rect(c, 'wood3', x - 6, yy - 5, 12, 1); for (let i = 0; i < 5; i++) { px(c, 'moss2', x - 5 + i * 2.5, yy - 7); px(c, ['rose', 'gold', 'white', 'plum', 'ember'][(i + y) % 5], x - 5 + i * 2.5, yy - 8); } });
        }
      }
      for (const pen of pens) {
        const district = map.districtAt(pen.hx + 1, pen.hy + 1, districts);
        const gb = [pen.x0 - 12, pen.yb - 32, pen.x1 - pen.x0 + 24, pen.yf - pen.yb + 48];
        add(pen.yb, () => snowy(c, ...gb, (g) => LH.bld.drawGarden(g, pen, district, t, 'back'), 2));
        add(pen.yf, () => snowy(c, ...gb, (g) => LH.bld.drawGarden(g, pen, district, t, 'front'), 2));
      }
    }
    // Hollow Isle (map.ISLE): the ruins, the lamp tower, the orchard, the pier (and the Keeper once he is known)
    if (by0 < (map.ISLE.bottom + 4) * T && by0 + bh > (map.ISLE.top - 10) * T) isleObjects(add, c, world, t, lights, o.isle || {}, busy);
    // the followers' camp on the beach: one tent per follower (see map.camp)
    const followers = o.followers != null ? o.followers : (world.story && world.story.followers) || 0;
    const tentLit = !!(world.story && world.story.tentLights) || !!XMAS; // Christmas: lanterns at the tents
    for (const [cx, cy, k] of map.camp(map.tentsFor(world, followers))) {
      const x = cx * T, y = cy * T;
      if (x < bx0 - 40 || x > bx0 + bw + 40 || y < by0 - 40 || y > by0 + bh + 40) continue;
      add(y, () => snowy(c, x - 16, y - 24, 32, 28, (g) => drawTent(g, x, y, k, t, lights, tentLit), 2));
    }
    // trees (zoomed far out on the website they come from the cached pieces instead: drawn once, no sway)
    const treesCached = o.fast && z <= 2;
    if (treesCached) {
      const GC = groundCaches.get(world), CH = 32 * T;
      for (let cy = Math.floor((ty0 * T - TREE_PAD_B) / CH); cy <= Math.floor((ty1 + 3) * T / CH); cy++) for (let cx = Math.floor((tx0 * T - TREE_PAD_X) / CH); cx <= Math.floor(((tx1 + 1) * T + TREE_PAD_X) / CH); cx++) {
        const p = GC.trees(cx, cy, districts);
        if (p) add(cy * CH - 1e6, () => c.drawImage(p, cx * CH - TREE_PAD_X, cy * CH - TREE_PAD)); // under everything else
      }
    } else for (let ty = ty0; ty <= ty1 + 2; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const tr = treeAt(tx, ty, busy, cleared, districts);
      if (!tr) continue;
      if (tr.stump) add(tr.y, () => drawStump(c, tr.x, tr.y));
      else if (tr.bush) add(tr.y, () => drawBush(c, tr.x, tr.y, tr.bush, tx * 31 + ty, t));
      else add(tr.y, () => drawTree(c, tr.x, tr.y, tr.kind, tx * 31 + ty, t));
    }
    for (const l of world.landmarks || []) {
      const s = map.LANDMARKS[l.type];
      if (!s) continue;
      const lx = l.tileX * T, ly = (l.tileY + Math.max(1, s.h)) * T;
      if (lx < bx0 - 80 || lx > bx0 + bw + 40 || ly < by0 - 40 || ly > by0 + bh + 80) continue;
      const rvl = o.reveal && o.reveal.landmarks && o.reveal.landmarks[l.id];
      const sl = (stage) => snowy(c, lx - 48, ly - 160, Math.max(1, s.w) * T + 96, 176, (g) => drawLandmark(g, stage == null ? l : { ...l, stage }, t, lights), 4);
      if (rvl) add(ly - 1, () => revealDraw(c, rvl, lx, lx + Math.max(1, s.w) * T, ly, 104, t, sl));
      else add(ly - 1, () => sl());
    }
    const actors = [];
    const hide = o.hide || new Set();
    const people = [];
    for (const f of world.founders || []) if (f.pos && f.appearance) people.push({ id: f.id, name: f.displayName, crew: false, x: f.pos[0], y: f.pos[1], app: f.appearance, founder: true });
    const still = o.still || new Set(); // episodes keep their subjects in place
    const working = o.working || new Set(); // episodes: villagers shown at their work spot, working
    for (const v of world.villagers) {
      if (hide.has(v.id) || !v.home || v.home.tileX == null) continue;
      const [hx, hy] = v.pos || map.homeSpot(v);
      // daily work (map.WORKS): by day the work props stay at the spot; the villager walks there and back
      const wp = !v.pos && map.workOf(v) ? workPlan(world, v) : null;
      if (wp && (wp.spot.x > bx0 - 80 && wp.spot.x < bx0 + bw + 80 && wp.spot.y > by0 - 40 && wp.spot.y < by0 + bh + 60)) add(wp.spot.y - 2, () => drawWorkProps(c, wp.spot, v.id, t));
      if (wp && working.has(v.id)) {
        const [sx, sy] = wp.spot.stops[0];
        people.push({ id: v.id, name: v.displayName, crew: !!v.crew, patron: v.patron === true, x: sx, y: sy, app: v.appearance, walk: false, face: wp.spot.face, work: wp.spot.work, u: t });
        continue;
      }
      if (wp && !still.has(v.id) && o.walk !== false && o.tod !== 'night') {
        const st = runPlan(wp, t);
        people.push({ id: v.id, name: v.displayName, crew: !!v.crew, patron: v.patron === true, x: st.x, y: st.y, app: v.appearance, walk: st.walk, face: st.face, work: st.work, u: st.u, carry: st.carry });
        continue;
      }
      const st = v.pos || still.has(v.id) || o.walk === false ? { dx: 0, dy: 0, walk: false, face: 1 } : stroll(v.id, t);
      people.push({ id: v.id, name: v.displayName, crew: !!v.crew, patron: v.patron === true, x: hx + st.dx, y: hy + (st.dy || 0), app: v.appearance, walk: st.walk, face: st.face });
    }
    const offsets = o.offsets || {};
    for (const p of people) {
      if (p.x < bx0 - 40 || p.x > bx0 + bw + 40 || p.y < by0 - 10 || p.y > by0 + bh + 60) continue;
      const lift = offsets[p.id] || 0;
      add(p.y, () => {
        const dip = p.work ? workDip(p.work, p.u) : 0;
        const head = drawVillager(c, p.app, p.id, p.x, p.y - lift, t, lights, { walk: p.walk, face: p.face, dip });
        if (p.work) drawWork(c, p.work, p.x, p.y - lift, head, p.face || 1, t, p.u, p.id);
        if (p.carry) { rect(c, 'ink', p.x - 11, head - 5, 22, 4); rect(c, 'wood3', p.x - 10, head - 4, 20, 2); }
        actors.push({ ...p, headY: head });
      });
    }
    for (const e of o.extras || []) add(e.y, () => e.draw(c, lights));
    if (o.cat) add(o.cat[1], () => { const s = petSprite('cat'); const f = animFrame('the-cat', 0.7, t); c.drawImage(s.frames[f], Math.round(o.cat[0] - s.w / 2), Math.round(o.cat[1] - s.h + 1)); });
    objs.sort((a, b) => a.y - b.y);
    for (const ob of objs) ob.fn();

    // gulls over the sea
    for (let i = 0; i < 5; i++) {
      const span = 900;
      const gx = ((((i * 211 + t * (14 + i * 3)) % span) + span) % span) - 300;
      const gy = -7 * T - i * 18 + 10 * Math.sin(t * 0.7 + i * 2);
      drawGull(c, Math.round(gx), Math.round(gy), Math.floor(t * 3 + i) % 2);
    }

    // autumn: leaves blowing across the screen (a few, drifting down and sideways, turning)
    if (SEASON === 'autumn' && !o.fast) {
      const LC = ['gold', 'lantern', 'ember', 'gold2', 'lantern2'];
      const n = Math.round((bw * bh) / 4500);
      for (let i = 0; i < n; i++) {
        const sp = 9 + C.h2(i, 3, 91) * 10, ph = C.h2(i, 5, 92);
        const lx = bx0 + ((((C.h2(i, 1, 93) * bw + t * sp) % bw) + bw) % bw);
        const ly = by0 + ((((C.h2(i, 2, 94) * bh + t * sp * 0.6 + Math.sin(t * 1.3 + i) * 6) % bh) + bh) % bh);
        const k = LC[i % LC.length], flip = Math.floor(t * 4 + ph * 8) % 2;
        rect(c, k, lx, ly, flip ? 2 : 1, flip ? 1 : 2); px(c, i % 3 ? 'wood2' : k, lx + 1, ly + 1);
      }
    }

    // winter: snow falling (story.snowfall), slow, drifting a little, two sizes
    if (SEASON === 'winter' && (o.snowfall != null ? o.snowfall : world.story && world.story.snowfall) && !o.fast) {
      const n = Math.round((bw * bh) / 900);
      for (let i = 0; i < n; i++) {
        const sp = 10 + C.h2(i, 3, 91) * 12, big = C.h2(i, 4, 95) < 0.25;
        const lx = bx0 + ((((C.h2(i, 1, 93) * bw + Math.sin(t * 0.9 + i) * 4 + t * 3) % bw) + bw) % bw);
        const ly = by0 + ((((C.h2(i, 2, 94) * bh + t * sp) % bh) + bh) % bh);
        if (big) { rect(c, 'white', lx, ly, 2, 2); } else px(c, i % 4 ? 'white' : 'foam2', lx, ly);
      }
    }

    // fog wall
    c.setTransform(1, 0, 0, 1, 0, 0);
    drawFog(c, bx0, by0, bw, bh, t, o.fast, fogY != null || (o.fog && o.fog.hole) ? { y: fogY, hole: o.fog && o.fog.hole } : undefined);

    // time of day
    if (tod.tint) {
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = tod.tint;
      c.fillRect(0, 0, bw, bh);
      c.globalCompositeOperation = 'source-over';
    }
    c.setTransform(1, 0, 0, 1, -bx0, -by0);
    if (tod.lights > 0) {
      for (const l of lights) {
        if (l.kind === 'window') {
          if (C.h2(l.seed, 5) > 0.85 && o.tod !== 'night') continue; // a few homes still dark at dusk
          rect(c, 'lantern', l.win[0], l.win[1], l.win[2], l.win[3]);
          rect(c, 'lanternhi', l.win[0] + 1, l.win[1] + 1, l.win[2] - 2, l.win[3] - 2);
        } else if (l.kind === 'bulb') px(c, l.col, l.px, l.py); // Christmas bulbs keep their colour in the dark

      }
      c.globalCompositeOperation = 'lighter';
      for (const l of lights) {
        if (!l.r) continue;
        const flick = 0.85 + 0.15 * Math.sin(t * 9 + l.x * 0.7) * Math.sin(t * 5.3 + l.y);
        const g = c.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
        const a = 0.42 * tod.lights * flick;
        g.addColorStop(0, 'rgba(242,163,60,' + a + ')');
        g.addColorStop(1, 'rgba(242,163,60,0)');
        c.fillStyle = g;
        c.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
      }
      // o.beam (the finale): { angle, strength, len } aims Morten's light (at the ship sailing into the fog)
      const ob = o.beam || {};
      let lh = lights.find((l) => l.kind === 'lighthouse');
      if (!lh && o.beam) { const b = (world.buildings || []).find((q) => q.type === 'lighthouse'); if (b) lh = { x: b.tileX * T + T, y: b.tileY * T + 2 * T - 62 }; }
      const beamK = ob.strength != null ? ob.strength : tod.beam;
      if (lh && beamK > 0) {
        const ang = ob.angle != null ? ob.angle : -Math.PI / 2 + Math.sin(t * 0.45) * 1.25;
        const len = ob.len || 420, spread = 0.13;
        const g = c.createRadialGradient(lh.x, lh.y, 4, lh.x, lh.y, len);
        g.addColorStop(0, 'rgba(255,217,138,' + 0.38 * beamK + ')');
        g.addColorStop(1, 'rgba(255,217,138,0)');
        c.fillStyle = g;
        c.beginPath();
        c.moveTo(lh.x, lh.y);
        c.lineTo(lh.x + Math.cos(ang - spread) * len, lh.y + Math.sin(ang - spread) * len);
        c.lineTo(lh.x + Math.cos(ang + spread) * len, lh.y + Math.sin(ang + spread) * len);
        c.closePath();
        c.fill();
      }
      // Hollow Isle's great lamp, once relit: a slow turning beam, wider and longer than Morten's
      for (const gl of lights) {
        if (gl.kind !== 'greatlamp') continue;
        const ang = o.isle && o.isle.beamAngle != null ? o.isle.beamAngle : Math.PI / 2 + Math.sin(t * 0.3) * 1.4, len = 560 * (gl.lit || 1), spread = 0.16;
        const g = c.createRadialGradient(gl.x, gl.y, 4, gl.x, gl.y, len);
        g.addColorStop(0, 'rgba(255,230,160,' + 0.45 * tod.lights + ')');
        g.addColorStop(1, 'rgba(255,230,160,0)');
        c.fillStyle = g;
        c.beginPath(); c.moveTo(gl.x, gl.y);
        c.lineTo(gl.x + Math.cos(ang - spread) * len, gl.y + Math.sin(ang - spread) * len);
        c.lineTo(gl.x + Math.cos(ang + spread) * len, gl.y + Math.sin(ang + spread) * len);
        c.closePath(); c.fill();
      }
      c.globalCompositeOperation = 'source-over';
    }
    for (const e of o.over || []) e.draw(c, tod); // the finale: drawn over the fog (the light that answers)

    // blit, nearest neighbour
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buf, (bx0 - x0) * z, (by0 - y0) * z, bw * z, bh * z);
    const toScreen = (x, y) => [(x - x0) * z, (y - y0) * z];
    for (const a of actors) { [a.sx, a.sy] = toScreen(a.x, a.y); a.sHead = toScreen(a.x, a.headY)[1]; }
    return { actors, toScreen };
  }

  LH.draw = { villagerSprite, petSprite, drawVillager, renderWorld, gridToCanvas, composeGrid, drawTree, PROPS };
  LH.draw.drawLandmark = drawLandmark; // scripts/gap-check.mjs draws each design alone
})();
