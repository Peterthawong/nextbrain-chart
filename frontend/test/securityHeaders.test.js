import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { contentSecurityPolicy, securityHeaders } from '../securityHeaders.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const directive = (policy, name) => policy.split('; ').find((d) => d.startsWith(`${name} `)).split(' ').slice(1);

describe('content security policy', () => {
  it('only runs our own scripts', () => {
    expect(directive(contentSecurityPolicy(), 'script-src')).toEqual(["'self'"]);
  });

  it('allows every address the source code calls', () => {
    const allowed = directive(contentSecurityPolicy(), 'connect-src');
    const files = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f !== 'ctraderAuth.js'); // not mounted
    const used = new Set(files.flatMap((f) => read(`../src/${f}`).match(/(?:https|wss):\/\/[a-z0-9.-]+\.[a-z]+/g) ?? []));
    expect(used.size).toBeGreaterThan(8);
    used.delete('https://accounts.google.com'); // the visitor goes there; no script or request does
    expect([...used].filter((url) => !allowed.includes(url))).toEqual([]);
  });

  it('allows the addresses of the Vela providers in use', () => {
    const policy = contentSecurityPolicy();
    const allowed = [...directive(policy, 'connect-src'), ...directive(policy, 'img-src')];
    for (const name of ['binance', 'hyperliquid']) {
      const code = read(`../node_modules/@luxalgo/vela/dist/providers/${name}.js`);
      const used = new Set(code.match(/(?:https|wss):\/\/[a-z0-9.-]+\.[a-z]+(?::\d+)?/g));
      expect(used.size).toBeGreaterThan(1);
      expect([...used].filter((url) => !allowed.includes(url))).toEqual([]);
    }
  });

  it('adds the backend by origin, and refuses a malformed address', () => {
    expect(directive(contentSecurityPolicy({ apiBase: 'https://api.example.test/api/' }), 'connect-src'))
      .toContain('https://api.example.test');
    expect(() => contentSecurityPolicy({ apiBase: 'api.example.test' })).toThrow();
  });

  it('reports by default and blocks only when asked', () => {
    expect(Object.keys(securityHeaders())[0]).toBe('Content-Security-Policy-Report-Only');
    expect(Object.keys(securityHeaders({ enforce: true }))[0]).toBe('Content-Security-Policy');
  });
});

describe('production build', () => {
  const nodeEnv = process.env.NODE_ENV;
  beforeEach(() => { process.env.NODE_ENV = 'production'; });
  afterEach(() => { process.env.NODE_ENV = nodeEnv; vi.unstubAllEnvs(); });

  it('ships the headers and leaves the console helpers out', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    const { output } = await build({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'silent', build: { write: false } });
    const headers = output.find((f) => f.fileName === '_headers').source;
    expect(headers.startsWith('/*\n  Content-Security-Policy-Report-Only: ')).toBe(true);
    expect(headers).toContain('https://api.example.test');
    expect(Math.max(...headers.split('\n').map((l) => l.length))).toBeLessThan(2000); // Cloudflare Pages limit

    const code = output.filter((f) => f.type === 'chunk').map((f) => f.code).join('\n');
    expect(code).not.toContain('__testAiTools');
    expect(code).not.toContain('window.ws=');
  }, 60_000);
});
