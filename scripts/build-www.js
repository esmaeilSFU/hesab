// Copy the web app into www/, the folder Capacitor packs into the iPhone and Android apps: `npm run build:www`.
// The website itself still serves the files from the repo root; nothing here changes it.
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'www');

// Root files the app loads. Tooling (eslint.config.js, package.json, tokens.json, Code.gs) stays out.
const keep = new Set(['.html', '.js', '.css', '.svg', '.png', '.webp', '.ico', '.webmanifest']);
const skip = new Set(['eslint.config.js']);

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (entry.isFile() && keep.has(extname(entry.name)) && !skip.has(entry.name)) {
    await cp(join(root, entry.name), join(out, entry.name));
  }
}
await cp(join(root, 'vendor'), join(out, 'vendor'), { recursive: true });
console.log('Hesab: web app copied to www/');
