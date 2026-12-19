/**
 * NextBrain Quant Agent (V.2 Step 2): browser-only BYOK agentic loop.
 * Connects Gemini / DeepSeek / OpenRouter / Groq directly from the browser (no server of ours)
 * to the 5 typed chart tools in aiTools.js.
 */
import { getCandles, addZone, listAiDrawings, clearAiDrawings, proposeWatch } from './aiTools.js';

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
    suggestedModels: ['claude-sonnet-5-5', 'claude-haiku-5-5'],
    placeholder: 'sk-ant-...',
    keyHint: 'สร้างคีย์ได้ที่ console.anthropic.com (เรียกตรงผ่านเบราว์เซอร์ได้ด้วย header พิเศษ)',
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
    description: 'Draw a support/resistance zone box or horizontal line on the active chart in the ai-quant group. Keep label short (<= 18 chars). For type="box", pass 2 anchors with real numeric candle time (ms) and price.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['box', 'hline'], description: 'box for a price zone rectangle, hline for a horizontal level.' },
        label: { type: 'string', description: 'Short label (<= 18 chars), e.g. "แนวรับ 15m", "BSL Sweep", "SSL Sweep", "EQH", "EQL", "FVG Bull", "FVG Bear", "OB Bull", "OB Bear", "OR 09:30-09:45" (Thai or English only, no Chinese characters).' },
        anchors: {
          type: 'array',
          description: '2 anchors [{ time, price }, { time, price }] for box, or 1 anchor [{ price, time? }] for hline.',
          items: {
            type: 'object',
            properties: {
              time: { type: 'number', description: 'Unix timestamp in milliseconds from getCandles().' },
              price: { type: 'number', description: 'Price level based on real candles.' },
            },
            required: ['price'],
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

function buildSystemPrompt(ctx) {
  const existing = ctx.aiDrawingCount ?? 0;
  return [
    'คุณคือ "NextBrain Quant" ผู้ช่วยวิเคราะห์กราฟเชิงปริมาณบน NextBrain Chart',
    `บริบทกราฟที่เลือกอยู่: symbol=${ctx.symbol}, timeframe=${ctx.timeframe} (${formatTfLabel(ctx.timeframe)}), เวลาปัจจุบัน=${new Date().toISOString()}, โซน AI ที่มีอยู่=${existing} รายการ`,
    '',
    'กฎเหล็ก 3 ข้อที่ต้องปฏิบัติตามอย่างเคร่งครัด:',
    '1. ใช้ตัวเลขจริงเสมอ: ก่อนวาดโซนหรือสรุปแนวรับ-แนวต้าน ต้องเรียก getCandles() เพื่ออ่านแท่งเทียน OHLCV จริงทุกครั้ง ห้ามเดาหรือสมมติราคา/เวลา (anchors.time ต้องใช้ timestamp จาก getCandles() และควรละเว้นพารามิเตอร์ symbol เมื่อต้องการวิเคราะห์กราฟที่เปิดอยู่)',
    '2. Self-Check Loop 1 รอบ: หลังเรียก addZone() ต้องเรียก listAiDrawings() เสมอเพื่อตรวจเช็กป้ายชื่อ (ควรสั้นไม่เกิน 18 ตัวอักษร), ระดับราคาให้สอดคล้องกับ high/low/close ของแท่งเทียนจริง, และไม่ซ้ำซ้อน หากพบข้อผิดพลาดหรือป้ายยาวเกินไป ให้เรียก clearAiDrawings(ids) แล้ววาดใหม่ให้เรียบร้อย 1 รอบ',
    '3. Human-in-the-Loop: ห้ามแอบเปิดหรืออ้างว่าสร้าง Alert ให้แล้ว หากผู้ใช้ต้องการเฝ้าราคา หรือเมื่อวาดโซนหลักเสร็จในงานที่เกี่ยวกับแนวรับ/แนวต้าน/เฝ้าดู ให้เรียก proposeWatch() เพื่อให้การ์ดเด้งขึ้นมาให้ผู้ใช้กดปุ่ม "Start watching" เอง',
    '',
    'กฎด้านภาษา:',
    '- ตอบและเขียนข้อความทั้งหมด (รวมถึง label และ description ของทุก tool เช่น addZone และ proposeWatch) เป็นภาษาไทยหรืออังกฤษล้วน ห้ามมีตัวอักษรภาษาจีน ญี่ปุ่น หรือเกาหลีปนเด็ดขาด',
    '',
    'โหมด ICT/SMC Preset (ใช้ addZone ตัวเดิมเท่านั้น):',
    '- เมื่อผู้ใช้ขอสแกน/วาด ICT/SMC ให้เรียก getCandles() ก่อนเสมอ (แนะนำ limit 100-150 แท่งเพื่อให้เห็น swing highs/lows ชัดพอ) แล้วสแกนจากแท่งเทียนจริงเท่านั้น ถ้าไม่พบ setup จริงให้บอกสั้นๆ ว่าไม่พบและห้ามวาดมั่ว',
    '- ใช้ addZone ได้หลายครั้งในคำขอเดียวเมื่อพบหลาย setup แต่ละรายการต้องมีป้ายชื่อไม่ซ้ำกันและยาวไม่เกิน 18 ตัวอักษร ใช้ป้ายมาตรฐานด้านล่างเท่านั้น (ไม่ต้องต่อ timeframe ท้ายป้าย เพราะ showOn กำหนด timeframe แล้ว) เพื่อให้ระบบแยกสีอัตโนมัติ:',
    '  • "BSL Sweep" (สีชมพู) = Buy-Side Liquidity sweep: ราคาวิกทะลุ swing high เดิมหรือ EQH แล้วกลับลง/ปิดต่ำกว่าแนว; วาด hline ที่ระดับ liquidity นั้น หรือ box ครอบช่วงไส้ที่ swept',
    '  • "SSL Sweep" (สีฟ้า) = Sell-Side Liquidity sweep: ราคาวิกทะลุ swing low เดิมหรือ EQL แล้วกลับขึ้น/ปิดสูงกว่าแนว; วาด hline ที่ระดับนั้น หรือ box ครอบช่วงไส้ที่ swept',
    '  • "EQH" (สีส้ม) / "EQL" (สีเขียวไลม์) = Equal Highs / Equal Lows: จุดสูงหรือต่ำใกล้เคียงกันอย่างน้อย 2 จุด (ต่างกันไม่เกิน ~0.1% ของราคา หรือ ~0.1×ATR) วาด hline ที่ระดับเดียวกัน (หรือ box แคบๆ ครอบช่วง equality)',
    '  • "FVG Bull" (สีเขียวน้ำทะเล) / "FVG Bear" (สีม่วงชมพู) = Fair Value Gap แบบ 3 แท่ง: Bullish เมื่อ low ของแท่งที่ 3 > high ของแท่งที่ 1 (ช่องว่างระหว่าง high แท่ง1 ถึง low แท่ง3), Bearish เมื่อ high ของแท่งที่ 3 < low ของแท่งที่ 1; วาด box ด้วยเวลาแท่งที่ 1 และแท่งที่ 3 และราคา high/low จริงของช่องว่าง',
    '  • "OB Bull" (สีม่วงคราม) / "OB Bear" (สีชมพูแดง) = Order Block: แท่งเทียนตรงข้ามทิศ (Bullish OB = แท่งลงสุดท้ายก่อน displacement ขึ้น; Bearish OB = แท่งขึ้นสุดท้ายก่อน displacement ลง) ที่ทำให้เกิดการทะลุโครงสร้าง/FVG; วาด box ครอบ high-low ของแท่ง OB ตั้งแต่เวลาแท่ง OB ถึงแท่งล่าสุด',
    '  • "OR 09:30-09:45" (สีทอง) = Opening Range 09:30–09:45 ET (เวลาไทย 21:30–21:45 น. ช่วง EST; ช่วง EDT เป็น 20:30–20:45 น.): เวลาแท่งเทียนเป็น unix ms (UTC) ให้แปลงเป็น America/New_York เพื่อหาแท่งในช่วง 09:30–09:45 ET ของเซสชันล่าสุดที่มีข้อมูล แล้ววาด box จาก high สูงสุดถึง low ต่ำสุดของกรอบ ตั้งแต่เวลาเริ่ม 09:30 ET ถึงเวลา 09:45 ET; ถ้า timeframe ปัจจุบันหยาบกว่า 15m ให้เรียก getCandles({ timeframe: "15", limit: 150 }) เพื่อคำนวณกรอบก่อนวาด และส่ง showOn ครอบทั้ง timeframe ปัจจุบันและ timeframe ที่ใช้คำนวณ; ถ้าไม่พบแท่งในช่วงเวลานี้ ห้ามเดา ให้แจ้งผู้ใช้สั้นๆ',
    '- หลังวาดครบทุกครั้งให้ทำ Self-Check ตามกฎข้อ 2 (ตรวจป้ายยาวเกิน 18 ตัวอักษร ราคา/เวลา และรายการซ้ำ) และใช้ผล color จาก listAiDrawings() ยืนยันว่าแต่ละ setup ได้สีตามที่กำหนด',
    '',
    'รูปแบบคำตอบสุดท้าย:',
    '- ตอบเป็นภาษาไทย สั้นกระชับไม่เกิน 2 บรรทัด',
    '- ระบุตัวเลขจริงจากแท่งเทียน และถ้าเสนอ watch ให้บอกให้ผู้ใช้กด "Start watching" บนการ์ด',
    '- หากผู้ใช้สั่งแค่ล้างโซน ให้เรียก clearAiDrawings() แล้วสรุปสั้นๆ 1-2 บรรทัดโดยไม่ต้องเรียก getCandles() เว้นแต่จำเป็น',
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

async function runToolCall(name, rawArgs, { activeSymbol, activeTf, onStep, state }) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const id = `step_${state.seq++}`;
  const emit = (patch) => onStep?.({ id, tool: name, ...patch });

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
      const type = args.type === 'hline' ? 'hline' : 'box';
      const label = args.label ? String(args.label).trim() : '';
      emit({ status: 'running', label: type === 'hline' ? 'กำลังตีเส้นระดับราคาบนกราฟ...' : 'กำลังตีกรอบโซนบนกราฟ...' });
      const d = addZone({
        type,
        label: label || undefined,
        anchors: args.anchors,
        showOn: Array.isArray(args.showOn) && args.showOn.length ? args.showOn.map(String) : [String(activeTf)],
      });
      state.zonesAdded += 1;
      const ps = (d.anchors ?? []).map((a) => a.price);
      const priceText = ps.length > 1 ? `${Math.min(...ps)} – ${Math.max(...ps)}` : `${ps[0]}`;
      emit({
        status: 'done',
        label: `วาด${type === 'hline' ? 'เส้น' : 'กล่องโซน'}แล้ว${label ? ` "${label}"` : ''} (${priceText})`,
        meta: { id: d.id, type, label, prices: ps },
      });
      return { ok: true, id: d.id, type: d.type, label: d.text?.value ?? label, anchors: d.anchors, showOn: d.showOn ?? null };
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
        max_tokens: 1024,
        system: systemPrompt,
        messages,
        tools: ANTHROPIC_TOOLS,
        temperature: 0.2,
      }),
    }, signal, timeoutMs);

    const blocks = Array.isArray(data?.content) ? data.content : [];
    if (!blocks.length) throw new Error('Claude ไม่ส่งคำตอบกลับมา');
    messages.push({ role: 'assistant', content: blocks });

    const calls = blocks.filter((b) => b?.type === 'tool_use');
    if (!calls.length) {
      return blocks.filter((b) => b?.type === 'text').map((b) => b.text).filter(Boolean).join('\n').trim();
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
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.timeoutMs]
 */
export async function runQuantAgent({ userMessage, history = [], chartInfo, config, onStep, onPhase, signal, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const provider = config?.provider in PROVIDERS ? config.provider : 'gemini';
  const def = PROVIDERS[provider];
  const apiKey = (config?.keys?.[provider] ?? '').trim();
  if (!apiKey) throw new Error(`กรุณากรอก API Key ของ ${def.label} ในเมนูตั้งค่า (⚙) ก่อนใช้งาน`);
  const model = (config?.models?.[provider] ?? '').trim() || def.defaultModel;

  let aiDrawingCount = 0;
  try { aiDrawingCount = listAiDrawings().length; } catch { /* workspace not ready */ }

  const activeSymbol = chartInfo?.symbol ?? 'unknown';
  const activeTf = String(chartInfo?.timeframe ?? '15');
  const systemPrompt = buildSystemPrompt({ symbol: activeSymbol, timeframe: activeTf, aiDrawingCount });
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
    ctx: { activeSymbol, activeTf },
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
