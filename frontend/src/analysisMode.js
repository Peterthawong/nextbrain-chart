/**
 * Analysis mode preference (SMC default / ICT Pro).
 * Stored in localStorage `nextbrain.analysisMode`; defaults to 'smc'.
 */
export const ANALYSIS_MODE_KEY = 'nextbrain.analysisMode';

export const ANALYSIS_MODES = {
  smc: {
    id: 'smc',
    label: 'SMC',
    title: 'SMC (Smart Money Concepts) — ค่าเริ่มต้น',
    description: 'ศัพท์ต้นฉบับ + คำอธิบายไทย: BOS, CHoCH, Liquidity Sweep, Order Block, FVG',
    glossary: [
      ['BOS (Break of Structure)', 'ทำโครงสร้างต่อเนื่อง'],
      ['CHoCH (Change of Character)', 'สัญญาณเปลี่ยนโครงสร้าง'],
      ['Liquidity Sweep', 'กวาดสภาพคล่องแล้วดึงกลับ'],
      ['Order Block (OB)', 'โซนรอรับ/ต้านราคา'],
      ['FVG (Fair Value Gap)', 'ช่องว่างราคา'],
    ],
  },
  ict: {
    id: 'ict',
    label: 'ICT (Pro)',
    title: 'ICT (Pro) — วิเคราะห์เชิงลึกสาย ICT',
    description: 'BSL/SSL Sweep · MSS · FVG & IFVG · Opening Range 09:30–09:45 ET · PDH/PDL',
    glossary: [
      ['Buyside / Sellside Liquidity Sweep', 'กวาดสภาพคล่องฝั่งซื้อ/ขาย'],
      ['Market Structure Shift (MSS)', 'เปลี่ยนโครงสร้างหลังกวาดสภาพคล่อง'],
      ['FVG & Invert FVG (IFVG)', 'ช่องว่างราคาและการกลับบทบาท'],
      ['Opening Range / NY Equity Open', '09:30–09:45 ET'],
      ['Previous Day High / Low (PDH/PDL)', 'ไฮ/โลว์วันก่อนหน้า'],
    ],
  },
};

export function getAnalysisMode() {
  try {
    const saved = localStorage.getItem(ANALYSIS_MODE_KEY);
    return saved in ANALYSIS_MODES ? saved : 'smc';
  } catch {
    return 'smc';
  }
}

export function setAnalysisMode(mode) {
  const next = mode in ANALYSIS_MODES ? mode : 'smc';
  try { localStorage.setItem(ANALYSIS_MODE_KEY, next); } catch { /* storage unavailable */ }
  return next;
}

/**
 * Two-step workflow:
 *   structure  = Step 1 Structure Analysis (draw structure/zones only, NO Position Box)
 *   trade_plan = Step 2 Execution Plan (draw LONG/SHORT Entry/SL/TP/R:R position box)
 */
export const ANALYSIS_STEPS = {
  structure: { id: 'structure', label: 'Step 1 · Structure Analysis' },
  trade_plan: { id: 'trade_plan', label: 'Step 2 · Execution Plan (Trade Plan)' },
};

/** True only when the user explicitly asks for a trade plan / Entry-SL-TP-R:R box. */
export function detectTradePlanIntent(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (/(ห้าม|ไม่ต้อง|ไม่ต้องการ|อย่า)\s*(วางแผน|วาด)?\s*(แผน|กล่อง)?\s*(เทรด|แผนเทรด|position)/i.test(s)) return false;
  return /วางแผน(?:เข้า)?เทรด|วางแผน\s*(long|short|buy|sell)|ขอแผน(?:เข้า)?เทรด|แผน(?:เข้า)?เทรด|สร้างแผนเทรด|trade\s*plan|position\s*box|กล่องแผนเทรด|risk\s*[:/]?\s*reward|\br\s*:\s*r\b|\b(long|short)\b[\s\S]*\b(entry|sl|tp)\b|\b(entry|sl|tp)\b[\s\S]*\b(entry|sl|tp)\b/i.test(s);
}
