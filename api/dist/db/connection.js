import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
export function openDatabase(path) {
    if (path !== ':memory:')
        mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (path !== ':memory:')
        db.exec('PRAGMA journal_mode = WAL;');
    return db;
}
/** Commands are synchronous inside an SQLite write transaction; never await work here. */
export function transaction(db, operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = operation();
        if (result instanceof Promise)
            throw new Error('Transactions must be synchronous');
        db.exec('COMMIT');
        return result;
    }
    catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}
