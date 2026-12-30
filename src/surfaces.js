import {
  abs, attribute, cross, dFdx, dFdy, exp, float, floor, fract, length, max, mix, mx_noise_float, mx_worley_noise_float, normalView,
  positionGeometry, positionView, sign, sin, smoothstep, vec3,
} from 'three/tsl';

// What skin, leather, cloth and steel look like up close. All worked out per pixel from noise, without images.

// Tilts the surface by a height in metres. height is asked at the pixel and one pixel further each way: the difference
// between neighbouring pixels alone (dFdx of a height) comes in blocks of two.
// at: the coordinates that height reads, by name
function relief(at, height) {
  const step = (d) => height(Object.fromEntries(Object.entries(at).map(([name, x]) => [name, d ? x.add(d(x)) : x])));
  const here = step(null).toVar(), hx = step(dFdx).sub(here), hy = step(dFdy).sub(here);
  const dx = dFdx(positionView), dy = dFdy(positionView);
  const r1 = cross(dy, normalView), r2 = cross(normalView, dx), det = dx.dot(r1);
  return abs(det).mul(normalView).sub(r1.mul(hx).add(r2.mul(hy)).mul(sign(det))).normalize();
}
// 1 where a detail of this size (metres) can be seen, 0 where it would only flicker
const seen = (p, size) => smoothstep(size * 0.55, size * 0.2, max(length(dFdx(p)), length(dFdy(p))));

const noise = (p) => mx_noise_float(p);
const cells = (p) => mx_worley_noise_float(p);
const bell = (x, width) => exp(x.div(width).pow2().negate());
const c3 = (hex) => {
  const lin = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4;
  return vec3(lin(hex >> 16 & 255), lin(hex >> 8 & 255), lin(hex & 255));
};

// The hand's own coordinates (hands.js): rest is the place on the open hand, so patterns stay put on bent fingers
const rest = attribute('rest', 'vec3');
const info = attribute('info', 'vec4'); // ao, along the finger (joints at 1 and 2), back of the hand 1..palm -1, finger
const reach = attribute('reach', 'float'); // Metres along the forearm, from the wrist
const [occlusion, along, back, finger] = [info.x, info.y, info.z, info.w];
const onFinger = smoothstep(0.3, 0.9, finger);
const joints = bell(along.sub(1), 0.17).add(bell(along.sub(2), 0.14)).mul(onFinger);
const knuckles = bell(along.add(0.1), 0.3).mul(onFinger);

const onHand = { p: rest, along, back, reach };
const jointsAt = (x) => bell(x.sub(1), 0.17).add(bell(x.sub(2), 0.14)).mul(onFinger);

function skinHeight({ p, along: x }) {
  const pores = cells(p.mul(1000)).mul(0.00007).mul(seen(rest, 0.001));
  const lines = abs(noise(p.mul(300))).mul(0.00016).mul(seen(rest, 0.003)).add(abs(noise(p.mul(vec3(130, 210, 130)))).mul(0.0003));
  const folds = sin(x.mul(75).add(noise(p.mul(160)).mul(2.5))).mul(0.5).add(0.5).mul(jointsAt(x)).mul(0.00055);
  return pores.add(noise(p.mul(60)).mul(0.0009)).sub(lines).sub(folds);
}

