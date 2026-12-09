import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.js';
import { sampleDay as day } from '../service/sample.js';

async function setup(t, options) {
  const directory = await mkdtemp(join(tmpdir(), 'green-http-'));
  const publicDir = join(directory, 'public');
  await mkdir(publicDir);
  const file = join(directory, 'ledger.json');
  const server = await start({ file, directory: publicDir, ...options });
  t.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function request(path, settings) {
    const response = await fetch(server.endpoint + path, settings);
    return {
      status: response.status,
      data: await response.json(),
      cache: response.headers.get('cache-control'),
    };
  }

  return {
    publicDir, endpoint: server.endpoint,
    async read(name, fields = {}) {
      return request('/api/' + name + '?' + new URLSearchParams({ day, account: 'MILL', park: 'LIN', ...fields }));
    },
    async post(name, body) {
      return request('/api/' + name, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ day, account: 'MILL', ...body }),
      });
    },
  };
}

test('更正、份额再分配和历史回查通过 HTTP 形成同一次业务链', async t => {
  const api = await setup(t);
  const original = await api.read('certificate');
  assert.equal(original.status, 200);
  assert.equal(original.data.state, 'review');
  assert.equal(original.data.packet.reading.document, 'M-MILL-09');
  const prior = await api.read('preview', { account: 'DATA' });
  const before = await api.read('reconciliation');
  assert.equal(before.data.totals.underReview, original.data.packet.covered);

  const plan = await api.read('preview');
  assert.equal(plan.data.reading.revision, 2);
  assert.equal(plan.data.hours.length, 24);
  assert.equal(plan.cache, 'no-store');
  const posted = { operation: 'SIGN-02', expected: 1, actor: 'ZHAO', fingerprint: plan.data.fingerprint, note: '同意重签' };
  const signed = await api.post('certificate', posted);
  assert.equal(signed.status, 201);
  assert.equal(signed.data.value.version, 2);
  const replay = await api.post('certificate', posted);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data, { ...signed.data, replayed: true });
  const current = await api.read('certificate');
  assert.equal(current.data.state, 'current');
  const old = await api.read('certificate', { version: 1 });
  assert.equal(old.data.state, 'replaced');
  assert.deepEqual(old.data.packet, original.data.packet);

  const position = await api.read('reconciliation');
  assert.equal(position.data.totals.underReview, 0);
  assert.equal(position.data.totals.occupied, signed.data.value.covered);
  assert.equal(position.data.totals.purchased, position.data.totals.available + position.data.totals.occupied);
  const after = await api.read('preview', { account: 'DATA' });
  assert.notEqual(after.data.fingerprint, prior.data.fingerprint);
  const differences = await api.read('compare', { first: 1, last: 2 });
  assert.equal(differences.status, 200);
  assert.equal(differences.data.covered, signed.data.value.covered - original.data.packet.covered);
  assert.ok(differences.data.rows.some(row => row.beforeLoad !== row.afterLoad));
});

