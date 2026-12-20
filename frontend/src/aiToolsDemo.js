/**
 * Development-only check for aiTools — run `await __testAiTools()` in the browser console (npm run dev).
 * Draws one sample zone, does a "self-check" redraw with a shorter label, then pops the watch card.
 * Safe to delete (and its import in main.js) once the real AI flow exists.
 */
import { getCandles, addZone, listAiDrawings, clearAiDrawings, proposeWatch } from './aiTools.js';

export function installAiToolsDemo(ws) {
  window.__testAiTools = async ({ cell } = {}) => {
    const chart = (cell ? ws.cell(cell) : ws.active).chart;
    const log = [];
    const say = (k, v) => { log.push([k, v]); console.log('[aiTools]', k, v); };

    const candles = await getCandles({ cell, limit: 100 });
    say('getCandles', { n: candles.length, first: candles[0], last: candles.at(-1) });
    const hi = Math.max(...candles.map((c) => c.high)), lo = Math.min(...candles.map((c) => c.low));
    const last = candles.at(-1);
    const top = last.close + (hi - lo) * 0.02, bottom = last.close - (hi - lo) * 0.02;
    const t0 = candles.at(-30).time, t1 = last.time;

    const d1 = addZone({ cell, type: 'box', label: 'โซนรับทดสอบ (ข้อความยาวเกินไปสำหรับการแสดงผลบนกราฟ)', anchors: [{ time: t0, price: top }, { time: t1, price: bottom }], showOn: [String(chart.market.timeframe)] });
    say('addZone', { id: d1.id, groups: chart.drawings.groups() });

    const listed = listAiDrawings({ cell });
    say('listAiDrawings', listed);
    const tooLong = listed.some((z) => z.label.length > 20);
    if (tooLong) {
      say('clearAiDrawings', clearAiDrawings(listed.map((z) => z.id), { cell }));
      const d2 = addZone({ cell, type: 'box', label: 'โซนรับ (ทดสอบ)', anchors: [{ time: t0, price: top }, { time: t1, price: bottom }], showOn: [String(chart.market.timeframe)] });
      say('redraw', { id: d2.id, listed: listAiDrawings({ cell }) });
    }
    const proposal = proposeWatch({ cell, condition: 'enters_zone', price: [bottom, top], label: 'โซนรับ (ทดสอบ)', note: 'การ์ดทดสอบ — กด Start watching' });
    say('proposeWatch', proposal);
    return { log, proposal };
  };
}
