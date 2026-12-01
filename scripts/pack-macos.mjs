#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [assets, output] = process.argv.slice(2);
if (!assets || !output) throw new Error('Usage: node scripts/pack-macos.mjs VERIFIED_ASSET_DIR OUTPUT_DIR');
const version = '0.3.0-macos.1';
const desktopAsset = 'agent-desktop-v1.4.0-aarch64-apple-darwin.tar.gz';
const browserAsset = 'agent-browser-darwin-arm64';
const sha256 = {
  [desktopAsset]: '39f611c44c6e1b3619356bc081f535030b3e096df7e8a39994eb9667417a6fb2',
  [browserAsset]: 'bdd665cddefcc61488e0ffe383d7aee33d47b7a6b5b36dc75ae10d1e827826f7',
};
for (const [asset, sha] of Object.entries(sha256)) {
  if (createHash('sha256').update(readFileSync(join(assets, asset))).digest('hex') !== sha) throw new Error(asset + ' failed SHA-256 verification.');
}
const tmp = mkdtempSync(join(tmpdir(), 'pack-slipwing-mac-'));
const pkg = join(tmp, 'package');
try {
  const native = join(pkg, 'native');
  const licenses = join(pkg, 'licenses');
  mkdirSync(native, { recursive: true });
  mkdirSync(licenses);
  for (const name of ['bin', 'lib', 'skills', 'LICENSE']) cpSync(join(root, name), join(pkg, name), { recursive: true });
  execFileSync('/usr/bin/tar', ['-xzf', resolve(assets, desktopAsset), '-C', native]);
  copyFileSync(join(assets, browserAsset), join(native, 'agent-browser'));
  for (const name of ['agent-desktop', 'agent-desktop-macos-helper', 'agent-browser']) chmodSync(join(native, name), 0o755);
  for (const name of ['agent-desktop-LICENSE', 'agent-browser-LICENSE', 'LICENSE-axe-core.txt', 'LICENSE-axe-core-THIRD-PARTY.txt']) {
    copyFileSync(join(assets, 'licenses', name), join(licenses, name));
  }
  writeFileSync(join(pkg, 'NOTICE'), [
    'Slipwing — Copyright 2026 narmi924. Apache-2.0.',
    'This is an independent Apple Silicon preview adapted from https://github.com/narmi924/slipwing on the v0.3.0 source baseline.',
    'The original Windows-specific bundle is not included and is not affected.',
    'This npm package bundles unmodified official Apple Silicon release assets:',
    '- agent-desktop v1.4.0 — https://github.com/vercel-labs/agent-desktop/tree/v1.4.0',
    '- agent-browser v0.45.0 — https://github.com/vercel-labs/agent-browser/tree/v0.45.0',
    'See licenses/ for their licensing and the bundled axe-core notices.',
  ].join('\n') + '\n');
  writeFileSync(join(pkg, 'README.md'), '# Slipwing for Apple Silicon\n\nRequires arm64 Node.js 22+ and Google Chrome. Use `slipwing --help`, `slipwing desktop status`, `slipwing run --api` or `slipwing mcp`.\n');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: 'slipwing-mac', version, description: 'Apple Silicon preview of Slipwing with isolated web and background Accessibility workflows',
    os: ['darwin'], cpu: ['arm64'], engines: { node: '>=22' }, bin: { slipwing: 'bin/workflow.js' }, license: 'Apache-2.0',
  }, null, 2) + '\n');
  writeFileSync(join(pkg, 'bundle.json'), JSON.stringify({
    name: 'Slipwing Mac Preview', version, platform: 'darwin-arm64',
    upstream: {
      'agent-desktop': { repository: 'https://github.com/vercel-labs/agent-desktop', tag: 'v1.4.0', commit: '43d839c169979447d3f2773193fc99e41ee7fcde' },
      'agent-browser': { repository: 'https://github.com/vercel-labs/agent-browser', tag: 'v0.45.0', commit: 'f0a98351ec920bd826b22c98dacf8414f04b9832' },
    },
  }, null, 2) + '\n');
  mkdirSync(output, { recursive: true });
  const result = execFileSync('npm', ['pack', pkg, '--ignore-scripts', '--cache', join(tmp, 'npm-cache'), '--pack-destination', resolve(output), '--silent'], { encoding: 'utf8' }).trim();
  console.log(resolve(output, basename(result)));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
