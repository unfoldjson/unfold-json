import { build } from 'esbuild';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const test = args.includes('--test');
const pro = args.find(arg => arg.startsWith('--pro='));
const output = args.find(arg => arg.startsWith('--outdir='));
if (args.some(arg => arg !== '--test' && !arg.startsWith('--pro=') && !arg.startsWith('--outdir='))
    || pro === '--pro=' || output === '--outdir=') {
  throw new Error('Usage: node scripts/build.mjs [--test] [--pro=<path>] [--outdir=<path>]');
}

const outdir = output ? output.slice('--outdir='.length) : test ? 'dist-test' : 'dist';
const manifest = JSON.parse(await readFile('src/manifest.json', 'utf8'));
if (test) manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*', 'file:///*'];
const common = {
  bundle: true,
  minify: true,
  legalComments: 'none',
  target: 'chrome120',
  alias: { '@unfold/pro': resolve(pro ? pro.slice('--pro='.length) : 'src/pro-stub', 'index.js') },
  define: { __UJ_TEST__: String(test) },
};

if (!output) await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await Promise.all([
  build({
    ...common,
    entryPoints: {
      background: 'src/background.js',
      options: 'src/options/options.js',
      'viewer-page': 'src/viewer/viewer-page.js',
      welcome: 'src/welcome/welcome.js',
    },
    format: 'esm',
    outdir,
  }),
  ...[false, true].map(auto => build({
    ...common,
    define: { ...common.define, __UJ_AUTO__: String(auto) },
    entryPoints: ['src/content.js'],
    format: 'iife',
    outfile: `${outdir}/${auto ? 'content-auto' : 'content'}.js`,
  })),
  ...[
    'viewer.css', 'extension-pages.css', 'options/options.html', 'viewer/viewer.html',
    'welcome/welcome.html', 'welcome/sample.json',
  ].map(source => copyFile(`src/${source}`, `${outdir}/${source.split('/').at(-1)}`)),
  cp('icons', `${outdir}/icons`, { recursive: true }),
  writeFile(`${outdir}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n'),
]);
console.log(`Built ${outdir}/`);
