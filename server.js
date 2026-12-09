import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openLedger } from './ledger/store.js';
import { TicketError } from './meters/rules.js';
import { sendJson, serveApi } from './service/api.js';
import { loadSample } from './service/sample.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

async function servePage(request, response, path, directory) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new TicketError('method', '页面只支持读取', 405);
  }
  if (path === '/') path = '/index.html';
  if (!/^\/(?:assets\/)?[a-zA-Z0-9_.-]+\.(?:html|css|js)$/.test(path)) {
    throw new TicketError('route', '页面不存在', 404);
  }
  const file = join(directory, path);
  let size;
  try {
    const attributes = await stat(file);
    if (attributes.isFile()) size = attributes.size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (size === undefined) throw new TicketError('route', '页面不存在', 404);
  const body = request.method === 'HEAD' ? undefined : await readFile(file);
  response.writeHead(200, {
    'Content-Type': types[extname(path)],
    'Content-Length': size,
    'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

export async function start({
  file = join(here, '.local', 'ledger.json'),
  directory = join(here, 'dist'),
  port = 0,
  host = '127.0.0.1',
  bootstrap = loadSample,
  clock,
} = {}) {
  const time = clock ?? (() => new Date());
  const ledger = await openLedger(file, { bootstrap, clock: time });
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        return await serveApi(request, response, url, ledger, () => time().toISOString());
      }
      await servePage(request, response, url.pathname, directory);
    } catch (error) {
      const known = error instanceof TicketError;
      if (!known) console.error(error);
      if (!response.headersSent) {
        sendJson(response, known ? error.status : 500, {
          error: known ? error.code : 'internal',
          message: known ? error.message : '账本暂不能完成办理',
          detail: known ? error.detail : undefined,
        });
      } else {
        response.end();
      }
    }
  });
  try {
    await new Promise((finish, fail) => {
      server.once('error', fail);
      server.listen(port, host, finish);
    });
  } catch (error) {
    await ledger.close();
    throw error;
  }
  const endpoint = 'http://' + host + ':' + server.address().port;
  return {
    endpoint,
    async close() {
      await new Promise((finish, fail) => server.close(error => error ? fail(error) : finish()));
      await ledger.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const instance = await start({ port: Number(process.env.PORT ?? 4173), file: process.env.LEDGER_FILE });
  console.log('园区绿电核证台 ' + instance.endpoint);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => instance.close().catch(error => {
      console.error(error);
      process.exitCode = 1;
    }));
  }
}
