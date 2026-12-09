import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from './build.js';
import { observe, openChromium } from './profile.js';
import { start } from '../server.js';

export async function showView(page, name) {
  await page.locator('button[data-view="' + name + '"]').click();
  const panel = page.locator('#panel[data-ready="' + name + '"]');
  await panel.waitFor();
  return panel;
}

export async function workingDay(page) {
  const plan = await showView(page, 'preview');
  const covered = Number(await plan.locator('[data-covered]').getAttribute('data-covered'));
  await plan.getByText('查看逐时匹配').click();
  assert.equal(await plan.getByRole('region', { name: '分时核对' }).locator('tbody tr').count(), 24);
  await plan.getByLabel('签发说明').fill('核对更正后的值后重新签发');
  await plan.getByRole('button', { name: '确认签发' }).click();
  await page.locator('#status [data-state="current"]').waitFor();
  assert.match(await page.locator('#message').innerText(), /签发第 2 版/);

  const proof = await showView(page, 'trace');
  assert.equal(await proof.locator('[data-proof-version]').getAttribute('data-proof-version'), '2');
  const sources = await proof.getByRole('region', { name: '凭证采购来源' }).locator('tbody tr').count();
  assert.ok(sources >= 2);

  const history = await showView(page, 'history');
  await history.getByRole('button', { name: '查看第 1 版' }).click();
  const oldRecord = await history.locator('[data-certificate-version="1"]').innerText();
  assert.match(oldRecord, /M-MILL-09$/);
  await history.getByRole('button', { name: '对照版本' }).click();
  const changes = history.getByRole('region', { name: '变动小时' });
  await changes.waitFor();
  const changedHours = await changes.locator('tbody tr').count();
  assert.ok(changedHours > 0);
  await history.getByLabel('撤回理由').fill('按客户要求撤回当日核证');
  await history.getByRole('button', { name: '撤回当前凭证' }).click();
  await page.locator('#status [data-state="cancelled"]').waitFor();

  await page.locator('#scope select[name="account"]').selectOption('DATA');
  await page.locator('#scope button').click();
  const downstream = await showView(page, 'preview');
  const otherCovered = Number(await downstream.locator('[data-covered]').getAttribute('data-covered'));
  assert.ok(otherCovered > 0);
  return { covered, sources, oldRecord, changedHours, otherCovered };
}

export async function previousDay(page) {
  await page.locator('#scope input[type="date"]').fill('2026-12-08');
  await page.locator('#scope select[name="account"]').selectOption('COLD');
  await page.locator('#scope button').click();
  const trace = await showView(page, 'trace');
  const version = await trace.locator('[data-proof-version]').getAttribute('data-proof-version');
  assert.equal(version, '1');
  await trace.getByText('展开冻结小时证据').click();
  const hours = await trace.getByRole('region', { name: '凭证证据小时' }).locator('tbody tr').count();
  assert.equal(hours, 24);
  const source = await trace.getByRole('region', { name: '凭证采购来源' }).locator('tbody tr').innerText();
  assert.match(source, /D-HYDRO-08/);
  return { version, hours, source };
}

const transferHours = Array(24).fill('0').map((value, hour) => hour >= 8 && hour <= 21 ? '6' : value);

async function approveEveningTransfer(panel, page, id) {
  await panel.getByText('调剂办理（批准或收回）').click();
  await panel.getByLabel('授权编号').fill(id);
  await panel.getByLabel('调出凭证').selectOption('C-HYDRO-09');
  await panel.getByLabel('截止时刻（UTC）').fill('2026-12-10T00:00');
  await panel.getByLabel('00 至 23 时调剂量（kWh）').fill(transferHours.join(' '));
  await panel.getByLabel('批准说明').fill('支援江湾晚高峰');
  await panel.getByRole('button', { name: '批准调剂' }).click();
  await page.getByRole('status').filter({ hasText: '已批准 ' + id }).waitFor();
}

async function selectAccount(page, account) {
  await page.locator('#scope select[name="account"]').selectOption(account);
  await page.locator('#scope button').click();
}

