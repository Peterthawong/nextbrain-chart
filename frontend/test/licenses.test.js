import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { packageDir, packageNotice } from '../thirdPartyLicenses.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

describe('third-party licences', () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nbc-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('finds the package a module belongs to', () => {
    expect(packageDir('/app/node_modules/@luxalgo/vela/dist/index.js?v=1')).toBe('/app/node_modules/@luxalgo/vela');
    expect(packageDir('/app/node_modules/a/node_modules/b/index.js')).toBe('/app/node_modules/a/node_modules/b');
    expect(packageDir('/app/src/main.js')).toBe(null);
  });

  it('refuses a package without a licence file', () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'mystery', version: '1.0.0' }));
    expect(() => packageNotice(dir)).toThrow(/mystery@1\.0\.0 has no licence file/);
  });

  it('ships the page and the full texts of what is in the bundle', async () => {
    await build({ root, logLevel: 'silent', build: { outDir: dir, emptyOutDir: true } });
    const text = readFileSync(join(dir, 'licenses/third-party.txt'), 'utf8');
    expect(text).toContain(read('node_modules/@luxalgo/vela/NOTICE').trim());
    expect(text).toContain(read('node_modules/@luxalgo/vela/LICENSE').trim());
    expect(text).not.toMatch(/^vitest /m); // tools we only build and test with are not part of the site
    expect(readFileSync(join(dir, 'licenses/index.html'), 'utf8')).toContain('href="/licenses/third-party.txt"');
  }, 60_000);

  it('is linked from the home page, and the Vela mark on the chart stays on', () => {
    expect(read('src/legalFooter.js')).toContain("href: '/licenses'");
    const source = readdirSync(join(root, 'src')).map((file) => read(`src/${file}`)).join('\n');
    expect(source).not.toMatch(/attribution['"]?\s*[,:]\s*(false|!1|0)\b/);
  });
});
