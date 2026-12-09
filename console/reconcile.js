import { disclosure, hourLabel, kwh, paragraph, states, table, transferStates } from './dom.js';

export function parkBalances(result, catalog) {
  const { totals, positions, hours, transfers } = result;
  const reports = [
    paragraph('本日采购 ' + kwh(totals.purchased) + '，正式占用 ' + kwh(totals.occupied) +
      '，余量 ' + kwh(totals.available), { 'data-available': totals.available }),
  ];
  if (totals.underReview) {
    reports.push(paragraph('待复核凭证仍占用 ' + kwh(totals.underReview) + '，该部分暂不能调剂。'));
  }
  if (totals.inbound || totals.inboundRedeemed) {
    reports.push(paragraph('调入授权仍可办 ' + kwh(totals.inbound) + '，已兑现 ' +
      kwh(totals.inboundRedeemed) + '。', { 'data-inbound': totals.inbound }));
  }
  if (totals.outbound || totals.outboundRedeemed) {
    reports.push(paragraph('调出授权待兑现 ' + kwh(totals.outbound) + '，已兑现 ' +
      kwh(totals.outboundRedeemed) + '，未兑现部分收回或到期后归还本园区。', { 'data-outbound': totals.outbound }));
  }
  if (transfers.length) {
    reports.push(disclosure('查看调剂授权', [
      table(['授权', '方向', '采购凭证', '授权量', '已兑现', '状态', '截止（UTC）'], transfers.map(row => [
        row.id,
        (row.direction === 'out' ? '调出至 ' : '调入自 ') + catalog.parks[row.otherPark],
        row.lot, kwh(row.hours), kwh(row.redeemed), transferStates[row.status], row.until,
      ]), '调剂授权'),
    ]));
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
