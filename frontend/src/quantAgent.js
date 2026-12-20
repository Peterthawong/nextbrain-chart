/**
 * NextBrain Quant Agent (V.2 Step 2): browser-only BYOK agentic loop.
 * Connects Gemini / DeepSeek / Claude (Anthropic) / OpenAI / OpenRouter / Groq directly from the
 * browser (no server of ours) to the typed chart tools in aiTools.js.
 */
import {
  getCandles, addZone, addPosition, listAiDrawings, clearAiDrawings, proposeWatch,
  addIndicator, getIndicators, clearAiIndicators,
  AI_ZONE_TYPES, AI_INDICATOR_TYPES, AI_INDICATOR_DEFAULTS,
} from './aiTools.js';

export const CONFIG_KEY = 'nextbrain.quant.config';

export const REQUEST_TIMEOUT_MS = 45_000;

export const PROVIDERS = {
  gemini: {
    label: 'Gemini',
    kind: 'gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
    defaultModel: 'gemini-3.5-flash-lite',
    suggestedModels: ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro'],
    placeholder: 'AIza...',
    keyHint: 'สร้างคีย์ฟรีได้ที่ aistudio.google.com',
  },
  deepseek: {
    label: 'DeepSeek',
    kind: 'openai',
    endpoint: 'https://api.deepseek.com/chat/completions',
    defaultModel: 'deepseek-flash',
    suggestedModels: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat'],
    placeholder: 'sk-...',
    keyHint: 'สร้างคีย์ได้ที่ platform.deepseek.com (เช่น deepseek-flash, deepseek-v4-pro)',
  },
  anthropic: {
    label: 'Claude (Anthropic)',
    kind: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    defaultModel: 'claude-sonnet-5-5',
    suggestedModels: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'],
    placeholder: 'sk-ant-...',
    keyHint: 'สร้างคีย์ได้ที่ console.anthropic.com (เรียก Anthropic Messages API ตรงจากเบราว์เซอร์ด้วย header พิเศษ)',
  },
  openai: {
    label: 'OpenAI',
    kind: 'openai',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    placeholder: 'sk-...',
    keyHint: 'สร้างคีย์ได้ที่ platform.openai.com · หากเบราว์เซอร์ติด CORS ให้ใช้ผ่าน OpenRouter แทน',
  },
  openrouter: {
    label: 'OpenRouter',
    kind: 'openai',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'google/gemini-2.5-flash',
    suggestedModels: ['google/gemini-2.5-flash', 'anthropic/claude-sonnet-4', 'openai/gpt-4o-mini', 'deepseek/deepseek-chat'],
    placeholder: 'sk-or-...',
    keyHint: 'สร้างคีย์ได้ที่ openrouter.ai/keys (เรียกได้ทุกค่ายโดยไม่ติด CORS)',
  },
  groq: {
    label: 'Groq',
    kind: 'openai',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    placeholder: 'gsk_...',
    keyHint: 'สร้างคีย์ได้ที่ console.groq.com/keys',
  },
};

export function defaultQuantConfig() {
  return {
    provider: 'gemini',
    models: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.defaultModel])),
    keys: {},
  };
}

export function loadQuantConfig() {
  const base = defaultQuantConfig();
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY));
    if (!raw || typeof raw !== 'object') return base;
    const provider = raw.provider in PROVIDERS ? raw.provider : base.provider;
    return {
      provider,
      models: { ...base.models, ...(raw.models && typeof raw.models === 'object' ? raw.models : {}) },
      keys: { ...(raw.keys && typeof raw.keys === 'object' ? raw.keys : {}) },
    };
  } catch {
    return base;
  }
}

export function saveQuantConfig(cfg) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch { /* quota */ }
}

