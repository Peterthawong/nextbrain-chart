/**
 * Draw an AI drawing as if by hand, the way Vela Quant does: the chart's crosshair travels to where the drawing
 * starts, then the shape grows to where it ends, and the real drawing shows.
 *
 * Screen only. The drawing is already in the chart's store when this runs; Vela's setExternalDrag shows another
 * doc in its place (a growing copy, or a hidden one) and the renderer's setExternalCrosshair moves the crosshair (both
 * public API). Nothing reaches the store, the undo history or the events, and a chart without these seams simply
 * shows the drawing at once. Vela offers no public way from time and price to pixels, so there is no arrow cursor.
 */

export const DRAW_MS = 600;
const TWO_POINTS = new Set(['box', 'trendline', 'callout']);

/** The next painted frame, or 50 ms: a background tab paints none, and the answer must not wait for it. */
export const nextFrame = () => new Promise((resolve) => {
  const timer = setTimeout(resolve, 50);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});
/** Putting things back must go on even when one step of it fails. */
const attempt = (fn) => { try { fn(); } catch (err) { console.warn('drawAnimation:', err); } };
const clockNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const prefersLessMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => 1 - (1 - t) ** 3;
/** Where the crosshair points for an anchor. Fair value gaps and order blocks carry price 0: Vela works theirs out. */
const point = (a) => (a ? { time: a.time, price: Number.isFinite(a.price) && a.price > 0 ? a.price : null } : null);
const between = (p, q, t) => ({
  time: Math.round(lerp(p.time, q.time, t)),
  price: p.price == null || q.price == null ? q.price : lerp(p.price, q.price, t),
});

/**
 * @param {object} o
 * @param {object} o.chart a Vela chart: `drawings.all()`, `drawings.setExternalDrag()`, `renderer.setExternalCrosshair()`
 * @param {string} o.id the drawing, already added
 * @param {{time:number, price:number|null}} [o.from] where the crosshair starts; default: where the drawing starts
 * @param {() => boolean} [o.stop] checked every frame: true ends it at once
 * @param {() => boolean} [o.replaying] a replay hides AI drawings through the same seam
 * @param {() => void} [o.rehide] hides them again when the animation ends during a replay
 * @returns {Promise<boolean>} false when stopped, replaying or removed
 */
export async function animateDrawing({
  chart, id, ms = DRAW_MS, from, stop = () => false, replaying = () => false, rehide = () => {},
  frame = nextFrame, now = clockNow, reducedMotion = prefersLessMotion,
}) {
  const doc = chart?.drawings?.all?.().find((d) => d.id === id);
  const seams = typeof chart?.drawings?.setExternalDrag === 'function';
  const renderer = chart?.renderer;
  const crossOn = renderer?.supportsExternalCrosshair !== false && typeof renderer?.setExternalCrosshair === 'function';
  const crosshair = (time, price) => { if (crossOn) renderer.setExternalCrosshair(time, price); };
  const start = point(doc?.anchors?.[0]);
  if (!doc || !seams || !start?.time || reducedMotion()) return true;
  const grows = TWO_POINTS.has(doc.type) && doc.anchors.length >= 2;
  const end = grows ? point(doc.anchors[1]) : start;
  const origin = from?.time ? from : start;
  const travel = origin === start ? 0 : ms / 2; // no journey when it starts where the drawing does

  const show = (anchors, visible = true) => chart.drawings.setExternalDrag([{ ...doc, anchors, ...(visible ? {} : { visible: false }) }]);
  const finish = () => {
    attempt(() => crosshair(null));
    attempt(() => (replaying() ? rehide() : chart.drawings.setExternalDrag(null)));
  };
  const gone = () => !chart.drawings.all().some((d) => d.id === id); // cleared meanwhile: never show it again

  const t0 = now();
  let elapsed = 0; // the first frame shows the very start
  try {
    for (;;) {
      if (stop() || replaying() || gone()) return false;
      if (elapsed < travel) {
        const at = between(origin, start, ease(elapsed / travel));
        crosshair(at.time, at.price);
        show(doc.anchors, false);
      } else {
        const t = Math.min(1, (elapsed - travel) / (ms - travel));
        if (grows) {
          const tip = between(start, end, ease(t));
          crosshair(tip.time, tip.price);
          show([doc.anchors[0], { ...doc.anchors[1], time: tip.time, price: tip.price }]);
        } else {
          crosshair(start.time, start.price); // it shows whole when the real one comes back
          show(doc.anchors, false);
        }
        if (t >= 1) return true;
      }
      await frame();
      elapsed = now() - t0;
    }
  } finally {
    finish();
  }
}
