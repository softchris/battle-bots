// Builds the GitHub Pages copy of the game into docs/play/, next to the project page:
//   https://<owner>.github.io/battle-bots/play/
// It's the same game, set to run fights in the browser (no server needed). Bots that run in n8n and saved
// replay links need the server (npm start or Docker), so that version hides them.
//
//   node tools/build-pages.mjs        then commit docs/play
import { cp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'docs', 'play');
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
await cp(join(ROOT, 'public'), OUT, { recursive: true });
await cp(join(ROOT, 'src'), join(OUT, 'src'), { recursive: true, filter: (f) => !f.endsWith('n8n.js') });
const index = join(OUT, 'index.html');
let html = await readFile(index, 'utf8');
html = html.replace('<html lang="en">', '<html lang="en" data-static>').replace('<base href="/">', '<base href="./">');
if (!html.includes('data-static')) throw new Error('index.html has no <html lang="en"> to mark');
await writeFile(index, html);
await writeFile(join(ROOT, 'docs', '.nojekyll'), ''); // serve files as they are, no Jekyll
console.log('Built docs/play/: the game runs fights in the browser there.');
