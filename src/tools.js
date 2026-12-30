import * as THREE from 'three/webgpu';
import { box, cut, group, place, screw, sweep, turned, v } from './shapes.js';
import { cord, rubber, steel, strap } from './surfaces.js';
import { ToolGlow } from './toolLight.js';

// The climbing picks and the grappling hook up close.

const bright = () => new ToolGlow({ color: 0x7ce8ff });

function materials(light) {
  return {
    forged: light.material({ surface: steel({ tone: 0x6e757d, rust: 0.4, rough: 0.5 }) }),
    edge: light.material({ surface: steel({ tone: 0x9aa1a8, rust: 0.05, rough: 0.38 }) }),
    painted: light.material({ surface: steel({ tone: 0x8a929a, paint: 0x23282e, chips: 0.42, rust: 0.15 }) }),
    shaft: light.material({ surface: steel({ tone: 0x969ea6, paint: 0x3a4148, chips: 0.5, rust: 0.12, rough: 0.45 }) }),
    rubber: light.material({ surface: rubber() }),
    strap: light.material({ surface: strap() }),
    cord: light.material({ surface: cord() }),
    light: bright(),
  };
}
const only = (all, parts) => Object.fromEntries(Object.keys(parts).map((name) => [name, all[name]]));

const PICK_TILT = -0.08;
const pickAxis = (y) => 0.263 + (y + 0.36) * Math.tan(PICK_TILT); // z of the shaft at a height
export const PICK_GRIP = { at: v(0, -0.352, pickAxis(-0.352)), tilt: PICK_TILT };

// The tip is at the origin and points along -z, into the rock; the shaft hangs down along -y. r: radius of the handle
export function pickParts(light, r) {
  const teeth = [];
  for (let i = 0; i < 7; i++) {
    const z = 0.178 - i * 0.021, y = 0.005 + z * 0.09 - (0.2 - z) * 0.045;
    teeth.push([z, y + 0.0055], [z - 0.013, y - 0.0025]);
  }
  const blade = [[0, 0], [0.03, 0.017], [0.075, 0.033], [0.13, 0.043], [0.2, 0.047], [0.215, 0.045], [0.215, 0.008], [0.195, 0.009], ...teeth, [0.018, -0.0085]];
  const forged = [
    cut(blade, 0.0135, { bevel: 0.0028 }),
    // The eye around the shaft, with cheeks reaching down it
    cut([[0.2, 0.052], [0.232, 0.062], [0.272, 0.056], [0.29, 0.04], [0.286, 0.006], [0.272, -0.012], [0.266, -0.075], [0.25, -0.092], [0.232, -0.075], [0.224, -0.012], [0.203, -0.002]], 0.037, { bevel: 0.006 }),
    // The hammer behind
    place(turned([[0, 0], [0.0165, 0.001], [0.0185, 0.004], [0.0185, 0.017], [0.0145, 0.023], [0.012, 0.03], [0.0125, 0.05], [0.0165, 0.066], [0, 0.066]], 20), { at: [0, 0.026, 0.349], turn: [-Math.PI / 2, 0, 0] }),
  ];
  const edge = [
    // Ground faces along the point
    ...[-1, 1].map((side) => place(cut([[0.003, 0.0005], [0.032, 0.0145], [0.075, 0.0285], [0.09, 0.0305], [0.085, 0.017], [0.05, 0.007], [0.022, -0.002]], 0.0022, { bevel: 0.0008 }), { at: [side * 0.0065, 0, 0] })),
    ...[-1, 1].flatMap((side) => [screw(side * 0.0185, 0.02, 0.246, 0.0085, side), screw(side * 0.0185, -0.058, 0.2485, 0.0062, side)]),
    place(turned([[0.0175, 0], [0.0188, 0.0012], [0.0188, 0.0028], [0.0175, 0.004]], 20), { at: [0, 0.026, 0.345], turn: [-Math.PI / 2, 0, 0] }),
  ];
  const at = (y) => v(0, y, pickAxis(y));
  const shaft = [sweep([at(0.03), at(-0.08), at(-0.18), at(-0.25)], [0.0145, 0.0142, 0.0135, 0.0135], { sides: 22, squash: 0.84 })];
  // Ribs under the fingers, a stop for the hand below them
  const points = [], radii = [];
  for (let i = 0; i <= 34; i++) {
    const y = -0.262 - i * 0.0062;
    points.push(at(y));
    radii.push(i < 2 ? r * 1.16 : i > 30 ? r * [1.35, 1.6, 1.55, 1.15][i - 31] : r * (i % 2 ? 1.0 : 0.9) * (1 + 0.05 * Math.sin(i * 0.9)));
  }
  const rubbers = [sweep(points, radii, { sides: 22, squash: 0.93, steps: 2 })];
  const ring = (y, radius, h) => place(turned([[radius * 0.8, -h], [radius, -h], [radius, h], [radius * 0.8, h]], 24), { at: [0, y, pickAxis(y)], turn: [PICK_TILT, 0, 0] });
  const painted = [ring(-0.2435, 0.0172, 0.0035), ring(-0.2585, 0.0172, 0.0035)];
  const lights = [ring(-0.251, 0.016, 0.0042)];
  // A cord through the end of the handle
  const cordParts = [sweep([at(-0.474), v(0.012, -0.494, 0.281), v(0.02, -0.53, 0.29), v(0.004, -0.562, 0.298), v(-0.013, -0.532, 0.292), v(-0.008, -0.494, 0.281), at(-0.474)], [0.0032, 0.0032, 0.0032, 0.0032, 0.0032, 0.0032, 0.0032], { sides: 8, steps: 8 })];
  const parts = { forged, edge, shaft, rubber: rubbers, painted, light: lights, cord: cordParts };
  return { parts, materials: only(materials(light), parts) };
}