test('调剂批准、兑现、收回与到期通过 HTTP 形成同一次业务链', async t => {
  let now = '2026-12-09T10:00:00.000Z';
  const api = await setup(t, { clock: () => new Date(now) });
  const lin0 = (await api.read('reconciliation', { park: 'LIN' })).data.totals;
  const jiang0 = (await api.read('reconciliation', { park: 'JIANG' })).data.totals;
  const cold0 = await api.read('preview', { account: 'COLD' });

  const hours = Array(24).fill(0);
  for (let hour = 8; hour <= 21; hour++) hours[hour] = 6;
  const approval = {
    operation: 'XFER-01', actor: 'XU', id: 'T-HYDRO-09', lot: 'C-HYDRO-09', toPark: 'JIANG',
    hours, until: '2026-12-09T20:00:00.000Z', note: '支援江湾晚高峰',
  };
  const denied = await api.post('transfers', { ...approval, operation: 'XFER-00', actor: 'ZHAO', id: 'T-ROLE' });
  assert.equal(denied.status, 403);
  const approved = await api.post('transfers', approval);
  assert.equal(approved.status, 201);
  assert.equal(approved.data.value.fromPark, 'LIN');
  const replay = await api.post('transfers', approval);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  const conflict = await api.post('transfers', { ...approval, note: '同一编号不同请求' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error, 'operation-conflict');

  const lin1 = (await api.read('reconciliation', { park: 'LIN' })).data;
  assert.equal(lin1.totals.available, lin0.available - 84);
  assert.equal(lin1.totals.outbound, 84);
  const jiang1 = (await api.read('reconciliation', { park: 'JIANG' })).data;
  assert.equal(jiang1.totals.inbound, 84);
  assert.equal(jiang1.transfers.length, 1);
  assert.equal(jiang1.transfers[0].direction, 'in');
  assert.equal(jiang1.transfers[0].status, 'live');
  assert.equal(lin1.transfers[0].id, jiang1.transfers[0].id);
  assert.equal(lin1.transfers[0].direction, 'out');

  const plan = await api.read('preview', { account: 'COLD' });
  assert.ok(plan.data.covered > cold0.data.covered);
  const signed = await api.post('certificate', {
    account: 'COLD', operation: 'SIGN-COLD-1', actor: 'ZHAO', expected: 0,
    fingerprint: plan.data.fingerprint, note: '用调入份额签发',
  });
  assert.equal(signed.status, 201);
  const redeemed = signed.data.value.allocations
    .filter(row => row.transfer).reduce((total, row) => total + row.kwh, 0);
  assert.ok(redeemed > 0);
  assert.deepEqual(signed.data.value.transfers, [
    { id: 'T-HYDRO-09', lot: 'C-HYDRO-09', until: '2026-12-09T20:00:00.000Z' },
  ]);
  assert.equal(signed.data.value.covered, cold0.data.covered + redeemed);

  const stale = await api.read('preview', { account: 'COLD' });
  const recalled = await api.post('transfer-recall', {
    operation: 'RECALL-01', actor: 'XU', id: 'T-HYDRO-09', note: '高峰已过收回余量',
  });
  assert.equal(recalled.status, 201);
  assert.equal(recalled.data.value.returned, 84 - redeemed);
  const again = await api.post('transfer-recall', {
    operation: 'RECALL-02', actor: 'XU', id: 'T-HYDRO-09', note: '重复收回',
  });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'transfer-closed');

  const lin2 = (await api.read('reconciliation', { park: 'LIN' })).data;
  assert.equal(lin2.totals.available, lin0.available - redeemed);
  assert.equal(lin2.totals.outbound, 0);
  assert.equal(lin2.totals.outboundRedeemed, redeemed);
  assert.equal(lin2.transfers[0].status, 'recalled');
  const late = await api.post('certificate', {
    account: 'COLD', operation: 'SIGN-COLD-2', actor: 'ZHAO', expected: 1,
    fingerprint: stale.data.fingerprint, note: '停留在确认页的旧计划',
  });
  assert.equal(late.status, 409);
  assert.equal(late.data.error, 'plan-moved');
  const proof = await api.read('certificate', { account: 'COLD' });
  assert.equal(proof.data.state, 'current');
  assert.equal(proof.data.packet.version, 1);
  assert.equal(proof.data.packet.transfers[0].id, 'T-HYDRO-09');

  const millPlan = await api.read('preview', { account: 'MILL' });
  const mill = await api.post('certificate', {
    operation: 'SIGN-MILL-2', actor: 'ZHAO', expected: 1,
    fingerprint: millPlan.data.fingerprint, note: '退回余量后接续签发',
  });
  assert.equal(mill.status, 201);
  assert.equal(mill.data.value.version, 2);

  const morning = Array(24).fill(0);
  for (let hour = 0; hour <= 7; hour++) morning[hour] = 10;
  const second = await api.post('transfers', {
    ...approval, operation: 'XFER-02', id: 'T-HYDRO-10', hours: morning, until: '2026-12-09T11:00:00.000Z',
  });
  assert.equal(second.status, 201);
  now = '2026-12-09T12:00:00.000Z';
  const expired = (await api.read('reconciliation', { park: 'LIN' })).data;
  const row = expired.transfers.find(item => item.id === 'T-HYDRO-10');
  assert.equal(row.status, 'expired');
  assert.equal(row.returned, 80);
  assert.equal(expired.totals.outbound, 0);
  assert.equal((await api.read('reconciliation', { park: 'JIANG' })).data.totals.inbound, 0);
});

