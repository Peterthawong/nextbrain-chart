/**
 * Bar replay: rewind the chart to a past bar, then reveal what followed bar by bar or on a timer.
 * Vela owns the replay itself (`ws.replay`); this file is the button, the bar of controls, and the
 * rules that keep the future off the screen:
 * - zones drawn by the engine or the AI before the replay are hidden while it runs, on screen only,
 *   so nothing is written to the saved drawings. The user's own lines and plan boxes stay.
 * - aiTools.getCandles() returns nothing past the replay's bar, and analysis is refused (refuseDuringReplay).
 */
import { hideAiZones, showAiZones } from './aiTools.js';
import { tfToMs } from './marketData.js';
import { getTopBarSlot } from './topBar.js';

export const MAX_BARS_BACK = 20_000; // older bars come a page at a time; this keeps a start to about 20 requests
const SPEEDS = [['0.5x', 2000], ['1x', 1000], ['2x', 500], ['5x', 200], ['10x', 100]];
const DRAWING_EVENTS = ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:history', 'drawing:replaced'];

const CSS = `
.nbc-replay-bar{position:fixed;left:0;right:0;bottom:var(--nbc-footer-h,26px);z-index:58;display:none;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;padding:6px 8px;background:#0b0e14;border-top:1px solid #1e2536;font:12px/1.35 system-ui,-apple-system,sans-serif;color:#cbd5e1}
body.nbc-replay-open.nbc-has-topbar.nbc-has-legal-footer #app{height:calc(100% - var(--nbc-topbar-h) - var(--nbc-footer-h) - var(--nbc-replay-h,0px))}
@media (min-width:960px){body.nbq-open .nbc-replay-bar{left:340px}}
.nbc-replay-bar.open{display:flex}
.nbc-replay-bar button,.nbc-replay-bar select,.nbc-replay-bar input{height:30px;padding:0 9px;background:#1e2536;color:#e2e8f0;border:1px solid #2a3142;border-radius:6px;font:inherit}
.nbc-replay-bar button{cursor:pointer;white-space:nowrap}
.nbc-replay-bar button:hover:not(:disabled){background:#293349}
.nbc-replay-bar button:disabled{opacity:.45;cursor:default}
.nbc-replay-bar button.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.nbc-replay-bar input{color-scheme:dark}
.nbc-replay-time{white-space:nowrap;font-variant-numeric:tabular-nums}
.nbc-replay-note{font-size:11px;color:#94a3b8}
.nbc-replay-note:empty{display:none}
@media (max-width:720px){.nbc-replay-btn span,#nbc-clear-ai-btn:disabled{display:none}}
`;

