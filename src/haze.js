import { cameraPosition, float, output, positionWorld, uniform, vec4, wgslFn } from 'three/tsl';

// Air between the camera and what it sees. This is what makes the world look as large as it is: far rock takes on the
// colour of the horizon and loses contrast, but keeps its outline, and mist lies in the low ground so that height shows.
// Not scene.fogNode: that breaks sprites and points in three r170, so each material adds it with addHaze.

// Linear colour of the air towards dir (x, y, z of length 1). The sky fades to it at the horizon (sky.js).
export const PULSAR_DIR = [-0.4627, 0.6840, 0.5633];
export function hazeColor(x, y, z) {
  const toPulsar = Math.max(0, x * PULSAR_DIR[0] + y * PULSAR_DIR[1] + z * PULSAR_DIR[2]);
  const glow = toPulsar * toPulsar * toPulsar;
  return [0.088 + 0.05 * glow, 0.118 + 0.10 * glow, 0.190 + 0.16 * glow];
}

export const HAZE_WGSL = /* wgsl */ `
  fn worldHaze(color: vec3<f32>, p: vec3<f32>, cam: vec3<f32>, time: f32, day: f32) -> vec3<f32> {
    let ray = p - cam;
    let dist = length(ray);
    let dir = ray / max(dist, 0.001);
    let glow = pow(max(dot(dir, vec3<f32>(${PULSAR_DIR.join(', ')})), 0.0), 3.0);
    // The air in a cave is as dark as its walls
    let lit = mix(day, 1.0, smoothstep(150.0, 700.0, dist));
    let air = (vec3<f32>(0.088, 0.118, 0.190) + vec3<f32>(0.05, 0.10, 0.16) * glow) * lit;
    let far = dist / 10500.0;

    // Height of the mist, every 1250m from z = 7500 to z = -8750: the lowest quarter or so of the ground there lies in it
    var level = array<f32, 14>(1460.0, 1180.0, 1065.0, 830.0, 625.0, 585.0, 535.0, 420.0, 378.0, 376.0, 394.0, 240.0, 66.0, 160.0);
    let s = clamp((7500.0 - p.z) / 1250.0, 0.0, 12.999);
    let top = mix(level[i32(s)], level[i32(s) + 1], fract(s));
    // Slow banks rather than an even layer
    let q = p.xz * 0.0021 + vec2<f32>(time * 0.004, time * 0.0023);
    let banks = 0.62 + 0.38 * sin(q.x * 1.7 + 1.3 * sin(q.y * 1.1)) * sin(q.y * 1.9 + 1.7 * sin(q.x * 0.8 + 2.0));
    let thick = exp(-max(p.y - top, 0.0) / 38.0) * banks;
    // Seen from above, the view only crosses the layer itself
    let within = dist * 90.0 / (90.0 + max(cam.y - max(p.y, top), 0.0));
    let mist = thick * max(within - 60.0, 0.0) / 750.0;

    let clear = exp(-far - min(mist, 1.6));
    return mix(air * (1.0 + 0.25 * min(mist, 1.0)), color, clear);
  }
`;
const worldHaze = wgslFn(HAZE_WGSL);
const uTime = uniform(0);

// color: what to put behind the air, by default the lit surface. day: how much daylight there is, 0..1
export function addHaze(material, color = output.rgb, day = float(1)) {
  material.fog = false;
  material.outputNode = vec4(worldHaze(color, positionWorld, cameraPosition, uTime, day), output.a);
  return material;
}

export function updateHaze(elapsed) {
  uTime.value = elapsed;
}
