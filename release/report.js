import { open } from 'node:fs/promises';
import { oops, scenarioMap } from './routes.js';
import { runProfile } from './check.js';

async function profile(args) {
  const [mode, profile, name, target] = args;
  if (!['split', 'full'].includes(mode) || !['desk', 'constrained'].includes(profile) || !Object.hasOwn(scenarioMap, name)) {
    throw new Error('用法：node release/report.js split|full desk|constrained working|previous|intake|transfer|mobile [输出文件]');
  }
  const result = await runProfile({ mode, profile, scenario: scenarioMap[name] });
  const payload = JSON.stringify(result, null, 2) + '\n';
  if (!target) {
    process.stdout.write(payload);
    return;
  }
  const file = await open(target, 'wx');
  try {
    await file.writeFile(payload);
  } finally {
    await file.close();
  }
}

profile(process.argv.slice(2)).catch(oops);
