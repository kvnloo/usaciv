// The fog around a chart. An edition knows its own country in full and its surroundings less the further they are:
// a chart's hexes show at full strength on the editions' land and the waters it encloses, and fade out a short way
// beyond; the outlines of the lands around (the chart's `near` lands) fade out much further off. Both follow the
// distance of every point from the editions' land, worked out once per chart on a coarse raster.
//
// The hexes never reach the edge of what the chart knows (an edition's map ends a little way off its coast): their
// range is set from that margin, so the edge of a map is never seen as a straight line.
//
// distanceField(), closing() and the strength functions need no DOM (tests/js/earthFog.test.mjs); chartFog() also
// makes the two masks the renderer cuts its layers with.

/** Outlines of the lands around: full strength up to the first distance from the editions' land, gone at the second
 *  (km). pipeline/earth.py draws them to NEAR_KM = 2,200, past where they fade. */
export const NEAR_KM = [420, 1900];
/** The hexes reach at most this far (km) beyond the editions' land, and less where a chart's maps end sooner. */
export const SIGHT_MAX_KM = 420;
/** Water narrower than twice this (km) between two shores of the editions' land counts as inside it: Hudson Bay,
 *  the Great Lakes, the sea between Malaysia's two halves. */
export const CLOSE_KM = 480;
/** The hexes also fade over the last km before the edge of what the chart knows. */
export const EDGE_KM = 60;
const TEXEL_KM = 40;

export const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Two sweeps of a chamfer transform over a raster of step counts (0 at the seeds): each texel takes the shortest
// way through a neighbour already settled. `open`: texels beyond the raster count as seeds too.
function sweep(d, cols, rows, open = false) {
  const A = 1, B = Math.SQRT2;
  const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows ? (open ? 0 : Infinity) : d[y * cols + x]);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const k = y * cols + x;
      d[k] = Math.min(d[k], at(x - 1, y) + A, at(x, y - 1) + A, at(x - 1, y - 1) + B, at(x + 1, y - 1) + B);
    }
  }
  for (let y = rows - 1; y >= 0; y--) {
    for (let x = cols - 1; x >= 0; x--) {
      const k = y * cols + x;
      d[k] = Math.min(d[k], at(x + 1, y) + A, at(x, y + 1) + A, at(x + 1, y + 1) + B, at(x - 1, y + 1) + B);
    }
  }
  return d;
}

/**
 * Distance (km) from each texel of a raster to the nearest hex for which seed(i) is true. The raster covers the
 * chart (`width` × `height` km) and `pad` km around it: {cols, rows, texel, x0, y0 (chart km of its corner), km}.
 * outside = true: everything beyond the chart's own rectangle is a seed as well.
 */
export function distanceField(grid, seed, width, height, pad, { texel = TEXEL_KM, outside = false } = {}) {
  const cols = Math.ceil((width + 2 * pad) / texel), rows = Math.ceil((height + 2 * pad) / texel);
  const d = new Float32Array(cols * rows).fill(Infinity);
  if (outside) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const cx = (x + 0.5) * texel - pad, cy = (y + 0.5) * texel - pad;
        if (cx < 0 || cy < 0 || cx > width || cy > height) d[y * cols + x] = 0;
      }
    }
  }
  for (let i = 0; i < grid.size; i++) {
    if (!seed(i)) continue;
    const tx = Math.floor((grid.cx(i) + pad) / texel), ty = Math.floor((grid.cy(i) + pad) / texel);
    if (tx >= 0 && ty >= 0 && tx < cols && ty < rows) d[ty * cols + tx] = 0;
  }
  sweep(d, cols, rows, outside);
  for (let k = 0; k < d.length; k++) d[k] *= texel;
  return { cols, rows, texel, x0: -pad, y0: -pad, km: d };
}

/**
 * The same field with the water between two shores counted as land: along a row, a column or a diagonal of the
 * raster, a run of water shorter than 2 × `r` km with land at both its ends (a lake, a strait, a bay across its
 * mouth, the sea between a country's two halves). Open water stays open however near the coast: nothing lies beyond
 * it on any of those lines. Returns the distance from that closed land.
 */
export function closing(field, r) {
  const { cols, rows, texel } = field;
  const closed = new Uint8Array(cols * rows);
  for (let k = 0; k < closed.length; k++) closed[k] = field.km[k] === 0 ? 1 : 0;
  const land = closed.slice();
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const most = (2 * r) / (texel * Math.hypot(dx, dy)); // texels of water that still count as a strait
    // Every line of the raster in this direction, from the texel where it enters.
    for (let start = 0; start < cols + rows; start++) {
      let x = start < cols ? start : 0;
      let y = start < cols ? (dy < 0 ? rows - 1 : 0) : start - cols;
      if (start < cols ? dy === 0 && x > 0 : dx === 0 && y > 0) continue; // rows start at x = 0, columns at y = 0
      if (start >= cols && dy !== 0 && (dy < 0 ? y === rows - 1 : y === 0)) continue; // the corner's line was walked
      let last = -1; // steps along the line to the last land texel
      for (let i = 0; x >= 0 && y >= 0 && x < cols && y < rows; i++, x += dx, y += dy) {
        if (!land[y * cols + x]) continue;
        const gap = i - last - 1;
        if (last >= 0 && gap > 0 && gap < most) {
          for (let j = 1; j <= gap; j++) closed[(y - j * dy) * cols + (x - j * dx)] = 1;
        }
        last = i;
      }
    }
  }
  const out = new Float32Array(cols * rows);
  for (let k = 0; k < out.length; k++) out[k] = closed[k] ? 0 : Infinity;
  sweep(out, cols, rows);
  for (let k = 0; k < out.length; k++) out[k] = Math.min(field.km[k], out[k] * texel);
  return { ...field, km: out };
}

