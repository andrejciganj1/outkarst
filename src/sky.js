import * as THREE from 'three/webgpu';
import {
  Fn,
  uniform,
  uv,
  positionLocal,
  normalView,
  positionViewDirection,
  vec3,
  float,
  sin,
  atan2,
  length,
  dot,
  abs,
  pow,
  exp,
  smoothstep,
  mix,
  clamp,
  mod,
} from 'three/tsl';
import { hazeColor, PULSAR_DIR, updateHaze } from './haze.js';

// Builds the pulsar (and its light), nebula background, starfield and dust motes.
export function createSky(scene) {
  // =========================================================
  // CELESTIAL NEUTRON STAR (PULSAR) — High in the SW sky!
  // Casts bright, crisp electric blue-white light across the 15km continent,
  // contrasting against the warm amber Arbiter on the northern horizon.
  // =========================================================
  const pulsarDir = new THREE.Vector3(...PULSAR_DIR);
  const pulsarLight = new THREE.DirectionalLight(0xbce4ff, 1.72);
  pulsarLight.position.copy(pulsarDir).multiplyScalar(5000);
  // It casts no shadows, but the terrain knows where its light does not reach (caveLight in gpuTerrain.js). Hidden from
  // enumeration like the Arbiter's (watcher.js).
  pulsarLight.castShadow = true;
  pulsarLight.shadow.autoUpdate = false;
  const shade = Fn((builder) => builder.material.userData.pulsarShade ?? float(1));
  Object.defineProperty(pulsarLight.shadow, 'shadowNode', { value: shade(), enumerable: false });
  scene.add(pulsarLight);

  const pulsarGroup = new THREE.Group();
  pulsarGroup.position.copy(pulsarDir).multiplyScalar(17500);
  pulsarGroup.rotation.set(0.52, 0.28, -0.58); // Tilted pulsar spin axis

  // Procedural radial corona + astronomical 4-point diffraction star-flare texture
  function createPulsarCoronaTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const half = size / 2;

    // Intense multi-stop electric blue-white radial halo
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.11, 'rgba(235, 250, 255, 0.98)');
    grad.addColorStop(0.24, 'rgba(130, 220, 255, 0.70)');
    grad.addColorStop(0.45, 'rgba(60, 155, 255, 0.24)');
    grad.addColorStop(0.72, 'rgba(55, 80, 210, 0.06)');
    grad.addColorStop(1.0, 'rgba(20, 35, 110, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Crisp 4-point astronomical diffraction spikes
    ctx.save();
    ctx.translate(half, half);
    for (let i = 0; i < 2; i++) {
      ctx.rotate(i === 0 ? 0.12 : Math.PI / 2);
      const spike = ctx.createLinearGradient(-half, 0, half, 0);
      spike.addColorStop(0.0, 'rgba(120, 210, 255, 0.0)');
      spike.addColorStop(0.35, 'rgba(160, 230, 255, 0.22)');
      spike.addColorStop(0.5, 'rgba(255, 255, 255, 0.92)');
      spike.addColorStop(0.65, 'rgba(160, 230, 255, 0.22)');
      spike.addColorStop(1.0, 'rgba(120, 210, 255, 0.0)');
      ctx.fillStyle = spike;
      ctx.fillRect(-half, -2.2, size, 4.4);
    }
    ctx.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  // Blazing pure white-cyan neutron star core
  const pulsarCore = new THREE.Mesh(
    new THREE.SphereGeometry(195, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })
  );
  pulsarGroup.add(pulsarCore);

  // Radiant corona & diffraction spikes (always faces camera cleanly)
  const pulsarCorona = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createPulsarCoronaTexture(),
      color: 0xd8f4ff,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
  );
  pulsarCorona.scale.set(2700, 2700, 1);
  pulsarGroup.add(pulsarCorona);

  // Swirling TSL Accretion Disk (white-cyan inner plasma -> electric sapphire -> deep violet rim)
  const uPulsarTime = uniform(0);
  const pulsarUniforms = { uTime: uPulsarTime };
  {
    const p = uv().mul(2.0).sub(1.0);
    const r = length(p);
    const angle = atan2(p.y, p.x);

    const spiral1 = sin(angle.mul(3.0).sub(r.mul(14.0)).add(uPulsarTime.mul(2.4))).mul(0.5).add(0.5);
    const spiral2 = sin(angle.mul(5.0).sub(r.mul(22.0)).add(uPulsarTime.mul(3.8))).mul(0.5).add(0.5);
    const streaks = mix(0.65, 1.35, spiral1.mul(0.65).add(spiral2.mul(0.35)));

    const innerFade = smoothstep(0.12, 0.24, r);
    const outerFade = pow(float(1.0).sub(smoothstep(0.22, 1.0, r)), 1.75);
    const alpha = clamp(innerFade.mul(outerFade).mul(streaks).mul(0.72), 0.0, 0.9);

    const colInner = vec3(0.95, 0.99, 1.0);
    const colMid   = vec3(0.28, 0.78, 1.0);
    const colOuter = vec3(0.32, 0.22, 0.85);
    const diskCol = mix(mix(colInner, colMid, smoothstep(0.15, 0.45, r)), colOuter, smoothstep(0.45, 0.92, r));

    const accretionMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    accretionMat.colorNode = diskCol.mul(1.15);
    accretionMat.opacityNode = alpha;

    const pulsarDisk = new THREE.Mesh(new THREE.PlaneGeometry(2500, 2500), accretionMat);
    pulsarDisk.rotation.x = Math.PI / 2;
    pulsarGroup.add(pulsarDisk);
  }

  // Precessing spin rig for the twin relativistic magnetic polar jets
  const pulsarSpinRig = new THREE.Group();
  pulsarGroup.add(pulsarSpinRig);

  const pulsarJetRig = new THREE.Group();
  pulsarJetRig.rotation.z = 0.22; // 12.6 deg magnetic axis misalignment -> authentic pulsar beam sweep!
  pulsarSpinRig.add(pulsarJetRig);

  // Volumetric TSL Relativistic Polar Jets (blazing pole core -> smooth fade into deep space)
  const jetGeo = new THREE.CylinderGeometry(360, 28, 6800, 24, 1, true);
  {
    const vy = uv().y;
    const edgeSoft = pow(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 1.35);
    const baseFade = smoothstep(0.0, 0.04, vy);
    const tipFade = pow(float(1.0).sub(smoothstep(0.05, 1.0, vy)), 2.1);
    const pulse = sin(vy.mul(26.0).sub(uPulsarTime.mul(7.5))).mul(0.20).add(0.80);
    const coreBeam = exp(vy.mul(-4.5));

    const jetMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    jetMat.colorNode = mix(vec3(0.35, 0.80, 1.0), vec3(0.95, 0.99, 1.0), coreBeam);
    jetMat.opacityNode = clamp(edgeSoft.mul(baseFade).mul(tipFade).mul(pulse).mul(coreBeam.mul(0.42).add(0.58)), 0.0, 0.92);

    const jetTop = new THREE.Mesh(jetGeo, jetMat);
    jetTop.position.y = 3400;
    pulsarJetRig.add(jetTop);

    const jetBot = new THREE.Mesh(jetGeo, jetMat);
    jetBot.position.y = -3400;
    jetBot.rotation.x = Math.PI;
    pulsarJetRig.add(jetBot);
  }

  scene.add(pulsarGroup);

  // Pre-painted Equirectangular Cosmic Nebula Sky Texture (zero runtime noise cost, native WebGPU!)
  {
    const w = 512;
    const h = 256;
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = w;
    skyCanvas.height = h;
    const ctx = skyCanvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    const data = img.data;

    const hash3 = (x, y, z) => {
      const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
      return n - Math.floor(n);
    };
    const noise3 = (x, y, z) => {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      const fx = x - ix, fy = y - iy, fz = z - iz;
      const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
      const nx00 = hash3(ix, iy, iz) + (hash3(ix + 1, iy, iz) - hash3(ix, iy, iz)) * ux;
      const nx10 = hash3(ix, iy + 1, iz) + (hash3(ix + 1, iy + 1, iz) - hash3(ix, iy + 1, iz)) * ux;
      const nx01 = hash3(ix, iy, iz + 1) + (hash3(ix + 1, iy, iz + 1) - hash3(ix, iy, iz + 1)) * ux;
      const nx11 = hash3(ix, iy + 1, iz + 1) + (hash3(ix + 1, iy + 1, iz + 1) - hash3(ix, iy + 1, iz + 1)) * ux;
      return (nx00 + (nx10 - nx00) * uy) + ((nx01 + (nx11 - nx01) * uy) - (nx00 + (nx10 - nx00) * uy)) * uz;
    };
    const fbm3 = (x, y, z) => {
      let v = 0, a = 0.5;
      for (let i = 0; i < 3; i++) {
        v += a * noise3(x, y, z);
        x *= 2.05; y *= 2.05; z *= 2.05; a *= 0.5;
      }
      return v;
    };
    const ss = (e0, e1, x) => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    for (let py = 0; py < h; py++) {
      const phi = (py / (h - 1)) * Math.PI;
      const dy = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      const elev = Math.max(0, Math.min(1, dy));
      const elevPow = Math.pow(elev, 0.55);
      const baseR = 0.075 + (0.018 - 0.075) * elevPow;
      const baseG = 0.102 + (0.024 - 0.102) * elevPow;
      const baseB = 0.172 + (0.052 - 0.172) * elevPow;

      for (let px = 0; px < w; px++) {
        const theta = (px / w) * Math.PI * 2;
        const dx = -Math.cos(theta) * sinPhi;
        const dz = Math.sin(theta) * sinPhi;

        const bandCoord = dy * 0.72 + dx * 0.48 - dz * 0.25;
        const bandMask = Math.exp(-bandCoord * bandCoord * 7.5) * ss(-0.02, 0.25, dy);
        const n1 = fbm3(dx * 3.4 + 1.2, dy * 3.4 + 0.5, dz * 3.4 - 0.8);
        const n2 = fbm3(dx * 6.8 - 2.1 + n1 * 0.9, dy * 6.8 + 1.4 + n1 * 0.9, dz * 6.8 + 2.3 + n1 * 0.9);
        const wisp = ss(0.36, 0.80, n1 * 0.55 + n2 * 0.45);

        const tV = ss(0.32, 0.72, n1);
        const tT = ss(0.48, 0.85, n2) * 0.65;
        let nr = (0.10 + (0.24 - 0.10) * tV) * (1 - tT) + 0.07 * tT;
        let ng = (0.14 + (0.10 - 0.14) * tV) * (1 - tT) + 0.22 * tT;
        let nb = (0.30 + (0.28 - 0.30) * tV) * (1 - tT) + 0.28 * tT;

        const pDot = Math.max(0, dx * pulsarDir.x + dy * pulsarDir.y + dz * pulsarDir.z);
        const pGlow = Math.pow(pDot, 6.0) * 0.55;
        const wMul = wisp * (0.35 + bandMask * 0.95);

        // Towards the horizon one looks through ever more air
        const air = Math.exp(-Math.max(0, dy) * 9);
        const haze = hazeColor(dx, dy, dz);
        const r = Math.min(1, (baseR + nr * wMul + 0.10 * pGlow) * (1 - air) + haze[0] * air);
        const g = Math.min(1, (baseG + ng * wMul + 0.24 * pGlow) * (1 - air) + haze[1] * air);
        const b = Math.min(1, (baseB + nb * wMul + 0.42 * pGlow) * (1 - air) + haze[2] * air);

        const idx = (py * w + px) * 4;
        data[idx] = Math.round(Math.pow(r, 1 / 2.2) * 255);
        data[idx + 1] = Math.round(Math.pow(g, 1 / 2.2) * 255);
        data[idx + 2] = Math.round(Math.pow(b, 1 / 2.2) * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.mapping = THREE.EquirectangularReflectionMapping;
    skyTex.colorSpace = THREE.SRGBColorSpace;
    scene.background = skyTex;
  }

  // Rich multi-tinted starfield (follows camera cleanly behind terrain)
  let starFieldMesh;
  {
    const starCount = 2200;
    const starPos = new Float32Array(starCount * 3);
    const starCols = new Float32Array(starCount * 3);
    const palette = [
      new THREE.Color(0xeef4ff), // crisp blue-white
      new THREE.Color(0xc2d8ff), // pale sapphire
      new THREE.Color(0xfff1d6), // warm starlight
      new THREE.Color(0xd8c8ff), // faint nebula violet
      new THREE.Color(0xa6e8ff), // cyan star
    ];
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.03 + Math.random() * 0.97);
      const r = 21500;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const c = palette[Math.floor(Math.random() * palette.length)];
      const brightness = 0.45 + Math.pow(Math.random(), 2.0) * 0.55;
      starCols[i * 3] = c.r * brightness;
      starCols[i * 3 + 1] = c.g * brightness;
      starCols[i * 3 + 2] = c.b * brightness;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCols, 3));
    const starMat = new THREE.PointsMaterial({
      size: 48,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      fog: false,
    });
    starFieldMesh = new THREE.Points(starGeo, starMat);
    starFieldMesh.frustumCulled = false;
    starFieldMesh.renderOrder = -999;
    scene.add(starFieldMesh);
  }

  // Atmospheric cosmic dust motes wrapped continuously around the player everywhere on Outkarst (pure TSL!)
  const DUST_BOX = 220;
  const uDustPlayerPos = uniform(new THREE.Vector3());
  const uDustTime = uniform(0);
  const dustUniforms = { uPlayerPos: uDustPlayerPos, uTime: uDustTime };
  const dustCount = 650;
  const dustGeo = new THREE.BufferGeometry();
  const dustPositions = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPositions[i * 3] = Math.random() * DUST_BOX;
    dustPositions[i * 3 + 1] = Math.random() * DUST_BOX * 0.5;
    dustPositions[i * 3 + 2] = Math.random() * DUST_BOX;
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const boxVec = vec3(DUST_BOX, DUST_BOX * 0.5, DUST_BOX);
  const driftVec = vec3(uDustTime.mul(0.9), sin(uDustTime.mul(0.35).add(positionLocal.x.mul(0.1))).mul(1.6), uDustTime.mul(0.45));
  const dustRel = mod(positionLocal.add(driftVec).sub(uDustPlayerPos).add(boxVec.mul(0.5)), boxVec).sub(boxVec.mul(0.5));
  const dustDist = length(dustRel);
  const dustMat = new THREE.PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    size: 2.2,
  });
  dustMat.positionNode = uDustPlayerPos.add(dustRel);
  dustMat.colorNode = vec3(0.76, 0.86, 0.98);
  dustMat.opacityNode = smoothstep(105.0, 28.0, dustDist).mul(smoothstep(2.0, 10.0, dustDist)).mul(0.32);
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  dustPoints.frustumCulled = false;
  scene.add(dustPoints);

  return {
    // Stars are one pixel large, so on a finer picture they must be brighter to stay as visible
    setPixelRatio(ratio) {
      starFieldMesh.material.color.setScalar(ratio < 1 ? ratio ** 2 : Math.max(1, (ratio / 1.25) ** 2));
    },
    update(elapsed, cameraPos) {
      updateHaze(elapsed);
      dustUniforms.uTime.value = elapsed;
      dustUniforms.uPlayerPos.value.copy(cameraPos);

      pulsarUniforms.uTime.value = elapsed;
      pulsarSpinRig.rotation.y = elapsed * 1.15;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.3);
      pulsarLight.intensity = 1.64 + pulse * 0.22;
      const coronaScale = 2620 + pulse * 240;
      pulsarCorona.scale.set(coronaScale, coronaScale, 1);

      // Keep the starfield and pulsar centered on the camera so camera.far never clips them
      starFieldMesh.position.copy(cameraPos);
      pulsarGroup.position.copy(cameraPos).addScaledVector(pulsarDir, 17500);
    },
  };
}
