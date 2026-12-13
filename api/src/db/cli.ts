import { getConfig } from '../config.ts';
import { openDatabase } from './connection.ts';
import { migrate } from './migrate.ts';
import { seedFoundation } from './seed.ts';
import { seedDemoData } from './demo-seed.ts';

const command = process.argv[2];
if (command !== 'migrate' && command !== 'seed') {
  console.error('Usage: db/cli.ts migrate|seed');
  process.exitCode = 1;
} else {
  const config = getConfig();
  const db = openDatabase(config.databasePath);
  try {
    const version = migrate(db);
    if (command === 'seed') {
      seedFoundation(db);
      if (config.seedDemoData) await seedDemoData(db, config.demoPasswords);
    }
    console.log(`${command} complete; schema version ${version}`);
  } finally { db.close(); }
}
