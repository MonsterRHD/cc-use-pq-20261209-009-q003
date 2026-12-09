import assert from 'node:assert/strict';
import { previousDay, showView, transferDay, transferMobile, workingDay } from './check.js';

export async function intake(page) {
  const meter = await showView(page, 'meter');
  await meter.getByRole('spinbutton', { name: '计量版本' }).fill('3');
  await meter.getByLabel('计量凭据').fill('M-MILL-09-R3');
  await meter.getByLabel('00 至 23 时用量').fill(Array(24).fill('70').join(' '));
  await meter.getByLabel('收录说明').fill('用于核对新收录后各办理工作区的版本关系');
  await meter.getByRole('button', { name: '收录计量' }).click();
  await page.getByRole('status').filter({ hasText: '已收录，当前使用第 3 版。' }).waitFor();
  const procurement = await showView(page, 'purchase');
  const before = Number(await procurement.locator('[data-available]').getAttribute('data-available'));
  await procurement.getByLabel('采购凭证', { exact: true }).fill('NEW-WIND-09');
  await procurement.getByLabel('供应方').fill('沿江风场');
  await procurement.getByLabel('电源类别').selectOption('wind');
  await procurement.getByLabel('00 至 23 时采购量').fill(Array(24).fill('25').join(','));
  await procurement.getByRole('button', { name: '收录采购' }).click();
  await page.getByRole('status').filter({ hasText: '已登记 NEW-WIND-09' }).waitFor();
  await procurement.locator('[data-available="' + (before + 600) + '"]').waitFor();
  const occupied = await procurement.getByText(/待复核凭证仍占用/).innerText();
  const plan = await showView(page, 'preview');
  const covered = Number(await plan.locator('[data-covered]').getAttribute('data-covered'));
  assert.ok(covered > 1200);
  return { before, available: before + 600, occupied, covered };
}

export const scenarioMap = Object.freeze({
  working: workingDay, previous: previousDay, intake, transfer: transferDay, mobile: transferMobile,
});

export function oops(error) {
  console.error(error);
  process.exitCode = 1;
}
