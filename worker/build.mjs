import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', jpg: 'image/jpeg', png: 'image/png', txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8', webmanifest: 'application/manifest+json' };
const assets = Object.fromEntries(readdirSync('dist', { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
  const name = entry.name;
  const type = types[name.split('.').at(-1)];
  if (!type) throw Error('Unsupported asset ' + name);
  return ['/' + (name === 'index.html' ? '' : name), [type, readFileSync('dist/' + name, 'base64')]];
}));
const auth = readFileSync('worker/studio-auth.mjs', 'utf8');
const modules = ['plans', 'sanitize', 'compare', 'db', 'paddle', 'api'].map(name => readFileSync('worker/' + name + '.mjs', 'utf8'));
// Strip ESM import/export syntax and concatenate in dependency order, mirroring the
// single-file bundle the live worker ships (dist/server/index.js).
const strip = source => source
  .replace(/import[\s\S]*?from\s*'[^']*';/g, '')
  .replace(/import\s*'[^']*';/g, '');
mkdirSync('dist/server', { recursive: true });
writeFileSync('dist/server/index.js',
  strip(auth) + '\n' + modules.map(strip).join('\n') +
  '\nconst studioAssets=' + JSON.stringify(assets) + ';\n' + strip(readFileSync('worker/index.mjs', 'utf8')));
console.log('built dist/server/index.js with', Object.keys(assets).length, 'assets');
