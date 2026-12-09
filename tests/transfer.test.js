import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyLedger } from '../ledger/store.js';
import { validateLedger } from '../ledger/validate.js';
import { currentPlan } from '../matching/allocate.js';
import { purchaseBalances } from '../matching/purchase.js';
import { approveTransfer, recallTransfer, transferView } from '../matching/transfer.js';
import { reconcile } from '../matching/reconcile.js';
import { cancel, certificate, issue } from '../attest/certificates.js';
import { loadSample, sampleDay as day } from '../service/sample.js';

const at = '2026-12-09T06:00:00.000Z';
const until = '2026-12-10T00:00:00.000Z';

function seeded() {
  const ledger = emptyLedger();
  loadSample(ledger);
  return ledger;
}

function evening(amount = 6) {
  const hours = Array(24).fill(0);
  for (let hour = 8; hour <= 21; hour++) hours[hour] = amount;
  return hours;
}

function approve(data, arguments_) {
  return approveTransfer(data, {
    id: 'T-HYDRO-1', lot: 'C-HYDRO-09', toPark: 'JIANG', day,
    hours: evening(), until, note: '支援江湾晚高峰', actor: 'XU', ...arguments_,
  }, at);
}

function signCold(data, timestamp = at) {
  const plan = currentPlan(data, 'COLD', day, null, timestamp);
  return issue(data, {
    account: 'COLD', day, expected: plan.certificateVersion,
    fingerprint: plan.fingerprint, actor: 'ZHAO', note: '用调入份额签发',
  }, timestamp);
}

test('批准调剂须校验凭证、园区、时限与可办余量', () => {
  const data = seeded();
  assert.throws(() => approve(data, { lot: 'NO-SUCH' }), { status: 404 });
  assert.throws(() => approve(data, { toPark: 'LIN' }), { code: 'same-park' });
  assert.throws(() => approve(data, { toPark: 'NOWHERE' }), { status: 404 });
  assert.throws(() => approve(data, { day: '2026-12-08' }), { code: 'day-mismatch' });
  assert.throws(() => approve(data, { hours: Array(24).fill(0) }), { code: 'empty-transfer' });
  assert.throws(() => approve(data, { until: '2026-12-09T06:00:00.000Z' }), { code: 'until-past' });
  assert.throws(() => approve(data, { until: '不是时间' }), { code: 'date' });
  assert.throws(() => approve(data, { hours: evening(17) }), { code: 'transfer-over' });
  const transfer = approve(data, { id: 'T-OK' });
  assert.equal(transfer.fromPark, 'LIN');
  assert.equal(transfer.kind, 'hydro');
  assert.throws(() => approve(data, { id: 'T-OK' }), { code: 'transfer-exists', status: 409 });
  assert.doesNotThrow(() => validateLedger(data));
});

test('待复核凭证的占用与已签发部分一样不能拿来调剂', () => {
  const data = seeded();
  const review = reconcile(data, 'LIN', day).totals.underReview;
  assert.ok(review > 0);
  const wind = purchaseBalances(data, 'LIN', day).find(lot => lot.id === 'A-WIND-09');
  assert.equal(wind.remain[8], 0);
  const hours = Array(24).fill(0);
  hours[8] = 1;
  assert.throws(() => approve(data, { lot: 'A-WIND-09', hours }), { code: 'transfer-over' });
  const spare = Array(24).fill(0);
  spare[3] = wind.remain[3];
  assert.ok(spare[3] > 0);
  assert.doesNotThrow(() => approve(data, { lot: 'A-WIND-09', hours: spare, id: 'T-WIND-EDGE' }));
});

