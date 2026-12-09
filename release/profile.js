import { access } from 'node:fs/promises';
import { chromium } from 'playwright-core';

export async function openChromium() {
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  await access(executablePath);
  return chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

function bundleRequests(entries) {
  return entries.filter(entry => entry.path.startsWith('/assets/') && entry.path.endsWith('.js'));
}

function summarize(entries, assets) {
  const scripts = bundleRequests(entries);
  return {
    requests: scripts.length,
    encodedBodyBytes: scripts.reduce((total, row) => total + row.encodedBodySize, 0),
    transferBytes: scripts.reduce((total, row) => total + row.transferSize, 0),
    paths: scripts.map(row => row.path),
    gzipOfScripts: scripts.reduce((total, row) => total + (assets.get(row.path)?.gzip ?? 0), 0),
  };
}

async function snapshot(page) {
  return page.evaluate(() => {
    const didLoad = entry => entry.responseEnd > 0;
    const entries = performance.getEntriesByType('resource').filter(didLoad).map(entry => ({
      path: new URL(entry.name).pathname,
      initiator: entry.initiatorType,
      encodedBodySize: entry.encodedBodySize,
      transferSize: entry.transferSize,
      start: entry.startTime,
      end: entry.responseEnd,
    }));
    return {
      entries,
      navigation: performance.getEntriesByType('navigation').map(entry => ({
        response: entry.responseEnd, interactive: entry.domInteractive,
      }))[0],
      marks: Object.fromEntries(performance.getEntriesByType('mark').map(mark => [mark.name, mark.startTime])),
    };
  });
}

async function setupSampling(page, context, profile) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (profile === 'constrained') {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 45,
      downloadThroughput: 220_000,
      uploadThroughput: 110_000,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  return cdp;
}

function browserError(response, errors) {
  if (response.status() >= 400 && ![404, 409].includes(response.status())) {
    errors.push(response.status() + ' ' + new URL(response.url()).pathname);
  }
}

export async function observe(browser, { endpoint, manifest, profile = 'desk', scenario }) {
  const context = await browser.newContext({
    viewport: profile === 'constrained' ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    serviceWorkers: 'block',
  });
  const errors = [];
  const external = [];
  const assets = new Map(manifest.bundles.map(row => [row.path, row]));
  try {
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === endpoint) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => browserError(response, errors));
    const cdp = await setupSampling(page, context, profile);
    await cdp.send('Performance.enable');
    await page.coverage.startJSCoverage({ reportAnonymousScripts: false });
    await page.goto(endpoint, { waitUntil: 'load' });
    await page.locator('#summary[aria-busy="false"]').waitFor();
    const initial = await snapshot(page);
    const initialState = await page.locator('#status').innerText();
    const business = await scenario(page);
    const complete = await snapshot(page);
    const coverage = (await page.coverage.stopJSCoverage()).filter(row => {
      return row.url && assets.has(new URL(row.url).pathname);
    }).map(row => ({
      path: new URL(row.url).pathname,
      characters: row.source.length,
      functions: row.functions.length,
      executedFunctions: row.functions.filter(fn => fn.ranges[0]?.count > 0).length,
    }));
    const metrics = await cdp.send('Performance.getMetrics');
    const frame = Object.fromEntries(metrics.metrics.filter(row =>
      ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'JSHeapUsedSize'].includes(row.name),
    ).map(row => [row.name, row.value]));
    const initialPaths = new Set(initial.entries.map(row => row.path));
    const later = complete.entries.filter(row => !initialPaths.has(row.path));
    if (errors.length || external.length) throw new Error(JSON.stringify({ errors, external }));
    return {
      mode: manifest.mode, profile, browser: browser.version(),
      initial: summarize(initial.entries, assets), interaction: summarize(later, assets),
      initialState, business, marks: complete.marks, navigation: complete.navigation,
      apiPaths: complete.entries.filter(row => row.path.startsWith('/api/')).map(row => row.path),
      frame, coverage,
    };
  } finally {
    await context.close();
  }
}
