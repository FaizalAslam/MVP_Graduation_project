import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const project of ['packages/contracts', 'apps/api', 'apps/web']) {
  const result = spawnSync(process.execPath, [
    'node_modules/typescript/bin/tsc', '--project', `${project}/tsconfig.json`,
    ...(project === 'packages/contracts' ? [] : ['--noEmit']),
  ], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