/** How strongly the outlines of the lands around the chart show where the editions' land is `km` away, 0…1. */
export const nearStrength = (km) => 1 - smoothstep(NEAR_KM[0], NEAR_KM[1], km);

/**
 * The fields of one chart, from its grid, its hexes' owners and (a joined chart) where each hex comes from:
 * `land` the distance from the editions' land with its bays closed, `edge` the distance from the edge of what the
 * chart knows, and `sight` = [from, to] km, the range over which its hexes fade.
 */
export function fogFields(grid, owner, width, height, known = null) {
  const pad = NEAR_KM[1] + 2 * TEXEL_KM;
  const land = closing(distanceField(grid, (i) => owner[i] >= 0, width, height, pad), CLOSE_KM);
  const edge = distanceField(grid, known ? (i) => !known(i) : () => false, width, height, pad, { outside: true });
  // The margin: how far the chart's knowledge reaches beyond the land, at its narrowest.
  let margin = Infinity;
  for (let k = 0; k < land.km.length; k++) if (land.km[k] === 0 && edge.km[k] < margin) margin = edge.km[k];
  const to = Math.max(2 * TEXEL_KM, Math.min(SIGHT_MAX_KM, margin - EDGE_KM / 2));
  return { land, edge, sight: [to * 0.3, to] };
}

/** How strongly a chart's hexes show at texel k of its fields, 0…1. */
export const hexStrength = (fields, k) =>
  (1 - smoothstep(fields.sight[0], fields.sight[1], fields.land.km[k])) * smoothstep(0, EDGE_KM, fields.edge.km[k]);

function maskCanvas(field, alpha) {
  const cv = document.createElement("canvas");
  cv.width = field.cols;
  cv.height = field.rows;
  const ctx = cv.getContext("2d");
  const img = ctx.createImageData(field.cols, field.rows);
  for (let k = 0; k < alpha.length; k++) img.data[k * 4 + 3] = alpha[k];
  ctx.putImageData(img, 0, 0);
  return cv;
}

/**
 * The fog of one chart: {x, y, w, h} the plane rectangle its masks cover, `hex` and `near` the masks (alpha is how
 * strongly the layer shows), strength(planeX, planeY, "hex" | "near") → 0…1 for hit tests, and
 * solid(x0, y0, x1, y1): true when the hexes show at full strength over that whole plane rectangle.
 */
export function chartFog(chart) {
  const src = chart.src?.edition;
  const fields = fogFields(chart.w.grid, chart.w.raw.owner, chart.width, chart.height, src ? (i) => src[i] >= 0 : null);
  const { cols, rows, texel, x0, y0 } = fields.land;
  const n = cols * rows;
  const hexAlpha = new Uint8ClampedArray(n), nearAlpha = new Uint8ClampedArray(n);
  for (let k = 0; k < n; k++) {
    hexAlpha[k] = Math.round(255 * hexStrength(fields, k));
    nearAlpha[k] = Math.round(255 * nearStrength(fields.land.km[k]));
  }
  const fx = chart.x + x0, fy = chart.y + y0;
  return {
    x: fx, y: fy, w: cols * texel, h: rows * texel, sight: fields.sight,
    hex: maskCanvas(fields.land, hexAlpha),
    near: maskCanvas(fields.land, nearAlpha),
    strength(px, py, layer) {
      const tx = Math.floor((px - fx) / texel), ty = Math.floor((py - fy) / texel);
      if (tx < 0 || ty < 0 || tx >= cols || ty >= rows) return 0;
      return (layer === "near" ? nearAlpha : hexAlpha)[ty * cols + tx] / 255;
    },
    solid(px0, py0, px1, py1) {
      // A texel more on every side: the mask is smoothed between texels when it is drawn.
      const tx0 = Math.floor((px0 - fx) / texel) - 1, ty0 = Math.floor((py0 - fy) / texel) - 1;
      const tx1 = Math.floor((px1 - fx) / texel) + 1, ty1 = Math.floor((py1 - fy) / texel) + 1;
      if (tx0 < 0 || ty0 < 0 || tx1 >= cols || ty1 >= rows) return false;
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) if (hexAlpha[ty * cols + tx] < 255) return false;
      }
      return true;
    },
  };
}
