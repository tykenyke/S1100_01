import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export function openLocalDatabase(filename, migrations) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY)');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const name of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) {
      if (db.prepare('SELECT 1 FROM _local_migrations WHERE name = ?').get(name)) continue;
      db.exec(readFileSync(path.join(migrations, name), 'utf8'));
      db.prepare('INSERT INTO _local_migrations (name) VALUES (?)').run(name);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  function statement(sql, args = []) {
    return {
      bind: (...values) => statement(sql, values),
      first(column) {
        const row = db.prepare(sql).get(...args);
        return column === undefined ? row ?? null : row?.[column] ?? null;
      },
      all() {
        return {results: db.prepare(sql).all(...args), success: true, meta: {}};
      },
      run() {
        const prepared = db.prepare(sql);
        if (prepared.columns().length) return this.all();
        const {changes, lastInsertRowid} = prepared.run(...args);
        return {results: [], success: true, meta: {changes, last_row_id: lastInsertRowid}};
      }
    };
  }
  return {
    prepare: statement,
    batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = statements.map(item => item.run());
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close()
  };
}