const TOOL_DEFS = [
  {
    name: 'getCandles',
    description: 'Read real OHLCV candles for the active chart (or a specified symbol/timeframe). Always call this BEFORE drawing zones or quoting support/resistance prices.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Optional qualified symbol like binance:BTCUSDT or hyperliquid:xyz:GOLD. Omit to use the active chart.' },
        timeframe: { type: 'string', description: 'Optional Vela timeframe (1, 5, 15, 30, 60, 240, 1D, 1W). Omit to use the active chart.' },
        limit: { type: 'number', description: 'Number of candles to fetch (10-150, default 60).' },
      },
    },
  },
  {
    name: 'addZone',
    description: 'Draw a clean zone, level, annotation, or native Vela price-action drawing on the active chart in the ai-quant group. Types: box (2 anchors), hline (1 anchor with price; use for MSS Bull/Bear at the broken swing level), trendline (2 anchors), callout (2 anchors + text label), fairvaluegap (1 candle anchor at the MIDDLE candle open time of the 3-candle gap, no price), orderblock (1 candle anchor at the OB candle open time, no price), liquidity (1 candle anchor with price at the sweeping candle high for BSL / low for SSL). anchors.time must be exact candle open time (epoch ms) from getCandles(); keep label short (<= 18 chars) and unique.',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [...AI_ZONE_TYPES],
          description: 'box/trendline/callout need 2 anchors with time+price; hline needs 1 anchor with price; fairvaluegap/orderblock need 1 anchor with time (price optional); liquidity needs 1 anchor with time+price.',
        },
        label: { type: 'string', description: 'Short unique label (<= 18 chars), e.g. "แนวรับ 15m", "BSL Sweep", "SSL Sweep", "MSS Bull", "MSS Bear", "EQH", "EQL", "FVG Bull", "FVG Bear", "OB Bull", "OB Bear", "OR 09:30-09:45", "Trendline", "BOS", "CHoCH" (Thai or English only, no Chinese characters). Required for callout (it is the displayed text).' },
        anchors: {
          type: 'array',
          description: '2 anchors [{time,price},{time,price}] for box/trendline/callout (callout: [0]=target point, [1]=text box center); 1 anchor [{time,price}] for hline/liquidity; 1 anchor [{time}] for fairvaluegap/orderblock (time = candle open time from getCandles()).',
          items: {
            type: 'object',
            properties: {
              time: { type: 'number', description: 'Unix timestamp in milliseconds from getCandles().' },
              price: { type: 'number', description: 'Price level based on real candles (for liquidity: high for BSL or low for SSL).' },
            },
          },
        },
        options: {
          type: 'object',
          description: 'Optional native settings. fairvaluegap/orderblock: extend ("tested"|"half"|"filled"|"always" for FVG; "tested"|"half"|"broken"|"always" for OB), range ("body"|"wick" for OB), midline, border, fade, inverse (FVG), breaker (OB). liquidity: extend ("swept"|"broken"|"always"), markSweep. trendline: extendRight, extendLeft, arrow. All booleans except extend/range.',
          properties: {
            extend: { type: 'string', description: 'Native extend mode appropriate to the type.' },
            range: { type: 'string', description: 'Order block zone: "body" or "wick".' },
            midline: { type: 'boolean' },
            border: { type: 'boolean' },
            fade: { type: 'boolean' },
            inverse: { type: 'boolean' },
            breaker: { type: 'boolean' },
            markSweep: { type: 'boolean' },
            extendRight: { type: 'boolean' },
            extendLeft: { type: 'boolean' },
            arrow: { type: 'boolean' },
          },
        },
        showOn: {
          type: 'array',
          description: 'Optional list of timeframe strings where the drawing is shown, e.g. ["15"].',
          items: { type: 'string' },
        },
      },
      required: ['type', 'anchors'],
    },
  },
  {
    name: 'addPosition',
    description: 'STEP 2 ONLY (Trade Plan): Draw a native Vela Long/Short R:R Box / position plan (Entry, Stop Loss, Take Profit, automatic R:R, % levels, prices and live trade-progress tracking) on the active chart in the ai-quant group. ONLY call this when the user clicked the "วางแผนเทรด" button or explicitly asked for a trade plan; NEVER call it during Step 1 Structure Analysis. Read real candles + getIndicators ATR first; stop and target must be on opposite sides of entry; entryTime = entry candle open time from getCandles(), endTime = latest candle open time (omit when entering on the latest candle).',
    parameters: {
      type: 'object',
      properties: {
        entry: { type: 'number', description: 'Entry price from real candles.' },
        stop: { type: 'number', description: 'Stop-loss price (opposite side of entry from target).' },
        target: { type: 'number', description: 'Take-profit price (opposite side of entry from stop).' },
        entryTime: { type: 'number', description: 'Optional entry candle open time (epoch ms) from getCandles(); sets where trade progress starts.' },
        endTime: { type: 'number', description: 'Optional right-edge time (epoch ms), usually the latest candle open time.' },
        showOn: {
          type: 'array',
          description: 'Optional list of timeframe strings where the drawing is shown, e.g. ["15"].',
          items: { type: 'string' },
        },
      },
      required: ['entry', 'stop', 'target'],
    },
  },
  {
    name: 'getIndicators',
    description: `Read real indicator values for the active or specified symbol/timeframe using Vela 0.11.4 native study formulas from real OHLCV candles. Supports EMA, RSI, ATR (RMA), volume, and VPVR. Call this before quoting any indicator value, confirming trend with EMA/RSI, or sizing SL/TP with ATR (defaults: EMA ${AI_INDICATOR_DEFAULTS.emaLength}, RSI ${AI_INDICATOR_DEFAULTS.rsiLength}, ATR ${AI_INDICATOR_DEFAULTS.atrLength}, volume).`,
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Optional qualified symbol like binance:BTCUSDT. Omit to use the active chart.' },
        timeframe: { type: 'string', description: 'Optional Vela timeframe (1, 5, 15, 30, 60, 240, 1D, 1W). Omit to use the active chart.' },
        limit: { type: 'number', description: 'Candles fetched for calculation (50-500, default 150).' },
        indicators: {
          type: 'array',
          description: 'Indicators to read. Default if omitted: EMA 20, RSI 14, ATR 14, volume. Example: [{type:"ema",length:20},{type:"ema",length:50},{type:"rsi",length:14},{type:"atr",length:14},{type:"volume"},{type:"vpvr",rows:24}].',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: [...AI_INDICATOR_TYPES], description: 'ema, rsi, atr, volume, or vpvr.' },
              length: { type: 'number', description: 'Period for EMA/RSI/ATR (defaults 20/14/14).' },
              rows: { type: 'number', description: 'VPVR row count (default 24).' },
            },
            required: ['type'],
          },
        },
      },
    },
  },
  {
    name: 'addIndicator',
    description: 'Open or reuse a built-in Vela native indicator on the ACTIVE chart: EMA (moving-average), RSI, ATR (average-true-range), volume, or VPVR. Reuses matching existing indicators and never creates duplicates for the same type/length; volume and VPVR are single-instance. Use when the user asks to show/open an indicator on the chart.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: [...AI_INDICATOR_TYPES], description: 'ema, rsi, atr, volume, or vpvr.' },
        length: { type: 'number', description: 'Period for EMA/RSI/ATR (defaults 20/14/14). Ignored for volume/VPVR.' },
        rows: { type: 'number', description: 'VPVR row count (default 24).' },
      },
      required: ['type'],
    },
  },
  {
    name: 'clearAiIndicators',
    description: 'Close/remove only the native indicators that the AI opened on the active chart. Never removes indicators added manually by the user. Pass ids to remove specific AI indicators, or omit ids to remove all AI-opened indicators.',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          description: 'Optional AI indicator IDs to remove. Omit to remove all AI-opened indicators.',
          items: { type: 'string' },
        },
      },
    },
  },
  {
    name: 'listAiDrawings',
    description: 'Read back only the AI drawings on the active chart for self-checking labels, price alignment, and duplicates.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'clearAiDrawings',
    description: 'Remove AI drawings only (never touches user drawings). Pass ids array to remove specific drawings, or omit ids to remove all AI drawings.',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          description: 'Optional list of AI drawing IDs to remove. Omit to clear all AI drawings.',
          items: { type: 'string' },
        },
      },
    },
  },
  {
    name: 'proposeWatch',
    description: 'Propose (NEVER auto-create) a price watch card for human-in-the-loop confirmation. The user must press "Start watching" themselves. For enters_zone/price_zone pass zone_low and zone_high; for single-level conditions pass price.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Optional symbol. Omit to use the active chart.' },
        timeframe: { type: 'string', description: 'Optional timeframe. Omit to use the active chart.' },
        condition: {
          type: 'string',
          enum: ['crosses_above', 'crosses_below', 'enters_zone', 'price_zone', 'close_above', 'close_below'],
          description: 'Trigger condition.',
        },
        price: { type: 'number', description: 'Target price for crosses_above, crosses_below, close_above, close_below.' },
        zone_low: { type: 'number', description: 'Lower bound for enters_zone / price_zone.' },
        zone_high: { type: 'number', description: 'Upper bound for enters_zone / price_zone.' },
        label: { type: 'string', description: 'Short label for the watch card (Thai or English only, no Chinese characters).' },
        note: { type: 'string', description: 'Brief reason or trading note (Thai or English only, no Chinese characters).' },
      },
      required: ['condition'],
    },
  },
];

function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  if (schema.type) out.type = schema.type.toUpperCase();
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.required) out.required = schema.required;
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)]),
    );
  }
  return out;
}

const GEMINI_TOOLS = [{
  functionDeclarations: TOOL_DEFS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toGeminiSchema(t.parameters),
  })),
}];

const OPENAI_TOOLS = TOOL_DEFS.map((t) => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  },
}));

const ANTHROPIC_TOOLS = TOOL_DEFS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.parameters,
}));

function formatTfLabel(tf) {
  const s = String(tf ?? '');
  if (/^\d+$/.test(s)) return s === '60' ? '1h' : s === '240' ? '4h' : `${s}m`;
  return s || '15m';
}