test('相邻客户的并行签发不会重复使用同一小时份额', async t => {
  const api = await setup(t, { bootstrap: () => {} });
  for (const account of ['MILL', 'DATA']) {
    const intake = await api.post('readings', {
      account, operation: 'READ-' + account, actor: 'LI', revision: 1, document: 'DOC-' + account,
      load: Array(24).fill(10), comment: '初次计量',
    });
    assert.equal(intake.status, 201);
  }
  const purchase = await api.post('purchases', {
    operation: 'BUY-1', actor: 'XU', id: 'WIND-1', park: 'LIN', kind: 'wind',
    amount: Array(24).fill(10), supplier: '北风',
  });
  assert.equal(purchase.status, 201);
  const plans = await Promise.all(['MILL', 'DATA'].map(account => api.read('preview', { account })));
  assert.equal(plans[0].data.covered, 240);
  assert.equal(plans[1].data.covered, 240);
  const results = await Promise.all(plans.map(({ data: plan }) => api.post('certificate', {
    account: plan.account, fingerprint: plan.fingerprint, expected: 0,
    operation: 'ISSUE-' + plan.account, actor: 'ZHAO', note: '签发',
  })));
  assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
  const rejected = results.find(row => row.status === 409);
  assert.equal(rejected.data.error, 'plan-moved');
  const issued = results.find(row => row.status === 201).data.value.account;
  const other = issued === 'MILL' ? 'DATA' : 'MILL';
  const blocked = await api.read('preview', { account: other });
  assert.equal(blocked.data.covered, 0);
  const cancellation = await api.post('cancel', {
    account: issued, operation: 'CANCEL-1', actor: 'ZHAO', expected: 1, note: '客户撤回',
  });
  assert.equal(cancellation.status, 201);
  const retry = await api.read('preview', { account: other });
  assert.equal(retry.data.covered, 240);
  assert.ok(retry.data.hours.every(row => row.covered === 10));
});

test('错误 HTTP 输入有确定的公开结果，未占用本次业务号', async t => {
  const api = await setup(t);
  const bad = {
    operation: 'READ-AGAIN', actor: 'XU', revision: 3, document: 'R-MILL-3',
    load: Array(24).fill(14), comment: '第三版',
  };
  const denied = await api.post('readings', bad);
  assert.equal(denied.status, 403);
  assert.equal(denied.data.error, 'role');
  const accepted = await api.post('readings', { ...bad, actor: 'LI' });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.data.value.current, 3);
  const badVersion = await api.read('certificate', { version: '1.0' });
  assert.equal(badVersion.data.error, 'version');
  const missingCompare = await api.read('compare', { first: 1 });
  assert.equal(missingCompare.status, 422);
  const badPark = await api.read('readings', { park: 'missing' });
  assert.equal(badPark.status, 404);

  const cases = [
    { headers: {}, body: 'abc', expected: 415, code: 'content-type' },
    { headers: { 'Content-Type': 'application/json' }, body: '{', expected: 400, code: 'json' },
    { headers: { 'Content-Type': 'application/json' }, body: '[]', expected: 400, code: 'json' },
    { headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(66000), expected: 413, code: 'body-limit' },
  ];
  for (const entry of cases) {
    const result = await fetch(api.endpoint + '/api/readings', {
      method: 'POST', headers: entry.headers, body: entry.body,
    });
    assert.equal(result.status, entry.expected);
    assert.equal((await result.json()).error, entry.code);
  }

  const notAllowed = await fetch(api.endpoint + '/api/preview', { method: 'DELETE' });
  assert.equal(notAllowed.status, 405);
  const unknown = await api.read('unknown');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error, 'route');
});

test('入口和构建脚本使用不同缓存契约，HEAD 保持同样的资源元数据', async t => {
  const api = await setup(t);
  await mkdir(join(api.publicDir, 'assets'));
  await writeFile(join(api.publicDir, 'index.html'), '<main>核证台</main>');
  await writeFile(join(api.publicDir, 'assets', 'app-a.js'), 'export default 1;');
  const page = await fetch(api.endpoint);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /核证台/);

  const asset = await fetch(api.endpoint + '/assets/app-a.js');
  const body = await asset.text();
  assert.match(body, /default 1/);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=86400');
  const head = await fetch(api.endpoint + '/assets/app-a.js', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), Buffer.byteLength(body));
  assert.equal(await head.text(), '');
  const absent = await fetch(api.endpoint + '/assets/absent.js');
  assert.equal(absent.status, 404);
});
