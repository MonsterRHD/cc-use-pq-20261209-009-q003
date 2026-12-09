import { rollup } from 'rollup';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const project = fileURLToPath(new URL('..', import.meta.url));
const consoleDir = join(project, 'console');

function manifestOf(mode, output) {
  const bundles = output.filter(file => file.type === 'chunk').map(file => ({
    path: '/assets/' + file.fileName,
    entry: file.isEntry,
    name: file.name,
    bytes: Buffer.byteLength(file.code),
    gzip: gzipSync(file.code).length,
    imports: file.imports.map(name => '/assets/' + name),
    dynamic: file.dynamicImports.map(name => '/assets/' + name),
  }));
  return { mode, bundles };
}

export async function build({ mode = 'split', directory = join(project, 'dist') } = {}) {
  if (mode !== 'split' && mode !== 'full') throw new Error('构建版本只能为 split 或 full');
  const destination = resolve(directory);
  await mkdir(dirname(destination), { recursive: true });
  const temp = await mkdtemp(join(dirname(destination), '.' + basename(destination) + '-'));
  const bundle = await rollup({
    input: join(consoleDir, 'app.js'),
    onwarn(warning, handler) {
      if (warning.code === 'CIRCULAR_DEPENDENCY') throw new Error(warning.message);
      handler(warning);
    },
  });
  try {
    const { output } = await bundle.write({
      dir: join(temp, 'assets'),
      format: 'es',
      entryFileNames: '[name]-[hash].js',
      chunkFileNames: '[name]-[hash].js',
      inlineDynamicImports: mode === 'full',
    });
    const manifest = manifestOf(mode, output);
    const entry = manifest.bundles.find(file => file.entry);
    const template = await readFile(join(consoleDir, 'index.html'), 'utf8');
    await writeFile(join(temp, 'index.html'), template.replace('/ENTRY', entry.path));
    await cp(join(consoleDir, 'style.css'), join(temp, 'style.css'));
    await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await rm(destination, { recursive: true, force: true });
    await rename(temp, destination);
    return manifest;
  } finally {
    await bundle.close();
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2] ?? 'split';
  const directory = mode === 'split' ? join(project, 'dist') : join(project, 'output', 'full');
  const manifest = await build({ mode, directory });
  console.log(JSON.stringify(manifest, null, 2));
}
