import { isDeepStrictEqual } from 'node:util';
import { customers, kinds, parks, roles, from, count, code, date, slots, note, sum } from '../meters/rules.js';
import { availability } from '../matching/purchase.js';

function check(ok, message) {
  if (!ok) throw new Error('账本校验失败：' + message);
}

function record(value) {
  return value && Object.getPrototypeOf(value) === Object.prototype;
}

function timestamp(value) {
  check(typeof value === 'string' && !Number.isNaN(Date.parse(value)), '无效记录时间');
}

function checkReadings(readings) {
  const documents = new Map();
  for (const [identity, list] of Object.entries(readings)) {
    check(Array.isArray(list) && list.length, '空计量记录');
    let last = 0;
    for (const row of list) {
      from(customers, row.account, '用电户');
      date(row.day);
      check(identity === row.account + '/' + row.day, '计量归属不一致');
      count(row.revision, '计量版本', last + 1, 9999);
      last = row.revision;
      code(row.document, '计量凭据');
      check(!documents.has(row.document) || documents.get(row.document) === identity, '计量凭据归属重叠');
      documents.set(row.document, identity);
      slots(row.load, '计量电量');
      note(row.comment);
      timestamp(row.at);
    }
  }
}

function checkLots(lots) {
  for (const [id, row] of Object.entries(lots)) {
    check(code(id, '采购凭证') === row.id, '采购编号不一致');
    from(parks, row.park, '园区');
    from(kinds, row.kind, '电源类别');
    date(row.day);
    check(sum(slots(row.amount, '采购量')) > 0, '采购量为空');
    note(row.supplier, '供应方', 80);
    timestamp(row.at);
  }
}

function checkAllocations(packet, lots) {
  const hourly = Array(24).fill(0);
  const used = new Set();
  for (const portion of packet.allocations) {
    const lot = lots[portion.lot];
    check(lot && lot.park === packet.park && lot.day === packet.day && lot.kind === portion.kind, '采购归属不一致');
    const hour = count(portion.hour, '小时', 0, 23);
    count(portion.kwh, '核证量', 1, lot.amount[hour]);
    check(!used.has(lot.id + '/' + hour), '同凭证份额重复');
    used.add(lot.id + '/' + hour);
    hourly[hour] += portion.kwh;
    check(hourly[hour] <= packet.reading.load[hour], '小时覆盖超出用量');
    check(!packet.kind || packet.kind === lot.kind, '指定电源与证据不符');
  }
  check(packet.covered === sum(hourly), '覆盖合计不一致');
}

function checkCertificates(data) {
  const scopes = new Set();
  for (const [identity, list] of Object.entries(data.certificates)) {
    check(Array.isArray(list) && list.length, '空凭证历史');
    let previous = null;
    for (const packet of list) {
      const customer = from(customers, packet.account, '用电户');
      check(identity === packet.account + '/' + date(packet.day) && customer.park === packet.park, '凭证归属不一致');
      check(packet.version === (previous?.version ?? 0) + 1 && packet.previous === (previous?.version ?? null), '凭证版本断链');
      check(roles[packet.actor] === 'certifier', '经办岗位不符');
      note(packet.note);
      timestamp(packet.at);
      if (packet.kind !== null) from(kinds, packet.kind, '电源类别');
      const original = data.readings[identity]?.find(row => row.revision === packet.reading.revision);
      check(isDeepStrictEqual(original, packet.reading), '凭证冻结计量无法追溯');
      check(packet.total === sum(packet.reading.load), '凭证用电总量不一致');
      check(typeof packet.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(packet.fingerprint), '缺少核证依据');
      check(Array.isArray(packet.allocations), '份额集合无效');
      checkAllocations(packet, data.lots);
      if (packet.status === 'issued') {
        check(packet.covered > 0, '空签发');
      } else {
        check(packet.status === 'cancelled' && previous?.status === 'issued' && packet.allocations.length === 0 &&
          isDeepStrictEqual(packet.reading, previous.reading) && packet.kind === previous.kind &&
          packet.fingerprint === previous.fingerprint, '无效撤回');
      }
      previous = packet;
      scopes.add(packet.park + '/' + packet.day);
    }
  }
  for (const scope of scopes) {
    const [park, day] = scope.split('/');
    availability(data, park, day);
  }
}

export function validateLedger(data) {
  check(record(data) && data.schema === 1, '无法识别的账本版本');
  for (const key of ['readings', 'lots', 'certificates', 'operations']) {
    check(record(data[key]), '无效集合 ' + key);
  }
  checkReadings(data.readings);
  checkLots(data.lots);
  checkCertificates(data);
  const sequence = count(data.sequence, '写入序号', 0, Number.MAX_SAFE_INTEGER);
  const receipts = new Set();
  for (const [operation, row] of Object.entries(data.operations)) {
    code(operation, '办理编号');
    check(typeof row.digest === 'string' && /^[0-9a-f]{64}$/.test(row.digest), '办理摘要无效');
    check(record(row.result) && Object.hasOwn(row.result, 'value'), '回执缺失');
    const serial = count(row.result.sequence, '回执序号', 1, sequence);
    check(!receipts.has(serial), '回执序号重复');
    receipts.add(serial);
  }
  check(receipts.size === sequence, '回执序号断链');
}