const HOOK_TILT = 0.3;
export const HOOK_GRIP = { at: v(0, -0.136, 0.1275), tilt: HOOK_TILT };

// The launcher points along -z; r: radius of the handle
export function launcher(light, r) {
  const along = -Math.PI / 2, all = materials(light);
  const lathe = (profile, at, sides = 28) => place(turned(profile, sides), { at, turn: [along, 0, 0] });
  const painted = [
    cut([[-0.03, 0.03], [0.02, 0.043], [0.13, 0.043], [0.168, 0.03], [0.176, 0.004], [0.165, -0.026], [0.135, -0.045], [0.075, -0.046], [0.03, -0.034], [-0.03, -0.03]], 0.062, { bevel: 0.009 }),
    lathe([[0.02, -0.02], [0.034, -0.018], [0.036, -0.01], [0.036, 0.012], [0.031, 0.02], [0.02, 0.022]], [0, 0, -0.035]),
  ];
  const forged = [
    // Barrel with cooling grooves
    lathe([[0.016, 0], [0.0245, 0], [0.0245, 0.012], [0.0215, 0.015], [0.0215, 0.02], [0.0245, 0.023], [0.0245, 0.032], [0.0215, 0.035], [0.0215, 0.04], [0.0245, 0.043], [0.0245, 0.055], [0.022, 0.058], [0.022, 0.082], [0.0275, 0.086], [0.0275, 0.098], [0.0245, 0.104], [0.015, 0.104], [0.015, 0.08]], [0, 0, -0.05]),
    // Frame of the reel
    place(cut([[0.03, -0.02], [0.09, -0.052], [0.15, -0.02], [0.15, 0.03], [0.09, 0.058], [0.03, 0.03]], 0.006, { bevel: 0.0018, holes: [[0.09, 0.004, 0.02]] }), { at: [-0.036, 0, 0] }),
    // Guard around the trigger
    sweep([v(0, -0.04, 0.052), v(0, -0.074, 0.043), v(0, -0.098, 0.057), v(0, -0.102, 0.085), v(0, -0.098, 0.105)], [0.0042, 0.0042, 0.0042, 0.0042, 0.0042], { sides: 10, squash: 2.1 }),
    // Rail on top
    place(box(0.018, 0.009, 0.15, 0.002), { at: [0, 0.047, 0.07] }),
    ...[0, 1, 2, 3, 4, 5].map((i) => place(box(0.024, 0.006, 0.011, 0.0016), { at: [0, 0.053, 0.018 + i * 0.021] })),
  ];
  const edge = [
    ...[[0.0, 0.0], [0.15, 0.012], [0.12, -0.03]].flatMap(([z, y]) => [screw(0.0305, y, z, 0.0065, 1), screw(-0.0305, y, z, 0.0065, -1)]),
    sweep([v(0, -0.036, 0.083), v(0, -0.058, 0.078), v(0, -0.08, 0.068)], [0.005, 0.0045, 0.0035], { sides: 10, squash: 1.5 }),
    lathe([[0.02, 0], [0.0255, 0.001], [0.0255, 0.006], [0.02, 0.007]], [0, 0, -0.133]),
  ];
  const lights = [lathe([[0.02, 0], [0.026, 0], [0.026, 0.009], [0.02, 0.009]], [0, 0, -0.1205]), place(box(0.002, 0.006, 0.05, 0.0006), { at: [0.0315, 0.02, 0.07] })];
  const grip = [], radii = [], n = 31;
  for (let i = 0; i <= n; i++) {
    const t = -0.113 + i * 0.0066;
    grip.push(v(0, HOOK_GRIP.at.y - t * Math.cos(HOOK_TILT), HOOK_GRIP.at.z - t * Math.sin(HOOK_TILT)));
    radii.push(i > n - 3 ? r * [1.25, 1.3, 1.05][i - n + 2] : r * (i % 2 ? 1 : 0.93));
  }
  const side = v(1, 0, 0);
  const parts = { painted, forged, edge, light: lights, rubber: [sweep(grip, radii, { sides: 20, squash: 0.9, steps: 2, side })] };
  // A cable from the reel into the barrel
  parts.strap = [sweep([v(0.02, -0.03, 0.02), v(0.034, -0.042, -0.01), v(0.03, -0.034, -0.045), v(0.016, -0.02, -0.066)], [0.0052, 0.0052, 0.0052, 0.0052], { sides: 10 })];
  const body = group(parts, all);

  // The reel turns: two flanges with holes, wound with rope
  const turns = [];
  for (let i = 0; i < 4; i++) for (let k = 0; k < 2; k++) {
    const r = 0.036 - k * 0.006, turn = new THREE.TorusGeometry(r, 0.0047, 8, 36), { array } = turn.attributes.uv;
    turn.setAttribute('at', new THREE.Float32BufferAttribute(array.map((_, j) => array[j ^ 1] * Math.PI * 2 * (j % 2 ? r : 1)), 2)); // For the twist of the cord
    turns.push(place(turn, { at: [0, 0, -0.0135 + i * 0.009 + k * 0.0045] }));
  }
  const flange = (z) => {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, 0.047, 0, Math.PI * 2);
    for (let i = 0; i < 6; i++) {
      const hole = new THREE.Path();
      hole.absarc(Math.cos(i * Math.PI / 3) * 0.029, Math.sin(i * Math.PI / 3) * 0.029, 0.0085, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.002, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.0012, bevelSegments: 2, curveSegments: 20 });
    return geometry.translate(0, 0, z - 0.001);
  };
  const reel = group({
    forged: [flange(-0.0205), flange(0.0205)],
    cord: turns,
    edge: [place(turned([[0, 0.031], [0.007, 0.031], [0.01, 0.028], [0.01, -0.024], [0, -0.024]], 16), { turn: [-Math.PI / 2, 0, 0] })],
  }, all);
  const holder = new THREE.Group();
  holder.position.set(-0.062, 0.004, 0.09);
  holder.rotation.y = -Math.PI / 2;
  holder.add(reel);
  body.add(holder);
  return { body, reel };
}

