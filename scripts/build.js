// The "build" for a project with nothing to compile: prove it can ship. Run
// with production dependencies only (as CI does) it also catches a package that
// was added to devDependencies by mistake.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from '../games.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = readdirSync(root, { recursive: true })
  .filter((f) => /\.(c|m)?js$/.test(f) && !/(^|[\\/])(node_modules|\.[^\\/]+)[\\/]/.test(f));
for (const f of files) execFileSync(process.execPath, ['--check', join(root, f)], { stdio: 'inherit' });
console.log(`✓ ${files.length} scripts parse`);

const port = await new Promise((r) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const server = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: port }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', (c) => no(new Error(`server exited (${c})`))); });
  const pages = ['/', ...GAMES.filter((g) => g.status === 'live').flatMap((g) => [g.path, g.path.replace(/host$/, 'play')])];
  for (const page of pages) {
    const res = await fetch(`http://localhost:${port}${page}`);
    if (!res.ok) throw new Error(`${page} → ${res.status}`);
    // every local script and stylesheet the page asks for must exist
    for (const [, ref] of (await res.text()).matchAll(/(?:src|href)="([^"#]+\.(?:js|css))"/g)) {
      const asset = new URL(ref, res.url);
      if (asset.origin === new URL(res.url).origin && !(await fetch(asset)).ok) throw new Error(`${page} needs missing ${asset.pathname}`);
    }
  }
  console.log(`✓ server boots, ${pages.length} pages and their assets load`);
} finally { server.kill(); }