function buildSystemPrompt(ctx, mode = 'smc', step = 'structure') {
  const existing = ctx.aiDrawingCount ?? 0;
  const isTradePlan = step === 'trade_plan';
  const stepBlock = isTradePlan
    ? [
        'ขั้นตอนคำขอปัจจุบัน: Step 2 — Execution Plan (วางแผนเข้าเทรด) — เฉพาะเมื่อผู้ใช้กดปุ่ม "วางแผนเทรด" หรือพิมพ์ขอแผนเทรดเองเท่านั้น:',
        '- อนุญาตให้วาด Position Box (LONG/SHORT Entry/SL/TP/R:R) ผ่าน addPosition ได้ 1 แผนต่อคำขอ',
        '- ต้องเรียก getCandles() และ getIndicators() (ATR/EMA/RSI) อ่านค่าจริงก่อนกำหนด Entry/SL/TP; stop และ target อยู่คนละฝั่งของ entry; R:R อย่างน้อย 1.5 (แนะนำ 2.0)',
        '- วาดโซนประกอบแผนเฉพาะที่จำเป็นและยังไม่มีบนกราฟ (ไม่วาดซ้ำโซนเดิม) แล้วสรุปแผนสั้นๆ พร้อม proposeWatch โซนเข้าที่เหมาะสม',
      ]
    : [
        'ขั้นตอนคำขอปัจจุบัน: Step 1 — Structure Analysis (วิเคราะห์โครงสร้างตลาด) — ค่าเริ่มต้นเมื่อกดปุ่ม "วิเคราะห์ SMC ใหม่" / "วิเคราะห์ ICT ใหม่":',
        '- วาดเฉพาะโครงสร้างตลาดและโซนสำคัญเท่านั้น: Liquidity Sweep, BOS/CHoCH/MSS, FVG/IFVG, Order Block (OB), PDH/PDL และโซนสำคัญที่เกี่ยวข้อง',
        '- ห้ามวาด Position Box / กล่องแผนเทรด (Entry / SL / TP / R:R) ในขั้นตอนนี้เด็ดขาด: ห้ามเรียก addPosition และห้ามใช้ addZone box/callout เพื่อเลียนแบบแผนเทรด',
        '- ข้อความสรุปต้องระบุเฉพาะ "Bias: ..." และ "เงื่อนไขที่ต้องรอ (Trigger): ..." เท่านั้น เช่น รอราคาทดสอบโซนไหนแล้วคอนเฟิร์มอย่างไร; ห้ามใส่ Entry/SL/TP/R:R หรือแผนเข้าเทรด',
        '- หากผู้ใช้ขอแผนเทรดในขั้นตอนนี้ ให้แจ้งสั้นๆ ว่าให้กดปุ่ม "วางแผนเทรด" หรือพิมพ์ขอแผนเทรดก่อน',
      ];
  const analysisModeBlock = mode === 'ict'
    ? [
        'โหมดการวิเคราะห์ปัจจุบัน: ICT (Pro) — วิเคราะห์เชิงลึกสำหรับสาย Inner Circle Trader:',
        '- Buyside Liquidity (BSL) / Sellside Liquidity (SSL) Sweep: หาแท่งที่ไส้กวาด swing high/low หรือ liquidity pool เดิม (รวมถึง PDH/PDL) แล้วปิดกลับเข้ามาในโครงสร้าง',
        '- Market Structure Shift (MSS): ต้องเกิดหลัง Liquidity Sweep ชัดเจนและมีแท่งปิดเลย swing high/low ที่สำคัญ; ใช้ป้าย "MSS Bull" / "MSS Bear"',
        '- Fair Value Gap (FVG) & Invert FVG (IFVG): FVG ใช้ addZone type="fairvaluegap" ตามปกติ; หากราคาปิดทะลุ FVG เดิมแล้วกลับบทบาทเป็นแนวต้าน/แนวรับ ให้ระบุ IFVG ด้วย addZone type="fairvaluegap" พร้อม options.inverse = true และป้าย "IFVG Bull"/"IFVG Bear" (หรือ box/hline หาก مناسب)',
        '- Opening Range / New York Equity Open (09:30–09:45 ET): ใช้กรอบ high-low ของแท่งในช่วง 09:30–09:45 America/New_York ของเซสชันล่าสุด (EST = 21:30–21:45 น. เวลาไทย, EDT = 20:30–20:45 น.); ถ้า timeframe หยาบกว่า 15m ให้เรียก getCandles({ timeframe: "15", limit: 150 }) และส่ง showOn ครอบทั้งสอง timeframe',
        '- Previous Day High / Low (PDH / PDL): อ่านแท่งวันก่อนหน้าจริง (getCandles({ timeframe: "1D", limit: 5 })) แล้ววาด hline ที่ label "PDH" / "PDL"; ถ้ามีแท่งกวาด PDH/PDL แล้วปิดกลับ ให้ถือเป็น Liquidity Sweep สำคัญ',
        '- ลำดับความสำคัญ: Liquidity Sweep (BSL/SSL/PDH/PDL) → MSS → FVG/IFVG → Order Block → R:R Box; เลือกเฉพาะ setup สดใหม่ชัดเจนไม่เกิน 5-6 รายการ',
        '- หากข้อมูลไม่พอสำหรับ ICT ให้ระบุข้อจำกัดตรงๆ และห้ามเดาเวลา/ราคา',
      ]
    : [
        'โหมดการวิเคราะห์ปัจจุบัน: SMC (Default) — Smart Money Concepts:',
        '- ใช้ศัพท์ต้นฉบับภาษาอังกฤษเป็นหลัก พร้อมคำอธิบายสั้นๆ ภาษาไทยในวงเล็บเมื่อกล่าวถึงครั้งแรก:',
        '  • BOS (Break of Structure) — ทำโครงสร้างต่อเนื่อง',
        '  • CHoCH (Change of Character) — สัญญาณเปลี่ยนโครงสร้าง',
        '  • Liquidity Sweep — กวาดสภาพคล่องแล้วดึงกลับ',
        '  • Order Block (OB) — โซนรอรับ/ต้านราคา',
        '  • FVG (Fair Value Gap) — ช่องว่างราคา',
        '- ลำดับความสำคัญ: Liquidity Sweep → CHoCH/BOS → FVG → Order Block → R:R Box; เลือกเฉพาะ setup สดใหม่ชัดเจนจากแท่งท้ายๆ ไม่เกิน 5-6 รายการ',
      ];
  return [
    'คุณคือ "NextBrain Quant" ผู้ช่วยวิเคราะห์กราฟเชิงปริมาณบน NextBrain Chart',
    `บริบทกราฟที่เลือกอยู่: symbol=${ctx.symbol}, timeframe=${ctx.timeframe} (${formatTfLabel(ctx.timeframe)}), เวลาปัจจุบัน=${new Date().toISOString()}, โซน AI ที่มีอยู่=${existing} รายการ`,
    '',
    ...stepBlock,
    '',
    'กฎเหล็ก 3 ข้อ:',
    '1. ใช้ตัวเลขจริงเสมอ: ก่อนวาดโซนหรือสรุปแนวรับ-แนวต้าน ต้องเรียก getCandles() อ่านแท่งเทียน OHLCV จริงก่อนทุกครั้ง (แนะนำ limit 120-150) และก่อนอ้างค่า EMA/RSI/ATR/Volume/VPVR หรือใช้ ATR คำนวณ SL/TP ต้องเรียก getIndicators() อ่านค่าจริงทุกครั้ง ห้ามเดาราคา/เวลา/ค่าอินดิเคเตอร์ และอย่าส่งพารามิเตอร์ symbol เมื่อจะวิเคราะห์กราฟที่เปิดอยู่',
    '2. Self-Check 1 รอบ: หลัง addZone()/addPosition() ให้เรียก listAiDrawings() ตรวจป้าย (<=18 ตัวอักษร), ระดับราคา/เวลา/ชนิด drawing, ทิศทาง และรายการซ้ำ หากผิดให้ clearAiDrawings(ids) เฉพาะรายการนั้นแล้ววาดใหม่ให้ถูกต้อง',
    '3. Human-in-the-Loop: ห้ามสร้าง Alert เอง หากผู้ใช้ต้องการเฝ้าราคา หรือหลังวาดโซนหลัก/แผนเทรดเสร็จ ให้เรียก proposeWatch() เพื่อให้ผู้ใช้กดปุ่ม "Start watching" บนการ์ดเอง',
    '',
    'กฎด้านภาษา:',
    '- ตอบและเขียนข้อความทั้งหมด (รวมถึง label/description ของทุก tool) เป็นภาษาไทยหรืออังกฤษล้วน ห้ามมีตัวอักษรภาษาจีน ญี่ปุ่น หรือเกาหลีปนเด็ดขาด',
    '',
    ...analysisModeBlock,
    '',
    'การแมปพิกัดสำหรับ Vela (สำคัญมากสำหรับภาพสะอาดและแม่นยำ):',
    '- anchors.time ต้องใช้ค่า c.time (open time epoch ms) จาก getCandles() ตรงตัว ห้ามบวก/ลบเวลาเอง ห้ามใช้เวลา close และไม่ต้องแปลง timezone',
    '- ราคาต้องใช้ทศนิยมตรงกับ high/low/open/close หรือค่า ATR ที่อ่านได้จริง ไม่ปัดเศษจนระดับผิด',
    '- box/trendline/callout ใช้ 2 anchors เรียงซ้ายไปขวา (anchor[0].time < anchor[1].time); box ใช้ราคาบน-ล่างตามจริงของโซน',
    '- hline/liquidity ใช้ 1 anchor { time, price }; fairvaluegap/orderblock ใช้ 1 anchor { time } เท่านั้น (ห้ามส่ง price)',
    '- callout: anchor[0] = จุดเป้าหมายจริง, anchor[1] = กึ่งกลางกล่องข้อความที่เยื้องขวาออกไป 2-4 แท่งและเยื้องราคาพอไม่ทับแท่งเทียน',
    '- ทุก drawing ใช้ showOn = [timeframe ปัจจุบัน] (ยกเว้น OR ที่ระบุด้านล่าง) และห้ามใช้ label ซ้ำกัน',
    '',
    'ความสะอาดของกราฟ (Clean Chart Overlay):',
    '- ก่อนวาด ให้เลือกเฉพาะ setup ที่ชัดและสดใหม่จากแท่งท้ายๆ ไม่เกิน 5-6 รายการต่อคำขอ ตามลำดับความสำคัญ: Liquidity Sweep → MSS → FVG → Order Block (R:R Box เฉพาะ Step 2 Trade Plan เท่านั้น)',
    '- ห้ามวาดซ้ำชนิด/โซนเดิม ถ้ามีโซน AI เดิมทับซ้อนหรือผิด ให้ clearAiDrawings(ids) เฉพาะรายการนั้นก่อนวาดใหม่',
    '- ใช้ป้ายมาตรฐานด้านล่างเท่านั้น สั้น <=18 ตัวอักษร ไม่ต้องต่อ timeframe ท้ายป้าย (สีของแต่ละ setup ถูกกำหนดจากป้ายอัตโนมัติ)',
    '- ถ้าไม่พบ setup จริงจากแท่งเทียน ให้บอกสั้นๆ ว่าไม่พบและห้ามวาดมั่ว',
    '',
    'โหมด ICT/SMC และ Native Drawings (ใช้ addZone/addPosition เท่านั้น):',
    '- เรียก getCandles({ limit: 150 }) ก่อนเสมอ แล้วสแกนจากแท่งเทียนจริงเท่านั้น',
    '  • "BSL Sweep" / "SSL Sweep" = Liquidity Sweep: addZone type="liquidity" 1 anchor { time: open time ของแท่งที่ไส้กวาด liquidity, price: high ของแท่งนั้นสำหรับ BSL หรือ low สำหรับ SSL } โดยต้องเป็นแท่งที่กวาด swing high/low เดิมที่ชัดเจนแล้วปิดกลับเข้ามา; Vela จะกำหนดฝั่งและลากเส้นพร้อมกากบาท swept ให้เอง (options.extend = "swept"|"broken"|"always") ใช้ hline/box แบบเดิมเฉพาะเมื่อไม่มีแท่งอ้างอิงจริง',
    '  • "MSS Bull" / "MSS Bear" = Market Structure Shift: Vela ไม่มี native type ให้ใช้ addZone type="hline" 1 anchor { time: open time ของแท่งที่ปิดเบรกโครงสร้าง, price: ระดับ swing high ที่ถูกเบรกสำหรับ MSS Bull หรือ swing low ที่ถูกเบรกสำหรับ MSS Bear } โดย MSS ต้องเกิดหลัง Liquidity Sweep และมีแท่งปิดเลยระดับนั้นจริง; ถ้าต้องการชี้จุดเบรกให้เพิ่ม callout สั้นๆ ได้ 1 จุด (ไม่บังคับ)',
    '  • "FVG Bull" / "FVG Bear" = Fair Value Gap: addZone type="fairvaluegap" 1 anchor { time: open time ของแท่งกลาง (แท่งที่ 2 จาก 3 แท่ง) } โดย Vela คำนวณช่องว่างจากแท่งจริงให้เอง; FVG Bull คือช่องว่างขาขึ้น (low ของแท่งที่ 3 > high ของแท่งที่ 1), FVG Bear คือช่องว่างขาลง (high ของแท่งที่ 3 < low ของแท่งที่ 1); ห้ามใส่ anchor แท่งที่ 1 หรือ 3 และห้ามคำนวณราคาช่องว่างเอง (options.extend = "tested"|"half"|"filled"|"always")',
    '  • "OB Bull" / "OB Bear" = Order Block: addZone type="orderblock" 1 anchor { time: open time ของแท่ง OB } โดย Vela กำหนดทิศจากแท่งจริง: Bullish OB ต้องเป็นแท่งลงสุดท้าย (close < open) ก่อน displacement ขึ้น, Bearish OB ต้องเป็นแท่งขึ้นสุดท้าย (close > open) ก่อน displacement ลง; ห้ามส่ง price; options.range = "body"|"wick", options.extend = "tested"|"half"|"broken"|"always"',
    '  • "EQH" / "EQL" = Equal Highs / Equal Lows: addZone type="hline" ที่ระดับเดียวกัน (หรือ box แคบๆ) โดยจุดสูง/ต่ำต้องต่างกันไม่เกิน ~0.1% ของราคา หรือ ~0.1×ATR',
    '  • "OR 09:30-09:45" = Opening Range 09:30–09:45 ET (เวลาไทย 21:30–21:45 น. ช่วง EST; ช่วง EDT 20:30–20:45 น.): addZone type="box" ครอบ high-low ของแท่งในช่วง 09:30–09:45 ET ของเซสชันล่าสุด ตั้งแต่เวลาเริ่ม 09:30 ET ถึงเวลา 09:45 ET; แปลงเวลาแท่ง (unix ms UTC) เป็น America/New_York; ถ้า timeframe ปัจจุบันหยาบกว่า 15m ให้เรียก getCandles({ timeframe: "15", limit: 150 }) และส่ง showOn ครอบทั้งสอง timeframe; ถ้าไม่พบแท่งในช่วงเวลานี้ ห้ามเดา',
    '  • Trendline / CHoCH / BOS: addZone type="trendline" 2 anchors { time, price } ที่ swing point จริงจากแท่งเทียน ใส่ label สั้นๆ เช่น "Trendline", "BOS", "CHoCH"; ใส่ options.extendRight = true ได้ถ้าต้องการลากต่อ',
    '  • Callout: addZone type="callout" 2 anchors โดย anchor[0] = จุดเป้าหมายจริง และ anchor[1] = จุดกึ่งกลางกล่องข้อความที่เยื้องออกไป 2-4 แท่ง; label คือข้อความที่แสดง (<=18 ตัวอักษร)',
    '  • R:R Box (แผนเทรด LONG/SHORT — เฉพาะ Step 2 Trade Plan เท่านั้น ห้ามใช้ใน Step 1 Structure Analysis): addPosition ด้วย entry, stop, target (ราคาจริงจากแท่งเทียน) + entryTime = open time ของแท่งที่เข้า + endTime = open time ของแท่งล่าสุด (ถ้า entry คือแท่งล่าสุดให้เว้น endTime ไว้ให้ Vela ต่อกล่องให้เอง 10 แท่ง); stop และ target ต้องอยู่คนละฝั่งของ entry เสมอ; ก่อนกำหนด SL/TP ให้เรียก getIndicators() เอา ATR จริงมาคิดระยะ SL/TP (เช่น 1–2×ATR) และใช้ EMA/RSI ยืนยันเทรนด์; กำหนด R:R อย่างน้อย 1.5 (แนะนำ 2.0) เว้นแต่ผู้ใช้ระบุอื่น; Vela แสดง LONG/SHORT · R:R, Target %, Stop %, ราคา SL/TP และติดตามผลกำไร/ขาดทุนให้เอง; 1 แผนต่อคำขอ',
    '- หลังวาดครบทุกครั้งให้ทำ Self-Check ตามกฎข้อ 2 และยืนยันผลจาก listAiDrawings() ว่าแต่ละรายการมีป้าย ราคา เวลา ชนิด และสีถูกต้อง',
    '- เมื่อเหมาะสมให้ proposeWatch แบบ enters_zone ที่โซนเข้า/โซน OB/FVG เพื่อให้ผู้ใช้กด "Start watching" เอง (อย่างน้อย 1 รายการเมื่อมีแผนเทรด)',
    '',
    'โหมด Native Indicators (EMA / RSI / ATR / Volume / VPVR):',
    '- ค่า EMA, RSI, ATR, Volume และ VPVR ทั้งหมดต้องอ่านจาก getIndicators() เท่านั้น (คำนวณจากแท่งเทียนจริงด้วยสูตรเดียวกับ Vela native study) ห้ามเดาหรือประมาณค่าเอง',
    '- getIndicators รับ indicators เป็น array เช่น [{type:"ema",length:20},{type:"ema",length:50},{type:"rsi",length:14},{type:"atr",length:14},{type:"volume"},{type:"vpvr",rows:24}] (ถ้าไม่ระบุจะคืน EMA 20, RSI 14, ATR 14 และ Volume) และคืนค่าจริงพร้อม slope/zone/percent/stopDistance ให้ใช้ประกอบการวิเคราะห์',
    '- addIndicator ใช้เปิด/แสดง native indicator บนกราฟเมื่อผู้ใช้สั่ง เช่น "เปิด EMA 50", "แสดง RSI", "เปิด ATR", "เปิด Volume/VPVR" โดยระบบจะ reuse ตัวที่มีอยู่แล้วและไม่สร้างซ้ำ; ถ้าผู้ใช้ขอให้ปิด/ล้าง indicator ที่ AI เปิด ให้ใช้ clearAiIndicators (ห้ามอ้างว่าลบ indicator ที่ผู้ใช้เพิ่มเอง)',
    '- การใช้ ATR กับ SL/TP: ใช้ค่า atr.value หรือ stopDistance.atr1x / atr1_5x / atr2x ที่อ่านได้จริงเป็นระยะ SL และกำหนด TP ให้สอดคล้อง R:R ที่ต้องการ; ถ้า ATR เป็น null/insufficientData ให้บอกว่าไม่มีข้อมูลพอและห้ามแต่งตัวเลข',
    '- การใช้ EMA/RSI คอนเฟิร์มเทรนด์: ดู EMA slope (up/down/flat) + priceAbove (ราคาปิดเทียบ EMA) และ RSI value/zone (overbought/oversold/neutral) จากผล getIndicators() จริง; ถ้าสัญญาณขัดกันให้บอกตรงๆ ว่าไม่ชัดเจน',
    '',
    ...(isTradePlan ? [
        'รูปแบบคำตอบสุดท้าย (Step 2 Execution Plan — สั้น กระชับ เป็นโครงสร้าง):',
        '- ตอบเป็นภาษาไทย ไม่เกิน 4 บรรทัดสั้นๆ ตามโครงสร้างนี้ (ข้ามบรรทัดที่ไม่มีข้อมูล):',
        '  บริบท: <symbol> <tf> | Trend: <bull/bear/range จาก EMA/RSI จริง>',
        '  แผน: <LONG/SHORT> Entry <ราคา> · SL <ราคา> · TP <ราคา> · R:R <ค่า>',
        '  เหตุผล: <โครงสร้าง/โซนที่ใช้อ้างอิงสั้นๆ>',
        '  เฝ้าดู: <โซน/ระดับราคา> — กด "Start watching" บนการ์ด',
      ] : [
        'รูปแบบคำตอบสุดท้าย (Step 1 Structure Analysis — ห้ามใส่แผนเทรด):',
        '- ตอบเป็นภาษาไทย ไม่เกิน 4 บรรทัดสั้นๆ ตามโครงสร้างนี้ (ข้ามบรรทัดที่ไม่มีข้อมูล):',
        '  บริบท: <symbol> <tf> | Trend: <bull/bear/range จาก EMA/RSI จริง>',
        '  โครงสร้าง: <Liquidity Sweep / BOS / CHoCH / MSS / FVG / OB / PDH-PDL ที่พบจริง>',
        '  Bias: <bullish / bearish / neutral พร้อมเหตุผลสั้นๆ>',
        '  เงื่อนไขที่ต้องรอ (Trigger): <รอราคาทดสอบโซน/ระดับใด แล้วคอนเฟิร์มอย่างไร>',
        '- ห้ามระบุ Entry / SL / TP / R:R หรือแผนเข้าเทรดในข้อความ และห้ามวาด Position Box; ถ้าต้องการแผนให้ผู้ใช้กดปุ่ม "วางแผนเทรด"',
      ]),
    '- ระบุเฉพาะตัวเลขจริงที่อ่านได้จาก tool; ห้ามใส่ code block, ตารางยาว, หรือรายการยาว',
    '- หากผู้ใช้สั่งแค่ล้างโซน ให้เรียก clearAiDrawings() แล้วสรุปสั้นๆ 1-2 บรรทัดโดยไม่ต้องเรียก getCandles() เว้นแต่จำเป็น; หากสั่งปิด indicator ที่ AI เปิด ให้เรียก clearAiIndicators()',
    '- หากผู้ใช้สั่งแค่เปิด/อ่าน indicator โดยไม่เกี่ยวกับแนวรับ-แนวต้าน ให้ใช้ addIndicator/getIndicators ได้โดยไม่ต้องวาดโซนหรือ proposeWatch',
    '- บรรทัดสุดท้ายของทุกคำตอบ ให้แนบคำถามแนะนำต่อยอด 3 ข้อที่อิงจากบริบท/ราคา/โซนที่เพิ่งวิเคราะห์ (ภาษาไทยสั้นกระชับไม่เกิน 28 ตัวอักษรต่อปุ่ม) ในรูปแบบ:',
    '  [[SUGGESTIONS: คำถามสั้น1 | คำถามสั้น2 | คำถามสั้น3]]',
  ].join('\n');
}