// veins: their colour when lit; power: 0 dark .. 1 all of them, from the fingertips up to the elbow
export function skin({ tone = 0x97694c, flush = 0x80463a, dirt = 0.6, veins = null, power = float(1) } = {}) {
  const nail = smoothstep(2.4, 2.5, along).mul(smoothstep(0.83, 0.93, back)).mul(onFinger);
  const blotches = noise(rest.mul(45)).mul(0.5).add(0.5);
  const grime = smoothstep(0.1, 0.55, noise(rest.mul(28)).add(noise(rest.mul(120)).mul(0.5))).mul(dirt)
    .add(joints.mul(0.35 * dirt)).clamp(0, 1);
  let color = mix(c3(tone), c3(flush), blotches.mul(0.22).add(joints.mul(0.25)).add(smoothstep(2.1, 2.8, along).mul(0.3)));
  color = mix(color, c3(tone).mul(1.35), smoothstep(0.1, -0.7, back).mul(0.4)); // Palms are lighter
  color = mix(color, c3(0x2a1c14), grime.mul(0.55));
  color = mix(color, c3(0xb08c7a), nail.mul(0.5));
  const surface = {
    color: color.mul(mix(vec3(0.42, 0.2, 0.16), vec3(1, 1, 1), smoothstep(0, 0.75, occlusion))),
    normal: relief(onHand, (at) => skinHeight(at).mul(nail.oneMinus())),
    roughness: mix(float(0.62), float(0.3), nail).add(grime.mul(0.25)),
    metalness: float(0), ao: occlusion, shine: mix(float(0.05), float(0.16), nail),
  };
  if (veins) {
    // Thin and branching, on the back of the hand and up the arm
    const p = rest.mul(vec3(30, 30, 30)), bent = p.add(noise(p.mul(0.9)).mul(0.5)).add(noise(p.mul(3.1).add(4)).mul(0.12));
    const wide = abs(noise(bent)), thin = abs(noise(bent.mul(2.1).add(9)));
    const where = smoothstep(-0.3, 0.35, back.add(onFinger.oneMinus().mul(0.25))), beat = noise(p.mul(0.45).add(2)).mul(0.5).add(0.62).clamp(0.15, 1);
    const vein = smoothstep(power.mul(0.022).add(0.02), 0.005, wide).add(smoothstep(0.03, 0.006, thin).mul(0.35).mul(smoothstep(0.4, 0.1, wide)));
    // Metres from the fingertips, about 0.1 at the wrist
    const up = max(reach, -0.1).add(0.1).add(max(along, 0).oneMinus().add(2).mul(0.03).sub(0.09).mul(onFinger)).add(noise(rest.mul(40)).mul(0.02));
    const front = power.mul(0.4), lit = smoothstep(front, front.sub(0.07), up).mul(smoothstep(0, 0.08, power));
    surface.color = mix(surface.color, surface.color.mul(vec3(0.42, 0.5, 0.62)), vein.min(1).mul(where).mul(0.7)); // Still there when dark
    surface.light = c3(veins).mul(vein.mul(power.mul(1.2).add(0.2)).add(smoothstep(0.26, 0.0, wide).mul(power.pow2()).mul(0.16)))
      .mul(where).mul(beat).mul(lit);
  }
  return surface;
}

export function leather({ tone = 0x4c2d1b, worn = 0x8c6440, stitches = true } = {}) {
  const grainAt = (p) => cells(p.mul(780));
  const wrinklesAt = (p) => abs(noise(p.mul(vec3(70, 120, 70)).add(noise(p.mul(40)).mul(0.8))));
  const seamAt = (y) => bell(y.sub(0.02), 0.09).mul(onFinger);
  const thread = smoothstep(0.3, 0.45, fract(along.mul(9))).mul(smoothstep(0.95, 0.8, fract(along.mul(9))));
  const besideAt = (y) => bell(y.sub(0.24), 0.04).mul(onFinger).mul(thread).mul(stitches ? 1 : 0);
  const grain = mix(float(0.45), grainAt(rest), seen(rest, 0.0013)), wrinkles = wrinklesAt(rest), beside = besideAt(back);
  const normal = relief(onHand, ({ p, along: x, back: y }) => grainAt(p).mul(-0.00012).mul(seen(rest, 0.0013))
    .sub(smoothstep(0.16, 0, wrinklesAt(p)).mul(0.00014)).add(noise(p.mul(48)).mul(0.0012))
    .add(sin(x.mul(30).add(noise(p.mul(90)).mul(2.5))).mul(jointsAt(x)).mul(0.00055))
    .add(seamAt(y).mul(0.0006)).sub(bell(y.sub(0.02), 0.025).mul(onFinger).mul(0.0009)).add(besideAt(y).mul(0.0005)));
  const wear = smoothstep(0.0, 0.75, noise(rest.mul(38)).add(noise(rest.mul(170)).mul(0.5)).add(knuckles.add(joints).mul(back.clamp(0, 1)).mul(0.75))).mul(0.75);
  let color = mix(c3(tone), c3(worn), wear.mul(0.7)).mul(grain.mul(0.3).add(0.8));
  color = color.mul(smoothstep(0.12, 0, wrinkles).mul(-0.2).add(1));
  color = mix(color, c3(0xa58a62), beside.mul(0.85));
  return {
    color: color.mul(mix(0.3, 1, occlusion)), normal, roughness: mix(float(0.62), float(0.46), wear), metalness: float(0),
    ao: occlusion, shine: float(0.055),
  };
}

