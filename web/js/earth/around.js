// Earth around an edition's own map (docs/EARTH.md): what an edition's page (main.js) draws beyond its own country,
// and what it answers there. The page keeps its own world, its own hexes and its own km: this module works in those
// km too, and turns them into Earth's plane km (scene.js) by adding `origin`.
//
//   paint()        the static layers: the lands and the other editions (render.js), then the page's own map over
//                  the hexes that are its own;
//   pure()         true for a view that shows nothing but the page's own map, which the page then draws alone, as
//                  it did before there was anything around it;
//   pick()         the other edition, or the country without one, at a point;
//   nameAt()       the edition whose name is under the pointer, far out where each country carries its name;
//   arrival()      where that edition's own page opens so that the map stays where it is;
//   drawMarks(), drawPlates(), minimap()   the per-frame marks, the other editions' city plates, the small map.
import { drawBanners } from "../render/banners.js";
import { hexPath } from "../render/map.js";
import { LABEL_FONT } from "../world.js";
import { NAME_UNTIL_PX, THUMB_BELOW_RPX, createPainter, drawThumb, nameStyle } from "./render.js";
import { loadScene, ownHexes, ownPlace, pickAt } from "./scene.js";

/** The hex radius the banners' zoom steps are worked out for, whatever a chart's own (render/banners.js). */
const BANNER_RADIUS_KM = 25;
/** The most plates of another edition's cities on screen: they are the surroundings, not the subject. */
const BANNER_MOST = 9;
/** Where room is left, another edition's town gets a plate down to this many people, no smaller. */
const FILL_FLOOR = 150000;
const HOLE_PAD = 1e7; // km: a rectangle that holds every map, for the clip that leaves hexes out (even-odd)

export async function loadAround({ editionId, dataUrl, world, w }) {
  const scene = await loadScene(dataUrl, editionId, world);
  if (!scene.home || !scene.current) throw new Error(`the edition "${editionId}" has no chart on Earth`);
  return createAround(scene, w);
}

