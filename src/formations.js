import * as THREE from 'three';

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Displace shared vertices on any BufferGeometry for jagged natural rock facets.
 */
function roughenGeometry(geo, amount, rng, verticalStretch = 1.0) {
  const pos = geo.attributes.position;
  const offsets = new Map();
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const key = `${Math.round(vx * 20)},${Math.round(vy * 20)},${Math.round(vz * 20)}`;
    let o = offsets.get(key);
    if (!o) {
      o = [
        1 + (rng() - 0.5) * amount,
        1 + (rng() - 0.5) * amount * 0.7,
        1 + (rng() - 0.5) * amount,
      ];
      offsets.set(key, o);
    }
    pos.setXYZ(i, vx * o[0], vy * o[1] * verticalStretch, vz * o[2]);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates iconic geological wonders across the 20 km continent:
 * - Natural Sculpted Rock Arches (Delicate Arch / Cabo Arch style)
 * - Mushroom Hoodoos & Balanced Capstones (Bisti Badlands style)
 * - Monument Valley Stepped Buttes & Fisher-Tower Needle Spires
 * - Al Naslaa Cleaved Split Boulders (walkable razor-thin vertical slit!)
 * - Winding Narrow Slot Canyons (The Wave style!)
 */
export function buildGeologicalFormations(scene, helpers) {
  const {
    getTerrainHeight,
    solidMeshes,
    cullableGroups,
    mapFeatures,
    addJumpPad,
    addGreenCrystalCluster,
    addWaystone,
    labyrinths = [],
  } = helpers;
  const rng = createRng(314159);

  // Rich stratified geological rock materials
  const sandstoneMat = new THREE.MeshStandardMaterial({
    color: 0x8f5638,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const ochreMat = new THREE.MeshStandardMaterial({
    color: 0x7d654b,
    roughness: 0.93,
    metalness: 0.05,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const redRockMat = new THREE.MeshStandardMaterial({
    color: 0x753827,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const basaltMat = new THREE.MeshStandardMaterial({
    color: 0x3b3e48,
    roughness: 0.92,
    metalness: 0.08,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const capDarkMat = new THREE.MeshStandardMaterial({
    color: 0x473a34,
    roughness: 0.9,
    metalness: 0.08,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  function pickBiomeMat(z) {
    if (z > 6200) return rng() < 0.55 ? ochreMat : basaltMat;
    if (z > 1400) return rng() < 0.55 ? sandstoneMat : redRockMat;
    if (z > -3200) return rng() < 0.5 ? ochreMat : sandstoneMat;
    return basaltMat;
  }

  // =========================================================
  // 1. NATURAL SCULPTED ROCK ARCHES (28 colossal organic arches!)
  // =========================================================
  function buildNaturalArch(cx, cz, span, height, thickness, rotY) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    g.rotation.y = rotY;
    const mat = pickBiomeMat(cz);

    // Organic jagged arch span (half-torus stretched to height)
    const archGeo = roughenGeometry(
      new THREE.TorusGeometry(span * 0.5, thickness, 6, 12, Math.PI),
      0.38,
      rng
    );
    const arch = new THREE.Mesh(archGeo, mat);
    arch.scale.set(1.0, height / (span * 0.5), 1.25);
    arch.position.y = 4;
    arch.castShadow = true;
    arch.receiveShadow = true;
    g.add(arch);
    solidMeshes.push(arch);

    // Craggy tapered rock legs anchoring the arch deep into the slope
    for (const side of [-1, 1]) {
      const legGeo = roughenGeometry(
        new THREE.CylinderGeometry(thickness * 0.95, thickness * 1.65, height * 0.65 + 18, 7),
        0.34,
        rng
      );
      const leg = new THREE.Mesh(legGeo, mat);
      leg.position.set(side * (span * 0.52), height * 0.12 - 6, 0);
      leg.castShadow = true;
      leg.receiveShadow = true;
      g.add(leg);
      solidMeshes.push(leg);
    }

    // Extra rugged crest pinnacle on one side (Cabo San Lucas arch silhouette!)
    const crestGeo = roughenGeometry(
      new THREE.ConeGeometry(thickness * 1.35, height * 0.55, 6),
      0.35,
      rng
    );
    const crest = new THREE.Mesh(crestGeo, mat);
    crest.position.set(-span * 0.42, height * 0.82, 0);
    crest.castShadow = true;
    g.add(crest);
    solidMeshes.push(crest);

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 4200 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: span * 0.4, h: height });
  }

  // Showcase Natural Arches right near spawn + 25 across the 20km expedition!
  buildNaturalArch(-75, 10290, 52, 42, 7.5, 0.35);
  buildNaturalArch(145, 9920, 68, 52, 9.0, -0.42);
  buildNaturalArch(-220, 9180, 76, 56, 9.5, 0.25);
  for (let i = 0; i < 25; i++) {
    const az = -8400 + (i / 24) * 18200 + (rng() - 0.5) * 420;
    const ax = (rng() - 0.5) * 4400;
    const span = 38 + rng() * 58;
    const h = 30 + rng() * 44;
    buildNaturalArch(ax, az, span, h, 5.5 + rng() * 5.5, (rng() - 0.5) * Math.PI);
  }

  // =========================================================
  // 2. MUSHROOM HOODOOS & BALANCED CAPSTONES (48 formations!)
  // =========================================================
  const hoodooPedestalGeo = roughenGeometry(new THREE.CylinderGeometry(1.4, 4.2, 16, 7), 0.28, rng);
  hoodooPedestalGeo.translate(0, 8, 0);
  const hoodooCapGeo = roughenGeometry(new THREE.IcosahedronGeometry(7.2, 1), 0.32, rng, 0.34);

  function buildHoodooCluster(cx, cz, count) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    const mat = pickBiomeMat(cz);

    for (let k = 0; k < count; k++) {
      const ang = (k / count) * Math.PI * 2 + rng() * 0.6;
      const dist = k === 0 ? 0 : 12 + rng() * 24;
      const lx = Math.cos(ang) * dist;
      const lz = Math.sin(ang) * dist;
      const ly = getTerrainHeight(cx + lx, cz + lz) - y;
      const sc = 0.7 + rng() * 1.45;

      const ped = new THREE.Mesh(hoodooPedestalGeo, mat);
      ped.position.set(lx, ly - 3, lz);
      ped.scale.set(sc, sc * (0.9 + rng() * 0.5), sc);
      ped.rotation.y = rng() * Math.PI * 2;
      ped.castShadow = true;
      ped.receiveShadow = true;
      g.add(ped);
      solidMeshes.push(ped);

      const cap = new THREE.Mesh(hoodooCapGeo, capDarkMat);
      cap.position.set(lx + (rng() - 0.5) * 1.2, ly + 15.5 * ped.scale.y - 2.5, lz + (rng() - 0.5) * 1.2);
      cap.scale.set(sc * (0.9 + rng() * 0.45), sc, sc * (0.85 + rng() * 0.45));
      cap.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
      cap.castShadow = true;
      cap.receiveShadow = true;
      g.add(cap);
      solidMeshes.push(cap);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 3000 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: 16, h: 28 });
  }

  // Showcase Hoodoo Garden near spawn & canyon + 42 clusters across 20km!
  buildHoodooCluster(58, 10340, 4);
  buildHoodooCluster(-130, 9680, 5);
  buildHoodooCluster(210, 6800, 6);
  for (let i = 0; i < 42; i++) {
    const hz = -8200 + (i / 41) * 18200 + (rng() - 0.5) * 380;
    const hx = (rng() - 0.5) * 4600;
    buildHoodooCluster(hx, hz, 2 + Math.floor(rng() * 4));
  }

  // =========================================================
  // 3. MONUMENT VALLEY BUTTES & FISHER-TOWER NEEDLE SPIRES (26 colossal!)
  // =========================================================
  function buildMonumentButte(cx, cz, scale, hasNeedleSpire) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    g.rotation.y = rng() * Math.PI * 2;
    const mat = cz > 1000 ? redRockMat : pickBiomeMat(cz);

    // Wide sloped talus skirt base
    const skirtGeo = roughenGeometry(
      new THREE.CylinderGeometry(32 * scale, 78 * scale, 48 * scale, 9),
      0.22,
      rng
    );
    const skirt = new THREE.Mesh(skirtGeo, mat);
    skirt.position.y = 18 * scale;
    skirt.castShadow = true;
    skirt.receiveShadow = true;
    g.add(skirt);
    solidMeshes.push(skirt);

    // Sheer vertical flat-topped Monument Valley mesa tower
    const mesaH = 85 * scale;
    const mesaGeo = roughenGeometry(
      new THREE.CylinderGeometry(24 * scale, 32 * scale, mesaH, 8),
      0.24,
      rng
    );
    const mesa = new THREE.Mesh(mesaGeo, mat);
    mesa.position.y = 40 * scale + mesaH * 0.5;
    mesa.castShadow = true;
    mesa.receiveShadow = true;
    g.add(mesa);
    solidMeshes.push(mesa);

    // Towering razor-thin Fisher-Tower needle spire shooting straight up beside the butte!
    if (hasNeedleSpire) {
      const spireH = 145 * scale;
      const spireGeo = roughenGeometry(
        new THREE.CylinderGeometry(3.2 * scale, 10.5 * scale, spireH, 6),
        0.28,
        rng
      );
      const spire = new THREE.Mesh(spireGeo, sandstoneMat);
      spire.position.set(36 * scale, 22 * scale + spireH * 0.5, 6 * scale);
      spire.castShadow = true;
      spire.receiveShadow = true;
      g.add(spire);
      solidMeshes.push(spire);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 6500 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: 42 * scale, h: 130 * scale });

    // Place a smart High-Jump Launch Pad at the foot of the Monument Butte so you can scale its skirt!
    if (addJumpPad) {
      addJumpPad(cx + 68 * scale, cz + 20 * scale);
    }
  }

  // Iconic Monument Buttes + Fisher Spires visible on the horizon right from the Alpine Overlook!
  buildMonumentButte(-340, 9650, 1.15, true);
  buildMonumentButte(420, 9120, 1.35, true);
  for (let i = 0; i < 24; i++) {
    const bz = -8000 + (i / 23) * 17600 + (rng() - 0.5) * 520;
    const bx = (rng() - 0.5) * 4800;
    buildMonumentButte(bx, bz, 0.75 + rng() * 0.95, i % 2 === 0);
  }

  // =========================================================
  // 4. AL NASLAA CLEAVED SPLIT BOULDERS (18 iconic split rocks!)
  // =========================================================
  function buildSplitBoulder(cx, cz, radius, rotY) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    g.rotation.y = rotY;
    const mat = pickBiomeMat(cz);

    const cleftGap = 2.4; // Wide enough to walk or peek cleanly straight through the razor split!
    for (const side of [-1, 1]) {
      // Narrow eroded stone pedestal underneath each half
      const ped = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.22, radius * 0.38, radius * 0.42, 7),
        capDarkMat
      );
      ped.position.set(side * (radius * 0.55 + cleftGap * 0.5), radius * 0.16, 0);
      ped.castShadow = true;
      ped.receiveShadow = true;
      g.add(ped);
      solidMeshes.push(ped);

      // Massive flat-sliced rock half (flat vertical face along the inner split!)
      const halfGeo = roughenGeometry(
        new THREE.BoxGeometry(radius * 0.92, radius * 1.15, radius * 1.25, 2, 3, 2),
        0.16,
        rng
      );
      // Keep the inner cleaved face razor-flat!
      const pos = halfGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        if ((side === 1 && vx < -radius * 0.35) || (side === -1 && vx > radius * 0.35)) {
          pos.setX(i, -side * radius * 0.46);
        }
      }
      halfGeo.computeVertexNormals();

      const half = new THREE.Mesh(halfGeo, mat);
      half.position.set(side * (radius * 0.46 + cleftGap * 0.5), radius * 0.92, 0);
      half.castShadow = true;
      half.receiveShadow = true;
      g.add(half);
      solidMeshes.push(half);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 2800 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: radius * 1.1, h: radius * 1.5 });
  }

  // First Split Boulder right near the opening path + 17 more across the continent!
  buildSplitBoulder(32, 10240, 12, 0.25);
  buildSplitBoulder(-95, 9450, 15, -0.4);
  for (let i = 0; i < 16; i++) {
    const sz = -8200 + (i / 15) * 18000 + (rng() - 0.5) * 450;
    const sx = (rng() - 0.5) * 4200;
    buildSplitBoulder(sx, sz, 11 + rng() * 11, rng() * Math.PI);
  }

  // =========================================================
  // 5. WINDING SCULPTED SLOT CANYONS ("The Wave" style — 12 corridors!)
  // =========================================================
  function buildSlotCanyon(cx, cz, length, rotY) {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = rotY;
    const mat = cz > 1200 ? sandstoneMat : pickBiomeMat(cz);

    const segs = 10;
    const segLen = length / segs;
    const corridorHalfW = 7.5; // Narrow 15m sinuous corridor with overhanging curved walls

    for (let i = 0; i < segs; i++) {
      const t = i / (segs - 1);
      const lz = (t - 0.5) * length;
      const curveX = Math.sin(t * Math.PI * 1.8) * 16;

      const worldX = cx + Math.cos(rotY) * curveX + Math.sin(rotY) * lz;
      const worldZ = cz - Math.sin(rotY) * curveX + Math.cos(rotY) * lz;
      const groundY = getTerrainHeight(worldX, worldZ);
      const wallH = 26 + Math.sin(t * Math.PI) * 16;

      for (const side of [-1, 1]) {
        const wallGeo = roughenGeometry(
          new THREE.BoxGeometry(11, wallH + 14, segLen + 4, 2, 3, 2),
          0.18,
          rng
        );
        const wall = new THREE.Mesh(wallGeo, mat);
        wall.position.set(curveX + side * (corridorHalfW + 5.2), groundY + wallH * 0.5 - 5, lz);
        // Lean walls inward + add bulging Antelope-Canyon overhanging wave shelves near the top!
        wall.rotation.z = side * 0.16;
        wall.castShadow = true;
        wall.receiveShadow = true;
        g.add(wall);
        solidMeshes.push(wall);

        // Alternating overhanging sculpted lip bulging over the corridor (leaves narrow sky ribbon!)
        if ((i + (side === 1 ? 1 : 0)) % 2 === 0) {
          const lipGeo = roughenGeometry(
            new THREE.BoxGeometry(9.5, 6.5, segLen + 3, 2, 2, 2),
            0.22,
            rng
          );
          const lip = new THREE.Mesh(lipGeo, sandstoneMat);
          lip.position.set(curveX + side * (corridorHalfW - 0.5), groundY + wallH - 3.5, lz);
          lip.rotation.z = -side * 0.25;
          lip.castShadow = true;
          lip.receiveShadow = true;
          g.add(lip);
          solidMeshes.push(lip);
        }
      }
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 3200 });
  }

  // First sinuous Antelope-style Slot Canyon near the southern approach + 11 more across 20km!
  buildSlotCanyon(-140, 9960, 175, 0.28);
  buildSlotCanyon(240, 5600, 210, -0.35);
  for (let i = 0; i < 10; i++) {
    const cz = -7800 + (i / 9) * 16800 + (rng() - 0.5) * 450;
    const cx = (rng() - 0.5) * 4000;
    buildSlotCanyon(cx, cz, 165 + rng() * 85, (rng() - 0.5) * Math.PI);
  }

  // =========================================================
  // 6. DOUBLE ARCHES (Intersecting Twin Arches — 14 cathedrals!)
  // =========================================================
  function buildDoubleArch(cx, cz, span, height, rotY) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    g.rotation.y = rotY;
    const mat = cz > 1000 ? sandstoneMat : pickBiomeMat(cz);
    const thick = span * 0.14;

    // Shared colossal central abutment pillar where both arches spring from!
    const hubGeo = roughenGeometry(
      new THREE.CylinderGeometry(thick * 1.3, thick * 2.1, height * 0.85 + 16, 8),
      0.32,
      rng
    );
    const hub = new THREE.Mesh(hubGeo, mat);
    hub.position.set(-span * 0.48, height * 0.32 - 6, 0);
    hub.castShadow = true;
    hub.receiveShadow = true;
    g.add(hub);
    solidMeshes.push(hub);

    // Two soaring intersecting arches fanning out at ~62 degrees from the shared hub!
    for (const [idx, angleOff, hScale, sScale] of [
      [0, -0.42, 1.0, 1.0],
      [1, 0.62, 0.78, 0.82],
    ]) {
      const sub = new THREE.Group();
      sub.position.set(-span * 0.48, 0, 0);
      sub.rotation.y = angleOff;

      const curSpan = span * sScale;
      const curH = height * hScale;
      const arcGeo = roughenGeometry(
        new THREE.TorusGeometry(curSpan * 0.5, thick * (idx === 0 ? 1.0 : 0.85), 6, 12, Math.PI),
        0.36,
        rng
      );
      const arc = new THREE.Mesh(arcGeo, mat);
      arc.scale.set(1.0, curH / (curSpan * 0.5), 1.3);
      arc.position.set(curSpan * 0.5, 4, 0);
      arc.castShadow = true;
      arc.receiveShadow = true;
      sub.add(arc);
      solidMeshes.push(arc);

      const farLeg = new THREE.Mesh(
        roughenGeometry(new THREE.CylinderGeometry(thick * 0.9, thick * 1.6, curH * 0.6 + 18, 7), 0.32, rng),
        mat
      );
      farLeg.position.set(curSpan, curH * 0.1 - 6, 0);
      farLeg.castShadow = true;
      farLeg.receiveShadow = true;
      sub.add(farLeg);
      solidMeshes.push(farLeg);

      g.add(sub);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 4600 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: span * 0.45, h: height });
  }

  // Showcase Double Arch right near the opening Alpine descent + 13 more across 20km!
  buildDoubleArch(92, 10140, 68, 50, -0.35);
  buildDoubleArch(-260, 7400, 82, 58, 0.5);
  for (let i = 0; i < 12; i++) {
    const dz = -8100 + (i / 11) * 17600 + (rng() - 0.5) * 480;
    const dx = (rng() - 0.5) * 4400;
    buildDoubleArch(dx, dz, 54 + rng() * 40, 38 + rng() * 32, (rng() - 0.5) * Math.PI);
  }

  // =========================================================
  // 7. SKYLIGHT CHIMNEY CAVERNS / TIERED OCULUS DOMES (14 caverns!)
  // (Inspired by God's Eyes & tiered circular limestone chimneys!)
  // =========================================================
  function buildSkylightChimney(cx, cz, baseRadius, height, rotY) {
    const y = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, y, cz);
    g.rotation.y = rotY;
    const mat = pickBiomeMat(cz).clone();
    mat.side = THREE.DoubleSide;
    const altMat = ochreMat.clone();
    altMat.side = THREE.DoubleSide;

    // 5 stacked tapering stone rings forming a dramatic tiered hollow chimney open to the sky!
    // Bottom two rings leave a wide 75-degree open cave portal mouth so you can walk straight inside!
    const tiers = 5;
    const tierH = height / tiers;
    for (let t = 0; t < tiers; t++) {
      const frac = t / (tiers - 1);
      const rBot = baseRadius * (1.0 - frac * 0.48);
      const rTop = baseRadius * (0.92 - frac * 0.48);
      const isEntranceTier = t < 2;
      const arcSpan = isEntranceTier ? Math.PI * 1.56 : Math.PI * 2.0;
      const thetaStart = isEntranceTier ? Math.PI * 0.22 : 0;

      const ringGeo = roughenGeometry(
        new THREE.CylinderGeometry(rTop, rBot, tierH + 2.5, 14, 1, true, thetaStart, arcSpan),
        0.16,
        rng
      );
      const ring = new THREE.Mesh(ringGeo, t % 2 === 0 ? mat : altMat);
      ring.position.y = t * tierH + tierH * 0.5 - 2;
      ring.castShadow = true;
      ring.receiveShadow = true;
      g.add(ring);
      solidMeshes.push(ring);
    }

    // Thick jagged outer cliff buttress collar around the base so it looks carved into rock
    for (let k = 0; k < 4; k++) {
      const a = Math.PI * 0.45 + (k / 3) * Math.PI * 1.1;
      const buttress = new THREE.Mesh(
        roughenGeometry(new THREE.ConeGeometry(baseRadius * 0.42, height * 0.72, 6), 0.3, rng),
        mat
      );
      buttress.position.set(Math.cos(a) * baseRadius * 0.95, height * 0.28 - 4, Math.sin(a) * baseRadius * 0.95);
      buttress.castShadow = true;
      g.add(buttress);
      solidMeshes.push(buttress);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 3800 });
    mapFeatures.caves.push({ x: cx, z: cz, r: baseRadius * 0.9, grand: true });
  }

  // Showcase Skylight Chimney Cavern near the southern approach + 13 more across 20km!
  buildSkylightChimney(-82, 10020, 26, 44, 0.2);
  buildSkylightChimney(180, 8150, 32, 54, -0.6);
  for (let i = 0; i < 12; i++) {
    const kz = -8200 + (i / 11) * 17600 + (rng() - 0.5) * 480;
    const kx = (rng() - 0.5) * 4400;
    buildSkylightChimney(kx, kz, 22 + rng() * 14, 38 + rng() * 26, (rng() - 0.5) * Math.PI * 2);
  }

  // =========================================================
  // 8. 28 NATURAL ORGANIC 4-LEVEL VERTICAL CANYON SYSTEMS!
  //    Sculpted craggy cliff buttresses, flared talus skirts, natural rock-arch
  //    mid-cliff bridges connecting recessed cliffside caves, overhanging floor
  //    arches, and high cliff-top natural sky-bridges!
  // =========================================================
  function buildMultiLevelCanyonComplex(cx, cz, rotY, scale = 1.0) {
    const baseY = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, baseY, cz);
    g.rotation.y = rotY;

    const mat = cz > 6200 ? ochreMat : cz > 1000 ? sandstoneMat : pickBiomeMat(cz);
    const altMat = cz > 6200 ? basaltMat : cz > 1000 ? redRockMat : capDarkMat;
    const canyonLen = 185 * scale;
    const canyonHalfW = 27 * scale;
    const cliffH = 68 * scale;
    const midY = 32 * scale;

    const toWorld = (lx, ly, lz) => ({
      x: cx + Math.cos(rotY) * lx + Math.sin(rotY) * lz,
      y: baseY + ly,
      z: cz - Math.sin(rotY) * lx + Math.cos(rotY) * lz,
    });

    // Helper: organic jagged rock pillar/buttress fused into the terrain
    const addButtress = (lx, ly, lz, rTop, rBot, h, material = mat) => {
      const geo = roughenGeometry(
        new THREE.CylinderGeometry(rTop, rBot, h, 7, 3),
        0.26,
        rng
      );
      const m = new THREE.Mesh(geo, material);
      m.position.set(lx, ly, lz);
      m.rotation.y = rng() * Math.PI * 2;
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      solidMeshes.push(m);
    };

    // Helper: walkable organic rock shelf/ledge (flat-ish top, craggy underside!)
    const addRockShelf = (lx, ly, lz, w, thick, l, material = mat) => {
      const geo = roughenGeometry(new THREE.BoxGeometry(w, thick, l, 3, 2, 4), 0.22, rng);
      // Keep top vertices gently flat so walking feels natural and smooth
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) > thick * 0.25) {
          pos.setY(i, thick * 0.5 + (rng() - 0.5) * 0.35);
        }
      }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, material);
      m.position.set(lx, ly, lz);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      solidMeshes.push(m);
    };

    // Helper: organic natural stone-arch bridge spanning across the canyon!
    const addNaturalRockBridge = (bridgeY, bridgeZ, spanW, deckW, material = mat) => {
      // Craggy supporting arch underneath
      const archGeo = roughenGeometry(
        new THREE.TorusGeometry(spanW * 0.5, deckW * 0.42, 6, 10, Math.PI),
        0.34,
        rng
      );
      const arch = new THREE.Mesh(archGeo, altMat);
      arch.scale.set(1.0, 0.32, 1.15);
      arch.position.set(0, bridgeY - spanW * 0.16, bridgeZ);
      arch.castShadow = true;
      arch.receiveShadow = true;
      g.add(arch);
      solidMeshes.push(arch);

      // Walkable organic stone deck crown fused onto top of the natural arch
      addRockShelf(0, bridgeY - 1.2, bridgeZ, spanW + 10, 3.2, deckW, material);
    };

    // 1. Sculpted Organic Left & Right Canyon Cliff Walls (overlapping jagged rock buttresses!)
    const wallSteps = 7;
    for (const side of [-1, 1]) {
      const wallX = side * (canyonHalfW + 16 * scale);

      for (let s = 0; s < wallSteps; s++) {
        const frac = s / (wallSteps - 1);
        const lz = (frac - 0.5) * canyonLen;
        const jitterX = Math.sin(frac * Math.PI * 2.5 + side) * 4.5 * scale;
        const isCaveCenter = Math.abs(lz) < 26 * scale;

        // Wide flared lower cliff buttress plunging deep into the valley floor (blends seamlessly into terrain!)
        addButtress(
          wallX + jitterX,
          midY * 0.42 - 8,
          lz,
          16 * scale,
          28 * scale,
          midY + 22,
          s % 2 === 0 ? mat : altMat
        );

        // Upper cliff spire/wall (split open at lz ~ 0 to form a wide natural MID-CLIFF CAVE MOUTH!)
        if (!isCaveCenter) {
          addButtress(
            wallX + jitterX + side * 2,
            midY + (cliffH - midY) * 0.5,
            lz,
            15 * scale,
            21 * scale,
            cliffH - midY + 10,
            s % 2 === 0 ? altMat : mat
          );
        } else {
          // Deep recessed back cliff wall behind the mid-cliff cave
          addButtress(
            wallX + side * 18 * scale,
            midY + (cliffH - midY) * 0.5,
            lz,
            14 * scale,
            20 * scale,
            cliffH - midY + 14,
            altMat
          );
        }
      }

      // Organic overhanging rock arch/roof crowning the mid-cliff cave + walkable LEVEL 3 cliff-top plateau!
      addRockShelf(
        wallX - side * 2,
        cliffH - 2.5,
        0,
        34 * scale,
        7.5,
        canyonLen * 0.92,
        mat
      );

      // Walkable LEVEL 2 organic cliffside rock ledge running along the mid-cliff face + cave floor!
      addRockShelf(
        side * (canyonHalfW - 3 * scale),
        midY - 1.5,
        0,
        14 * scale,
        4.2,
        canyonLen * 0.88,
        altMat
      );
      addRockShelf(
        wallX + side * 4 * scale,
        midY - 1.5,
        0,
        26 * scale,
        4.0,
        56 * scale,
        altMat
      );

      // Glowing green crystal cluster tucked inside each natural mid-cliff cave!
      if (addGreenCrystalCluster) {
        const cw = toWorld(wallX + side * 6 * scale, midY + 1.0, 0);
        addGreenCrystalCluster(g, wallX + side * 6 * scale, midY + 0.6, 0, cw.x, cw.y, cw.z, 1.2);
      }
    }

    // 2. LEVEL 2 — TWO ORGANIC NATURAL STONE-ARCH BRIDGES spanning halfway up from cave to cave!
    addNaturalRockBridge(midY, -20 * scale, canyonHalfW * 2 - 4, 10.5 * scale, mat);
    addNaturalRockBridge(midY, 24 * scale, canyonHalfW * 2 - 4, 9.5 * scale, altMat);

    // 3. LEVEL 3 — DIZZYING NATURAL SKY-ARCH BRIDGE spanning the very top of the cliffs!
    addNaturalRockBridge(cliffH, -2 * scale, canyonHalfW * 2 + 12, 12.5 * scale, mat);

    // 4. LEVEL 0 — ORGANIC OVERHANGING CAVERN ARCH SHELTERING THE CANYON FLOOR!
    const floorArch = new THREE.Mesh(
      roughenGeometry(new THREE.TorusGeometry(18 * scale, 6.5 * scale, 6, 10, Math.PI), 0.36, rng),
      altMat
    );
    floorArch.scale.set(1.0, 0.72, 2.8);
    floorArch.position.set(0, 2, 0);
    floorArch.castShadow = true;
    floorArch.receiveShadow = true;
    g.add(floorArch);
    solidMeshes.push(floorArch);

    if (addGreenCrystalCluster) {
      const uw = toWorld(0, 0.6, 0);
      addGreenCrystalCluster(g, 0, 0.3, 0, uw.x, uw.y, uw.z, 1.15);
    }

    // 5. SMART CHAINED JUMP PADS (Floor -> Mid-Cliff Ledge -> Top of Cliff!)
    if (addJumpPad) {
      const pad1 = toWorld(-canyonHalfW + 11 * scale, 0.4, 58 * scale);
      addJumpPad(pad1.x, pad1.z, pad1.y);
      const pad2 = toWorld(canyonHalfW - 3 * scale, midY + 0.8, -48 * scale);
      addJumpPad(pad2.x, pad2.z, pad2.y);
      const pad3 = toWorld(canyonHalfW - 11 * scale, 0.4, -58 * scale);
      addJumpPad(pad3.x, pad3.z, pad3.y);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 4200 });
    mapFeatures.bridges.push({
      cx,
      cz,
      length: canyonHalfW * 2 + 20,
      width: 14,
      deckElevation: baseY + cliffH,
      rotY,
    });
    if (!mapFeatures.canyonComplexes) mapFeatures.canyonComplexes = [];
    mapFeatures.canyonComplexes.push({ x: cx, z: cz, rotY });
  }

  // 28 Organic Multi-Level Canyon Systems woven densely across the ENTIRE 20km expedition!
  // Including showcase complexes right ahead of Spawn & near Z=7272
  buildMultiLevelCanyonComplex(0, 10180, 0.12, 1.0);
  buildMultiLevelCanyonComplex(-35, 9540, 0.18, 1.05);
  buildMultiLevelCanyonComplex(240, 7900, -0.25, 1.1);
  buildMultiLevelCanyonComplex(-340, 7040, 0.22, 1.05);
  buildMultiLevelCanyonComplex(-280, 6100, 0.35, 1.15);

  for (let i = 0; i < 23; i++) {
    const mz = -8200 + (i / 22) * 17800 + (rng() - 0.5) * 420;
    const mx = (rng() - 0.5) * 4200;
    const sc = 0.85 + rng() * 0.45; // Varied scales from 58m to 90m tall!
    buildMultiLevelCanyonComplex(mx, mz, (rng() - 0.5) * Math.PI, sc);
  }

  // =========================================================
  // 9. 6 UNDERGROUND LOOP LABYRINTHS!
  //    3x3 looping subterranean corridor grid with 4 cardinal exits,
  //    thick mountain rock overburden above, glowing green crystals at junctions,
  //    and a central skylight chamber with a High-Jump Pad to rocket out the top!
  // =========================================================
  function buildUndergroundLabyrinth(lb) {
    const { cx, cz, floorY, rotY } = lb;
    const g = new THREE.Group();
    g.position.set(cx, floorY, cz);
    g.rotation.y = rotY;

    const wallMat = basaltMat;
    const roofMat = pickBiomeMat(cz);
    const cell = 38; // 3x3 grid -> 114m x 114m looping subterranean maze!
    const corrW = 14; // Wide 14m corridors so navigating & turning feels smooth
    const ceilH = 11.5;
    const pillarSize = cell - corrW; // 24m x 24m solid rock blocks forming the 4 internal loop islands!

    const toWorld = (lx, ly, lz) => ({
      x: cx + Math.cos(rotY) * lx + Math.sin(rotY) * lz,
      y: floorY + ly,
      z: cz - Math.sin(rotY) * lx + Math.cos(rotY) * lz,
    });

    // 1. 4 massive internal rock islands at (±19, ±19) — creating a true 3x3 looping corridor network
    //    (outer loop + central N-S & E-W crossroads = 4 interconnected loops!)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const island = new THREE.Mesh(
          roughenGeometry(new THREE.BoxGeometry(pillarSize, ceilH + 8, pillarSize, 2, 2, 2), 0.08, rng),
          wallMat
        );
        island.position.set(sx * (cell * 0.5), ceilH * 0.5 - 2, sz * (cell * 0.5));
        island.castShadow = true;
        island.receiveShadow = true;
        g.add(island);
        solidMeshes.push(island);
      }
    }

    // 2. Outer perimeter rock walls on all 4 sides, leaving 4 wide cardinal cave portals (N, S, E, W)!
    const halfOuter = cell + corrW * 0.5 + 5; // ~50m from center
    const wallSpan = (halfOuter * 2 - corrW) * 0.5;
    for (const side of [-1, 1]) {
      for (const seg of [-1, 1]) {
        // North & South outer walls (split around center N/S exits)
        const wNS = new THREE.Mesh(
          roughenGeometry(new THREE.BoxGeometry(wallSpan, ceilH + 10, 10, 2, 2, 1), 0.08, rng),
          wallMat
        );
        wNS.position.set(seg * (corrW * 0.5 + wallSpan * 0.5), ceilH * 0.5 - 2, side * halfOuter);
        wNS.castShadow = true;
        wNS.receiveShadow = true;
        g.add(wNS);
        solidMeshes.push(wNS);

        // East & West outer walls (split around center E/W exits)
        const wEW = new THREE.Mesh(
          roughenGeometry(new THREE.BoxGeometry(10, ceilH + 10, wallSpan, 1, 2, 2), 0.08, rng),
          wallMat
        );
        wEW.position.set(side * halfOuter, ceilH * 0.5 - 2, seg * (corrW * 0.5 + wallSpan * 0.5));
        wEW.castShadow = true;
        wEW.receiveShadow = true;
        g.add(wEW);
        solidMeshes.push(wEW);
      }
    }

    // 3. Solid subterranean rock roof slabs covering the labyrinth — leaving a 16m central SKYLIGHT OCULUS!
    const roofW = halfOuter * 2 + 16;
    const sideRoofW = (roofW - 18) * 0.5;
    for (const sx of [-1, 1]) {
      const rSlab = new THREE.Mesh(new THREE.BoxGeometry(sideRoofW, 8, roofW), roofMat);
      rSlab.position.set(sx * (9 + sideRoofW * 0.5), ceilH + 4, 0);
      rSlab.castShadow = true;
      rSlab.receiveShadow = true;
      g.add(rSlab);
      solidMeshes.push(rSlab);
    }
    for (const sz of [-1, 1]) {
      const cSlab = new THREE.Mesh(new THREE.BoxGeometry(20, 8, sideRoofW), roofMat);
      cSlab.position.set(0, ceilH + 4, sz * (9 + sideRoofW * 0.5));
      cSlab.castShadow = true;
      cSlab.receiveShadow = true;
      g.add(cSlab);
      solidMeshes.push(cSlab);
    }

    // 4. Organic jagged mountain peaks crowning the labyrinth roof so from outside it looks like a huge mountain!
    for (const [mx, mz, mr, mh] of [
      [-28, -28, 34, 48],
      [28, -26, 32, 44],
      [-26, 28, 32, 46],
      [28, 28, 36, 52],
    ]) {
      const peak = new THREE.Mesh(
        roughenGeometry(new THREE.ConeGeometry(mr, mh, 7), 0.3, rng),
        roofMat
      );
      peak.position.set(mx, ceilH + mh * 0.45 + 4, mz);
      peak.castShadow = true;
      peak.receiveShadow = true;
      g.add(peak);
      solidMeshes.push(peak);
    }

    // 5. Glowing fluorescent green crystal clusters at junctions + central chamber!
    if (addGreenCrystalCluster) {
      const crystalSpots = [
        [0, 0],
        [-cell, 0],
        [cell, 0],
        [0, -cell],
        [0, cell],
        [-cell, -cell],
        [cell, cell],
      ];
      for (const [lx, lz] of crystalSpots) {
        const cw = toWorld(lx + 3, 0.5, lz + 3);
        addGreenCrystalCluster(g, lx + 3, 0.2, lz + 3, cw.x, cw.y, cw.z, 1.15);
      }
    }

    // 6. Central skylight High-Jump Launch Pad so you can rocket straight up out the top of the mountain!
    if (addJumpPad) {
      const centerW = toWorld(0, 0.4, 0);
      addJumpPad(centerW.x, centerW.z, centerW.y);
    }

    // 7. Mark all 4 cardinal mountain entrances with subtle cyan waystones!
    if (addWaystone) {
      for (const [ex, ez] of [
        [0, halfOuter + 8],
        [0, -(halfOuter + 8)],
        [halfOuter + 8, 0],
        [-(halfOuter + 8), 0],
      ]) {
        const ew = toWorld(ex, 0, ez);
        addWaystone(ew.x, ew.z, 1.8);
      }
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 4200 });
    if (!mapFeatures.labyrinths) mapFeatures.labyrinths = [];
    mapFeatures.labyrinths.push({ x: cx, z: cz });
  }

  for (let i = 0; i < labyrinths.length; i++) {
    buildUndergroundLabyrinth(labyrinths[i]);
  }

  // =========================================================
  // 10. 20 CARVED CLIFFSIDE OPENINGS & DOUBLE CLIFF WINDOWS
  //     (Inspired by Tour Percée & tall canyon rock portals —
  //      walkthrough lower cliff portal + upper sky-window balcony!)
  // =========================================================
  function buildCliffOpening(cx, cz, rotY, scale = 1.0) {
    const baseY = getTerrainHeight(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, baseY, cz);
    g.rotation.y = rotY;

    const mat = cz > 6200 ? ochreMat : cz > 1000 ? sandstoneMat : pickBiomeMat(cz);
    const altMat = cz > 6200 ? basaltMat : cz > 1000 ? redRockMat : capDarkMat;

    const cliffW = 105 * scale;
    const cliffH = 66 * scale;
    const cliffD = 32 * scale;
    const portalW = 22 * scale;
    const lowerH = 20 * scale;
    const upperY = 30 * scale;
    const upperH = 18 * scale;

    const toWorld = (lx, ly, lz) => ({
      x: cx + Math.cos(rotY) * lx + Math.sin(rotY) * lz,
      y: baseY + ly,
      z: cz - Math.sin(rotY) * lx + Math.cos(rotY) * lz,
    });

    // Left & Right massive sheer cliff flanks framing BOTH the lower portal & upper cliff window
    const flankW = (cliffW - portalW) * 0.5;
    for (const side of [-1, 1]) {
      const fx = side * (portalW * 0.5 + flankW * 0.5);
      const flank = new THREE.Mesh(
        roughenGeometry(new THREE.BoxGeometry(flankW, cliffH + 18, cliffD, 3, 4, 2), 0.16, rng),
        mat
      );
      flank.position.set(fx, cliffH * 0.5 - 8, 0);
      flank.castShadow = true;
      flank.receiveShadow = true;
      g.add(flank);
      solidMeshes.push(flank);

      // Tapered outer talus buttress blending the cliff seamlessly into the hillside
      const skirt = new THREE.Mesh(
        roughenGeometry(new THREE.ConeGeometry(flankW * 0.72, cliffH * 0.85, 7), 0.28, rng),
        altMat
      );
      skirt.position.set(side * (cliffW * 0.52), cliffH * 0.25 - 6, 0);
      skirt.castShadow = true;
      g.add(skirt);
      solidMeshes.push(skirt);
    }

    // Natural rock bridge/lintel dividing the LOWER walkthrough portal from the UPPER cliff window!
    // Doubles as a walkable mid-cliff balcony you can jump up onto!
    const midBridge = new THREE.Mesh(
      roughenGeometry(new THREE.BoxGeometry(portalW + 14, 7.5 * scale, cliffD + 4, 3, 2, 2), 0.18, rng),
      altMat
    );
    midBridge.position.set(0, lowerH + 3.5 * scale, 0);
    midBridge.castShadow = true;
    midBridge.receiveShadow = true;
    g.add(midBridge);
    solidMeshes.push(midBridge);

    // Massive rugged crown rock arch closing the TOP of the upper cliff window!
    const topCrown = new THREE.Mesh(
      roughenGeometry(new THREE.BoxGeometry(cliffW * 0.85, cliffH - (upperY + upperH) + 8, cliffD + 2, 4, 2, 2), 0.22, rng),
      mat
    );
    topCrown.position.set(0, upperY + upperH + (cliffH - (upperY + upperH)) * 0.5, 0);
    topCrown.castShadow = true;
    topCrown.receiveShadow = true;
    g.add(topCrown);
    solidMeshes.push(topCrown);

    // Subtle glowing green crystal inside the shaded lower cliff passage
    if (addGreenCrystalCluster) {
      const cw = toWorld(-portalW * 0.36, 0.5, 0);
      addGreenCrystalCluster(g, -portalW * 0.36, 0.2, 0, cw.x, cw.y, cw.z, 1.05);
    }

    // Smart High-Jump Launch Pad right in front of the cliff opening to vault up onto the upper window balcony!
    if (addJumpPad) {
      const pw = toWorld(0, 0.4, cliffD * 0.5 + 12);
      addJumpPad(pw.x, pw.z, pw.y);
    }

    scene.add(g);
    cullableGroups.push({ obj: g, x: cx, z: cz, maxDist: 4400 });
    mapFeatures.rocks.push({ x: cx, z: cz, r: cliffW * 0.32, h: cliffH });
  }

  // First two Cliff Openings right near the Southern Overlook & Alpine valley + 18 across the 20km world!
  buildCliffOpening(-52, 10210, 0.22, 0.95);
  buildCliffOpening(165, 9620, -0.35, 1.05);
  for (let i = 0; i < 18; i++) {
    const cz = -8300 + (i / 17) * 17900 + (rng() - 0.5) * 450;
    const cx = (rng() - 0.5) * 4400;
    buildCliffOpening(cx, cz, (rng() - 0.5) * Math.PI, 0.85 + rng() * 0.45);
  }
}
