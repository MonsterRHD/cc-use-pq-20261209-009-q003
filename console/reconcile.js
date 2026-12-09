import { disclosure, hourLabel, kwh, paragraph, states, table } from './dom.js';

export function parkBalances(result, catalog) {
  const { totals, positions, hours } = result;
  const reports = [
    paragraph('本日采购 ' + kwh(totals.purchased) + '，正式占用 ' + kwh(totals.occupied) +
      '，余量 ' + kwh(totals.available), { 'data-available': totals.available }),
  ];
  if (totals.underReview) {
    reports.push(paragraph('待复核凭证仍占用 ' + kwh(totals.underReview) + '。'));
  }
  const rows = positions.map(row => [
    catalog.customers[row.account].title,
    row.currentReading ?? '—',
    states[row.status] ?? '尚未签发',
    row.version ?? '—',
    row.signedReading ?? '—',
    kwh(row.occupied),
  ]);
  reports.push(disclosure('查看客户占用', [
    table(['用电户', '现计量版', '凭证状态', '凭证版', '冻结计量版', '占用'], rows, '客户占用'),
  ]));
  const allKinds = Object.entries(catalog.kinds);
  const hourRows = hours.map(row => [
    hourLabel(row.hour),
    kwh(row.purchased),
    kwh(row.covered),
    ...allKinds.map(([kind]) => kwh(row.byKind[kind].available)),
  ]);
  reports.push(disclosure('查看园区逐小时余量', [
    table(['小时', '采购', '已核', ...allKinds.map(([, title]) => title + '余量')], hourRows, '园区逐时余额'),
  ]));
  return reports;
}