// Tip at the origin, shaft along +z: it flies along -z
export function claw(light) {
  const all = materials(light), along = -Math.PI / 2;
  const lathe = (profile, z) => place(turned(profile, 20), { at: [0, 0, z], turn: [along, 0, 0] });
  const body = group({
    forged: [lathe([[0, 0.202], [0.004, 0.19], [0.013, 0.15], [0.021, 0.09], [0.0245, 0.062], [0.0245, 0.05], [0.031, 0.044], [0.031, -0.005], [0.024, -0.012], [0.02, -0.03], [0.02, -0.12], [0.026, -0.126], [0.026, -0.15], [0.018, -0.158], [0, -0.158]], 0.17),
      place(new THREE.TorusGeometry(0.022, 0.006, 10, 24), { at: [0, 0, 0.344], turn: [0, Math.PI / 2, 0] })],
    edge: [lathe([[0.02, 0], [0.0265, 0.001], [0.0265, 0.007], [0.02, 0.008]], 0.215)],
    light: [lathe([[0.02, 0.018], [0.0285, 0.018], [0.0285, -0.018], [0.02, -0.018]], 0.24)],
  }, all);
  const prongs = [0, 1, 2].map((i) => {
    const spoke = new THREE.Group();
    spoke.rotation.z = (i / 3) * Math.PI * 2;
    const prong = new THREE.Group();
    prong.position.set(0, 0.03, 0.2);
    prong.add(group({
      forged: [
        sweep([v(0, -0.006, 0.002), v(0, 0.05, 0.012), v(0, 0.115, 0.004), v(0, 0.165, -0.032), v(0, 0.188, -0.09)], [0.014, 0.0135, 0.0125, 0.0115, 0.0085], { sides: 12, squash: 0.72 }),
        place(turned([[0, 0.02], [0.011, 0.02], [0.013, 0.017], [0.013, -0.017], [0.011, -0.02], [0, -0.02]], 16), { turn: [0, 0, Math.PI / 2] }),
      ],
      edge: [sweep([v(0, 0.187, -0.084), v(0, 0.191, -0.115), v(0, 0.183, -0.185)], [0.0092, 0.0085, 0.0006], { sides: 10, squash: 0.75 }),
        sweep([v(0, 0.15, -0.012), v(0, 0.135, -0.05)], [0.007, 0.0008], { sides: 8, squash: 0.7 })],
    }, all));
    spoke.add(prong);
    body.add(spoke);
    return prong;
  });
  return { body, prongs };
}
