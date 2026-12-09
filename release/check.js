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
  assert.match(split.initialState, /待复核/);
  assert.deepEqual(split.business, full.business);
  assert.ok(split.initial.encodedBodyBytes < full.initial.encodedBodyBytes);
  assert.ok(split.initial.requests > 0);
  assert.ok(split.interaction.requests > 0);
  assert.equal(full.interaction.requests, 0);
  assert.ok(constrained.initial.encodedBodyBytes > 0);
  assert.ok(constrained.interaction.encodedBodyBytes > 0);
  assert.ok(constrained.marks['desk:trace:ready'] > constrained.marks['desk:shell:bound']);
  return { split, full, constrained };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const results = await acceptance();
  console.log(JSON.stringify(results, null, 2));
}