test('调剂授权、兑现、收回形成完整闭环，旧确认页不能多用或顶掉已签凭证', () => {
  const data = seeded();
  const lin0 = reconcile(data, 'LIN', day).totals;
  const cold0 = currentPlan(data, 'COLD', day, null, at);
  approve(data, {});

  const lin1 = reconcile(data, 'LIN', day, at).totals;
  assert.equal(lin1.available, lin0.available - 84);
  assert.equal(lin1.outbound, 84);
  const jiang1 = reconcile(data, 'JIANG', day, at).totals;
  assert.equal(jiang1.inbound, 84);
  assert.equal(jiang1.available, reconcile(data, 'JIANG', day).totals.available);

  const packet = signCold(data);
  const redeemed = packet.allocations.filter(row => row.transfer).reduce((total, row) => total + row.kwh, 0);
  assert.equal(packet.covered, cold0.covered + redeemed);
  assert.ok(redeemed > 0);
  assert.deepEqual(packet.transfers, [{ id: 'T-HYDRO-1', lot: 'C-HYDRO-09', until }]);
  assert.equal(reconcile(data, 'LIN', day, at).totals.available, lin0.available - 84);
  assert.equal(reconcile(data, 'JIANG', day, at).totals.inbound, 84 - redeemed);

  const stale = currentPlan(data, 'COLD', day, null, at);
  const recalled = recallTransfer(data, { id: 'T-HYDRO-1', note: '高峰已过收回余量' }, '2026-12-09T07:00:00.000Z');
  assert.equal(recalled.returned, 84 - redeemed);
  assert.throws(() => recallTransfer(data, { id: 'T-HYDRO-1', note: '重复收回' }, at), { code: 'transfer-closed' });

  const lin2 = reconcile(data, 'LIN', day, at).totals;
  assert.equal(lin2.available, lin0.available - redeemed);
  assert.equal(lin2.outbound, 0);
  assert.equal(lin2.outboundRedeemed, redeemed);
  assert.equal(reconcile(data, 'JIANG', day, at).totals.inbound, 0);
  assert.equal(certificate(data, 'COLD', day).state, 'current');
  assert.equal(currentPlan(data, 'COLD', day, null, at).covered, cold0.covered);
  assert.throws(() => issue(data, {
    account: 'COLD', day, expected: 1, fingerprint: stale.fingerprint, actor: 'ZHAO', note: '迟到的确认页',
  }, '2026-12-09T07:05:00.000Z'), { code: 'plan-moved' });
  assert.equal(certificate(data, 'COLD', day).packet.version, 1);

  const millPlan = currentPlan(data, 'MILL', day, null, '2026-12-09T07:06:00.000Z');
  const mill = issue(data, {
    account: 'MILL', day, expected: 1, fingerprint: millPlan.fingerprint, actor: 'ZHAO', note: '退回余量后续签',
  }, '2026-12-09T07:06:00.000Z');
  assert.equal(mill.version, 2);
  assert.doesNotThrow(() => validateLedger(data));

  const view = transferView(data, 'JIANG', day, at);
  assert.equal(view.length, 1);
  assert.equal(view[0].direction, 'in');
  assert.equal(view[0].status, 'recalled');
  assert.equal(view[0].redeemed, redeemed);
  assert.equal(view[0].returned, 84 - redeemed);
  assert.equal(transferView(data, 'LIN', day, at)[0].id, view[0].id);
});

test('授权到期只回未兑现份额，兑现证据仍可解释签发时有效', () => {
  const data = seeded();
  const lin0 = reconcile(data, 'LIN', day).totals.available;
  approve(data, { until: '2026-12-09T08:00:00.000Z' });
  const packet = signCold(data);
  const redeemed = packet.allocations.filter(row => row.transfer).reduce((total, row) => total + row.kwh, 0);
  const expiredAt = '2026-12-09T09:00:00.000Z';
  const lin = reconcile(data, 'LIN', day, expiredAt).totals;
  assert.equal(lin.available, lin0 - redeemed);
  assert.equal(lin.outbound, 0);
  assert.equal(reconcile(data, 'JIANG', day, expiredAt).totals.inbound, 0);
  const view = transferView(data, 'LIN', day, expiredAt)[0];
  assert.equal(view.status, 'expired');
  assert.equal(view.returned, 84 - redeemed);
  assert.equal(currentPlan(data, 'COLD', day, null, expiredAt).covered, packet.covered - redeemed);
  assert.equal(certificate(data, 'COLD', day).state, 'current');
  assert.doesNotThrow(() => validateLedger(data));
});

