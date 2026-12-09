import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../release/build.js';

test('从实际输出核对拆包入口、懒加载路径和整包基准', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'green-bundle-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const splitDirectory = join(directory, 'split');
  const fullDirectory = join(directory, 'full');

  const split = await build({ mode: 'split', directory: splitDirectory });
  const full = await build({ mode: 'full', directory: fullDirectory });
  const entry = split.bundles.find(file => file.entry);
  assert.ok(entry);
  assert.equal(full.bundles.length, 1);
  assert.equal(full.bundles[0].dynamic.length, 0);
  assert.ok(entry.bytes < full.bundles[0].bytes);
  assert.ok(entry.gzip < full.bundles[0].gzip);

  const disk = JSON.parse(await readFile(join(splitDirectory, 'manifest.json'), 'utf8'));
  assert.deepEqual(disk, split);
  const nameMap = new Map(split.bundles.map(script => [script.name, script]));
  for (const work of ['history', 'trace', 'preview', 'purchase', 'meter']) {
    const chunk = nameMap.get(work);
    assert.ok(chunk?.path);
    assert.equal(chunk.entry, false);
    assert.ok(entry.dynamic.includes(chunk.path));
    assert.equal((await stat(join(splitDirectory, chunk.path))).size, chunk.bytes);
  }

  const html = await readFile(join(splitDirectory, 'index.html'), 'utf8');
  assert.ok(html.includes('src="' + entry.path + '"'));
  assert.ok(!html.includes('src="/ENTRY"'));
  assert.ok(!html.includes(nameMap.get('trace').path));
  await assert.rejects(build({ mode: 'unrecognized', directory }), /构建版本/);
});
