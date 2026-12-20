/**
 * V1.0 Step 1 — Deterministic SMC structure analysis (no LLM).
 * Fetches real OHLCV from the active chart, sends it to backend `smc_engine.py` via
 * `/api/smc/analyze`, and draws the returned exact zones with the existing Vela aiTools.
 * AI explanation is a separate optional action (`runStructureExplanation`).
 */
import { getCandles, addZone, clearAiDrawings, refuseDuringReplay, AI_ZONE_TYPES } from './aiTools.js';
import { analyzeSmc, explainStructureFree } from './freeQuota.js';
import { closedCandles } from './localAlerts.js';
import { analyzeCandles } from './smcEngine.js';

const fmtTf = (tf) => {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
};

const fmtPrice = (v) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  const abs = Math.abs(v);
  return abs >= 1 ? v.toLocaleString('en-US', { maximumFractionDigits: abs >= 100 ? 2 : 4 }) : v.toPrecision(5);
};

/** Step 1: compute the structure (on the backend, or `inBrowser` from closed candles) and draw the zones on the chart. */
export async function runStructureAnalysis({
  chartInfo,
  mode = 'smc',
  lookback = 2,
  previousDrawingIds = [],
  onStage,
  signal,
  inBrowser = false,
}) {
  refuseDuringReplay();
  const startedAt = performance.now();
  const symbol = chartInfo?.symbol ?? 'unknown';
  const timeframe = String(chartInfo?.timeframe ?? '15');
  const modeLabel = mode === 'ict' ? 'ICT (Pro)' : 'SMC';

  onStage?.('candles', `กำลังดึงแท่งเทียนจริง (${fmtTf(timeframe)})...`);
  const candles = await getCandles({ limit: 300 });
  if (!candles.length) throw new Error(`ไม่พบข้อมูลแท่งเทียน ${fmtTf(timeframe)}`);

  onStage?.('engine', `SMC Engine กำลังคำนวณโครงสร้าง ${modeLabel}...`);
  const data = inBrowser
    ? analyzeCandles(closedCandles(candles, timeframe), { mode, timeframe, lookback })
    : await analyzeSmc({ symbol, timeframe, mode, candles, lookback, signal });
  refuseDuringReplay(); // one may have started while the engine was working

  const drawings = Array.isArray(data.drawings) ? data.drawings : [];
  const ids = [];
  if (drawings.length) {
    onStage?.('draw', 'กำลังวาดโซนจาก SMC Engine บนกราฟ...');
    if (Array.isArray(previousDrawingIds) && previousDrawingIds.length) {
      try { clearAiDrawings(previousDrawingIds); } catch { /* chart changed */ }
    }
    for (const item of drawings) {
      const type = String(item?.type ?? '');
      if (!AI_ZONE_TYPES.includes(type)) continue;
      try {
        const d = addZone({
          type,
          label: item.label ? String(item.label).slice(0, 18) : undefined,
          anchors: Array.isArray(item.anchors) ? item.anchors : [],
          options: item.options && typeof item.options === 'object' ? item.options : undefined,
          showOn: Array.isArray(item.showOn) && item.showOn.length ? item.showOn.map(String) : [timeframe],
        });
        if (d?.id) ids.push(d.id);
      } catch (err) {
        console.warn('[structure] skipped drawing', item?.label || type, err?.message || err);
      }
    }
  } else if (Array.isArray(previousDrawingIds) && previousDrawingIds.length) {
    try { clearAiDrawings(previousDrawingIds); } catch { /* chart changed */ }
  }

  if (previousDrawingIds && previousDrawingIds !== ids) {
    // previousDrawingIds is an array passed by reference from the panel; replace contents in place.
    previousDrawingIds.length = 0;
    previousDrawingIds.push(...ids);
  }

  return {
    symbol,
    timeframe,
    mode: mode === 'ict' ? 'ict' : 'smc',
    structure: data,
    drawingIds: ids,
    zonesAdded: ids.length,
    lastCandleTimestamp: data.last_candle_timestamp ?? null,
    elapsedMs: performance.now() - startedAt,
  };
}

/** Separate optional action: ask AI (server credit or BYOK) to explain the engine JSON only. */
export async function runStructureExplanation({ structureInfo, onQuota, signal }) {
  const startedAt = performance.now();
  const data = await explainStructureFree({
    symbol: structureInfo.symbol,
    timeframe: structureInfo.timeframe,
    mode: structureInfo.mode,
    structure: structureInfo.structure,
    lastCandleTimestamp: structureInfo.lastCandleTimestamp ?? structureInfo.structure?.last_candle_timestamp,
    signal,
  });
  if (typeof data.quota_remaining === 'number') {
    onQuota?.({
      quotaRemaining: data.quota_remaining,
      quotaLimit: data.quota_limit ?? 15,
      resetAt: data.quota_reset_at ?? null,
      message: data.quota_message ?? null,
    });
  }
  return {
    text: String(data.analysis ?? '').trim() || 'อธิบายโครงสร้างเสร็จแล้ว',
    suggestions: Array.isArray(data.suggestions)
      ? data.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
      : [],
    cached: Boolean(data.cached),
    elapsedMs: performance.now() - startedAt,
    quotaRemaining: typeof data.quota_remaining === 'number' ? data.quota_remaining : null,
    quotaLimit: typeof data.quota_limit === 'number' ? data.quota_limit : null,
    creditBalance: typeof data.credit_balance === 'number' ? data.credit_balance : null,
    chargedSource: data.charged_source || null,
    isAdmin: Boolean(data.is_admin),
  };
}

/** Compact deterministic summary shown in the panel (no raw OHLCV / no debug log). */
export function buildStructureSummary(structureInfo) {
  const structure = structureInfo?.structure ?? {};
  const s = structure.summary ?? {};
  const modeLabel = structureInfo?.mode === 'ict' ? 'ICT (Pro)' : 'SMC';
  const bias = structure.bias ?? 'neutral';
  const fvgCount = (s.fvg_bull ?? 0) + (s.fvg_bear ?? 0);
  const lines = [
    `${modeLabel} · ${structureInfo.symbol} ${fmtTf(structureInfo.timeframe)} · Bias: ${bias}`,
    `โครงสร้าง: BOS ${s.bos ?? 0} · CHoCH/MSS ${s.choch ?? 0} · FVG/IFVG ${fvgCount} · OB ${s.order_blocks ?? 0} · Liquidity Sweep ${s.liquidity_sweeps ?? 0}`,
    `วาดโซนจาก SMC Engine แล้ว ${structureInfo.zonesAdded ?? 0} รายการบนกราฟ`,
  ];
  if (typeof structure.last_close === 'number' && Number.isFinite(structure.last_close)) {
    lines.push(`ราคาอ้างอิงล่าสุด: ${fmtPrice(structure.last_close)}`);
  }
  return lines.join('\n');
}
