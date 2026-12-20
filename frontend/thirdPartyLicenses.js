/**
 * Writes `licenses/third-party.txt` at build time: the licence and NOTICE of every npm package that
 * ends up in the site. Vela's NOTICE asks for a readable copy with every distribution, and the MIT
 * packages it brings along ask for theirs. The /licenses page links to the file.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LEGAL_FILE = /^(licen[cs]e|notice|copying)([.-].*)?$/i;

/** Folder of the npm package a module came from, or null for our own code. */
export function packageDir(moduleId) {
  const path = moduleId.replace(/^\0+/, '').split('?')[0].replaceAll('\\', '/');
  const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path);
  return match ? match[1] : null;
}

/** One package's name, version and legal texts. A package without any stops the build. */
export function packageNotice(dir) {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const files = readdirSync(dir).filter((file) => LEGAL_FILE.test(file)).sort();
  if (!files.length) throw new Error(`${name}@${version} has no licence file; check its terms before shipping it`);
  const texts = files.map((file) => readFileSync(join(dir, file), 'utf8').trim());
  return { name, text: [`${name} ${version} (${license})`, ...texts].join('\n\n') };
}

export function thirdPartyText(dirs) {
  const line = '='.repeat(78);
  return `${[...new Set(dirs)].map(packageNotice)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ text }) => `${line}\n${text}\n`).join('\n')}`;
}

export function thirdPartyLicensesPlugin() {
  return {
    name: 'nextbrain-third-party-licenses',
    apply: 'build',
    generateBundle() {
      const dirs = [...this.getModuleIds()].map(packageDir).filter((dir) => dir && existsSync(join(dir, 'package.json')));
      this.emitFile({ type: 'asset', fileName: 'licenses/third-party.txt', source: thirdPartyText(dirs) });
    },
  };
}
