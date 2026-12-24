import * as THREE from 'three/webgpu';
import {
  abs, cameraWorldMatrix, cos, dot, float, instanceIndex, mix, normalView, positionGeometry, positionLocal, positionViewDirection,
  pow, sin, uniform, uv, vec2, vec3,
} from 'three/tsl';

const HIDDEN_Y = -1e5;
const SPARKS = 9; // Around each one
const STREAKS = 40; // Of the burst when one is picked up
const BURST_SECONDS = 0.75;
const GOLD = vec3(1, 0.62, 0.16), WHITE_HOT = vec3(1, 0.93, 0.7);

const turned = (v, a) => vec2(v.x.mul(cos(a)).sub(v.y.mul(sin(a))), v.x.mul(sin(a)).add(v.y.mul(cos(a))));
const hash = (seed) => sin(seed.mul(127.1)).mul(43758.55).fract();
const glowMaterial = (extra) => new THREE.MeshBasicNodeMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, ...extra,
});

// Speed Surges: a white-hot core in two spinning rings, sparks spiralling up around it and a halo to spot it from afar.
// Everything moves in the shaders; the matrices only say where each one is, and change when one is taken or comes back.
export class SpeedSurges {
  constructor(scene, surges) {
    this.surges = surges;
    this.time = uniform(0);
    this.burstAt = uniform(new THREE.Vector3());
    this.burstAge = uniform(1); // 0..1
    this._matrix = new THREE.Matrix4();
    const phase = float(instanceIndex).mul(2.4), t = this.time.add(phase);
    const bob = vec3(0, sin(t.mul(2.4)).mul(0.3), 0);
    // positionLocal already holds the place of the instance; this swaps the shape for one that was moved
    const instead = (moved) => positionLocal.sub(positionGeometry).add(moved).add(bob);
    const facing = max0(dot(normalView, positionViewDirection));

    const core = new THREE.MeshBasicNodeMaterial({ fog: false });
    const spun = turned(positionGeometry.xz, t.mul(2.6));
    core.positionNode = instead(vec3(spun.x, positionGeometry.y.mul(sin(t.mul(7)).mul(0.08).add(1)), spun.y));
    core.colorNode = mix(GOLD, WHITE_HOT, pow(facing, 1.5)).mul(1.15);

    const ring = (tilt, speed) => {
      const material = new THREE.MeshBasicNodeMaterial({ fog: false });
      const a = turned(positionGeometry.xy, t.mul(speed));
      const b = turned(vec2(a.y, positionGeometry.z), float(tilt).add(sin(t.mul(0.9)).mul(0.5)));
      const c = turned(vec2(a.x, b.y), t.mul(speed * 0.6));
      material.positionNode = instead(vec3(c.x, b.x, c.y));
      // A bright arc chases around the ring
      material.colorNode = mix(GOLD.mul(0.35), WHITE_HOT.mul(1.2), pow(uv().x.sub(t.mul(speed * 0.35)).fract(), 4));
      return material;
    };

    const halo = glowMaterial();
    const flat = (size) => cameraWorldMatrix.element(0).xyz.mul(positionGeometry.x).add(cameraWorldMatrix.element(1).xyz.mul(positionGeometry.y)).mul(size);
    halo.positionNode = instead(flat(sin(t.mul(3.1)).mul(0.06).add(1)));
    const from = uv().sub(0.5).mul(2);
    const soft = max0(from.length().oneMinus());
    // A flat streak through the middle, like a light seen at speed
    const streak = pow(max0(abs(from.x).oneMinus()), 2).mul(pow(max0(abs(from.y).mul(14).oneMinus()), 2));
    halo.colorNode = GOLD.mul(pow(soft, 3).mul(0.55).add(streak.mul(0.5)));

    const sparks = glowMaterial();
    const own = float(instanceIndex.div(SPARKS)).mul(2.4).add(this.time);
    const nth = float(instanceIndex.modInt(SPARKS));
    const rise = own.mul(0.45).add(nth.div(SPARKS)).fract();
    const swing = own.mul(3.2).add(nth.mul(2.1));
    const radius = sin(rise.mul(Math.PI)).mul(1.3).add(0.35);
    const orbit = vec3(cos(swing).mul(radius), rise.mul(4.4).sub(2), sin(swing).mul(radius));
    sparks.positionNode = positionLocal.sub(positionGeometry).add(orbit).add(positionGeometry.mul(vec3(1, 3.2, 1)).mul(sin(rise.mul(Math.PI))));
    sparks.colorNode = mix(WHITE_HOT, GOLD, rise);

    const burst = glowMaterial();
    const id = float(instanceIndex), out = this.burstAge;
    const angle = hash(id.add(1)).mul(Math.PI * 2), lift = hash(id.add(77)).sub(0.35);
    const dir = vec3(cos(angle), lift, sin(angle)).normalize();
    const gone = pow(out.oneMinus(), 2).oneMinus();
    const side = dir.cross(cameraWorldMatrix.element(2).xyz).normalize();
    burst.positionNode = this.burstAt.add(dir.mul(gone.mul(hash(id.add(31)).mul(7).add(4)).add(positionGeometry.y.mul(out.oneMinus()).mul(2.2)))).add(side.mul(positionGeometry.x));
    // Thin and bright along the middle, a hot head and a tail that fades
    const across = pow(max0(abs(uv().x.sub(0.5)).mul(2).oneMinus()), 2);
    const along = pow(uv().y, 2).mul(max0(uv().y.oneMinus()).mul(8).min(1));
    burst.colorNode = mix(GOLD, WHITE_HOT, pow(uv().y, 6)).mul(across).mul(along).mul(out.oneMinus()).mul(hash(id.add(53)).mul(0.8).add(0.5));
    burst.side = THREE.DoubleSide;

    const add = (geometry, material, each = 1) => {
      const mesh = new THREE.InstancedMesh(geometry, material, surges.length * each);
      mesh.frustumCulled = false;
      mesh.userData.each = each;
      scene.add(mesh);
      return mesh;
    };
    const plane = new THREE.PlaneGeometry(9, 9);
    this.meshes = [
      add(new THREE.OctahedronGeometry(0.62, 0).scale(1, 1.7, 1), core),
      add(new THREE.TorusGeometry(1.35, 0.055, 6, 40), ring(1.1, 2.1)),
      add(new THREE.TorusGeometry(1.75, 0.035, 6, 44), ring(0.3, -1.6)),
      add(plane, halo),
      add(new THREE.OctahedronGeometry(0.05, 0), sparks, SPARKS),
    ];
    this.burst = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.11, 1), burst, STREAKS);
    for (let i = 0; i < STREAKS; i++) this.burst.setMatrixAt(i, this._matrix);
    this.burst.frustumCulled = false;
    scene.add(this.burst);
    for (const s of surges) this._show(s, true);
  }

  _show(surge, visible) {
    surge.shown = visible;
    this._matrix.makeTranslation(surge.x, visible ? surge.baseY : HIDDEN_Y, surge.z);
    for (const mesh of this.meshes) {
      const { each } = mesh.userData;
      for (let k = 0; k < each; k++) mesh.setMatrixAt(surge.index * each + k, this._matrix);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(dt, elapsed) {
    this.time.value = elapsed;
    this.burstAge.value = Math.min(1, this.burstAge.value + dt / BURST_SECONDS);
    this.burst.visible = this.burstAge.value < 1;
    for (const s of this.surges) {
      if (s.cooldown > 0) {
        if (s.shown) {
          this._show(s, false);
          this.burstAt.value.set(s.x, s.baseY, s.z);
          this.burstAge.value = 0;
        }
        s.cooldown = Math.max(0, s.cooldown - dt);
      } else if (!s.shown) this._show(s, true);
    }
  }
}

function max0(v) {
  return v.max(0);
}
