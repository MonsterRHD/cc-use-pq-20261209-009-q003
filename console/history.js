import { h2, paragraph, table, kwh, edit, noteField, selectField, button, node, states, hourLabel } from './dom.js';

export async function render({ read, write, report }) {
  const records = await read('certificate-history');
  if (!records.length) return [h2('凭证沿革'), paragraph('没有可查阅的正式凭证。')];

  const detail = node('div', { class: 'stacked' });
  let selection = 0;
  const load = job => async () => {
    const stamp = ++selection;
    try {
      const contents = await job();
      if (selection === stamp) detail.replaceChildren(...contents);
    } catch (error) {
      report(error);
    }
  };

  const describe = version => load(async () => {
    const { packet, state } = await read('certificate', { version });
    const allocations = table(['小时', '采购凭证', '核证电量'], packet.allocations.map(row => [
      hourLabel(row.hour), row.transfer ? '调剂 ' + row.transfer : row.lot, kwh(row.kwh),
    ]), '凭证分时份额');
    const content = [
      paragraph('第 ' + version + ' 版 · ' + states[state] + ' · 冻结计量凭据 ' + packet.reading.document,
        { 'data-certificate-version': version }),
      paragraph(packet.note),
      allocations,
    ];
    if (packet.transfers?.length) {
      content.push(paragraph('签发时有效的调剂授权：' + packet.transfers.map(ref =>
        ref.id + '（调出凭证 ' + ref.lot + '，限至 ' + ref.until + '）').join('，')));
    }
    return content;
  });

  const history = table(['版本', '办理', '计量版本', '核证量', '记录时间', '查阅'], records.map(row => [
    row.version, row.status === 'issued' ? '签发' : '撤回', row.reading, kwh(row.covered), row.at,
    button('详情', describe(row.version), { 'aria-label': '查看第 ' + row.version + ' 版' }),
  ]), '核证沿革');

  const content = [h2('凭证沿革'), history];
  if (records.length > 1) {
    const items = records.map(row => [row.version, '第 ' + row.version + ' 版']);
    content.push(edit('对照版本', [
      selectField('原凭证', 'first', items.slice().reverse()),
      selectField('对照凭证', 'last', items),
    ], values => load(async () => {
      const result = await read('compare', values);
      return [
        paragraph('覆盖变化 ' + kwh(result.covered) + '，计量变化 ' + kwh(result.consumption)),
        table(['小时', '原用量', '对照用量', '原覆盖', '对照覆盖'], result.rows.map(row => [
          hourLabel(row.hour), kwh(row.beforeLoad), kwh(row.afterLoad), kwh(row.before), kwh(row.after),
        ]), '变动小时'),
      ];
    })()));
  }
  content.push(detail);
  const latest = records[0];
  if (latest.status === 'issued') {
    content.push(edit('撤回当前凭证', [noteField('撤回理由', 'note')], values => write('cancel', {
      actor: 'ZHAO', expected: latest.version, note: values.note,
    }, packet => '撤回已登记为第 ' + packet.version + ' 版，旧版证据仍可查询。')));
  }
  return content;
}