/** `scene` (scene.js buildScene) around the page's own prepared world `w`. Split from loadAround() for tests. */
export function createAround(scene, w) {
  const painter = createPainter(scene);
  const home = scene.home;
  const [ox, oy] = scene.origin;
  const g = w.grid;
  const W = w.raw.width, H = w.raw.height;
  const fog = painter.fogs.get(home);
  const toPlane = (vp) => ({ ...vp, x0: vp.x0 + ox, y0: vp.y0 + oy, x1: vp.x1 + ox, y1: vp.y1 + oy });
  const visible = (chart, x, y, layer) => painter.strength(chart, x, y, layer);

  // The page's own hexes that its chart gives to another edition's map: the page leaves them out of its own drawing,
  // and the chart's show through.
  const { given, any: anyGiven, chartCell } = ownHexes(home, g);
  const mapRect = new Path2D();
  mapRect.rect(0, 0, W, H);
  const holes = new Path2D(); // everything but the given hexes, by the even-odd rule
  holes.rect(-HOLE_PAD, -HOLE_PAD, 2 * HOLE_PAD, 2 * HOLE_PAD);
  for (let j = 0; j < g.size; j++) {
    if (!given[j]) continue;
    const x = g.cx(j), y = g.cy(j);
    holes.moveTo(x + g.corners[0][0], y + g.corners[0][1]);
    for (let d = 1; d < 6; d++) holes.lineTo(x + g.corners[d][0], y + g.corners[d][1]);
    holes.closePath();
  }

  // The page's own map in small, a pixel to a hex in the colours it has now (a lens's too), for when its hexes are
  // under a pixel across. The given hexes are left clear.
  let thumb = null, thumbSig = null;
  function ownThumb(sig) {
    if (thumb && thumbSig === sig) return thumb;
    thumb ??= Object.assign(document.createElement("canvas"), { width: g.cols, height: g.rows });
    const c = thumb.getContext("2d");
    const img = c.createImageData(g.cols, g.rows);
    for (let j = 0; j < g.size; j++) {
      const rgb = w.rgb[j];
      img.data[j * 4] = rgb[0];
      img.data[j * 4 + 1] = rgb[1];
      img.data[j * 4 + 2] = rgb[2];
      img.data[j * 4 + 3] = given[j] ? 0 : 255;
    }
    c.putImageData(img, 0, 0);
    thumbSig = sig;
    return thumb;
  }

  /** True when the view `vp` (the page's km) shows the page's own map and nothing else, at full strength. */
  function pure(vp) {
    if (vp.x0 < 0 || vp.y0 < 0 || vp.x1 > W || vp.y1 > H || g.R * vp.s < THUMB_BELOW_RPX) return false;
    if (!fog.solid(vp.x0 + ox, vp.y0 + oy, vp.x1 + ox, vp.y1 + oy)) return false;
    if (!anyGiven) return true;
    const { r0, r1, c0, c1 } = g.range(vp.x0, vp.y0, vp.x1, vp.y1);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (given[r * g.cols + c]) return false;
    return true;
  }

  /**
   * Fill ctx's canvas with the view `vp` (the page's km): Earth, and over it the page's own map, which
   * drawOwn(ctx) draws as it would alone (render/map.js drawStatic, no edge fog). `sig` names the colours of the
   * page's map (the lens and its band), for the picture of it drawn when its hexes are under a pixel. `ownName`
   * (0…1) holds back the page's own edition's name: the page shows it only well out of its home view. `dim` (0…1)
   * sinks the other editions' hexes towards the sea: for while the page's own map wears a lens.
   */
  function paint(ctx, vp, drawOwn, { sig = "", labels = true, names = labels, ownName = 1, dim = 0, timings = null } = {}) {
    const pv = toPlane(vp);
    const k = vp.dpr * vp.s;
    painter.paint(ctx, pv, {
      labels, names, timings, dim,
      nameStrength: (ed) => (ed === scene.current ? ownName : 1),
      own(sx, small) {
        if (small) {
          painter.plane(sx, pv);
          sx.imageSmoothingEnabled = true;
          drawThumb(sx, home, ownThumb(sig), home.offset[0], home.offset[1]);
          return;
        }
        sx.save();
        sx.setTransform(k, 0, 0, k, -vp.x0 * k, -vp.y0 * k);
        sx.clip(mapRect);
        if (anyGiven) sx.clip(holes, "evenodd");
        drawOwn(sx);
        sx.restore();
      },
    });
  }

  /**
   * What is at a point of the page's km, beyond the page's own land: {kind: "edition", edition, chart, cell, owner,
   * region, city} on another edition's land, {kind: "land", land: {id, name}, edition} on a country without an
   * edition (`edition`: the edition of that country, when the land is a part of it beyond its map: Alaska is the
   * United States', and may be the page's own), or null.
   */
  function pick(x, y) {
    const hit = pickAt(scene, x + ox, y + oy, visible);
    if (!hit) return null;
    if (hit.edition && hit.edition !== scene.current) {
      return {
        kind: "edition", edition: hit.edition, chart: hit.chart, cell: hit.cell, owner: hit.owner,
        region: hit.chart.w.raw.states[hit.owner] || null, city: hit.city,
      };
    }
    if (hit.land) return { kind: "land", land: hit.land, edition: scene.editionById.get(String(hit.land.id).toLowerCase()) || null };
    return null;
  }

  /**
   * The view at which the page of the edition under a pick() hit shows the map where it is now: {x, y, s}, the
   * centre in that edition's own km and the scale, with the point under (mx, my) staying under it and what is
   * around it staying its size. (Its own map is turned a few degrees to this one: that it cannot keep.) Null when
   * the hit's chart does not say where the edition's own map is.
   */
  function arrival(hit, mx, my, cam) {
    const chart = hit.chart;
    const [px, py] = cam.toWorld(mx, my);
    const place = ownPlace(chart, hit.edition.id, px + ox - chart.x, py + oy - chart.y);
    if (!place) return null;
    const s = cam.scale / place.k;
    return { x: place.x - (mx - cam.w / 2) / s, y: place.y - (my - cam.h / 2) / s, s };
  }

  // --- per frame -------------------------------------------------------------------------------------------------
  // A chart seen through the page's camera: the same view, in the chart's km.
  const chartCam = (chart, cam) => ({
    scale: cam.scale, w: cam.w, h: cam.h,
    toScreen: (x, y) => cam.toScreen(x + chart.x - ox, y + chart.y - oy),
  });
  const toChart = (ctx, chart, cam, dpr) => {
    const s = cam.scale;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (cam.w / 2 - (cam.x + ox - chart.x) * s), dpr * (cam.h / 2 - (cam.y + oy - chart.y) * s));
  };

  // An edition's outer border: every hex edge between its land and anything else but the lakes inside it (water
  // whose every shore is the edition's own: Lake Winnipeg, not Lake Ontario).
  const frontiers = new Map(); // edition → Path2D in its chart's km
  function frontierOf(ed) {
    let path = frontiers.get(ed);
    if (path) return path;
    path = new Path2D();
    const { grid, water } = ed.chart.w, owner = ed.chart.w.raw.owner;
    const [lo, count] = ed.regions;
    const mine = (i) => owner[i] >= lo && owner[i] < lo + count;
    // 1: water enclosed by the edition's land, 2: any other water already looked at.
    const lake = new Uint8Array(grid.size);
    for (let start = 0; start < grid.size; start++) {
      if (lake[start] || !water[start] || owner[start] >= 0) continue;
      const body = [start];
      let enclosed = true;
      lake[start] = 2;
      for (let k = 0; k < body.length; k++) {
        for (let d = 0; d < 6; d++) {
          const j = grid.neighbour(body[k], d);
          if (j < 0) enclosed = false; // it runs off the chart
          else if (water[j] && owner[j] < 0) {
            if (!lake[j]) {
              lake[j] = 2;
              body.push(j);
            }
          } else if (!mine(j)) enclosed = false; // another country's shore
        }
      }
      if (enclosed) for (const i of body) lake[i] = 1;
    }
    for (let i = 0; i < grid.size; i++) {
      if (!mine(i)) continue;
      const x = grid.cx(i), y = grid.cy(i);
      for (let d = 0; d < 6; d++) {
        const j = grid.neighbour(i, d);
        if (j >= 0 && (mine(j) || lake[j] === 1)) continue;
        const a = grid.corners[d], b = grid.corners[(d + 1) % 6];
        path.moveTo(x + a[0], y + a[1]);
        path.lineTo(x + b[0], y + b[1]);
      }
    }
    frontiers.set(ed, path);
    return path;
  }

  // A country without an edition: its far hexes and the outlines near the charts.
  function landPaths(id, cam) {
    const v = cam.view();
    const x0 = v.x0 + ox, y0 = v.y0 + oy, x1 = v.x1 + ox, y1 = v.y1 + oy;
    const { grid, at, country } = scene.far;
    const { r0, r1, c0, c1 } = grid.range(x0, y0, x1, y1);
    const hexes = new Path2D();
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * grid.cols + c;
        const k = at.get(cell);
        if (k == null || country[k] !== id) continue;
        const x = grid.cx(cell), y = grid.cy(cell);
        hexes.moveTo(x + grid.corners[0][0], y + grid.corners[0][1]);
        for (let d = 1; d < 6; d++) hexes.lineTo(x + grid.corners[d][0], y + grid.corners[d][1]);
        hexes.closePath();
      }
    }
    const outline = new Path2D();
    for (const chart of scene.charts) {
      for (const piece of chart.near) {
        if (piece.id !== id) continue;
        const b = piece.box;
        if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        outline.moveTo(piece.pts[0], piece.pts[1]);
        for (let i = 2; i < piece.pts.length; i += 2) outline.lineTo(piece.pts[i], piece.pts[i + 1]);
        outline.closePath();
      }
    }
    return { hexes, outline };
  }

  /**
   * The mark of what the pointer is over (a pick() hit, or null): another edition's land in a soft gold line with
   * the hex under the pointer, a country without an edition lit up. ctx is the page's canvas, `dpr` its pixel ratio.
   */
  function drawMarks(ctx, cam, dpr, hit) {
    if (!hit) return;
    const s = cam.scale;
    if (hit.kind === "edition" || hit.kind === "own") {
      toChart(ctx, hit.chart, cam, dpr);
      const path = frontierOf(hit.edition);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(255, 206, 100, 0.22)";
      ctx.lineWidth = 7 / s;
      ctx.stroke(path);
      ctx.strokeStyle = "rgba(255, 236, 170, 0.85)";
      ctx.lineWidth = 1.6 / s;
      ctx.stroke(path);
      if (hit.cell >= 0 && hit.chart.w.grid.R * s >= 3) {
        hexPath(ctx, hit.chart.w.grid, hit.cell);
        ctx.strokeStyle = "rgba(255,240,200,.9)";
        ctx.lineWidth = 2 / s;
        ctx.stroke();
      }
    } else if (hit.kind === "land") {
      ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (cam.w / 2 - (cam.x + ox) * s), dpr * (cam.h / 2 - (cam.y + oy) * s));
      const { hexes, outline } = landPaths(hit.land.id, cam);
      ctx.fillStyle = "rgba(236, 208, 142, 0.3)";
      ctx.fill(hexes);
      ctx.fillStyle = "rgba(236, 208, 142, 0.14)";
      ctx.fill(outline);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(255, 233, 168, 0.85)";
      ctx.lineWidth = 1.5 / s;
      ctx.stroke(outline);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // How many plates a chart's other editions may show besides their capitals': none while they are small enough on
  // screen to carry their names (render.js paintNames), then about one per five plate-sized patches of their land
  // in view, and never many: the page's own cities come first.
  function bannerBudget(chart, cam) {
    const unit = BANNER_RADIUS_KM * cam.scale < 8 ? 170 * 50 : 320 * 90;
    let area = 0, widest = 0;
    for (const ed of chart.editions) {
      if (ed === scene.current) continue;
      const [x0, y0] = cam.toScreen(ed.box[0] - ox, ed.box[1] - oy);
      const [x1, y1] = cam.toScreen(ed.box[2] - ox, ed.box[3] - oy);
      widest = Math.max(widest, x1 - x0);
      area += Math.max(0, Math.min(cam.w, x1) - Math.max(0, x0)) * Math.max(0, Math.min(cam.h, y1) - Math.max(0, y0));
    }
    area = Math.min(area, cam.w * cam.h);
    return widest < NAME_UNTIL_PX ? 0 : Math.min(BANNER_MOST, Math.max(1, Math.round((area / unit) * 0.2)));
  }

  /**
   * True while the page's own edition is small enough on screen to carry its name (render.js paintNames): the page
   * then shows its capital's plate only, as the other editions do.
   */
  function named(cam) {
    const b = scene.current.box;
    return (b[2] - b[0]) * cam.scale < NAME_UNTIL_PX;
  }

  /**
   * The plates of the other editions' cities, clear of the page's own (`taken`: the hits its own drawBanners()
   * returned). ctx in css px. Returns their hits: {x, y, w, h, city}, the city one of scene.js's.
   * `capital`: the page's own capital, when the page has drawn no plate of its own (far out, where each country
   * carries its name and its capital's plate only): it is laid out here with the other capitals, so that two
   * capitals a few pixels apart both find room. Its hit's city has `own`, the page's city.
   */
  function drawPlates(ctx, cam, { taken = [], bannerBounds = null, hoverCity = null, capital = null } = {}) {
    const hits = [];
    const blocked = taken.map((h) => ({ x: h.x - 6, y: h.y - 12, w: h.w + 12, h: h.h + 22 }));
    for (const chart of scene.charts) {
      const first = chart === home && capital && capital.cell != null ? [{ ...capital, cell: chartCell(capital.cell), own: capital }] : [];
      if (!chart.cities.length && !first.length) continue;
      const [x0, y0] = cam.toScreen(chart.x - ox, chart.y - oy);
      const [x1, y1] = cam.toScreen(chart.x - ox + chart.width, chart.y - oy + chart.height);
      if (x1 < -200 || y1 < -100 || x0 > cam.w + 200 || y0 > cam.h + 100) continue;
      const local = {
        selectedState: null, selectedCity: null, hoverCell: hoverCity?.chart === chart ? hoverCity.cell : -1,
        cities: first.concat(chart.cities), bannerBounds, bannerAlways: first.concat(chart.capitals), bannerRadius: BANNER_RADIUS_KM,
        bannerBudget: bannerBudget(chart, cam), bannerTaken: blocked, bannerFill: FILL_FLOOR,
      };
      for (const hit of drawBanners(ctx, chartCam(chart, cam), chart.w, local, null, null)) {
        hits.push(hit);
        blocked.push({ x: hit.x - 6, y: hit.y - 12, w: hit.w + 12, h: hit.h + 22 });
      }
    }
    return hits;
  }

  /**
   * The small map of the whole plane on `canvas`, with a frame around what the page's camera shows; a click or a
   * drag calls onJump(x, y) in the page's km. `sig()` names the page's colours (paint()'s `sig`): the picture is
   * made again when they change.
   */
  function minimap(canvas, cam, onJump, sig = () => "") {
    const WIDE = 230, TALL = 152; // as an edition's own minimap (ui/minimap.js)
    const k = Math.min(WIDE / scene.plane.width, TALL / scene.plane.height);
    const cssW = Math.round(scene.plane.width * k), cssH = Math.round(scene.plane.height * k);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const base = Object.assign(document.createElement("canvas"), { width: canvas.width, height: canvas.height });
    let painted = null, drawn = "";
    const repaint = () => {
      painted = sig();
      painter.paint(base.getContext("2d"), { x0: 0, y0: 0, x1: scene.plane.width, y1: scene.plane.height, s: k, dpr, cssW, cssH }, {
        labels: false,
        own(sx) {
          sx.setTransform(dpr * k, 0, 0, dpr * k, 0, 0);
          sx.imageSmoothingEnabled = true;
          drawThumb(sx, home, ownThumb(painted), home.offset[0], home.offset[1]);
        },
      });
      drawn = "";
    };
    let dragging = false;
    const jump = (e) => {
      const r = canvas.getBoundingClientRect();
      onJump((e.clientX - r.left) / k - ox, (e.clientY - r.top) / k - oy);
    };
    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      jump(e);
    });
    canvas.addEventListener("pointermove", (e) => dragging && jump(e));
    canvas.addEventListener("pointerup", () => (dragging = false));
    canvas.addEventListener("pointercancel", () => (dragging = false));
    return {
      /** Called every frame: repaints only when the view moved or the page's colours changed. */
      draw() {
        if (painted !== sig()) repaint();
        const v = cam.view();
        const next = `${v.x0},${v.y0},${v.x1},${v.y1}`;
        if (next === drawn) return;
        drawn = next;
        const ctx = canvas.getContext("2d");
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(base, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const MIN = 7; // zoomed in on a city the frame would be a dot
        const fw = Math.max(MIN, (v.x1 - v.x0) * k), fh = Math.max(MIN, (v.y1 - v.y0) * k);
        const cx = ((v.x0 + v.x1) / 2 + ox) * k, cy = ((v.y0 + v.y1) / 2 + oy) * k;
        ctx.strokeStyle = "rgba(10, 8, 4, 0.7)";
        ctx.lineWidth = 3;
        ctx.strokeRect(cx - fw / 2, cy - fh / 2, fw, fh);
        ctx.strokeStyle = "#ffe9a8";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx - fw / 2, cy - fh / 2, fw, fh);
      },
    };
  }

  // The box of some editions' land, with some of the sea and the lands around them, in the page's km.
  const boxOf = (editions) => {
    const b = editions.reduce((a, e) => [Math.min(a[0], e.box[0]), Math.min(a[1], e.box[1]), Math.max(a[2], e.box[2]), Math.max(a[3], e.box[3])],
      [Infinity, Infinity, -Infinity, -Infinity]);
    const m = Math.max(b[2] - b[0], b[3] - b[1]) * 0.035;
    return { x0: b[0] - m - ox, y0: b[1] - m - oy, x1: b[2] + m - ox, y1: b[3] + m - oy };
  };
  const whole = boxOf(scene.editions);

  // The editions' names as paintNames() sets them, measured for picking.
  let measurer = null;
  const NAME_PICKED_FROM = 0.4; // a name fading out is no longer a target below this much of it
  /**
   * The edition whose name is at the screen point (mx, my): far out, where each country is small on screen, its name
   * is the mark to find it by and to click. The box around a name is at least 32 px tall, for a finger. `ownName`
   * (0…1): how much of the page's own edition's name shows (paint()'s ownName). Null where no name is.
   */
  function nameAt(mx, my, cam, ownName = 1) {
    for (const ed of scene.editions) {
      const { text, px, gap, alpha } = nameStyle(ed, cam.scale);
      if (alpha * (ed === scene.current ? ownName : 1) < NAME_PICKED_FROM) continue;
      measurer ??= document.createElement("canvas").getContext("2d");
      measurer.font = `bold ${px.toFixed(1)}px ${LABEL_FONT}`;
      const half = (measurer.measureText(text).width + gap * text.length) / 2 + 6;
      const tall = Math.max(32, px + 12) / 2;
      const [sx, sy] = cam.toScreen(ed.centre[0] - ox, ed.centre[1] - oy);
      if (Math.abs(mx - sx) <= half && Math.abs(my - sy) <= tall) return ed;
    }
    return null;
  }

  return {
    scene, painter, origin: [ox, oy],
    /** The plane, in the page's km: as far as the camera may go. */
    bounds: { x0: -ox, y0: -oy, x1: scene.plane.width - ox, y1: scene.plane.height - oy },
    /** What "Earth" frames: every edition, with a little of the sea and the lands around them, in the page's km. */
    whole,
    /** The other editions, in the menu's order. */
    others: scene.editions.filter((ed) => ed !== scene.current),
    pure, paint, pick, nameAt, arrival, named, drawMarks, drawPlates, minimap,
    /** For tests: the page's own hexes left to another edition's map (1), and the chart's hex of one of the page's. */
    given, chartCell,
  };
}
