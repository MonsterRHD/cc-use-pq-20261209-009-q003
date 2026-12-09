import { h2, paragraph, table, hourLabel, kwh, edit, noteField, disclosure } from './dom.js';

export async function render({ read, write, catalog }) {
  let plan;
  try {
    plan = await read('preview');
  } catch (error) {
    if (error.code === 'reading-missing') {
      return [h2('核对及签发'), paragraph('请先收录当日计量再核对可覆盖份额。')];
    }
    throw error;
  }

  const source = plan.kind ? catalog.kinds[plan.kind] : '全部电源';
  const summary = paragraph('计量第 ' + plan.reading.revision + ' 版 · ' + source + ' · 当日覆盖 ' +
    kwh(plan.covered) + '，待覆盖 ' + kwh(plan.unmatched), { 'data-covered': plan.covered });
  const hours = table(['小时', '计量', '覆盖', '缺口', '采购凭证'], plan.hours.map(row => [
    hourLabel(row.hour), kwh(row.load), kwh(row.covered), kwh(row.unmatched),
    row.used.map(part => (part.transfer ? '调剂 ' + part.transfer : part.lot) + ' ' + kwh(part.kwh)).join('，') || '—',
  ]), '分时核对');
  const content = [h2('核对及签发'), summary, disclosure('查看逐时匹配', [hours])];
  if (!plan.covered) return [...content, paragraph('当前没有可签发的绿电份额。')];
  if (plan.certificateVersion) {
    content.push(paragraph('重新签发会以当前计量与可用份额核证，旧版可在凭证沿革中查阅。'));
  }
  content.push(edit('确认签发', [noteField('签发说明', 'note')], values => write('certificate', {
    actor: 'ZHAO', expected: plan.certificateVersion, fingerprint: plan.fingerprint, note: values.note,
  }, packet => '已签发第 ' + packet.version + ' 版，覆盖 ' + kwh(packet.covered) + '。')));
  return content;
}
