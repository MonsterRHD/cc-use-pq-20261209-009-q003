import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger, emptyLedger } from '../ledger/store.js';
import { acceptReading } from '../meters/readings.js';
import { loadSample, sampleDay as day } from '../service/sample.js';

const fixed = () => new Date('2026-12-09T04:14:00.000Z');

async function setup(t, options) {
  const directory = await mkdtemp(join(tmpdir(), 'green-ledger-'));
  const file = join(directory, 'book.json');
  const ledger = await openLedger(file, { clock: fixed, ...options });
  t.after(async () => {
    await ledger.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, file, ledger };
}

function request(operation, overrides) {
  return {
    operation, account: 'DATA', revision: 1, day, document: 'DATA-CERT-1',
    load: Array(24).fill(53), comment: '入库测试', ...overrides,
  };
}

function write(ledger, body, action = 'intake') {
  return ledger.write(action, body, (state, at) => acceptReading(state, body, at));
}

test('相同办理编号乱序重试，跨重启仍只入账一次', async t => {
  const { file, ledger } = await setup(t);
  const original = request('INTAKE-01');
  const first = await write(ledger, original);
  assert.equal(first.sequence, 1);
  assert.equal(first.replayed, false);
  assert.equal(first.value.reading.at, fixed().toISOString());
  first.value.reading.load[0] = 0;

  const reordered = Object.fromEntries(Object.entries(original).reverse());
  const second = await write(ledger, reordered);
  assert.equal(second.sequence, 1);
  assert.equal(second.replayed, true);
  assert.equal(second.value.reading.load[0], 53);

  await assert.rejects(write(ledger, { ...original, comment: '更改同一操作' }), { code: 'operation-conflict' });
  await assert.rejects(write(ledger, original, 'another-route'), { code: 'operation-conflict' });
  await ledger.close();
  const restarted = await openLedger(file, { bootstrap: () => assert.fail('应重用旧账本') });
  try {
    assert.deepEqual(await write(restarted, original), second);
    assert.equal(restarted.read(state => Object.keys(state.operations)).length, 1);
    assert.equal(restarted.read(state => state.readings['DATA/' + day]).length, 1);
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(parsed.sequence, 1);
  } finally {
    await restarted.close();
  }
});

test('并发重复和迟报的序号与在先提交一致', async t => {
  const { ledger } = await setup(t);
  const recent = request('ADD-02', { revision: 2, document: 'DATA-CERT-2' });
  const [a, b, c] = await Promise.all([
    write(ledger, recent),
    write(ledger, request('ADD-01')),
    write(ledger, recent),
  ]);
  assert.deepEqual([a.sequence, b.sequence, c.sequence], [1, 2, 1]);
  assert.equal(a.value.outcome, 'current');
  assert.equal(b.value.outcome, 'late');
  assert.equal(b.value.current, 2);
  assert.equal(c.replayed, true);
  assert.deepEqual(ledger.read(state => state.readings['DATA/' + day].map(row => row.revision)), [1, 2]);
});

test('落盘故障不会公开工作副本或消耗办理编号', async t => {
  const { file, ledger } = await setup(t);
  const backup = file + '.backup';
  await rename(file, backup);
  await mkdir(file);
  const submission = request('RETRY-01');
  await assert.rejects(write(ledger, submission));
  assert.deepEqual(ledger.read(state => state), emptyLedger());
  await rm(file, { recursive: true });
  await rename(backup, file);
  const retry = await write(ledger, submission);
  assert.equal(retry.sequence, 1);
  assert.equal(retry.replayed, false);
});

test('一处办理失败后继续处理，失败请求不生成回执', async t => {
  const { ledger } = await setup(t);
  const first = request('FAIL-01', { load: [5] });
  await assert.rejects(write(ledger, first), { code: 'slots' });
  const result = await write(ledger, request('FAIL-01'));
  assert.equal(result.sequence, 1);
  assert.equal(result.replayed, false);
  const snapshot = ledger.read(state => state);
  assert.equal(snapshot.readings['DATA/' + day].length, 1);
  assert.equal(Object.keys(snapshot.operations).length, 1);
});

test('仅允许一个进程打开账本，拒绝损坏资料并释放失败打开所持锁', async t => {
  const { file, ledger } = await setup(t, { bootstrap: loadSample });
  await assert.rejects(openLedger(file), /已被另一个实例打开/);
  await ledger.close();
  const complete = await readFile(file, 'utf8');
  const corrupt = JSON.parse(complete);
  corrupt.sequence = 1;
  await writeFile(file, JSON.stringify(corrupt));
  await assert.rejects(openLedger(file), /序号断链/);
  await writeFile(file, '{"incomplete":');
  await assert.rejects(openLedger(file), SyntaxError);
  await writeFile(file, complete);
  const restored = await openLedger(file);
  try {
    assert.equal(restored.read(state => state.schema), 1);
    assert.ok(restored.read(state => state.certificates['MILL/' + day]).length);
  } finally {
    await restored.close();
  }
});
