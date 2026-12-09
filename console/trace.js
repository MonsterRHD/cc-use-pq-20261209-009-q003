import { h2, paragraph, table, kwh, hourLabel, disclosure, node } from './dom.js';

function traceHours(allocations, loads, kinds) {
  const hours = loads.map((load, hour) => ({
    hour, load, covered: 0, portions: [],
  }));
  for (const allocation of allocations) {
    const hour = hours[allocation.hour];
    hour.covered += allocation.kwh;
    const source = allocation.transfer ? '调剂 ' + allocation.transfer : allocation.lot;
    hour.portions.push(kinds[allocation.kind] + ' ' + source + ' ' + kwh(allocation.kwh));
  }
  return hours;
}

function lotTotals(allocations, kinds) {
  const totals = new Map();
  for (const row of allocations) {
    const key = row.transfer ?? row.lot;
    const prior = totals.get(key) ?? { kind: row.kind, covered: 0, hours: new Set(), transfer: !!row.transfer };
    prior.covered += row.kwh;
    prior.hours.add(row.hour);
    totals.set(key, prior);
  }
  return Array.from(totals.entries(), ([id, row]) => [
    row.transfer ? '调剂 ' + id : id, kinds[row.kind], row.hours.size, kwh(row.covered),
  ]);
}

export async function render({ read, catalog }) {
  const proof = await read('certificate').catch(error => {
    if (error.status === 404) return null;
    throw error;
  });
  if (!proof) return [h2('分时证据'), paragraph('签发后可以检查采购来源和覆盖时段。')];
  const { packet, state } = proof;
  const hours = traceHours(packet.allocations, packet.reading.load, catalog.kinds);
  const hoursTable = table(['小时', '冻结用量', '覆盖', '采购来源'], hours.map(hour => [
    hourLabel(hour.hour), kwh(hour.load), kwh(hour.covered), hour.portions.join('，') || '—',
  ]), '凭证证据小时');
  const sourceTable = table(['凭证', '来源', '覆盖时段数', '覆盖电量'],
    lotTotals(packet.allocations, catalog.kinds), '凭证采购来源');
  const progress = node('progress', { max: Math.max(packet.total, 1), value: packet.covered, 'aria-label': '核证覆盖' });
  const hint = {
    current: '核对依据为当前正式凭证。',
    review: '当前计量已有更新，此处仍显示正式凭证冻结的证据。',
    cancelled: '当前凭证已撤回，签发时的份额可在凭证沿革中查询。',
  }[state];
  return [
    h2('分时证据'), paragraph(hint), paragraph('第 ' + packet.version + ' 版 · ' +
      kwh(packet.covered) + ' / ' + kwh(packet.total), { 'data-proof-version': packet.version }),
    progress, sourceTable, disclosure('展开冻结小时证据', [hoursTable]),
  ];
}
