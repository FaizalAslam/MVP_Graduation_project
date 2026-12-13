import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const commands = [
  ['node_modules/typescript/bin/tsc', '-p', 'packages/contracts/tsconfig.json'],
  ['node_modules/typescript/bin/tsc', '-p', 'apps/api/tsconfig.json'],
  ['node_modules/vite/bin/vite.js', 'build', '--config', 'apps/web/vite.config.ts'],
];
for (const args of commands) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
cpSync(new URL('../apps/api/src/db/migrations/', import.meta.url),
  new URL('../apps/api/dist/db/migrations/', import.meta.url), { recursive: true });