export async function transferDay(page) {
  const purchase = await showView(page, 'purchase');
  const before = Number(await purchase.locator('[data-available]').getAttribute('data-available'));
  await approveEveningTransfer(purchase, page, 'T-HYDRO-09');
  const pledged = Number(await purchase.locator('[data-outbound]').getAttribute('data-outbound'));
  assert.equal(pledged, 84);
  const afterApprove = Number(await purchase.locator('[data-available]').getAttribute('data-available'));
  assert.equal(afterApprove, before - 84);

  await selectAccount(page, 'COLD');
  const jiang = await showView(page, 'purchase');
  const inbound = Number(await jiang.locator('[data-inbound]').getAttribute('data-inbound'));
  assert.equal(inbound, 84);
  await jiang.getByText('查看调剂授权').click();
  const registry = await jiang.getByRole('region', { name: '调剂授权' }).innerText();
  assert.match(registry, /T-HYDRO-09/);
  assert.match(registry, /调入自 林桥园区/);

  const plan = await showView(page, 'preview');
  const covered = Number(await plan.locator('[data-covered]').getAttribute('data-covered'));
  assert.equal(covered, 690);
  await plan.getByLabel('签发说明').fill('用调入份额补足缺口');
  await plan.getByRole('button', { name: '确认签发' }).click();
  await page.getByRole('status').filter({ hasText: '已签发第 1 版' }).waitFor();

  const proof = await showView(page, 'trace');
  assert.match(await proof.getByRole('region', { name: '凭证采购来源' }).innerText(), /调剂 T-HYDRO-09/);

  const stale = await showView(page, 'preview');
  await stale.getByLabel('签发说明').fill('停留在确认页的第二张');
  const recallStatus = await page.evaluate(async () => {
    const response = await fetch('/api/transfer-recall', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: 'RECALL-09', actor: 'XU', id: 'T-HYDRO-09', day: '2026-12-09', note: '高峰已过收回余量',
      }),
    });
    return response.status;
  });
  assert.equal(recallStatus, 201);
  await stale.getByRole('button', { name: '确认签发' }).click();
  await page.getByRole('status').filter({ hasText: '请重新核对' }).waitFor();
  await page.locator('#status [data-state="current"]').waitFor();
  assert.match(await page.locator('#status').innerText(), /第 1 版/);

  await selectAccount(page, 'MILL');
  const restored = await showView(page, 'purchase');
  const restoredAvailable = Number(await restored.locator('[data-available]').getAttribute('data-available'));
  const redeemed = covered - 633;
  assert.equal(restoredAvailable, before - redeemed);
  const outbound = await restored.locator('[data-outbound]').innerText();
  assert.match(outbound, /已兑现 57 kWh/);
  await restored.getByText('查看调剂授权').click();
  assert.match(await restored.getByRole('region', { name: '调剂授权' }).innerText(), /已收回/);

  const mill = await showView(page, 'preview');
  await mill.getByLabel('签发说明').fill('退回余量后接续签发');
  await mill.getByRole('button', { name: '确认签发' }).click();
  await page.getByRole('status').filter({ hasText: '已签发第 2 版' }).waitFor();

  await selectAccount(page, 'COLD');
  const history = await showView(page, 'history');
  await history.getByRole('button', { name: '查看第 1 版' }).click();
  await history.getByText(/签发时有效的调剂授权：T-HYDRO-09（调出凭证 C-HYDRO-09，限至 2026-12-10T00:00:00.000Z）/).waitFor();
  const evidence = await history.locator('.stacked').innerText();
  assert.match(evidence, /第 1 版 · 有效/);
  return { before, pledged, afterApprove, inbound, covered, redeemed, restoredAvailable };
}

