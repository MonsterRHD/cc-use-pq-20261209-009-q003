import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyLedger } from '../ledger/store.js';
import { validateLedger } from '../ledger/validate.js';
import { acceptReading, history, listReadings, readingOf } from '../meters/readings.js';
import { date, slots, code, note, count, role } from '../meters/rules.js';
import { currentPlan } from '../matching/allocate.js';
import { registerLot, purchaseBalances } from '../matching/purchase.js';
import { reconcile } from '../matching/reconcile.js';
import { cancel, certificate, compare, historyOf, issue } from '../attest/certificates.js';
import { sampleDay as day, samplePreviousDay, loadSample } from '../service/sample.js';

const at = '2026-12-09T03:44:00.000Z';
const fill = amount => Array(24).fill(amount);

function seeded() {
  const ledger = emptyLedger();
  loadSample(ledger);
  return ledger;
}

function reading(data, arguments_) {
  return acceptReading(data, {
    account: 'MILL', day, revision: 1, document: 'READ-1', load: fill(10), comment: '  初次收录  ',
    ...arguments_,
  }, at);
}

function lot(data, arguments_) {
  return registerLot(data, {
    park: 'LIN', day, kind: 'wind', id: 'LOT-1', amount: fill(6), supplier: '风电供应商',
    ...arguments_,
  }, at);
}

function sign(data, plan) {
  return issue(data, {
    account: plan.account, day: plan.day, kind: plan.kind, actor: 'ZHAO',
    expected: plan.certificateVersion, fingerprint: plan.fingerprint, note: '签发说明',
  }, at);
}

test('验证真实日期、分时槽、可接受整数与角色', () => {
  assert.equal(date('2024-02-29'), '2024-02-29');
  assert.throws(() => date('2026-02-29'), { code: 'date' });
  assert.throws(() => date('2026-12-9'), { code: 'date' });
  assert.throws(() => date('2026-04-31'), { code: 'date' });
  assert.throws(() => slots([1], '电量'), { code: 'slots' });
  const values = fill(1);
  values[13] = 500001;
  assert.throws(() => slots(values, '电量'), /13 时/);
  values[13] = -1;
  assert.throws(() => slots(values, '电量'), { code: 'count' });
  values[13] = 1.2;
  assert.throws(() => slots(values, '电量'), { code: 'count' });
  assert.throws(() => count('12', '电量'), { code: 'count' });
  assert.throws(() => code('__proto__', '凭据'), { code: 'code' });
  assert.throws(() => code('ab cd', '凭据'), { code: 'code' });
  assert.throws(() => note('  '), { code: 'note' });
  assert.equal(note('  签发  '), '签发');
  assert.doesNotThrow(() => role('LI', 'meter'));
  assert.throws(() => role('XU', 'meter'), { status: 403 });
  assert.throws(() => role(['LI'], 'meter'), { status: 403 });
});

test('计量保留迟报与签发证据的原始读数', () => {
  const data = emptyLedger();
  const first = reading(data, { revision: 3, document: 'NEW-3' });
  assert.equal(first.outcome, 'current');
  assert.equal(first.reading.comment, '初次收录');
  const late = reading(data, { revision: 2, document: 'LATE-2' });
  assert.equal(late.current, 3);
  assert.equal(late.outcome, 'late');
  assert.equal(readingOf(data, 'MILL', day).document, 'NEW-3');
  assert.deepEqual(history(data, 'MILL', day).map(row => row.revision), [3, 2]);
  const same = reading(data, { revision: 3, document: 'NEW-3' });
  assert.equal(same.outcome, 'duplicate');
  assert.throws(() => reading(data, { revision: 3, document: 'RECONCILED-3' }), { code: 'reading-conflict' });
  assert.throws(() => reading(data, { account: 'DATA', document: 'NEW-3' }), { code: 'document-conflict' });
  assert.throws(() => reading(data, { day: samplePreviousDay, document: 'NEW-3' }), { code: 'document-conflict' });
  assert.deepEqual(listReadings(data, day, 'LIN').map(row => [row.account, row.versions, row.total]), [
    ['MILL', 2, 240], ['DATA', 0, null],
  ]);
  assert.equal(readingOf(data, 'COLD', day), null);
});

test('逐小时匹配保留供给归属，缺口不能用邻小时或邻园区补', () => {
  const data = emptyLedger();
  const load = fill(0);
  load[8] = 10;
  load[9] = 9;
  reading(data, { load });
  const amount = fill(0);
  amount[8] = 12;
  lot(data, { amount });
  lot(data, { id: 'OTHER-PARK', park: 'JIANG', amount: fill(45) });
  lot(data, { id: 'OTHER-DAY', day: samplePreviousDay, amount: fill(45) });
  lot(data, { id: 'SOLAR-ONE', kind: 'solar', amount: [0, 0, 0, 0, 0, 0, 0, 0, 4, 3, ...Array(14).fill(0)] });
  assert.throws(() => lot(data), { code: 'lot-exists' });
  assert.throws(() => lot(data, { id: 'ZERO', amount: fill(0) }), { code: 'empty-lot' });

  const wind = currentPlan(data, 'MILL', day, 'wind');
  assert.equal(wind.covered, 10);
  assert.equal(wind.hours[9].unmatched, 9);
  const everything = currentPlan(data, 'MILL', day);
  assert.equal(everything.covered, 13);
  assert.equal(everything.total, 19);
  assert.deepEqual(everything.allocations, [
    { lot: 'LOT-1', kind: 'wind', hour: 8, kwh: 10 },
    { lot: 'SOLAR-ONE', kind: 'solar', hour: 9, kwh: 3 },
  ]);
  assert.notEqual(wind.fingerprint, everything.fingerprint);
  assert.equal(currentPlan(data, 'MILL', day).fingerprint, everything.fingerprint);
  assert.throws(() => currentPlan(data, 'DATA', day), { code: 'reading-missing' });
  assert.throws(() => currentPlan(data, 'MILL', day, 'unknown'), { code: 'unknown' });
});