test('调入侧撤回后，有效授权可再办，已收回授权归还调出园区', () => {
  const live = seeded();
  approve(live, {});
  signCold(live);
  cancel(live, { account: 'COLD', day, expected: 1, actor: 'ZHAO', note: '客户撤回' }, at);
  assert.equal(reconcile(live, 'JIANG', day, at).totals.inbound, 84);
  const again = signCold(live, '2026-12-09T06:30:00.000Z');
  assert.equal(again.version, 3);
  assert.doesNotThrow(() => validateLedger(live));

  const recalled = seeded();
  approve(recalled, {});
  const packet = signCold(recalled);
  const redeemed = packet.allocations.filter(row => row.transfer).reduce((total, row) => total + row.kwh, 0);
  recallTransfer(recalled, { id: 'T-HYDRO-1', note: '收回' }, '2026-12-09T07:00:00.000Z');
  const before = reconcile(recalled, 'LIN', day, at).totals.available;
  cancel(recalled, { account: 'COLD', day, expected: 1, actor: 'ZHAO', note: '客户撤回' }, '2026-12-09T07:10:00.000Z');
  const after = reconcile(recalled, 'LIN', day, at).totals;
  assert.equal(after.available, before + redeemed);
  assert.equal(after.outboundRedeemed, 0);
  assert.doesNotThrow(() => validateLedger(recalled));
});

test('账本校验识别调剂授权的篡改与越界', () => {
  const valid = seeded();
  approve(valid, {});
  signCold(valid, '2026-12-09T06:30:00.000Z');
  recallTransfer(valid, { id: 'T-HYDRO-1', note: '收回余量' }, '2026-12-09T07:00:00.000Z');
  assert.doesNotThrow(() => validateLedger(valid));

  const overShare = structuredClone(valid);
  overShare.transfers['T-HYDRO-1'].hours[8] = 500;
  assert.throws(() => validateLedger(overShare), /调剂超出采购份额/);

  const overRedeemed = structuredClone(valid);
  overRedeemed.transfers['T-HYDRO-1'].hours[17] = 1;
  assert.throws(() => validateLedger(overRedeemed), /调剂兑现超出授权份额/);

  const wrongPark = structuredClone(valid);
  wrongPark.transfers['T-HYDRO-1'].toPark = 'LIN';
  assert.throws(() => validateLedger(wrongPark), /受让园区无效|调剂归属不一致/);

  const tamperedEvidence = structuredClone(valid);
  tamperedEvidence.certificates['COLD/' + day][0].transfers[0].until = '2026-12-11T00:00:00.000Z';
  assert.throws(() => validateLedger(tamperedEvidence), /调剂证据与授权不符/);

  const lateIssue = structuredClone(valid);
  lateIssue.transfers['T-HYDRO-1'].recalledAt = '2026-12-09T06:15:00.000Z';
  assert.throws(() => validateLedger(lateIssue), /签发时调剂授权已失效/);

  const ghost = structuredClone(valid);
  ghost.certificates['COLD/' + day][0].allocations.push({ transfer: 'T-GHOST', kind: 'hydro', hour: 3, kwh: 1 });
  ghost.certificates['COLD/' + day][0].covered += 1;
  assert.throws(() => validateLedger(ghost), /调剂归属不一致/);

  const noTransfers = structuredClone(valid);
  delete noTransfers.transfers;
  assert.throws(() => validateLedger(noTransfers), /无效集合 transfers/);
});
