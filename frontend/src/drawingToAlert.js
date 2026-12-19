/**
 * Vela drawing (SerializedDrawing from chart.drawings.all()) -> POST /api/alerts payload.
 * Supported: hline / hray (anchors[0].price), box (min/max of 2 anchors), fibretracement
 * (props.levels[{ratio,enabled}], props.reverse; level price follows Vela's own levelPrice()).
 * drawing_type is the Vela type, plus ":<ratio>" for a Fib level (e.g. "fibretracement:0.618").
 */
export const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.705, 0.786, 1];
const SUPPORTED = { hline: 'Line', hray: 'Ray', box: 'Box', fibretracement: 'Fib' };

export const isSupported = (d) => d && d.type in SUPPORTED && d.visible !== false && Array.isArray(d.anchors);

/** Price of a Fib level exactly as Vela draws it (reverse=false: ratio 0 sits on the 2nd point). */
export function fibPrice(d, ratio) {
  const [a, b] = d.anchors;
  const reverse = typeof d.props?.reverse === 'boolean' ? d.props.reverse : true; // Vela's readProps default
  return reverse ? a.price + ratio * (b.price - a.price) : b.price + ratio * (a.price - b.price);
}

/** Ratios offered for a Fib: the standard set plus any enabled level of the drawing itself. */
export function fibRatios(d) {
  const own = (d.props?.levels ?? []).filter((l) => l.enabled && Number.isFinite(l.ratio)).map((l) => l.ratio);
  return [...new Set([...FIB_RATIOS, ...own])].sort((x, y) => x - y);
}

export function zoneOf(d) {
  const [a, b] = d.anchors;
  return { zone_low: Math.min(a.price, b.price), zone_high: Math.max(a.price, b.price) };
}

/** Short description for the picker list. */
export function describeDrawing(d) {
  const note = d.text?.value ? ` — ${d.text.value}` : '';
  if (d.type === 'box') { const z = zoneOf(d); return `[Box] ${z.zone_low} – ${z.zone_high}${note}`; }
  if (d.type === 'fibretracement') {
    const r = (x) => +x.toFixed(5);
    return `[Fib] ${r(fibPrice(d, 0))} → ${r(fibPrice(d, 1))}${note}`;
  }
  return `[${SUPPORTED[d.type]}] ${d.anchors[0].price}${note}`;
}

/**
 * @param d       drawing
 * @param symbol  bare ticker (no provider prefix)
 * @param last    latest price (or null)
 * @param opts    { ratio } for Fib
 * @param cond    optional user override for line/fib conditions
 */
export function drawingToAlert(d, symbol, last, { ratio = 0.5, condition } = {}) {
  const base = { symbol, note: d.text?.value ?? '', drawing_id: d.id };
  if (d.type === 'box') return { ...base, ...zoneOf(d), condition: 'enters_zone', drawing_type: 'box' };
  const price = d.type === 'fibretracement' ? fibPrice(d, ratio) : d.anchors[0].price;
  const auto = last != null && price < last ? 'crosses_below' : 'crosses_above'; // line above price -> wait for a cross up
  return {
    ...base, price: +price.toFixed(8), condition: condition ?? auto,
    drawing_type: d.type === 'fibretracement' ? `fibretracement:${ratio}` : d.type,
  };
}

/** Tag shown beside an alert that came from a drawing: [Line] [Ray] [Box] [Fib 0.618] */
export function drawingTag(a) {
  if (!a.drawing_type) return '';
  const [t, r] = a.drawing_type.split(':');
  return t === 'fibretracement' ? `[Fib${r ? ' ' + r : ''}]` : `[${SUPPORTED[t] ?? t}]`;
}
