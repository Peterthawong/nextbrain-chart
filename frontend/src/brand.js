/**
 * Shared Next Brain logo image (/logo.png) used in the top bar, Quant Panel, and favicon.
 */
export function createLogoMark(size = 20) {
  const img = document.createElement('img');
  img.className = 'nbc-logo-mark';
  img.src = '/logo.png';
  img.alt = 'Next Brain';
  img.width = size;
  img.height = size;
  img.decoding = 'async';
  const radius = Math.max(4, Math.round(size * 0.16));
  img.style.cssText = `display:block;width:${size}px;height:${size}px;flex-shrink:0;object-fit:contain;border-radius:${radius}px;`;
  return img;
}