// For parts that are not on the hand itself, by their own coordinates
export function strap(tone = 0x2a1a11) {
  const p = positionGeometry, grain = cells(p.mul(650));
  return {
    color: c3(tone).mul(grain.mul(0.5).add(0.7)).mul(noise(p.mul(60)).mul(0.35).add(1)),
    normal: relief({ p }, ({ p: q }) => cells(q.mul(650)).mul(-0.00012)), roughness: float(0.55), metalness: float(0), shine: float(0.05),
  };
}

function weave(u, v) {
  const a = sin(u.mul(Math.PI)), b = sin(v.mul(Math.PI));
  return abs(a).mul(smoothstep(-0.2, 0.2, a.mul(b))).add(abs(b).mul(smoothstep(0.2, -0.2, a.mul(b))));
}

// Strips wound around hand and forearm
export function bandage({ tone = 0xa39282, stain = 0x5a4032, pitch = 0.021 } = {}) {
  const turnAt = (p, x) => x.add(p.x.mul(0.16)).add(noise(p.mul(22)).mul(0.004)).div(pitch);
  const turn = turnAt(rest, reach), across = fract(turn), id = fract(sin(floor(turn).mul(12.99)).mul(4375.5));
  // Threads run along the strip and across it
  const threadsAt = (p, x) => noise(vec3(x.mul(1900), p.y.mul(150), p.z.mul(150))).add(noise(vec3(x.mul(160), p.y.mul(1500), p.z.mul(1500))).mul(0.8));
  const creasesAt = (p) => abs(noise(vec3(p.x.mul(45), p.y.mul(45), p.z.mul(45)).add(noise(p.mul(160)).mul(0.5)).add(id.mul(20))));
  const visible = seen(rest, 0.0011), threads = threadsAt(rest, reach).mul(visible), creases = creasesAt(rest);
  const edge = smoothstep(0.09, 0.0, across).add(smoothstep(0.95, 1, across).mul(0.6));
  // Each strip lies on the one before; the step between two is shading only, or it would sparkle
  const normal = relief(onHand, ({ p, reach: x }) => across.add(turnAt(p, x).sub(turn)).mul(-0.0016).add(threadsAt(p, x).mul(visible).mul(0.00013))
    .sub(smoothstep(0.35, 0, creasesAt(p)).mul(0.0003)));
  const dirty = smoothstep(-0.15, 0.7, noise(rest.mul(24).add(id.mul(5))).add(noise(rest.mul(90)).mul(0.4)));
  let color = mix(c3(tone), c3(stain), dirty.mul(0.6)).mul(id.mul(0.3).add(0.78)).mul(threads.mul(0.3).add(1));
  color = color.mul(edge.mul(-0.62).add(1)).mul(smoothstep(0.14, 0, creases).mul(-0.2).add(1));
  return { color: color.mul(mix(0.35, 1, occlusion)), normal, roughness: float(0.95), metalness: float(0), ao: occlusion };
}

// uv: metres around and along
export function cloth({ tone = 0x564636, stain = 0x231b14 } = {}) {
  const at = attribute('at', 'vec2'), p = positionGeometry;
  const visible = seen(p, 0.0016);
  const threadsAt = (q) => weave(q.x.div(0.0016), q.y.div(0.0016)), creasesAt = (q, r) => noise(vec3(q.x.mul(26), q.y.mul(60), 3)).add(noise(r.mul(120)).mul(0.35));
  const threads = mix(float(0.65), threadsAt(at), visible), creases = creasesAt(at, p);
  const dirty = smoothstep(-0.2, 0.7, noise(p.mul(18)).add(noise(p.mul(75)).mul(0.5)));
  const hem = smoothstep(0.012, 0.0112, at.y).mul(smoothstep(0.0094, 0.01, at.y));
  const normal = relief({ at, p }, ({ at: q, p: r }) => threadsAt(q).mul(visible).mul(0.00018).add(creasesAt(q, r).mul(0.0014)));
  const shade = attribute('shade', 'float');
  return {
    color: mix(c3(tone), c3(stain), dirty.mul(0.75)).mul(threads.mul(0.4).add(0.65)).mul(creases.mul(0.35).add(1)).mul(hem.mul(-0.4).add(1)).mul(shade),
    normal, roughness: float(0.97), metalness: float(0), ao: shade,
  };
}

