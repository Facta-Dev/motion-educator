// 2D topology for the tissue builders: polygons, weighted power diagrams
// (Voronoi cells), inset/fillet/densify and relaxed point sets. Pure geometry,
// no three.js; the builders in levels.js place the results in 3D.
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

// ── 2D: polygons, power diagrams (weighted Voronoi), relaxed point sets ──────────────────────────────────────────
function clip(poly, nx, ny, c) {
  // keep nx*x + ny*y <= c
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = nx * a[0] + ny * a[1] - c;
    const db = nx * b[0] + ny * b[1] - c;
    if (da <= 0) out.push(a);
    if (da <= 0 !== db <= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}
const area = (p) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
};
function centroid(p) {
  let cx = 0;
  let cy = 0;
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const k = a[0] * b[1] - b[0] * a[1];
    s += k;
    cx += (a[0] + b[0]) * k;
    cy += (a[1] + b[1]) * k;
  }
  if (Math.abs(s) < 1e-12) return p[0].slice();
  return [cx / (3 * s), cy / (3 * s)];
}
// Clip a convex polygon `poly` by a convex `boundary` (both CCW).
function clipTo(poly, boundary) {
  let out = poly;
  for (let i = 0; i < boundary.length && out.length; i++) {
    const a = boundary[i];
    const b = boundary[(i + 1) % boundary.length];
    // inside is the left of a->b; keep -(left normal) . x <= -(left normal) . a
    const nx = b[1] - a[1];
    const ny = -(b[0] - a[0]);
    out = clip(out, nx, ny, nx * a[0] + ny * a[1]);
  }
  return out;
}
// Power cells of points with weights, inside a convex boundary. `reach` bounds the neighbour search.
function powerCells(pts, w, boundary, reach) {
  const grid = new Map();
  const key = (x, y) => `${Math.floor(x / reach)},${Math.floor(y / reach)}`;
  pts.forEach((p, i) => {
    const k = key(p[0], p[1]);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  let bmax = 0;
  for (const b of boundary) bmax = Math.max(bmax, Math.hypot(b[0], b[1]));
  return pts.map((p, i) => {
    const [x, y] = p;
    let poly = [
      [x - reach, y - reach],
      [x + reach, y - reach],
      [x + reach, y + reach],
      [x - reach, y + reach],
    ];
    const gx = Math.floor(x / reach);
    const gy = Math.floor(y / reach);
    const pp = x * x + y * y;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const list = grid.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const j of list) {
          if (j === i) continue;
          const q = pts[j];
          const ex = q[0] - x;
          const ey = q[1] - y;
          if (ex * ex + ey * ey > reach * reach * 2) continue;
          poly = clip(poly, ex, ey, (q[0] * q[0] + q[1] * q[1] - pp - w[j] + w[i]) / 2);
          if (!poly.length) return poly;
        }
      }
    if (Math.hypot(x, y) > bmax - reach * 1.5) poly = clipTo(poly, boundary);
    return poly;
  });
}
// A convex polygon moved in by d (intersection of its edges' inward half-planes).
function inset(poly, d) {
  let out = poly;
  for (let i = 0; i < poly.length && out.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const lx = -(b[1] - a[1]) / len; // left (inward for CCW) normal
    const ly = (b[0] - a[0]) / len;
    out = clip(out, -lx, -ly, -(lx * a[0] + ly * a[1]) - d);
  }
  return out;
}
// Round every corner (quadratic arcs), `steps` points per corner.
function fillet(poly, r, steps = 4) {
  const n = poly.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = poly[(i + n - 1) % n];
    const b = poly[i];
    const c = poly[(i + 1) % n];
    const la = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (la < 1e-9 || lc < 1e-9) continue;
    const ta = Math.min(r, la * 0.45) / la;
    const tc = Math.min(r, lc * 0.45) / lc;
    const p1 = [b[0] + (a[0] - b[0]) * ta, b[1] + (a[1] - b[1]) * ta];
    const p2 = [b[0] + (c[0] - b[0]) * tc, b[1] + (c[1] - b[1]) * tc];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      out.push([(1 - t) ** 2 * p1[0] + 2 * (1 - t) * t * b[0] + t * t * p2[0], (1 - t) ** 2 * p1[1] + 2 * (1 - t) * t * b[1] + t * t * p2[1]]);
    }
  }
  return out;
}
// Split long edges so the outline can bend around obstacles.
function densify(poly, maxLen) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxLen));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}
// Push outline points out of circles [x, y, r] (a capillary or vessel indents the fibre or fascicle beside it).
function avoid(poly, circles) {
  if (!circles.length) return poly;
  return poly.map(([x, y]) => {
    for (const [cx, cy, r] of circles) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d < r && d > 1e-9) {
        x = cx + (dx / d) * r;
        y = cy + (dy / d) * r;
      }
    }
    return [x, y];
  });
}
// Points on a jittered hexagonal grid inside a convex boundary, then relaxed toward their cell centroids.
function relaxedPoints(boundary, spacing, rand, { jitter = 0.35, iters = 2, weights } = {}) {
  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  for (const [x, y] of boundary) {
    xmin = Math.min(xmin, x);
    xmax = Math.max(xmax, x);
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
  }
  const h = (spacing * Math.sqrt(3)) / 2;
  const pts = [];
  const inside = (x, y) => clipTo([[x, y], [x + 1e-6, y], [x, y + 1e-6]], boundary).length >= 3;
  for (let row = 0, y = ymin + h * 0.5; y < ymax; y += h, row++)
    for (let x = xmin + (row % 2 ? spacing / 2 : 0); x < xmax; x += spacing) {
      const px = x + (rand() - 0.5) * 2 * jitter * spacing;
      const py = y + (rand() - 0.5) * 2 * jitter * spacing;
      if (inside(px, py)) pts.push([px, py]);
    }
  const w = weights ?? pts.map(() => 0);
  let cells = null;
  for (let k = 0; k < iters; k++) {
    cells = powerCells(pts, w, boundary, spacing * 2.2);
    for (let i = 0; i < pts.length; i++) if (cells[i].length >= 3) pts[i] = centroid(cells[i]);
  }
  return pts;
}
const circlePoly = (r, n = 64, cx = 0, cy = 0, wobble = null) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU;
    const rr = r * (wobble ? wobble(a) : 1);
    return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
  });
// Shared corners of a cell set: points where three or more cells meet (Voronoi vertices), deduplicated.
function corners(cells, tol) {
  const out = [];
  const seen = new Map();
  for (const poly of cells)
    for (const [x, y] of poly) {
      const k = `${Math.round(x / tol)},${Math.round(y / tol)}`;
      if (seen.has(k)) seen.get(k).n++;
      else {
        const v = { x, y, n: 1 };
        seen.set(k, v);
        out.push(v);
      }
    }
  return out.filter((v) => v.n >= 2);
}

export {
  TAU,
  clamp,
  lerp,
  smooth,
  clip,
  area,
  centroid,
  clipTo,
  powerCells,
  inset,
  fillet,
  densify,
  avoid,
  relaxedPoints,
  circlePoly,
  corners,
};
