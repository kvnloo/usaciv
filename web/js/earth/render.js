// Paints Earth around an edition's own map (docs/EARTH.md). From the bottom up:
//   1. the sea, and the far lands: the world beyond the charts, as coarse hexes;
//   2. the near lands: the outlines of the lands around each chart, cut by the chart's fog (fog.js);
//   3. the charts: each drawn by the engine's own map renderer (render/map.js drawStatic, the same terrain art, rivers,
//      borders and region names as an edition), cut by its fog, so its hexes fade out away from the editions' land;
//   4. the page's own map (`own`), drawn by the page over the hexes of its chart that are that map's, through the
//      same fog;
//   5. the editions' names, while they are small on screen.
// The page (main.js, through around.js) paints all of it into the cache its own map used to fill alone.
import { drawStatic } from "../render/map.js";
import { LABEL_FONT } from "../world.js";
import { chartFog } from "./fog.js";

const SEA = "#0a2036";
const FAR_RGB = "74, 99, 124";
const NEAR_FILL = "#465a6d";
const NEAR_EDGE = "rgba(176, 198, 218, 0.4)";
const DIM_RGB = "13, 26, 43"; // the wash over the other editions' hexes while the page's own map wears a lens
/** css px of hex radius under which a chart is painted from its thumbnail. */
export const THUMB_BELOW_RPX = 0.9;
/** An edition narrower than this on screen (css px) carries its name, and only its capital's banner. */
export const NAME_UNTIL_PX = 420;
const FAR_PICTURE_PX = 9; // device px to a far hex in the picture of them all (paintFar)

const overlaps = (vp, x, y, w, h) => x < vp.x1 && x + w > vp.x0 && y < vp.y1 && y + h > vp.y0;

/**
 * The painter: paint(ctx, vp, opts) fills ctx's whole canvas with the view `vp` ({x0, y0, x1, y1} in plane km, `s`
 * css px per km, `dpr`, `cssW`, `cssH`). opts.labels = false leaves out every name (the minimap). opts.own(sx, small)
 * draws the page's own map on a cleared canvas of the same size and view (small: its hexes are under a pixel, a
 * picture of them will do); without it the page's chart is painted like any other. opts.nameStrength(edition) → 0…1
 * holds an edition's name back. opts.dim (0…1) sinks the charts' hexes into the sea's colour by that much: the page
 * sets it while its own map shows a lens, whose colours the other editions' terrain must not be read as.
 * `fogs` gives each chart's fog.
 */
