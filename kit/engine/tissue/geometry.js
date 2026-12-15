// Geometry writer for the tissue builders: merged prisms, sheaths and tubes
// with the attributes the tissue shader reads (position, normal, aUV, aCell),
// plus the instancing and group helpers they share. Built per createTissue()
// so a film's own three.js instance owns every buffer.
export function createGeometry({ THREE, V3, area, centroid, lerp, TAU, live }) {
  // ── geometry writer: merged prisms and tubes with the attributes the tissue shader reads ──────────────────────
  class Geo {
    constructor() {
      this.p = [];
      this.n = [];
      this.uv = [];
      this.c = [];
      this.i = [];
      this.count = 0;
    }
    v(x, y, z, nx, ny, nz, u = 0, w = 0, cell = [0, 0, 0, 0]) {
      this.p.push(x, y, z);
      this.n.push(nx, ny, nz);
      this.uv.push(u, w);
      this.c.push(cell[0], cell[1], cell[2], cell[3]);
      return this.count++;
    }
    t(a, b, c) {
      this.i.push(a, b, c);
    }
    build(uvScale = 1 / 25) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv.map((v) => v * uvScale), 2));
      g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
      g.setAttribute("aUV", new THREE.Float32BufferAttribute(this.uv, 2));
      g.setAttribute("aCell", new THREE.Float32BufferAttribute(this.c, 4));
      g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
      g.computeBoundingSphere();
      return g;
    }
  }
  // A prism from outline (CCW) between z0 and z1, with a rounded bevel into its top cap (the cut face).
  // segZ splits the long side into rows; displace(i, z) moves outline point i out along its normal at height z (a
  // bundle bulging into a ridge, swelling and narrowing along its length). The cap uses the displacement at z1.
  function prism(g, outline, z0, z1, { bevel = 0, cell = [0, 0, 0, 0], bottom = false, segZ = 1, displace = null } = {}) {
    let ol = outline;
    if (area(ol) < 0) ol = ol.slice().reverse();
    const m = ol.length;
    if (m < 3) return;
    const normalsOf = (pts) =>
      pts.map((p, i) => {
        const a = pts[(i + m - 1) % m];
        const b = pts[(i + 1) % m];
        const e1x = p[0] - a[0];
        const e1y = p[1] - a[1];
        const e2x = b[0] - p[0];
        const e2y = b[1] - p[1];
        const l1 = Math.hypot(e1x, e1y) || 1;
        const l2 = Math.hypot(e2x, e2y) || 1;
        const nx = e1y / l1 + e2y / l2;
        const ny = -e1x / l1 - e2x / l2;
        const l = Math.hypot(nx, ny) || 1;
        return [nx / l, ny / l];
      });
    const nrm0 = normalsOf(ol);
    const at = (z) => {
      if (!displace) return { pts: ol, nrm: nrm0 };
      const pts = ol.map((p, i) => {
        const d = displace(i, z);
        return [p[0] + nrm0[i][0] * d, p[1] + nrm0[i][1] * d];
      });
      return { pts, nrm: normalsOf(pts) };
    };
    const per = [0];
    for (let k = 1; k <= m; k++) per.push(per[k - 1] + Math.hypot(ol[k % m][0] - ol[k - 1][0], ol[k % m][1] - ol[k - 1][1]));
    const b = Math.min(bevel, (z1 - z0) * 0.45);
    const ring = (z, inset, mixUp, shape = at(z)) => {
      const s = g.count;
      for (let k = 0; k <= m; k++) {
        const i = k % m;
        const [nx, ny] = shape.nrm[i];
        const up = mixUp;
        const l = Math.hypot(nx * (1 - up), ny * (1 - up), up) || 1;
        g.v(shape.pts[i][0] - nx * inset, shape.pts[i][1] - ny * inset, z, (nx * (1 - up)) / l, (ny * (1 - up)) / l, up / l, per[k], z, cell);
      }
      return s;
    };
    const quads = (a, c) => {
      for (let k = 0; k < m; k++) {
        g.t(a + k, a + k + 1, c + k + 1);
        g.t(a + k, c + k + 1, c + k);
      }
    };
    let prev = ring(z0, 0, 0);
    const rows = Math.max(1, segZ);
    for (let j = 1; j <= rows; j++) {
      const r = ring(lerp(z0, z1 - b, j / rows), 0, 0);
      quads(prev, r);
      prev = r;
    }
    const topShape = at(z1);
    if (b > 0) {
      const r2 = ring(z1 - b * 0.3, b * 0.45, 0.55, topShape);
      quads(prev, r2);
      const r3 = ring(z1, b, 0.92, topShape);
      quads(r2, r3);
    }
    // the cap: flat, its own up-facing vertices
    const [cx, cy] = centroid(topShape.pts);
    const cs = g.count;
    for (let k = 0; k < m; k++) {
      const [nx, ny] = topShape.nrm[k];
      g.v(topShape.pts[k][0] - nx * b, topShape.pts[k][1] - ny * b, z1, 0, 0, 1, per[k], z1, cell);
    }
    const cc = g.v(cx, cy, z1, 0, 0, 1, 0, z1, cell);
    for (let k = 0; k < m; k++) g.t(cc, cs + k, cs + ((k + 1) % m));
    if (bottom) {
      const bs = g.count;
      for (let k = 0; k < m; k++) g.v(ol[k][0], ol[k][1], z0, 0, 0, -1, per[k], z0, cell);
      const bc = g.v(cx, cy, z0, 0, 0, -1, 0, z0, cell);
      for (let k = 0; k < m; k++) g.t(bc, bs + ((k + 1) % m), bs + k);
    }
  }
  // An open sheath (tube wall) along z around an outline, offset out by `off`, with an annulus lip of `thick` at z1.
  function sheath(g, outline, z0, z1, { off = 0, thick = 0, segZ = 1, displace = null, cell = [0, 0, 0, 0] } = {}) {
    let ol = outline;
    if (area(ol) < 0) ol = ol.slice().reverse();
    const m = ol.length;
    const nrm = ol.map((p, i) => {
      const a = ol[(i + m - 1) % m];
      const b = ol[(i + 1) % m];
      let nx = b[1] - a[1];
      let ny = -(b[0] - a[0]);
      const l = Math.hypot(nx, ny) || 1;
      return [nx / l, ny / l];
    });
    const per = [0];
    for (let k = 1; k <= m; k++) per.push(per[k - 1] + Math.hypot(ol[k % m][0] - ol[k - 1][0], ol[k % m][1] - ol[k - 1][1]));
    const wall = (o, sign) => {
      const s = g.count;
      for (let j = 0; j <= segZ; j++) {
        const z = lerp(z0, z1, j / segZ);
        for (let k = 0; k <= m; k++) {
          const i = k % m;
          const [nx, ny] = nrm[i];
          const d = o + (displace ? displace(ol[i][0], ol[i][1], z) : 0);
          g.v(ol[i][0] + nx * d, ol[i][1] + ny * d, z, nx * sign, ny * sign, 0, per[k], z, cell);
        }
      }
      for (let j = 0; j < segZ; j++)
        for (let k = 0; k < m; k++) {
          const a = s + j * (m + 1) + k;
          const c = a + m + 1;
          if (sign > 0) {
            g.t(a, a + 1, c + 1);
            g.t(a, c + 1, c);
          } else {
            g.t(a, c + 1, a + 1);
            g.t(a, c, c + 1);
          }
        }
      return s;
    };
    wall(off + thick, 1);
    if (thick > 0) {
      wall(off, -1);
      // lip at z1
      const s = g.count;
      for (let k = 0; k <= m; k++) {
        const i = k % m;
        const [nx, ny] = nrm[i];
        g.v(ol[i][0] + nx * off, ol[i][1] + ny * off, z1, 0, 0, 1, per[k], z1, cell);
        g.v(ol[i][0] + nx * (off + thick), ol[i][1] + ny * (off + thick), z1, 0, 0, 1, per[k], z1, cell);
      }
      for (let k = 0; k < m; k++) {
        const a = s + k * 2;
        g.t(a, a + 1, a + 3);
        g.t(a, a + 3, a + 2);
      }
    }
  }
  // A tube through points (parallel-transport frames), into a Geo.
  function tubeInto(g, pts, radius, radial = 5, cell = [0, 0, 0, 0], radiusAt = null) {
    const n = pts.length;
    if (n < 2) return;
    const T = [];
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      T.push(V3().subVectors(b, a).normalize());
    }
    let N = V3(0, 0, 1);
    if (Math.abs(N.dot(T[0])) > 0.9) N = V3(1, 0, 0);
    N = V3().crossVectors(T[0], N).normalize();
    const s = g.count;
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const axis = V3().crossVectors(T[i - 1], T[i]);
        const l = axis.length();
        if (l > 1e-8) N.applyAxisAngle(axis.divideScalar(l), Math.asin(Math.min(1, l)));
      }
      const B = V3().crossVectors(T[i], N).normalize();
      const r = radiusAt ? radiusAt(i / (n - 1)) : radius;
      for (let k = 0; k <= radial; k++) {
        const a = (k / radial) * TAU;
        const nx = N.x * Math.cos(a) + B.x * Math.sin(a);
        const ny = N.y * Math.cos(a) + B.y * Math.sin(a);
        const nz = N.z * Math.cos(a) + B.z * Math.sin(a);
        g.v(pts[i].x + nx * r, pts[i].y + ny * r, pts[i].z + nz * r, nx, ny, nz, k / radial, i / (n - 1), cell);
      }
    }
    for (let i = 0; i < n - 1; i++)
      for (let k = 0; k < radial; k++) {
        const a = s + i * (radial + 1) + k;
        const c = a + radial + 1;
        g.t(a, a + 1, c + 1);
        g.t(a, c + 1, c);
      }
  }

  // shapes reused by instancing
  const ellipsoid = new THREE.SphereGeometry(1, 20, 12);
  const ellipsoidLo = new THREE.SphereGeometry(1, 12, 8);
  // half an ellipsoid whose flat face looks +z (a nucleus or vessel cut by the section plane), dome toward -z
  const halfEllipsoid = (() => {
    const dome = new THREE.SphereGeometry(1, 20, 8, 0, TAU, 0, Math.PI / 2);
    dome.rotateX(-Math.PI / 2);
    const cap = new THREE.CircleGeometry(1, 20);
    const merged = mergeGeos([dome, cap]);
    return merged;
  })();
  function mergeGeos(list) {
    // position + normal only, indexed
    const g = new Geo();
    for (const src of list) {
      const base = g.count;
      const p = src.attributes.position;
      const n = src.attributes.normal;
      for (let i = 0; i < p.count; i++) g.v(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i));
      if (src.index) for (let i = 0; i < src.index.count; i += 3) g.t(base + src.index.getX(i), base + src.index.getX(i + 1), base + src.index.getX(i + 2));
      else for (let i = 0; i < p.count; i += 3) g.t(base + i, base + i + 1, base + i + 2);
    }
    return g.build();
  }
  function instanced(geo, mat, n, name) {
    const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
    m.count = n;
    m.name = name;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return m;
  }
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _s = new THREE.Vector3();
  const _p = new THREE.Vector3();
  const _e = new THREE.Euler();
  function setInst(mesh, i, x, y, z, rx, ry, rz, sx, sy, sz, order = "XYZ") {
    _e.set(rx, ry, rz, order);
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    mesh.setMatrixAt(i, _m);
  }
  const named = (o, name) => {
    o.name = name;
    return o;
  };
  const meshOf = (geo, mat, name) => named(new THREE.Mesh(geo, mat), name);
  function groupOf(name, kind, dims, sources) {
    const g = new THREE.Group();
    g.name = name;
    g.userData.unit = "µm";
    g.userData.kind = kind;
    g.userData.dims = dims;
    g.userData.sources = sources;
    return g;
  }
  function track(group, state, apply) {
    group.userData.state = state;
    let last = "";
    const run = (force) => {
      const key = JSON.stringify(state);
      if (!force && key === last) return;
      last = key;
      apply(state);
    };
    group.userData.update = () => run(true);
    live.push(run);
    run(true);
  }


  return { Geo, prism, sheath, tubeInto, ellipsoid, ellipsoidLo, halfEllipsoid, mergeGeos, instanced, setInst, named, meshOf, groupOf, track, _m, _q, _s, _p, _e };
}
