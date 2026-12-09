import { h2, paragraph, table, kwh, edit, noteField, textField, parseHours, disclosure, hourLabel } from './dom.js';

export async function render({ read, write, report, catalog, scope }) {
  const rows = await read('reading-history');
  const first = rows[0];
  const latest = first ? '当前使用第 ' + first.revision + ' 版，历史来件按版本保留。' : '该用电户当日尚无计量。';
  const history = table(['版本', '计量凭据', '用电量', '来件说明', '收录时间'], rows.map(row => [
    row.revision, row.document, kwh(row.load.reduce((a, b) => a + b, 0)), row.comment, row.at,
  ]), '计量版本');
  const form = edit('收录计量', [
    textField('计量版本', 'revision', { type: 'number', min: 1, max: 9999 }),
    textField('计量凭据', 'document', { maxlength: 48, pattern: '[A-Z0-9][A-Z0-9_\\-]{0,47}' }),
    noteField('00 至 23 时用量（kWh）', 'load', { maxlength: 192 }),
    noteField('收录说明', 'comment'),
  ], async values => {
    try {
      await write('readings', {
        actor: 'LI', document: values.document, revision: Number(values.revision),
        load: parseHours(values.load), comment: values.comment,
      }, result => {
        if (result.outcome === 'late') return '已留存迟到版本，当前仍使用第 ' + result.current + ' 版。';
        if (result.outcome === 'duplicate') return '这份计量已经收录。';
        return '已收录，当前使用第 ' + result.current + ' 版。';
      });
    } catch (error) {
      report(error);
    }
  });

  const content = [h2('计量收录'), paragraph(catalog.customers[scope.account].title + ' · ' + latest), history];
  if (first) {
    content.push(disclosure('查看当前小时表', [table(['小时', '用电量'],
      first.load.map((quantity, hour) => [hourLabel(hour), kwh(quantity)]), '当前小时表')]));
  }
  content.push(form);
  return content;
}
