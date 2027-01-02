import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { commands, CONFIG, left, prepare, project, ready, run } from './real-docker.ts';
import { pack } from '../../core/sandbox/tar.ts';

describe.skipIf(!ready)('packages in the sandbox', { timeout: 120_000 }, () => {
  prepare();

  test('installs packages from the registry only, without running their scripts, and reuses them', async () => {
    const lock = (resolved: string) => ({
      name: 'x', version: '1.0.0', lockfileVersion: 3,
      packages: {
        '': { name: 'x', version: '1.0.0', dependencies: { 'is-number': '7.0.0' }, hasInstallScript: true },
        'node_modules/is-number': { version: '7.0.0', resolved, integrity: 'sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==' },
      },
    });
    const json = { name: 'x', version: '1.0.0', dependencies: { 'is-number': '7.0.0' }, scripts: { postinstall: 'echo ran > /work/ran.txt', test: 'test ! -e ran.txt && node -p "require(\'is-number\')(5)"' } };
    const good = project({ ...commands, 'package.json': json, 'package-lock.json': lock('https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz') });
    await expect(run(good.harness)).resolves.toMatchObject({ status: 'passed', output: expect.stringContaining('true') });
    await expect(run(good.harness)).resolves.toMatchObject({ status: 'passed' });
    expect(good.harness.events.read({ type: 'sandbox.packages-installed' })).toHaveLength(1);
    expect(left(good.harness)).toBe('');
    // The same file exists there, so only the gate can be the reason.
    const bad = project({ ...commands, 'package.json': json, 'package-lock.json': lock('https://registry.yarnpkg.com/is-number/-/is-number-7.0.0.tgz') });
    await expect(run(bad.harness)).rejects.toThrow(/installing the packages failed[^]*403/);
    expect(left(bad.harness)).toBe('');
  });

  test('uses another registry when it is set', async () => {
    const { harness } = project({
      ...commands, 'package.json': { name: 'x', version: '1.0.0', dependencies: { 'is-number': '7.0.0' }, scripts: { test: 'node -p "require(\'is-number\')(5)"' } },
      'package-lock.json': {
        name: 'x', version: '1.0.0', lockfileVersion: 3,
        packages: {
          '': { name: 'x', version: '1.0.0', dependencies: { 'is-number': '7.0.0' } },
          'node_modules/is-number': { version: '7.0.0', resolved: 'https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz', integrity: 'sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==' },
        },
      },
    }, { sandbox: { ...CONFIG.sandbox, registry: 'registry.yarnpkg.com' } });
    await expect(run(harness)).resolves.toMatchObject({ status: 'passed', output: expect.stringContaining('true') });
  });

  test('installs packages that the project keeps as archives', async () => {
    const archive = gzipSync(pack([
      { path: 'package/package.json', kind: 'file', content: Buffer.from('{"name":"v","version":"1.0.0"}') },
      { path: 'package/index.js', kind: 'file', content: Buffer.from('module.exports = "ARCHIVE HERE";') },
    ]));
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    const json = { name: 'x', version: '1.0.0', dependencies: { v: 'file:vendor/v.tgz' }, scripts: { test: 'node -p "require(\'v\')"' } };
    const npm = project({
      ...commands, 'vendor/v.tgz': archive, 'package.json': json,
      'package-lock.json': {
        name: 'x', version: '1.0.0', lockfileVersion: 3,
        packages: { '': { name: 'x', version: '1.0.0', dependencies: json.dependencies }, 'node_modules/v': { version: '1.0.0', resolved: 'file:vendor/v.tgz', integrity } },
      },
    });
    const pnpm = project({
      ...commands, 'vendor/v.tgz': archive, 'package.json': { ...json, packageManager: 'pnpm@9.15.0' },
      'pnpm-lock.yaml': `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      v:
        specifier: file:vendor/v.tgz
        version: file:vendor/v.tgz

packages:

  v@file:vendor/v.tgz:
    resolution: {integrity: ${integrity}, tarball: file:vendor/v.tgz}
    version: 1.0.0

snapshots:

  v@file:vendor/v.tgz: {}
`,
    });
    for (const result of await Promise.all([run(npm.harness), run(pnpm.harness)])) {
      expect(result).toMatchObject({ status: 'passed', output: expect.stringContaining('ARCHIVE HERE') });
    }
  });

  test('links the commands of a workspace, and the files of packages inside the project', async () => {
    const npm = project({
      ...commands, 'package.json': { name: 'x', workspaces: ['tool'], dependencies: { tool: '1.0.0' }, scripts: { test: 'mytool' } },
      'tool/package.json': { name: 'tool', version: '1.0.0', bin: { mytool: 'run.js' } }, 'tool/run.js': '#!/usr/bin/env node\nconsole.log("TOOL RAN")\n',
      'package-lock.json': {
        name: 'x', lockfileVersion: 3,
        packages: {
          '': { name: 'x', workspaces: ['tool'], dependencies: { tool: '1.0.0' } },
          'node_modules/tool': { resolved: 'tool', link: true }, tool: { version: '1.0.0', bin: { mytool: 'run.js' } },
        },
      },
    });
    const pnpm = project({
      ...commands, 'package.json': { name: 'x', packageManager: 'pnpm@9.15.0', dependencies: { lib: 'file:./vendor/lib' }, scripts: { test: 'node -p "require(\'lib\')"' } },
      'vendor/lib/package.json': { name: 'lib', version: '1.0.0' }, 'vendor/lib/index.js': 'module.exports = "LIB HERE";\n',
      'pnpm-lock.yaml': `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      lib:
        specifier: file:./vendor/lib
        version: file:vendor/lib

packages:

  lib@file:vendor/lib:
    resolution: {directory: vendor/lib, type: directory}

snapshots:

  lib@file:vendor/lib: {}
`,
    });
    const [first, second] = await Promise.all([run(npm.harness), run(pnpm.harness)]);
    expect(first).toMatchObject({ status: 'passed', output: expect.stringContaining('TOOL RAN') });
    expect(second).toMatchObject({ status: 'passed', output: expect.stringContaining('LIB HERE') });
  });
});