const partsIn = (timeZone) => new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** Epoch ms -> "YYYY-MM-DDTHH:MM" on the chart's clock, as a datetime-local input reads it. */
export function toInputTime(ms, timeZone) {
  return partsIn(timeZone).format(ms).replace(' ', 'T');
}
/** The other way round: what the user typed is a time on the chart's clock. */
export function fromInputTime(text, timeZone) {
  const asUtc = Date.parse(`${text}Z`);
  const offset = (at) => Date.parse(`${toInputTime(at, timeZone)}Z`) - Math.floor(at / 60_000) * 60_000;
  if (!Number.isFinite(asUtc)) return NaN;
  return asUtc - offset(asUtc - offset(asUtc)); // the second look settles times near a clock change
}
const showTime = (ms, timeZone) => new Date(ms).toLocaleString('th-TH-u-ca-gregory', { timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Why a replay cannot start at `from`, or null when it can. */
export function startProblem(from, { last, timeframe, timeZone }) {
  if (!Number.isFinite(from)) return 'เลือกวันและเวลาก่อนครับ';
  if (from >= last) return 'เลือกเวลาก่อนแท่งล่าสุดครับ';
  const oldest = last - MAX_BARS_BACK * tfToMs(timeframe);
  if (from < oldest) return `กราฟนี้ย้อนได้ถึง ${showTime(oldest, timeZone)} ถ้าต้องการไกลกว่านี้ ให้ใช้ Timeframe ใหญ่ขึ้น`;
  return null;
}

export function mountReplay(ws) {
  document.head.append(Object.assign(document.createElement('style'), { id: 'nbc-replay-css', textContent: CSS }));
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const button = (text, onclick, props) => el('button', { type: 'button', textContent: text, onclick, ...props });

  const openBtn = el('button', { type: 'button', className: 'nbc-top-btn nbc-replay-btn', title: 'ย้อนกราฟแล้วเดินทีละแท่ง (Replay)' },
    '⏪', el('span', { textContent: 'Replay' }));
  openBtn.setAttribute('aria-label', 'Replay ย้อนกราฟ');
  getTopBarSlot().prepend(openBtn);

  // ---- Choosing where to start
  const dateInput = el('input', { type: 'datetime-local' });
  dateInput.setAttribute('aria-label', 'วันและเวลาที่จะเริ่ม');
  const pickRow = [
    el('span', { textContent: 'คลิกแท่งที่จะเริ่ม หรือเลือกเวลา' }), dateInput,
    button('เริ่ม', () => start(fromInputTime(dateInput.value, zone())), { className: 'primary' }),
  ];
  // ---- Running
  const playBtn = button('▶ เล่น', () => (ws.replay.state.playing ? ws.replay.pause() : ws.replay.play(Number(speed.value))), { className: 'primary' });
  const stepBtn = button('ทีละแท่ง ›', () => { ws.replay.pause(); ws.replay.step(); });
  const speed = el('select', { onchange: () => { if (ws.replay.state.playing) ws.replay.play(Number(speed.value)); } },
    ...SPEEDS.map(([textContent, value]) => el('option', { textContent, value })));
  speed.value = '1000';
  speed.setAttribute('aria-label', 'ความเร็ว');
  const time = el('span', { className: 'nbc-replay-time' });
  const runRow = [playBtn, stepBtn, speed, time, button('เลือกจุดใหม่', () => setMode('pick'))];

  const exitBtn = button('ออก', () => exit());
  const note = el('div', { className: 'nbc-replay-note' });
  note.setAttribute('role', 'status');
  const bar = el('div', { className: 'nbc-replay-bar' }, ...pickRow, ...runRow, exitBtn, note);
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'ควบคุม Replay');
  document.body.append(bar);

  // The chart gives up the height of the bar, so the bar covers neither the time axis nor the Vela mark.
  new ResizeObserver(() => document.documentElement.style.setProperty('--nbc-replay-h', `${bar.offsetHeight}px`)).observe(bar);
  const zone = () => ws.active.chart.renderer.get('timezone') || 'UTC';

  let mode = 'off'; // off | pick | loading | run
  let cancelPick = null;

  function setMode(next) {
    mode = next;
    cancelPick?.();
    cancelPick = null;
    bar.classList.toggle('open', next !== 'off');
    document.body.classList.toggle('nbc-replay-open', next !== 'off');
    openBtn.classList.toggle('active', next !== 'off');
    for (const node of pickRow) node.hidden = next !== 'pick';
    for (const node of runRow) node.hidden = next !== 'run';
    note.textContent = '';
    if (next === 'pick') { ws.replay.pause(); pick(); }
    if (next === 'loading') note.textContent = 'กำลังโหลดกราฟย้อนหลัง...';
    if (next === 'run') { note.textContent = 'การแจ้งเตือนราคายังใช้ราคาตลาดจริง'; refresh(); }
  }

  function pick() {
    const { bounds, state } = ws.replay;
    if (bounds) dateInput.value = toInputTime(state.cursorTime ?? bounds.first + (bounds.last - bounds.first) / 2, zone());
    const offs = ws.cells().map(({ id, chart }) => {
      chart.renderer.set({ crosshairOverride: { horizontal: false, shadeRight: { color: 'rgba(0,0,0,.4)' } }, drawingsInteractive: false });
      const off = chart.renderer.onClick(({ time: at }) => { if (at != null) start(at, id); });
      return () => { off(); chart.renderer.set({ crosshairOverride: null, drawingsInteractive: true }); };
    });
    cancelPick = () => offs.forEach((off) => off());
  }

  async function start(from, cell) {
    const { chart } = cell ? ws.cell(cell) : ws.active;
    const { bounds } = chart.replay;
    const problem = bounds ? startProblem(from, { last: bounds.last, timeframe: chart.market.timeframe, timeZone: zone() }) : 'กราฟยังโหลดไม่เสร็จ รอสักครู่ครับ';
    if (problem) { note.textContent = problem; return; }
    setMode('loading');
    try {
      await ws.replay.start({ from, cell });
    } catch (err) {
      console.warn('[replay] start failed', err?.message || err);
      if (mode === 'loading') { setMode('pick'); note.textContent = 'โหลดกราฟย้อนหลังไม่สำเร็จ ลองใหม่อีกครั้งครับ'; }
    }
  }

  function exit() {
    ws.replay.stop();
    setMode('off');
  }

  function refresh() {
    if (mode !== 'run') return;
    const { playing, cursorTime, remaining } = ws.replay.state;
    playBtn.textContent = playing ? '⏸ พัก' : '▶ เล่น';
    time.textContent = cursorTime == null ? 'กำลังโหลด...' : `${showTime(cursorTime, zone())} · เหลือ ${remaining.toLocaleString('en-US')} แท่ง`;
  }

  // ---- Zones computed from bars the replay hides
  function hideZones() {
    if (!ws.replay.state.active) return;
    for (const { id } of ws.cells()) hideAiZones(id);
  }
  const showZones = () => { for (const { id } of ws.cells()) showAiZones(id); };
  const watchCell = (cell) => { for (const name of DRAWING_EVENTS) cell.chart.on(name, hideZones); };
  ws.cells().forEach(watchCell);
  ws.on('cell:created', ({ id }) => watchCell(ws.cell(id)));

  ws.replay.on('replay:start', ({ clamped, cursorTime }) => {
    hideZones();
    setMode('run');
    if (clamped) note.textContent = `ข้อมูลย้อนไปไม่ถึงเวลาที่เลือก จึงเริ่มที่ ${showTime(cursorTime, zone())}`;
  });
  ws.replay.on('replay:step', () => { hideZones(); refresh(); });
  ws.replay.on('replay:play', refresh);
  ws.replay.on('replay:pause', refresh);
  ws.replay.on('replay:end', ({ reason }) => {
    showZones();
    setMode('off');
    if (reason === 'finished') ws.toast('Replay ถึงแท่งล่าสุดแล้ว กลับมาราคาปัจจุบัน');
  });

  openBtn.onclick = () => (mode === 'off' ? setMode('pick') : exit());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && mode === 'pick' && !ws.replay.state.active) setMode('off'); });
}