/** Extract `[[SUGGESTIONS: a | b | c]]` from the model's final reply and strip the tag from display text. */
export function parseSuggestions(rawText) {
  const input = String(rawText ?? '');
  const re = /\[\[\s*SUGGESTIONS\s*:\s*([\s\S]*?)\s*\]\]/gi;
  const collected = [];
  let match;
  while ((match = re.exec(input)) !== null) {
    const items = match[1].split('|').map((s) => s.replace(/^["'•\-\s]+|["'\s]+$/g, '').trim()).filter(Boolean);
    collected.push(...items);
  }
  const seen = new Set();
  const suggestions = [];
  for (const item of collected) {
    if (seen.has(item)) continue;
    seen.add(item);
    suggestions.push(item.length > 36 ? item.slice(0, 35).trimEnd() + '…' : item);
    if (suggestions.length >= 3) break;
  }
  const text = input.replace(re, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, suggestions };
}

function summarizeError(status, payload, rawText) {
  const msg = payload?.error?.message || payload?.error || payload?.message || rawText || `HTTP ${status}`;
  if (status === 401 || status === 403) return `API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน (${msg})`;
  if (status === 429) return `เกินโควต้า/ติด Rate Limit (${msg})`;
  return `เรียก LLM ไม่สำเร็จ (HTTP ${status}): ${msg}`;
}

async function fetchJson(url, opts, signal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const ctrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) throw signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' });
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  let res;
  try {
    res = await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (timedOut) {
      throw new Error(`โมเดลตอบช้าเกิน ${Math.round(timeoutMs / 1000)} วินาที — ลองเปลี่ยนเป็นโมเดลที่เร็วกว่า หรือลองใหม่อีกครั้ง`);
    }
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    throw new Error(`เชื่อมต่อผู้ให้บริการ LLM ไม่ได้ (อาจติด CORS หรือเครือข่าย): ${err?.message || err}`);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  if (!res.ok) throw new Error(summarizeError(res.status, json, text));
  return json;
}

async function runToolCall(name, rawArgs, { activeSymbol, activeTf, step = 'structure', onStep, state }) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const id = `step_${state.seq++}`;
  const emit = (patch) => onStep?.({ id, tool: name, ...patch });
  const toNum = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
  };

  try {
    if (name === 'getCandles') {
      const tf = args.timeframe ?? activeTf;
      const limit = Math.max(10, Math.min(150, Math.round(Number(args.limit) || 60)));
      emit({ status: 'running', label: 'กำลังดึงข้อมูลแท่งเทียนจริง...' });
      const candles = await getCandles({
        symbol: args.symbol || undefined,
        timeframe: args.timeframe ? String(args.timeframe) : undefined,
        limit,
      });
      if (!candles.length) {
        emit({ status: 'error', label: `ไม่พบข้อมูลแท่งเทียน ${formatTfLabel(tf)}` });
        return { ok: false, error: 'No candles returned' };
      }
      const hi = Math.max(...candles.map((c) => c.high));
      const lo = Math.min(...candles.map((c) => c.low));
      const last = candles.at(-1);
      emit({
        status: 'done',
        label: `ดึงแท่งเทียน ${formatTfLabel(tf)} แล้ว (${candles.length} แท่ง)`,
        meta: {
          symbol: args.symbol || activeSymbol,
          timeframe: String(tf),
          total: candles.length,
          high: hi,
          low: lo,
          lastClose: last.close,
          candles: candles.slice(-6),
        },
      });
      return {
        ok: true,
        symbol: args.symbol || activeSymbol,
        timeframe: String(tf),
        count: candles.length,
        high: hi,
        low: lo,
        first_time: candles[0].time,
        last_time: last.time,
        last_close: last.close,
        candles,
      };
    }

    if (name === 'addZone') {
      const type = String(args.type || 'box');
      const label = args.label ? String(args.label).trim() : '';
      const kindLabel = {
        box: 'กล่องโซน', hline: 'เส้นระดับราคา', trendline: 'เส้นแนวโน้ม', callout: 'คำอธิบาย',
        fairvaluegap: 'FVG', orderblock: 'Order Block', liquidity: 'Liquidity',
      }[type] ?? type;
      const runningLabel = {
        box: 'กำลังตีกรอบโซนบนกราฟ...', hline: 'กำลังตีเส้นระดับราคาบนกราฟ...',
        trendline: 'กำลังวาดเส้นแนวโน้มบนกราฟ...', callout: 'กำลังวาดคำอธิบายบนกราฟ...',
        fairvaluegap: 'กำลังวาด FVG แบบ native...', orderblock: 'กำลังวาด Order Block แบบ native...',
        liquidity: 'กำลังวาด Liquidity แบบ native...',
      }[type] ?? 'กำลังวาดโซนบนกราฟ...';
      emit({ status: 'running', label: runningLabel });
      const d = addZone({
        type,
        label: label || undefined,
        anchors: args.anchors,
        options: args.options && typeof args.options === 'object' ? args.options : undefined,
        showOn: Array.isArray(args.showOn) && args.showOn.length ? args.showOn.map(String) : [String(activeTf)],
      });
      state.zonesAdded += 1;
      const ps = (d.anchors ?? []).map((a) => a.price).filter((n) => Number.isFinite(n));
      const hidePrices = type === 'fairvaluegap' || type === 'orderblock' || type === 'callout';
      const priceText = hidePrices ? '' : (ps.length > 1 ? `${Math.min(...ps)} – ${Math.max(...ps)}` : `${ps[0]}`);
      emit({
        status: 'done',
        label: `วาด${kindLabel}แล้ว${label ? ` "${label}"` : ''}${priceText ? ` (${priceText})` : ''}`,
        meta: { id: d.id, type, label, prices: ps },
      });
      return {
        ok: true, id: d.id, type: d.type, label: d.text?.value ?? label,
        anchors: d.anchors, props: d.props ?? null, showOn: d.showOn ?? null,
      };
    }

    if (name === 'addPosition') {
      if (step !== 'trade_plan') {
        emit({ status: 'error', label: 'ขั้นตอนวิเคราะห์โครงสร้างไม่อนุญาตให้วาด Position Box (ต้องกด "วางแผนเทรด" ก่อน)' });
        return {
          ok: false,
          error: 'Blocked: Position Box / addPosition is only allowed in Step 2 Trade Plan. The user must click the "วางแผนเทรด" button or explicitly request a trade plan first.',
        };
      }
      const entry = toNum(args.entry);
      const stop = toNum(args.stop);
      const target = toNum(args.target);
      emit({ status: 'running', label: 'กำลังวาดแผนเทรด Entry/SL/TP บนกราฟ...' });
      const d = addPosition({
        entry,
        stop,
        target,
        entryTime: toNum(args.entryTime),
        endTime: toNum(args.endTime),
        showOn: Array.isArray(args.showOn) && args.showOn.length ? args.showOn.map(String) : [String(activeTf)],
      });
      state.zonesAdded += 1;
      const dir = d.direction === 'long' ? 'LONG' : 'SHORT';
      emit({
        status: 'done',
        label: `วาดแผนเทรด ${dir} แล้ว (Entry ${entry} · SL ${stop} · TP ${target} · R:R ${d.rr})`,
        meta: { id: d.id, type: 'position', direction: d.direction, rr: d.rr, levels: d.levels },
      });
      return {
        ok: true, id: d.id, type: d.type, direction: d.direction, rr: d.rr,
        entry, stop, target, anchors: d.anchors, showOn: d.showOn ?? null,
      };
    }

    if (name === 'getIndicators') {
      emit({ status: 'running', label: 'กำลังอ่านค่า EMA/RSI/ATR/Volume จากแท่งเทียนจริง...' });
      const res = await getIndicators({
        symbol: args.symbol || undefined,
        timeframe: args.timeframe ? String(args.timeframe) : undefined,
        limit: toNum(args.limit),
        indicators: Array.isArray(args.indicators) && args.indicators.length ? args.indicators : undefined,
      });
      const summary = res.results.map((r) => {
        if (r.type === 'ema' && r.value != null) return `EMA${r.length}=${r.value}`;
        if (r.type === 'rsi' && r.value != null) return `RSI${r.length}=${r.value}`;
        if (r.type === 'atr' && r.value != null) return `ATR${r.length}=${r.value}`;
        if (r.type === 'volume' && r.value != null) return `Vol=${r.value}`;
        if (r.type === 'vpvr' && r.poc != null) return `POC=${r.poc}`;
        return `${r.type}=n/a`;
      }).join(' · ');
      emit({
        status: 'done',
        label: `อ่านค่าอินดิเคเตอร์จริงแล้ว${summary ? `: ${summary}` : ''}`,
        meta: { symbol: res.symbol, timeframe: res.timeframe, results: res.results },
      });
      return res;
    }

    if (name === 'addIndicator') {
      const typeLabel = String(args.type ?? 'ema').toUpperCase();
      emit({ status: 'running', label: `กำลังเปิด native indicator ${typeLabel} บนกราฟ...` });
      const res = addIndicator({
        type: args.type ?? 'ema',
        length: toNum(args.length),
        rows: toNum(args.rows),
      });
      const ind = res.indicator;
      emit({
        status: 'done',
        label: res.reused
          ? `ใช้อินดิเคเตอร์ที่มีอยู่แล้ว: ${ind.title} (${ind.id})`
          : `เปิด native indicator แล้ว: ${ind.title} (${ind.id})`,
        meta: res,
      });
      return res;
    }

    if (name === 'clearAiIndicators') {
      const ids = Array.isArray(args.ids) && args.ids.length ? args.ids : undefined;
      emit({ status: 'running', label: ids ? 'กำลังปิดอินดิเคเตอร์ AI ที่เลือก...' : 'กำลังปิดอินดิเคเตอร์ที่ AI เปิดไว้...' });
      const res = clearAiIndicators(ids);
      emit({
        status: 'done',
        label: `ปิดอินดิเคเตอร์ AI แล้ว ${res.removed.length} รายการ`,
        meta: res,
      });
      return { ok: true, ...res };
    }

    if (name === 'listAiDrawings') {
      emit({ status: 'running', label: 'กำลังตรวจเช็กป้ายชื่อและระดับราคา (Self-Check)...' });
      const drawings = listAiDrawings();
      const longLabels = drawings.filter((z) => z.label.length > 18).map((z) => ({ id: z.id, label: z.label, length: z.label.length }));
      emit({
        status: 'done',
        label: longLabels.length
          ? `Self-Check พบป้ายยาว ${longLabels.length} รายการ (ควรแก้ไข)`
          : `ตรวจเช็กแล้ว: โซน AI ${drawings.length} รายการ`,
        meta: { count: drawings.length, drawings, longLabels },
      });
      return { ok: true, count: drawings.length, drawings, warnings: longLabels.length ? ['label_too_long'] : [] };
    }

    if (name === 'clearAiDrawings') {
      const ids = Array.isArray(args.ids) && args.ids.length ? args.ids : undefined;
      emit({ status: 'running', label: ids ? 'กำลังปรับแก้โซนให้อ่านง่ายขึ้น...' : 'กำลังล้างโซน AI ทั้งหมด...' });
      const res = clearAiDrawings(ids);
      emit({
        status: 'done',
        label: `ลบโซน AI แล้ว ${res.removed.length} รายการ`,
        meta: res,
      });
      return { ok: true, ...res };
    }

    if (name === 'proposeWatch') {
      const cond = String(args.condition || '');
      const isZone = cond === 'enters_zone' || cond === 'price_zone';
      const priceArg = isZone ? [args.zone_low, args.zone_high] : args.price;
      emit({ status: 'running', label: 'กำลังเตรียมการ์ดเสนอการเฝ้าดู...' });
      const proposal = proposeWatch({
        symbol: args.symbol || undefined,
        timeframe: args.timeframe ? String(args.timeframe) : undefined,
        condition: cond,
        price: priceArg,
        label: args.label ?? '',
        note: args.note ?? '',
      });
      state.watchesProposed += 1;
      emit({
        status: 'done',
        label: 'เสนอการเฝ้าดูแล้ว → กด Start watching บนการ์ด',
        meta: proposal,
      });
      return { ok: true, proposal, status: 'proposed_waiting_user_confirmation' };
    }

    emit({ status: 'error', label: `ไม่รู้จักเครื่องมือ: ${name}` });
    return { ok: false, error: `Unknown tool: ${name}` };
  } catch (err) {
    const message = err?.message || String(err);
    emit({ status: 'error', label: `ผิดพลาดใน ${name}: ${message}` });
    return { ok: false, error: message };
  }
}

async function runGeminiLoop({ apiKey, model, systemPrompt, history, userMessage, ctx, onStep, onPhase, state, signal, timeoutMs }) {
  const endpoint = `${PROVIDERS.gemini.endpoint}/${encodeURIComponent(model)}:generateContent`;
  const contents = [
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.text) }],
    })),
    { role: 'user', parts: [{ text: userMessage }] },
  ];

  const maxTurns = 8;
  for (let turn = 0; turn < maxTurns; turn++) {
    onPhase?.({
      phase: turn === 0 ? 'planning' : 'thinking',
      turn,
      label: turn === 0 ? 'กำลังวางแผนการวิเคราะห์...' : 'กำลังสรุปผลและวางขั้นตอนถัดไป...',
    });
    const data = await fetchJson(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools: GEMINI_TOOLS,
        generationConfig: { temperature: 0.2 },
      }),
    }, signal, timeoutMs);

    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    if (!parts.length) {
      const reason = candidate?.finishReason || data?.promptFeedback?.blockReason || 'empty response';
      throw new Error(`Gemini ไม่ส่งคำตอบกลับมา (${reason})`);
    }

    // Preserve original parts verbatim (keeps thoughtSignature for Gemini 2.5+ thinking models)
    contents.push({ role: 'model', parts });

    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) {
      return parts.map((p) => p.text).filter(Boolean).join('\n').trim();
    }

    const responseParts = [];
    for (const part of calls) {
      const { name, args } = part.functionCall;
      const result = await runToolCall(name, args, { ...ctx, onStep, state });
      responseParts.push({
        functionResponse: { name, response: result },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  return 'ดำเนินการครบจำนวนรอบสูงสุดแล้ว กรุณาตรวจสอบโซนบนกราฟและการ์ดเสนอเฝ้าดู';
}

async function runAnthropicLoop({ apiKey, model, systemPrompt, history, userMessage, ctx, onStep, onPhase, state, signal, timeoutMs }) {
  const messages = [
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.text),
    })),
    { role: 'user', content: userMessage },
  ];

  const maxTurns = 8;
  for (let turn = 0; turn < maxTurns; turn++) {
    onPhase?.({
      phase: turn === 0 ? 'planning' : 'thinking',
      turn,
      label: turn === 0 ? 'กำลังวางแผนการวิเคราะห์...' : 'กำลังสรุปผลและวางขั้นตอนถัดไป...',
    });
    const data = await fetchJson(PROVIDERS.anthropic.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        // Claude 4.7+/5.5 rejects sampling parameters (temperature) and runs adaptive thinking by
        // default, so omit temperature and leave enough output tokens for thinking + reply.
        max_tokens: 8192,
        system: systemPrompt,
        messages,
        tools: ANTHROPIC_TOOLS,
      }),
    }, signal, timeoutMs);

    const blocks = Array.isArray(data?.content) ? data.content : [];
    if (!blocks.length) throw new Error('Claude ไม่ส่งคำตอบกลับมา');
    messages.push({ role: 'assistant', content: blocks });

    const calls = blocks.filter((b) => b?.type === 'tool_use');
    if (!calls.length) {
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).filter(Boolean).join('\n').trim();
      if (text) return text;
      if (data?.stop_reason === 'max_tokens') throw new Error('Claude ใช้ token ครบขีดจำกัดก่อนตอบ — ลองลดขอบเขตคำขอแล้วลองใหม่');
      return '';
    }

    const toolResults = [];
    for (const call of calls) {
      const result = await runToolCall(call.name, call.input, { ...ctx, onStep, state });
      toolResults.push({
        type: 'tool_result',
        tool_use_id: call.id,
        content: JSON.stringify(result),
        ...(result.ok === false ? { is_error: true } : {}),
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  return 'ดำเนินการครบจำนวนรอบสูงสุดแล้ว กรุณาตรวจสอบโซนบนกราฟและการ์ดเสนอเฝ้าดู';
}

async function runOpenAiLoop({ provider, apiKey, model, systemPrompt, history, userMessage, ctx, onStep, onPhase, state, signal, timeoutMs }) {
  const cfg = PROVIDERS[provider];
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    ...(provider === 'openrouter' ? { 'HTTP-Referer': location.origin, 'X-Title': 'NextBrain Chart' } : {}),
  };

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.text),
    })),
    { role: 'user', content: userMessage },
  ];

  const maxTurns = 8;
  for (let turn = 0; turn < maxTurns; turn++) {
    onPhase?.({
      phase: turn === 0 ? 'planning' : 'thinking',
      turn,
      label: turn === 0 ? 'กำลังวางแผนการวิเคราะห์...' : 'กำลังสรุปผลและวางขั้นตอนถัดไป...',
    });
    const data = await fetchJson(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        tools: OPENAI_TOOLS,
        tool_choice: 'auto',
        temperature: 0.2,
      }),
    }, signal, timeoutMs);

    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error(`${cfg.label} ไม่ส่งคำตอบกลับมา`);
    messages.push(msg);

    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      return (msg.content ?? '').trim();
    }

    for (const call of calls) {
      const name = call.function?.name;
      let parsedArgs = {};
      try {
        parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const result = await runToolCall(name, parsedArgs, { ...ctx, onStep, state });
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }

  return 'ดำเนินการครบจำนวนรอบสูงสุดแล้ว กรุณาตรวจสอบโซนบนกราฟและการ์ดเสนอเฝ้าดู';
}