// Steel with tool marks and scratches. rust and paint: shares of 0..1; axis: which way it was ground
export function steel({ tone = 0x8d949c, paint = null, chips = 0.35, rust = 0.25, rough = 0.36, at = positionGeometry, along: axis = vec3(1, 1, 0.12), shade = null } = {}) {
  const p = at, brushed = noise(p.mul(axis.mul(2600))).mul(0.5).mul(seen(p, 0.0008)).add(noise(p.mul(axis.mul(900))).mul(0.5).mul(seen(p, 0.002)));
  const scratch = smoothstep(0.03, 0, abs(noise(p.mul(vec3(210, 34, 60))))).add(smoothstep(0.025, 0, abs(noise(p.mul(vec3(40, 190, 55)).add(7))))).mul(smoothstep(-0.1, 0.5, noise(p.mul(45))));
  const spots = smoothstep(0.62 - rust * 0.7, 1.0 - rust * 0.5, noise(p.mul(38)).add(noise(p.mul(150)).mul(0.6)).add(noise(p.mul(420)).mul(0.25)));
  let color = c3(tone).mul(brushed.mul(0.22).add(0.95)).add(scratch.mul(0.12)), roughness = float(rough).add(brushed.mul(0.12)).sub(scratch.mul(0.08)), metal = float(0.55);
  let shine = float(0.07).add(brushed.mul(0.02));
  if (paint !== null) {
    const bare = smoothstep(0.62 - chips * 0.6, 0.66 - chips * 0.6, noise(p.mul(55)).add(noise(p.mul(210)).mul(0.55)).add(scratch.mul(0.4)));
    color = mix(c3(paint).mul(noise(p.mul(80)).mul(0.25).add(1)), color, bare);
    roughness = mix(float(0.55), roughness, bare);
    metal = mix(float(0.05), metal, bare);
    shine = mix(float(0.03), shine, bare);
  }
  color = mix(color, mix(c3(0x5a2f18), c3(0x2c1a12), noise(p.mul(300)).mul(0.5).add(0.5)), spots.mul(0.85));
  roughness = mix(roughness, float(0.95), spots);
  shine = shine.mul(spots.oneMinus());
  const normal = relief({ p }, ({ p: q }) => noise(q.mul(95)).mul(0.0005).add(noise(q.mul(420)).mul(0.00007)));
  const surface = { color, normal, roughness, metalness: metal.mul(spots.oneMinus()), shine };
  if (shade) surface.ao = shade;
  return surface;
}
export const handSteel = (options) => steel({ ...options, at: rest, shade: max(occlusion, 0.35) });

export function rubber(tone = 0x1d1c1e) {
  const p = positionGeometry, dust = smoothstep(-0.1, 0.8, noise(p.mul(30)).add(noise(p.mul(160)).mul(0.5)));
  return {
    color: mix(c3(tone), c3(0x5a4636), dust.mul(0.45)), normal: relief({ p }, ({ p: q }) => cells(q.mul(420)).mul(-0.00018)), roughness: float(0.8), metalness: float(0), shine: float(0.03),
  };
}

export function cord(tone = 0x6b5a40) {
  const at = attribute('at', 'vec2'), twistAt = (q) => abs(sin(q.x.mul(3).add(q.y.mul(900)))), twist = twistAt(at);
  return { color: c3(tone).mul(twist.mul(0.6).add(0.5)), normal: relief({ at }, ({ at: q }) => twistAt(q).mul(0.0004)), roughness: float(0.95), metalness: float(0) };
}

