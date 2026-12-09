import { parkBalances } from './reconcile.js';
import { h2, node, paragraph, table, kwh, edit, noteField, textField, selectField, parseHours, disclosure, hourLabel } from './dom.js';

function transferDesk(props) {
  const box = node('div');
  const panel = node('details', {}, [node('summary', {}, ['调剂办理（批准或收回）']), box]);
  panel.addEventListener('toggle', async () => {
    if (!panel.open || box.dataset.loaded) return;
    box.dataset.loaded = '1';
    try {
      const module = await import('./transfer-forms.js');
      box.replaceChildren(...module.transferForms(props));
    } catch (error) {
      props.report(error);
    }
  });
  return panel;
}

export async function render({ scope, catalog, read, write, report }) {
  const [lots, reconciliation] = await Promise.all([read('purchases'), read('reconciliation')]);
  const balances = table(['采购凭证', '电源类别', '供应方', '采购量', '已核证', '可用'], lots.map(lot => [
    lot.id, catalog.kinds[lot.kind], lot.supplier, kwh(lot.purchased), kwh(lot.used), kwh(lot.available),
  ]), '采购凭证余额');
  const details = lots.map(lot => disclosure(lot.id + ' 小时余额', [
    table(['小时', '采购量', '可用'], lot.amount.map((quantity, hour) => [
      hourLabel(hour), kwh(quantity), kwh(lot.remain[hour]),
    ]), lot.id + ' 小时余额'),
  ]));
  const form = edit('收录采购', [
    textField('采购凭证', 'id', { maxlength: 48, pattern: '[A-Z0-9][A-Z0-9_\\-]{0,47}' }),
    textField('供应方', 'supplier', { maxlength: 80 }),
    selectField('电源类别', 'kind', Object.entries(catalog.kinds)),
    noteField('00 至 23 时采购量（kWh）', 'amount', { maxlength: 192 }),
  ], async values => {
    try {
      await write('purchases', {
        actor: 'XU', id: values.id, kind: values.kind,
        supplier: values.supplier, amount: parseHours(values.amount),
      }, lot => '已登记 ' + lot.id + '，份额可供本园区同服务日核证。');
    } catch (error) {
      report(error);
    }
  });
  return [h2('采购凭证'), paragraph(catalog.parks[scope.park] + ' · ' + scope.day),
    ...parkBalances(reconciliation, catalog), balances, ...details, form,
    transferDesk({ catalog, park: scope.park, lots, transfers: reconciliation.transfers, write, report })];
}
