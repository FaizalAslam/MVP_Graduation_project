import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env };
// Windows app sandboxes may redirect LOCALAPPDATA despite an existing user cache.
const userCache = join(homedir(), 'AppData', 'Local', 'ms-playwright');
if (process.platform === 'win32' && !env.PLAYWRIGHT_BROWSERS_PATH && existsSync(userCache)) env.PLAYWRIGHT_BROWSERS_PATH = userCache;
for (const file of readdirSync(join(root, 'tests/e2e')).filter((file) => /^phase\d+(?:-[a-z]+)?\.mjs$/.test(file)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
  console.log(`\nBrowser verification: ${file}`);
  const result = spawnSync(process.execPath, [`tests/e2e/${file}`], { cwd: root, env, stdio: 'inherit', timeout: 180_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