export function createPainter(scene) {
  const fogs = new Map(scene.charts.map((chart) => [chart, chartFog(chart)]));
  const scratches = new WeakMap(); // target canvas → a canvas of its size to cut a layer on

  function scratchFor(canvas) {
    let sc = scratches.get(canvas);
    if (!sc) scratches.set(canvas, (sc = document.createElement("canvas")));
    if (sc.width !== canvas.width || sc.height !== canvas.height) {
      sc.width = canvas.width;
      sc.height = canvas.height;
    }
    return sc;
  }

  // A chart in small: one pixel per hex, in the hex's colour. Painted in place of the hexes themselves while they are
  // under a pixel across (the minimap; Malaysia's 6 km hexes with the whole world in view), where the engine's art
  // has nothing to show and was never meant to run.
  const thumbs = new WeakMap();
  function thumbOf(chart) {
    let cv = thumbs.get(chart);
    if (cv) return cv;
    const { grid, rgb } = chart.w;
    cv = document.createElement("canvas");
    cv.width = grid.cols;
    cv.height = grid.rows;
    const g = cv.getContext("2d");
    const img = g.createImageData(grid.cols, grid.rows);
    for (let i = 0; i < grid.size; i++) {
      const c = rgb[i];
      img.data[i * 4] = c[0];
      img.data[i * 4 + 1] = c[1];
      img.data[i * 4 + 2] = c[2];
      img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    thumbs.set(chart, cv);
    return cv;
  }

  const plane = (ctx, vp) => ctx.setTransform(vp.dpr * vp.s, 0, 0, vp.dpr * vp.s, -vp.x0 * vp.dpr * vp.s, -vp.y0 * vp.dpr * vp.s);
  const pixels = (ctx) => ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Keep what is on `ctx` only where `mask` (a fog mask, covering the plane rectangle of `fog`) is opaque.
  function cut(ctx, vp, fog, mask) {
    const k = vp.dpr * vp.s;
    const texel = fog.w / mask.width;
    // Only the part of the mask over the view, a texel more on each side: the whole mask blown up to a close zoom
    // would be tens of thousands of pixels wide.
    const tx0 = Math.max(0, Math.floor((vp.x0 - fog.x) / texel) - 1), ty0 = Math.max(0, Math.floor((vp.y0 - fog.y) / texel) - 1);
    const tx1 = Math.min(mask.width, Math.ceil((vp.x1 - fog.x) / texel) + 1), ty1 = Math.min(mask.height, Math.ceil((vp.y1 - fog.y) / texel) + 1);
    pixels(ctx);
    const W = ctx.canvas.width, H = ctx.canvas.height;
    if (tx1 <= tx0 || ty1 <= ty0) {
      ctx.clearRect(0, 0, W, H);
      return;
    }
    const X0 = (fog.x + tx0 * texel - vp.x0) * k, Y0 = (fog.y + ty0 * texel - vp.y0) * k;
    const X1 = (fog.x + tx1 * texel - vp.x0) * k, Y1 = (fog.y + ty1 * texel - vp.y0) * k;
    ctx.globalCompositeOperation = "destination-in";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(mask, tx0, ty0, tx1 - tx0, ty1 - ty0, X0, Y0, X1 - X0, Y1 - Y0);
    ctx.globalCompositeOperation = "source-over";
    // Outside the mask nothing shows. (Said outright: browsers have differed on what "destination-in" does there.)
    if (X0 > 0) ctx.clearRect(0, 0, X0, H);
    if (X1 < W) ctx.clearRect(X1, 0, W - X1, H);
    if (Y0 > 0) ctx.clearRect(0, 0, W, Y0);
    if (Y1 < H) ctx.clearRect(0, Y1, W, H - Y1);
  }

  // The far lands as hexes, one path per strength: each hex a little smaller than its cell, so they read as tiles.
  function farPaths(r0, r1, c0, c1) {
    const { grid, at, strength } = scene.far;
    const paths = [];
    const K = grid.corners.map(([x, y]) => [x * 0.93, y * 0.93]);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * grid.cols + c;
        const k = at.get(cell);
        if (k == null) continue;
        const p = (paths[strength[k]] ??= new Path2D());
        const x = grid.cx(cell), y = grid.cy(cell);
        p.moveTo(x + K[0][0], y + K[0][1]);
        for (let d = 1; d < 6; d++) p.lineTo(x + K[d][0], y + K[d][1]);
        p.closePath();
      }
    }
    return paths;
  }
  function fillFar(ctx, paths) {
    paths.forEach((p, level) => {
      ctx.fillStyle = `rgba(${FAR_RGB}, ${(0.12 + 0.62 * (level / 9)).toFixed(3)})`;
      ctx.fill(p);
    });
  }
  // With the whole world in view that is seven thousand hexes a repaint: there they come from one picture of them,
  // made once at FAR_PICTURE_PX css px to a hex and only ever drawn smaller.
  let farPicture = null;
  function farPictureOf() {
    if (farPicture) return farPicture;
    const { grid } = scene.far;
    const k = FAR_PICTURE_PX / grid.W;
    const cv = document.createElement("canvas");
    cv.width = Math.ceil(scene.plane.width * k);
    cv.height = Math.ceil(scene.plane.height * k);
    const g = cv.getContext("2d");
    g.setTransform(k, 0, 0, k, 0, 0);
    fillFar(g, farPaths(0, grid.rows - 1, 0, grid.cols - 1));
    farPicture = { cv, k };
    return farPicture;
  }
  function paintFar(ctx, vp) {
    const { grid } = scene.far;
    plane(ctx, vp);
    if (vp.s * vp.dpr <= FAR_PICTURE_PX / grid.W) {
      const { cv } = farPictureOf();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(cv, 0, 0, scene.plane.width, scene.plane.height);
      return;
    }
    const { r0, r1, c0, c1 } = grid.range(vp.x0, vp.y0, vp.x1, vp.y1);
    fillFar(ctx, farPaths(r0, r1, c0, c1));
  }

  function paintNear(ctx, vp, chart) {
    const path = new Path2D();
    let any = false;
    for (const piece of chart.near) {
      const b = piece.box;
      if (b[0] > vp.x1 || b[2] < vp.x0 || b[1] > vp.y1 || b[3] < vp.y0) continue;
      const pts = piece.pts;
      path.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
      path.closePath();
      any = true;
    }
    if (!any) return false;
    plane(ctx, vp);
    ctx.fillStyle = NEAR_FILL;
    ctx.fill(path);
    ctx.lineJoin = "round";
    ctx.strokeStyle = NEAR_EDGE;
    ctx.lineWidth = 1 / vp.s;
    ctx.stroke(path);
    return true;
  }

  // An edition's name across its land, in the region names' lettering, while the edition is small on screen. Once
  // its regions' own names are readable it has faded out. strength(edition) → 0…1 holds a name back further. However
  // small the edition, its name stays readable: far out it is how the country is found (and picked, around.js).
  function paintNames(ctx, vp, strength = null) {
    ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (const ed of scene.editions) {
      const { text, px, gap, alpha: shown } = nameStyle(ed, vp.s);
      const alpha = shown * (strength ? strength(ed) : 1);
      if (alpha < 0.03) continue;
      const sx = (ed.centre[0] - vp.x0) * vp.s, sy = (ed.centre[1] - vp.y0) * vp.s;
      if (sx < -300 || sy < -60 || sx > vp.cssW + 300 || sy > vp.cssH + 60) continue;
      ctx.font = `bold ${px.toFixed(1)}px ${LABEL_FONT}`;
      const spaced = "letterSpacing" in ctx;
      if (spaced) ctx.letterSpacing = `${gap.toFixed(1)}px`;
      ctx.lineWidth = Math.max(2.5, px * 0.16);
      ctx.strokeStyle = `rgba(14, 12, 8, ${0.62 * alpha})`;
      ctx.fillStyle = `rgba(255, 244, 214, ${0.95 * alpha})`;
      ctx.strokeText(text, sx + (spaced ? gap / 2 : 0), sy);
      ctx.fillText(text, sx + (spaced ? gap / 2 : 0), sy);
      if (spaced) ctx.letterSpacing = "0px";
    }
  }

  function paint(ctx, vp, { labels = true, names = labels, nameStrength = null, own = null, dim = 0, timings = null } = {}) {
    let mark = timings ? performance.now() : 0;
    const lap = (name) => {
      if (!timings) return;
      const t = performance.now();
      timings[name] = (timings[name] || 0) + t - mark;
      mark = t;
    };
    pixels(ctx);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    const scratch = scratchFor(ctx.canvas);
    const sx = scratch.getContext("2d");
    const layer = () => {
      pixels(ctx);
      ctx.drawImage(scratch, 0, 0);
    };
    const clear = () => {
      pixels(sx);
      sx.globalCompositeOperation = "source-over";
      sx.globalAlpha = 1;
      sx.clearRect(0, 0, scratch.width, scratch.height);
    };
    // What a canvas holds loses most of its colour, then sinks towards the sea's: terrain that steps back.
    const wash = (c) => {
      if (!(dim > 0)) return;
      pixels(c);
      c.globalCompositeOperation = "saturation";
      c.globalAlpha = Math.min(1, dim * 1.6);
      c.fillStyle = "#808080";
      c.fillRect(0, 0, c.canvas.width, c.canvas.height);
      c.globalAlpha = 1;
      c.globalCompositeOperation = "source-atop";
      c.fillStyle = `rgba(${DIM_RGB}, ${dim})`;
      c.fillRect(0, 0, c.canvas.width, c.canvas.height);
      c.globalCompositeOperation = "source-over";
    };
    // The page's own map, over its chart's hexes and through the same fog.
    const ownLayer = (chart, small) => {
      clear();
      own(sx, small);
      lap("own");
      cut(sx, vp, fogs.get(chart), fogs.get(chart).hex);
      layer();
      lap("layer");
    };
    const mine = own ? scene.home : null;
    // Deep inside a chart, where its hexes show at full strength over the whole view, there is nothing else to
    // paint: the engine's renderer draws straight onto the target, as on an edition's page.
    const inside = scene.charts.find((chart) => fogs.get(chart).solid(vp.x0, vp.y0, vp.x1, vp.y1) && chart.w.grid.R * vp.s >= THUMB_BELOW_RPX);
    if (inside) {
      if (inside !== mine || mine.src) {
        drawStatic(ctx, { ...vp, x0: vp.x0 - inside.x, y0: vp.y0 - inside.y, x1: vp.x1 - inside.x, y1: vp.y1 - inside.y }, inside.w, {
          lens: null, showResources: false, edgeFog: false, labels,
        });
        wash(ctx);
        lap(`hexes:${inside.id}`);
      } else {
        ctx.fillStyle = SEA;
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      }
      if (inside === mine) ownLayer(mine, false);
      if (names) paintNames(ctx, vp, nameStrength);
      pixels(ctx);
      return;
    }
    ctx.fillStyle = SEA;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    paintFar(ctx, vp);
    lap("far");
    for (const chart of scene.charts) {
      const fog = fogs.get(chart);
      if (!chart.near.length || !overlaps(vp, fog.x, fog.y, fog.w, fog.h)) continue;
      pixels(sx);
      sx.globalCompositeOperation = "source-over";
      sx.clearRect(0, 0, scratch.width, scratch.height);
      if (!paintNear(sx, vp, chart)) continue;
      lap("near");
      cut(sx, vp, fog, fog.near);
      lap("cut");
      layer();
      lap("layer");
    }
    for (const chart of scene.charts) {
      if (!overlaps(vp, chart.x, chart.y, chart.width, chart.height)) continue;
      const { grid } = chart.w;
      const small = grid.R * vp.s < THUMB_BELOW_RPX;
      // A chart that is nothing but the page's own map is the page's to draw.
      if (chart !== mine || mine.src) {
        clear();
        if (small) {
          plane(sx, vp);
          sx.imageSmoothingEnabled = true;
          drawThumb(sx, chart, thumbOf(chart));
        } else {
          drawStatic(sx, { ...vp, x0: vp.x0 - chart.x, y0: vp.y0 - chart.y, x1: vp.x1 - chart.x, y1: vp.y1 - chart.y }, chart.w, {
            lens: null, showResources: false, edgeFog: false, labels,
          });
        }
        wash(sx);
        lap(`hexes:${chart.id}`);
        cut(sx, vp, fogs.get(chart), fogs.get(chart).hex);
        lap("cut");
        layer();
        lap("layer");
      }
      if (chart === mine) ownLayer(chart, small);
    }
    if (names) paintNames(ctx, vp, nameStrength);
    pixels(ctx);
    lap("names");
  }

  return {
    paint, fogs, plane, drawThumb,
    strength: (chart, x, y, layer) => fogs.get(chart).strength(x, y, layer),
  };
}

/**
 * How an edition's name is set across its land at `s` css px per km (paintNames): the text, its size and letter
 * spacing in css px, and how much of it shows (0…1), from full while the edition is under NAME_UNTIL_PX - 90 px wide
 * to nothing 260 px wider.
 */
export function nameStyle(ed, s) {
  const wide = (ed.box[2] - ed.box[0]) * s;
  const text = ed.name.toUpperCase();
  const px = Math.max(10, Math.min(30, (wide * 0.92) / (text.length * 1.08)));
  return { text, px, gap: px * 0.22, alpha: 1 - Math.min(1, Math.max(0, (wide - NAME_UNTIL_PX + 90) / 260)) };
}

/**
 * A picture of a lattice, a pixel to a hex, drawn where the hexes are (ctx in plane km). Odd rows sit half a hex to
 * the right: the picture is set a quarter of a hex over, between the two.
 */
export function drawThumb(ctx, chart, picture, dx = 0, dy = 0) {
  const { grid } = chart.w;
  ctx.drawImage(picture, chart.x + dx - grid.W / 4, chart.y + dy - grid.H / 2, picture.width * grid.W, picture.height * grid.H);
}
