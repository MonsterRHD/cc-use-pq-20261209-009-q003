import { edit, kwh, noteField, paragraph, parseHours, selectField, textField } from './dom.js';

function toUtc(value) {
  return (value.length === 16 ? value + ':00' : value) + '.000Z';
}

export function transferForms({ catalog, park, lots, transfers, write, report }) {
  const forms = [];
  const others = Object.keys(catalog.parks).filter(id => id !== park);
  const spare = lots.filter(lot => lot.available > 0);
  if (spare.length && others.length) {
    forms.push(edit('批准调剂', [
      textField('授权编号', 'id', { maxlength: 48, pattern: '[A-Z0-9][A-Z0-9_\\-]{0,47}' }),
      selectField('调出凭证', 'lot', spare.map(lot => [lot.id, lot.id + '（可办 ' + kwh(lot.available) + '）'])),
      selectField('受让园区', 'toPark', others.map(id => [id, catalog.parks[id]])),
      textField('截止时刻（UTC）', 'until', { type: 'datetime-local' }),
      noteField('00 至 23 时调剂量（kWh）', 'hours', { maxlength: 192 }),
      noteField('批准说明', 'note'),
    ], async values => {
      try {
        await write('transfers', {
          actor: 'XU', id: values.id, lot: values.lot, toPark: values.toPark,
          hours: parseHours(values.hours), until: toUtc(values.until), note: values.note,
        }, row => '已批准 ' + row.id + ' 调至' + catalog.parks[row.toPark] + '，' + row.until + ' 前可办。');
      } catch (error) {
        report(error);
      }
    }));
  }
  const liveOut = transfers.filter(row => row.direction === 'out' && row.status === 'live');
  if (liveOut.length) {
    forms.push(edit('收回调剂授权', [
      selectField('调剂授权', 'id', liveOut.map(row => [row.id, row.id + '（待兑现 ' + kwh(row.pending) + '）'])),
      noteField('收回说明', 'note'),
    ], async values => {
      try {
        await write('transfer-recall', { actor: 'XU', id: values.id, note: values.note },
          result => '已收回 ' + result.transfer.id + '，未兑现 ' + kwh(result.returned) + ' 归还本园区。');
      } catch (error) {
        report(error);
      }
    }));
  }
  if (!forms.length) return [paragraph('当前没有可批准或收回的调剂授权。')];
  return forms;
}
