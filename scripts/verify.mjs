import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function fingerprint() {
  const files = [];
  function visit(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (['node_modules','dist','build','.local','.git','data'].includes(entry.name)) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:ts|tsx|js|mjs|sql|css|json|html)$/.test(entry.name)) files.push(path);
    }
  }
  for (const folder of ['apps','packages','scripts','tests']) visit(join(root, folder));
  files.push(join(root, 'package.json'), join(root, 'package-lock.json'), join(root, 'tsconfig.base.json'));
  const hash = createHash('sha256');
  for (const path of files.sort()) hash.update(relative(root, path)).update(readFileSync(path));
  return { digest: hash.digest('hex'), filesChecked: files.length };
}
const before = fingerprint();
const results = [];
const tests = readdirSync(new URL('../tests/integration/', import.meta.url)).filter((file) => file.endsWith('.test.ts')).sort().map((file) => `tests/integration/${file}`);
for (const args of [['scripts/typecheck.mjs'], ['--test', ...tests], ['scripts/build.mjs'], ['scripts/e2e.mjs'], ['scripts/smoke.mjs'], ['scripts/smoke-dev.mjs']]) {
  console.log(`\nVerification: node ${args.join(' ')}`);
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 360_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  results.push({ command: `node ${args.join(' ')}`, durationMs: Date.now() - started, exitCode: result.status });
}
const after = fingerprint();
if (after.digest !== before.digest) throw new Error('Source changed during verification. Rerun npm run verify against the integrated source.');
mkdirSync(join(root, '.local'), { recursive: true });
writeFileSync(join(root, '.local', 'verification-summary.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), source: after, checks: results }, null, 2));
console.log('\nPASS: all available integration, browser, build and smoke checks.');
