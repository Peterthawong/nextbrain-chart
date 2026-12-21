import { afterEach, describe, expect, it, vi } from 'vitest';
import { animateDrawing, nextFrame } from '../src/drawAnimation.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const T0 = Date.UTC(2026, 11, 21, 7);
const HOUR = 3_600_000;

/** A chart that records what is shown in place of its drawings, and where its crosshair is. */
function fakeChart(drawing) {
  const shown = [];
  const cross = [];
  return {
    shown, cross,
    drawings: { all: () => [drawing], setExternalDrag: (docs) => shown.push(docs && structuredClone(docs)) },
    renderer: { supportsExternalCrosshair: true, setExternalCrosshair: (time, price = null) => cross.push(time == null ? null : { time, price }) },
  };
}
/** Frames that come at once, 50 ms apart. */
function clock() {
  let t = 0;
  return { frame: async () => {}, now: () => (t += 50) };
}

describe('drawing as if by hand', () => {
  it('grows a box from its first corner to its second, then shows the real one', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 3656.4 }, { time: T0 + 3 * HOUR, price: 3642 }] };
    const chart = fakeChart(box);
    expect(await animateDrawing({ chart, id: 'd1', ms: 600, ...clock() })).toBe(true);
    const frames = chart.shown.filter(Boolean).map((docs) => docs[0]);
    const growing = frames.filter((d) => d.visible !== false);
    expect(growing[0].anchors[1]).toEqual(box.anchors[0]);
    expect(growing.at(-1).anchors[1]).toEqual(box.anchors[1]);
    expect(growing.map((d) => d.anchors[1].time)).toEqual([...growing.map((d) => d.anchors[1].time)].sort((a, b) => a - b));
    expect(chart.shown.at(-1)).toBeNull(); // the real drawing again
    expect(chart.cross.at(-1)).toBeNull();
    expect(chart.cross).toContainEqual({ time: box.anchors[1].time, price: box.anchors[1].price });
  });

  it('keeps a one-point drawing hidden while the crosshair travels to it', async () => {
    const ray = { id: 'd2', type: 'hray', anchors: [{ time: T0, price: 3711.6 }] };
    const chart = fakeChart(ray);
    await animateDrawing({ chart, id: 'd2', ms: 400, from: { time: T0 - 10 * HOUR, price: 3650 }, ...clock() });
    expect(chart.shown.filter(Boolean).every((docs) => docs[0].visible === false)).toBe(true);
    expect(chart.cross[0]).toEqual({ time: T0 - 10 * HOUR, price: 3650 });
    expect(chart.cross.at(-2)).toEqual({ time: T0, price: 3711.6 });
    expect(chart.shown.at(-1)).toBeNull();
  });

  it('points the crosshair at the candle only, for a zone whose prices Vela works out itself', async () => {
    const ob = { id: 'd3', type: 'orderblock', anchors: [{ time: T0, price: 0 }] };
    const chart = fakeChart(ob);
    await animateDrawing({ chart, id: 'd3', ms: 200, ...clock() });
    expect(chart.cross.filter(Boolean).every((c) => c.price === null)).toBe(true);
  });

  it('stops at once and puts everything back when told to', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    let frames = 0;
    expect(await animateDrawing({ chart, id: 'd1', ms: 1000, stop: () => (frames += 1) > 3, ...clock() })).toBe(false);
    expect(chart.shown.at(-1)).toBeNull();
    expect(chart.cross.at(-1)).toBeNull();
  });

  it('leaves the hidden zones of a replay hidden', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    let hidden = 0;
    await animateDrawing({ chart, id: 'd1', ms: 1000, stop: () => true, replaying: () => true, rehide: () => { hidden += 1; }, ...clock() });
    expect(chart.shown.at(-1)).not.toBeNull();
    expect(hidden).toBe(1);
  });

  it('moves on when the browser stops painting frames', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    const real = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0; // a hidden tab: never called back
    try {
      let t = 0;
      expect(await animateDrawing({ chart, id: 'd1', ms: 200, now: () => (t += 50) })).toBe(true);
    } finally {
      globalThis.requestAnimationFrame = real;
    }
  });

  it('does nothing on a chart without the seams, or for someone who asked for less motion', async () => {
    const plain = { drawings: { all: () => [{ id: 'd1', type: 'box', anchors: [] }] } };
    expect(await animateDrawing({ chart: plain, id: 'd1', ...clock() })).toBe(true);
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    expect(await animateDrawing({ chart, id: 'd1', reducedMotion: () => true, ...clock() })).toBe(true);
    expect(chart.shown).toEqual([]);
  });

  it('stops the moment the drawing is removed, and never shows it again', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    let present = true;
    chart.drawings.all = () => (present ? [box] : []);
    let frames = 0;
    const tick = clock();
    const frame = async () => { frames += 1; if (frames === 2) present = false; };
    expect(await animateDrawing({ chart, id: 'd1', ms: 1000, frame, now: tick.now })).toBe(false);
    expect(chart.shown.slice(0, 2).every((docs) => docs?.[0]?.id === 'd1')).toBe(true); // shown before it was removed
    expect(chart.shown.slice(2)).toEqual([null]); // and nothing of it after
  });

  it('still puts the real drawing back when the crosshair fails to move away', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    chart.renderer.setExternalCrosshair = (time) => { if (time == null) throw new Error('crosshair'); };
    expect(await animateDrawing({ chart, id: 'd1', ms: 200, ...clock() })).toBe(true);
    expect(chart.shown.at(-1)).toBeNull();
  });

  it('still hides the zones again during a replay when the crosshair fails to move away', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    chart.renderer.setExternalCrosshair = (time) => { if (time == null) throw new Error('crosshair'); };
    let hidden = 0;
    expect(await animateDrawing({ chart, id: 'd1', ms: 200, replaying: () => true, rehide: () => { hidden += 1; }, ...clock() })).toBe(false);
    expect(hidden).toBe(1);
  });

  it('reports the first failure, not one from putting things back', async () => {
    const box = { id: 'd1', type: 'box', anchors: [{ time: T0, price: 1 }, { time: T0 + HOUR, price: 2 }] };
    const chart = fakeChart(box);
    chart.drawings.setExternalDrag = (docs) => { throw new Error(docs ? 'frame' : 'reset'); };
    await expect(animateDrawing({ chart, id: 'd1', ms: 200, ...clock() })).rejects.toThrow('frame');
    expect(chart.cross.at(-1)).toBeNull();
  });

  it('leaves no timer behind once a frame was painted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(0); return 1; });
    await nextFrame();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
