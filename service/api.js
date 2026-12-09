import { code, count, customers, date, demand, from, kinds, parks, roles, role } from '../meters/rules.js';
import { acceptReading, history, listReadings } from '../meters/readings.js';
import { purchaseBalances, registerLot } from '../matching/purchase.js';
import { approveTransfer, recallTransfer } from '../matching/transfer.js';
import { reconcile } from '../matching/reconcile.js';
import { currentPlan } from '../matching/allocate.js';
import { cancel, certificate, compare, historyOf, issue } from '../attest/certificates.js';
import { sampleDay, samplePreviousDay } from './sample.js';

const limit = 64 * 1024;

async function input(request) {
  demand(request.headers['content-type']?.split(';')[0] === 'application/json',
    'content-type', '请使用 JSON 提交', 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      demand(false, 'body-limit', '本次办理数据过大', 413);
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    demand(false, 'json', '提交内容无法解析', 400);
  }
  demand(body && Object.getPrototypeOf(body) === Object.prototype, 'json', '提交内容须为 JSON 对象', 400);
  return body;
}

function optionalInt(query, name) {
  if (!query.has(name)) return null;
  const value = query.get(name);
  demand(/^\d{1,5}$/.test(value), 'version', '凭证版本无效');
  return count(Number(value), '凭证版本', 1, 99999);
}

function catalog() {
  return { customers, parks, kinds, roles, defaultDay: sampleDay, previousDay: samplePreviousDay };
}

const reads = {
  '/api/catalog': catalog,
  '/api/readings': (data, q) => listReadings(data, q.day, q.park ? from(parks, q.park, '园区') && q.park : null),
  '/api/reading-history': (data, q) => history(data, q.account, q.day),
  '/api/purchases': (data, q, params, now) => purchaseBalances(data, q.park, q.day, now),
  '/api/reconciliation': (data, q, params, now) => reconcile(data, q.park, q.day, now),
  '/api/preview': (data, q, params, now) => currentPlan(data, q.account, q.day, q.kind || null, now),
  '/api/certificate-history': (data, q) => historyOf(data, q.account, q.day),
  '/api/certificate': (data, q, params) => certificate(data, q.account, q.day, optionalInt(params, 'version')),
  '/api/compare': (data, q, params) => compare(data, q.account, q.day, optionalInt(params, 'first'), optionalInt(params, 'last')),
};

const writes = {
  '/api/readings': ['meter', acceptReading],
  '/api/purchases': ['purchase', registerLot],
  '/api/transfers': ['purchase', approveTransfer],
  '/api/transfer-recall': ['purchase', recallTransfer],
  '/api/certificate': ['certifier', issue],
  '/api/cancel': ['certifier', cancel],
};

export function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  response.end(body);
}

export async function serveApi(request, response, url, ledger, now = () => new Date().toISOString()) {
  const path = url.pathname;
  if (request.method === 'GET' && Object.hasOwn(reads, path)) {
    const query = Object.fromEntries(url.searchParams);
    return sendJson(response, 200, ledger.read(data => reads[path](data, query, url.searchParams, now())));
  }
  if (request.method === 'POST' && Object.hasOwn(writes, path)) {
    const [duty, apply] = writes[path];
    const body = await input(request);
    role(body.actor, duty);
    code(body.operation, '办理编号');
    date(body.day);
    const receipt = await ledger.write(path, body, (state, at) => apply(state, body, at));
    return sendJson(response, receipt.replayed ? 200 : 201, receipt);
  }
  demand(!Object.hasOwn(reads, path) && !Object.hasOwn(writes, path), 'method', '该入口不支持此操作', 405);
  demand(false, 'route', '该入口不存在', 404);
}