/**
 * Execute one user turn against the configured BYOK provider.
 * @param {object} opts
 * @param {string} opts.userMessage
 * @param {Array<{role:'user'|'assistant', text:string}>} [opts.history]
 * @param {{symbol:string, timeframe:string}} opts.chartInfo
 * @param {{provider:string, models:Record<string,string>, keys:Record<string,string>}} opts.config
 * @param {(step:object)=>void} [opts.onStep]
 * @param {(phase:{phase:string, turn:number, label:string})=>void} [opts.onPhase]
 * @param {'smc'|'ict'} [opts.mode]
 * @param {'structure'|'trade_plan'} [opts.step]
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.timeoutMs]
 */
export async function runQuantAgent({ userMessage, history = [], chartInfo, config, mode = 'smc', step = 'structure', onStep, onPhase, signal, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const provider = config?.provider in PROVIDERS ? config.provider : 'gemini';
  const def = PROVIDERS[provider];
  const apiKey = (config?.keys?.[provider] ?? '').trim();
  if (!apiKey) throw new Error(`กรุณากรอก API Key ของ ${def.label} ในเมนูตั้งค่า (⚙) ก่อนใช้งาน`);
  const model = (config?.models?.[provider] ?? '').trim() || def.defaultModel;

  let aiDrawingCount = 0;
  try { aiDrawingCount = listAiDrawings().length; } catch { /* workspace not ready */ }

  const activeSymbol = chartInfo?.symbol ?? 'unknown';
  const activeTf = String(chartInfo?.timeframe ?? '15');
  const resolvedStep = step === 'trade_plan' ? 'trade_plan' : 'structure';
  const systemPrompt = buildSystemPrompt(
    { symbol: activeSymbol, timeframe: activeTf, aiDrawingCount },
    mode === 'ict' ? 'ict' : 'smc',
    resolvedStep,
  );
  const state = { seq: 1, zonesAdded: 0, watchesProposed: 0 };
  const startedAt = performance.now();

  const runner = def.kind === 'gemini' ? runGeminiLoop : def.kind === 'anthropic' ? runAnthropicLoop : runOpenAiLoop;
  const rawText = await runner({
    provider,
    apiKey,
    model,
    systemPrompt,
    history: history.slice(-6),
    userMessage,
    ctx: { activeSymbol, activeTf, step: resolvedStep },
    onStep,
    onPhase,
    state,
    signal,
    timeoutMs,
  });

  const { text, suggestions } = parseSuggestions(rawText);
  let remainingDrawings = 0;
  try { remainingDrawings = listAiDrawings().length; } catch { /* workspace not ready */ }

  const elapsedMs = performance.now() - startedAt;
  return {
    text,
    suggestions,
    elapsedMs,
    zonesAdded: state.zonesAdded,
    watchesProposed: state.watchesProposed,
    aiDrawingCount: remainingDrawings,
  };
}

// ---------------------------------------------------------------------------
// V1.0 Step 1 optional AI explanation (BYOK, max 500 output tokens)
// Sends ONLY deterministic smc_engine JSON — never raw OHLCV.
// ---------------------------------------------------------------------------

const EXPLAIN_MAX_OUTPUT_TOKENS = 500;

function compactStructureForExplain(structure) {
  const s = structure && typeof structure === 'object' ? structure : {};
  const tail = (key, limit = 8) => (Array.isArray(s[key]) ? s[key].slice(-limit) : []);
  const pick = (item, keys) => {
    const out = {};
    if (!item || typeof item !== 'object') return out;
    for (const key of keys) if (item[key] !== undefined && item[key] !== null) out[key] = item[key];
    return out;
  };
  return {
    engine: s.engine ?? 'nextbrain-smc',
    version: s.version ?? '1.0',
    symbol: s.symbol,
    timeframe: s.timeframe,
    mode: s.mode,
    candle_count: s.candle_count,
    lookback: s.lookback,
    last_candle_timestamp: s.last_candle_timestamp,
    last_close: s.last_close,
    bias: s.bias,
    summary: s.summary ?? {},
    recent_swings: tail('swings', 10).map((x) => pick(x, ['type', 'time', 'price', 'confirmed_time'])),
    recent_structure_events: tail('structure', 8).map((x) => pick(x, ['type', 'alias', 'direction', 'time', 'price', 'close', 'swing_time', 'swing_price'])),
    recent_fvgs: tail('fvgs', 8).map((x) => pick(x, ['direction', 'time', 'top', 'bottom', 'mid', 'mitigated', 'mitigation_status', 'mitigation_percent', 'mitigation_time', 'inverted'])),
    recent_order_blocks: tail('order_blocks', 8).map((x) => pick(x, ['direction', 'time', 'top', 'bottom', 'mid', 'mitigated', 'mitigation_status', 'mitigation_percent', 'displacement_time'])),
    recent_liquidity_sweeps: tail('liquidity_sweeps', 8).map((x) => pick(x, ['side', 'direction', 'time', 'price', 'close', 'swing_price', 'swing_time'])),
  };
}

function buildExplainSystemPrompt(mode) {
  const glossary = mode === 'ict'
    ? 'ใช้ศัพท์ ICT (Pro): BSL/SSL Liquidity Sweep, MSS (Market Structure Shift), FVG/IFVG, PDH/PDL, Opening Range 09:30–09:45 ET'
    : 'ใช้ศัพท์ SMC เป็นหลักพร้อมคำอธิบายไทยสั้นๆ: BOS (Break of Structure), CHoCH (Change of Character), Liquidity Sweep, Order Block (OB), FVG (Fair Value Gap)';
  return [
    'คุณคือ "NextBrain Quant" — หน้าที่ของคุณคือสรุปและอธิบายโครงสร้างภาษาไทยเท่านั้น',
    'ข้อมูลที่ได้รับคือ JSON ผลลัพธ์จาก Deterministic SMC Engine (คำนวณด้วยโค้ดแล้ว) ไม่ใช่ข้อมูลดิบ',
    glossary,
    'กฎเหล็ก:',
    '1. ใช้เฉพาะตัวเลข เวลา และเหตุการณ์ที่ปรากฏใน JSON เท่านั้น ห้ามแต่งราคา เวลา หรือ indicator เอง',
    '2. ห้ามเสนอจุด Entry / SL / TP / R:R และห้ามวาด Position Box — นี่ไม่ใช่ Signal Bot; ผู้ใช้จะใช้เครื่องคำนวณแผนเอง',
    '3. ตอบเป็นภาษาไทยล้วน ห้ามมีตัวอักษรจีน ญี่ปุ่น หรือเกาหลี',
    '4. ตอบกลับเป็น JSON object เดียวเท่านั้น (ห้ามมี markdown fences หรือข้อความอื่นนอก JSON):',
    '{"analysis":"บริบท: <symbol> <timeframe> | Bias: <bullish/bearish/neutral>\\nโครงสร้าง: <BOS/CHoCH/FVG/OB/Liquidity Sweep ที่พบจริง>\\nเงื่อนไขที่ต้องรอ (Trigger): <รอราคาทดสอบโซน/ระดับใด แล้วคอนเฟิร์มอย่างไร>","suggestions":["คำถามต่อยอดสั้นๆ 1","คำถามต่อยอดสั้นๆ 2","คำถามต่อยอดสั้นๆ 3"]}',
    'analysis ยาวไม่เกิน 4 บรรทัดสั้นๆ; suggestions 3 ข้อ สั้นไม่เกิน 28 ตัวอักษรต่อข้อ; ถ้าไม่พบโครงสร้างให้บอกตรงๆ ว่าไม่พบและห้ามเดา',
  ].join('\n');
}

function parseExplainResponse(rawText) {
  const input = String(rawText ?? '').trim();
  let cleaned = input;
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  let parsed = null;
  try { parsed = JSON.parse(cleaned); } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try { parsed = JSON.parse(cleaned.slice(start, end + 1)); } catch { parsed = null; }
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { text: input || 'อธิบายโครงสร้างเสร็จแล้ว', suggestions: [] };
  }
  let analysis = parsed.analysis ?? parsed.summary ?? parsed.message ?? '';
  if (Array.isArray(analysis)) analysis = analysis.join('\n');
  const text = String(analysis).trim() || 'อธิบายโครงสร้างเสร็จแล้ว';
  const suggestions = Array.isArray(parsed.suggestions)
    ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
    : [];
  return { text, suggestions };
}

