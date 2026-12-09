import { open, readFile, rename, mkdir, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validateLedger } from './validate.js';
import { code, demand } from '../meters/rules.js';

export function emptyLedger() {
  return { schema: 1, sequence: 0, readings: {}, lots: {}, certificates: {}, operations: {}, transfers: {} };
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function fingerprint(body) {
  return createHash('sha256').update(JSON.stringify(stable(body))).digest('hex');
}

async function writeSnapshot(path, snapshot) {
  const temp = path + '.' + randomUUID() + '.tmp';
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(snapshot) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export async function openLedger(file, { bootstrap = () => {}, clock = () => new Date() } = {}) {
  const location = resolve(file);
  await mkdir(dirname(location), { recursive: true });
  const lockPath = location + '.lock';
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('账本已被另一个实例打开，或上一次异常退出留下了锁文件：' + lockPath);
    }
    throw error;
  }

  async function release() {
    await lock.close();
    await unlink(lockPath);
  }

  let state;
  try {
    await lock.writeFile(String(process.pid));
    try {
      state = { ...emptyLedger(), ...JSON.parse(await readFile(location, 'utf8')) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = emptyLedger();
      bootstrap(state);
      validateLedger(state);
      await writeSnapshot(location, state);
    }
    validateLedger(state);
  } catch (error) {
    await release();
    throw error;
  }

  let pending = Promise.resolve();
  let closed = false;
  return {
    read(query) {
      demand(!closed, 'closed', '账本已关闭', 503);
      return structuredClone(query(state));
    },
    write(action, body, apply) {
      demand(!closed, 'closed', '账本已关闭', 503);
      const id = code(body.operation, '办理编号');
      const digest = fingerprint({ action, body });
      const result = pending.then(async () => {
        const prior = state.operations[id];
        if (prior) {
          demand(prior.digest === digest, 'operation-conflict', '办理编号已有不同请求', 409);
          return { ...structuredClone(prior.result), replayed: true };
        }
        const working = structuredClone(state);
        const at = clock().toISOString();
        const value = apply(working, at);
        const receipt = { value, sequence: ++working.sequence };
        working.operations[id] = { digest, result: receipt };
        await writeSnapshot(location, working);
        state = working;
        return { ...structuredClone(receipt), replayed: false };
      });
      pending = result.catch(() => {});
      return result;
    },
    async close() {
      if (closed) return;
      closed = true;
      await pending;
      await release();
    },
  };
}
