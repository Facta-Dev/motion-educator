// Skeletal muscle at every scale, from a sectioned whole muscle (millimetres)
// down to the actin-myosin overlap zone (nanometres), at measured sizes.
//
//   const T = createTissue(space, P);
//   const muscle = T.muscle({ radius: 2500, length: 5000 });
//   space.scene.add(muscle);
//   film.each(() => { T.update(); space.render(1, t); });
//
// The implementation is split by concern: tissue/topology.js (2D polygons and
// power diagrams), tissue/geometry.js (prisms, sheaths, tubes, instancing),
// tissue/materials.js (shader, palette, material recipes) and
// tissue/levels.js (the six scale builders). This file is the thin index.
import { rng } from "./parts3d.js";
import {
  TAU, clamp, lerp, smooth,
  area, centroid, powerCells, inset, fillet, densify, avoid, relaxedPoints, circlePoly, corners,
} from "./tissue/topology.js";
import { createGeometry } from "./tissue/geometry.js";
import { createMaterials } from "./tissue/materials.js";
import { createLevels } from "./tissue/levels.js";

export const FACTS = {
  unit: "µm",
  fibreDiameter: { value: 50, range: [10, 100], src: "S7" },
  myofibrilDiameter: { value: 1.2, src: "S8" },
  sarcomereRest: { value: 2.8, optimalHuman: [2.64, 2.8], src: "S32 S33" },
  sarcomereShort: { value: 2.2, note: "H-zone gone; thin filaments overlap past the M-line", src: "S28 (geometry)" },
  thickLength: { value: 1.6, note: "~1.65 constant", src: "S17" },
  thickDiameter: { value: 0.015, note: "10-15 nm", src: "S16" },
  bareZone: { value: 0.16, note: "approx", src: "S19" },
  crown: { value: 0.0143, repeat: 0.0429, pairsPerCrown: 3, turn: 40, src: "S18 S19" },
  thinLength: { value: 1.27, range: [0.95, 1.4], human: [1.19, 1.37], src: "S17 S21 S32" },
  thinDiameter: { value: 0.007, src: "S16" },
  actinCrossover: { value: 0.036, monomers: 13, src: "S22" },
  troponinRepeat: { value: 0.0385, src: "S22" },
  latticeSpacing: { value: 0.04, src: "S23" },
  zDiscWidth: { fast: [0.03, 0.05], slow: [0.1, 0.14], src: "S24" },
  myonuclei: { perMm: [100, 300], size: [11, 4.5, 1.6], sizeNote: "estimate", src: "S9 S11" },
  endomysium: { value: [0.2, 1.0], src: "S3" },
  capillaryPerFibre: { value: [1.7, 2.2], around: [4.9, 5.7], src: "S5 S6" },
  capillaryDiameter: { value: 5.5, note: "assumed" },
  hypertrophyCSA: { value: 0.5, note: "grow = 1 means +50% CSA (illustrative)", src: "S31" },
};

export function createTissue(space, P) {
  const { THREE } = space;
  const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
  const live = [];
  const geometry = createGeometry({ THREE, V3, area, centroid, lerp, TAU, live });
  const materials = createMaterials(THREE, P, rng);
  const { muscle, fascicle, fibre, myofibril, sarcomere, overlap } = createLevels({
    THREE, rng, clamp, lerp, smooth, TAU, V3,
    area, centroid, powerCells, inset, fillet, densify, avoid, relaxedPoints, circlePoly, corners,
    ...geometry, ...materials,
  });

  // Camera depth range for a view about `across` µm wide: near and far that keep depth precision at any scale.
  function lens(sp, across) {
    const cam = sp.camera;
    cam.near = Math.max(1e-5, across * 0.02);
    cam.far = across * 40;
    cam.updateProjectionMatrix();
  }
  // Triangle count of an object as drawn (instanced meshes count every instance).
  function triangles(root) {
    let n = 0;
    root.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      let v = true;
      for (let p = o.parent; p; p = p.parent) if (!p.visible) v = false;
      if (!v) return;
      const geo = o.geometry;
      const t = geo.index ? geo.index.count / 3 : (geo.attributes.position?.count ?? 0) / 3;
      n += t * (o.isInstancedMesh ? o.count : 1);
    });
    return Math.round(n);
  }
  const update = () => {
    for (const run of live) run(false);
  };
  return { muscle, fascicle, fibre, myofibril, sarcomere, overlap, update, lens, triangles, colors: materials.C, FACTS };
}