export async function transferMobile(page) {
  await selectAccount(page, 'MILL');
  const purchase = await showView(page, 'purchase');
  await purchase.locator('[data-available]').waitFor();
  const scriptBytes = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => new URL(entry.name).pathname.startsWith('/assets/'))
    .reduce((total, entry) => total + entry.encodedBodySize, 0));
  const linAvailable = Number(await purchase.locator('[data-available]').getAttribute('data-available'));

  await selectAccount(page, 'COLD');
  await selectAccount(page, 'MILL');
  await selectAccount(page, 'COLD');
  const jiang = await showView(page, 'purchase');
  await jiang.getByText('江湾园区 · 2026-12-09').waitFor();
  const jiangAvailable = Number(await jiang.locator('[data-available]').getAttribute('data-available'));
  assert.notEqual(jiangAvailable, linAvailable);
  const balanceText = await jiang.locator('[data-available]').innerText();
  await page.waitForTimeout(900);
  assert.equal(Number(await jiang.locator('[data-available]').getAttribute('data-available')), jiangAvailable);
  assert.equal(await jiang.locator('[data-available]').innerText(), balanceText);
  await jiang.getByText('江湾园区 · 2026-12-09').waitFor();

  await selectAccount(page, 'MILL');
  const lin = await showView(page, 'purchase');
  await approveEveningTransfer(lin, page, 'T-MOBILE-1');
  await selectAccount(page, 'COLD');
  const jiangAgain = await showView(page, 'purchase');
  const inbound = Number(await jiangAgain.locator('[data-inbound]').getAttribute('data-inbound'));
  assert.equal(inbound, 84);
  const plan = await showView(page, 'preview');
  const covered = Number(await plan.locator('[data-covered]').getAttribute('data-covered'));
  assert.equal(covered, 690);
  await plan.getByLabel('签发说明').fill('窄屏办理调入签发');
  await plan.getByRole('button', { name: '确认签发' }).click();
  await page.getByRole('status').filter({ hasText: '已签发第 1 版' }).waitFor();
  return { scriptBytes, linAvailable, jiangAvailable, inbound, covered };
}

export async function runProfile({ mode, profile, scenario }) {
  const work = await mkdtemp(join(tmpdir(), 'energy-attestation-'));
  let browser;
  let server;
  try {
    const directory = join(work, 'sites');
    const manifest = await build({ mode, directory });
    server = await start({ file: join(work, 'ledger.json'), directory });
    browser = await openChromium();
    const observed = await observe(browser, { endpoint: server.endpoint, manifest, profile, scenario });
    return observed;
  } finally {
    await Promise.all([browser?.close(), server?.close()]);
    await rm(work, { recursive: true, force: true });
  }
}

export async function acceptance() {
  const split = await runProfile({ mode: 'split', profile: 'desk', scenario: workingDay });
  const full = await runProfile({ mode: 'full', profile: 'desk', scenario: workingDay });
  const constrained = await runProfile({ mode: 'split', profile: 'constrained', scenario: previousDay });
  const transferSplit = await runProfile({ mode: 'split', profile: 'desk', scenario: transferDay });
  const transferFull = await runProfile({ mode: 'full', profile: 'desk', scenario: transferDay });
  const mobile = await runProfile({ mode: 'split', profile: 'constrained', scenario: transferMobile });
  assert.match(split.initialState, /待复核/);
  assert.deepEqual(split.business, full.business);
  assert.ok(split.initial.encodedBodyBytes < full.initial.encodedBodyBytes);
  assert.ok(split.initial.requests > 0);
  assert.ok(split.interaction.requests > 0);
  assert.equal(full.interaction.requests, 0);
  assert.ok(constrained.initial.encodedBodyBytes > 0);
  assert.ok(constrained.interaction.encodedBodyBytes > 0);
  assert.ok(constrained.marks['desk:trace:ready'] > constrained.marks['desk:shell:bound']);
  assert.deepEqual(transferSplit.business, transferFull.business);
  assert.ok(mobile.business.scriptBytes > 0 && mobile.business.scriptBytes <= 14 * 1024,
    '首屏园区余额前脚本响应体 ' + mobile.business.scriptBytes + ' 字节，超出 14 KiB');
  return { split, full, constrained, transferSplit, transferFull, mobile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const results = await acceptance();
  console.log(JSON.stringify(results, null, 2));
}