test('复核状态保持份额直到正式更换，且更新前的预览无法办理', () => {
  const data = emptyLedger();
  reading(data, { load: fill(8) });
  reading(data, { account: 'DATA', document: 'DATA-1' });
  lot(data, { amount: fill(10) });
  const original = currentPlan(data, 'MILL', day);
  const first = sign(data, original);
  assert.equal(first.covered, 192);
  const competitor = currentPlan(data, 'DATA', day);
  assert.equal(competitor.covered, 48);
  reading(data, { revision: 2, document: 'MILL-2', load: fill(3) });
  assert.equal(certificate(data, 'MILL', day).state, 'review');
  assert.equal(currentPlan(data, 'DATA', day).fingerprint, competitor.fingerprint);
  assert.throws(() => sign(data, original), { code: 'certificate-moved' });

  const replacement = currentPlan(data, 'MILL', day);
  const second = sign(data, replacement);
  assert.equal(second.version, 2);
  assert.equal(second.covered, 72);
  assert.equal(certificate(data, 'MILL', day).state, 'current');
  assert.equal(certificate(data, 'MILL', day, 1).state, 'replaced');
  assert.equal(certificate(data, 'MILL', day, 1).packet.reading.document, 'READ-1');
  assert.equal(currentPlan(data, 'DATA', day).covered, 168);
  assert.throws(() => sign(data, competitor), { code: 'plan-moved' });
  assert.throws(() => sign(data, currentPlan(data, 'MILL', day)), { code: 'no-change' });

  const difference = compare(data, 'MILL', day, 1, 2);
  assert.equal(difference.covered, -120);
  assert.equal(difference.consumption, -120);
  assert.equal(difference.rows.length, 24);
  assert.deepEqual(difference.rows[15], { hour: 15, before: 8, after: 3, beforeLoad: 8, afterLoad: 3 });
  assert.throws(() => compare(data, 'MILL', day, 2, 2), { code: 'same-version' });
});

test('撤回是新版本，恢复园区余额并保留首签证据', () => {
  const data = seeded();
  const starting = reconcile(data, 'LIN', day);
  assert.equal(starting.positions[0].status, 'review');
  assert.equal(starting.totals.occupied, starting.totals.underReview);
  assert.equal(starting.totals.purchased, starting.totals.occupied + starting.totals.available);
  const baseline = certificate(data, 'MILL', day).packet;
  const untouched = reconcile(data, 'JIANG', day);
  const packet = cancel(data, { account: 'MILL', day, expected: 1, actor: 'ZHAO', note: '停止办理' }, at);
  assert.equal(packet.version, 2);
  assert.equal(packet.covered, 0);
  assert.deepEqual(packet.allocations, []);
  assert.equal(certificate(data, 'MILL', day).state, 'cancelled');
  assert.deepEqual(certificate(data, 'MILL', day, 1).packet, baseline);
  assert.equal(historyOf(data, 'MILL', day).length, 2);
  const balance = reconcile(data, 'LIN', day);
  assert.equal(balance.totals.occupied, 0);
  assert.equal(balance.totals.underReview, 0);
  assert.equal(balance.totals.available, starting.totals.available + baseline.covered);
  assert.deepEqual(reconcile(data, 'JIANG', day), untouched);
  for (const row of balance.hours) {
    assert.equal(row.purchased, row.available);
    assert.equal(row.covered, 0);
    assert.equal(row.byKind.wind.available, row.byKind.wind.purchased);
  }
  assert.ok(purchaseBalances(data, 'LIN', day).every(row => row.used === 0 && row.purchased === row.available));
  assert.throws(() => cancel(data, { account: 'MILL', day, expected: 2 }, at), { code: 'not-active' });
  assert.deepEqual(historyOf(data, 'DATA', day), []);
  assert.throws(() => certificate(data, 'DATA', day), { status: 404 });
});

test('账本校验从业务资料中识别断链、错归和分时超额', () => {
  const valid = seeded();
  assert.doesNotThrow(() => validateLedger(valid));
  const wrongPark = structuredClone(valid);
  wrongPark.certificates['MILL/' + day][0].park = 'JIANG';
  assert.throws(() => validateLedger(wrongPark), /凭证归属/);

  const truncated = structuredClone(valid);
  truncated.certificates['MILL/' + day][0].previous = 2;
  assert.throws(() => validateLedger(truncated), /版本断链/);

  const wrongMeter = structuredClone(valid);
  wrongMeter.certificates['MILL/' + day][0].reading.document = 'OTHER';
  assert.throws(() => validateLedger(wrongMeter), /无法追溯/);

  const doubleSpent = emptyLedger();
  reading(doubleSpent, { document: 'ONE' });
  reading(doubleSpent, { account: 'DATA', document: 'TWO' });
  lot(doubleSpent, { amount: fill(10) });
  const entire = structuredClone(doubleSpent);
  sign(doubleSpent, currentPlan(doubleSpent, 'MILL', day));
  sign(entire, currentPlan(entire, 'DATA', day));
  doubleSpent.certificates['DATA/' + day] = entire.certificates['DATA/' + day];
  assert.throws(() => validateLedger(doubleSpent), { code: 'negative-quota' });
});