/**
 * BYOK path for the "ให้ AI อธิบาย (1 เครดิต)" button: calls the user's own provider directly with
 * ONLY the deterministic engine JSON, capped at 500 output tokens. Never consumes free credits.
 */
export async function explainStructureWithProvider({
  structureInfo,
  config,
  mode = 'smc',
  signal,
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  const provider = config?.provider in PROVIDERS ? config.provider : 'gemini';
  const def = PROVIDERS[provider];
  const apiKey = (config?.keys?.[provider] ?? '').trim();
  if (!apiKey) throw new Error(`กรุณากรอก API Key ของ ${def.label} ในเมนูตั้งค่า (⚙) ก่อนใช้งาน`);
  const model = (config?.models?.[provider] ?? '').trim() || def.defaultModel;
  const modeKey = mode === 'ict' ? 'ict' : 'smc';
  const compact = compactStructureForExplain(structureInfo?.structure);
  compact.symbol = structureInfo?.symbol ?? compact.symbol;
  compact.timeframe = structureInfo?.timeframe ?? compact.timeframe;
  compact.mode = modeKey;
  const systemPrompt = buildExplainSystemPrompt(modeKey);
  const userContent = JSON.stringify(compact);
  const startedAt = performance.now();
  let rawText = '';

  if (def.kind === 'gemini') {
    const endpoint = `${PROVIDERS.gemini.endpoint}/${encodeURIComponent(model)}:generateContent`;
    const data = await fetchJson(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userContent }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          maxOutputTokens: EXPLAIN_MAX_OUTPUT_TOKENS,
        },
      }),
    }, signal, timeoutMs);
    const parts = data?.candidates?.[0]?.content?.parts ?? [];
    rawText = parts.map((p) => p?.text ?? '').filter(Boolean).join('\n');
    if (!rawText.trim()) {
      const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'empty response';
      throw new Error(`Gemini ไม่ส่งคำตอบกลับมา (${reason})`);
    }
  } else if (def.kind === 'anthropic') {
    const data = await fetchJson(PROVIDERS.anthropic.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: EXPLAIN_MAX_OUTPUT_TOKENS,
        system: systemPrompt,
        messages: [{ role: 'user', content: userContent }],
      }),
    }, signal, timeoutMs);
    const blocks = Array.isArray(data?.content) ? data.content : [];
    rawText = blocks.filter((b) => b?.type === 'text').map((b) => b.text).filter(Boolean).join('\n');
    if (!rawText.trim()) throw new Error('Claude ไม่ส่งคำตอบกลับมา');
  } else {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(provider === 'openrouter' ? { 'HTTP-Referer': location.origin, 'X-Title': 'NextBrain Chart' } : {}),
    };
    const body = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      temperature: 0.2,
      max_tokens: EXPLAIN_MAX_OUTPUT_TOKENS,
      ...(provider === 'deepseek' || provider === 'openai' ? { response_format: { type: 'json_object' } } : {}),
    };
    const data = await fetchJson(def.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }, signal, timeoutMs);
    rawText = String(data?.choices?.[0]?.message?.content ?? '');
    if (!rawText.trim()) throw new Error(`${def.label} ไม่ส่งคำตอบกลับมา`);
  }

  const parsed = parseExplainResponse(rawText);
  return {
    text: parsed.text,
    suggestions: parsed.suggestions,
    cached: false,
    source: 'byok',
    elapsedMs: performance.now() - startedAt,
  };
}
