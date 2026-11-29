import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

export const token = () => randomBytes(32).toString('hex');
export const digest = (value) => createHash('sha256').update(value).digest('hex');

export function openDatabase(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(root, 'workspaces.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS stations(
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      salt TEXT NOT NULL, verifier TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
      hash TEXT PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clients(
      id INTEGER PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id), name TEXT NOT NULL,
      UNIQUE(station, name COLLATE NOCASE), UNIQUE(station, id)
    );
    CREATE TABLE IF NOT EXISTS writing_jobs(
      spot INTEGER PRIMARY KEY REFERENCES spots(id), started INTEGER NOT NULL, options TEXT
    );
    CREATE TABLE IF NOT EXISTS writing_usage(
      station INTEGER NOT NULL REFERENCES stations(id), day TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(station, day)
    );
    CREATE TABLE IF NOT EXISTS spots(
      id INTEGER PRIMARY KEY, station INTEGER NOT NULL REFERENCES stations(id), client INTEGER,
      title TEXT NOT NULL, brief TEXT NOT NULL, script TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(station, client) REFERENCES clients(station, id)
    );
  `);
  return db;
}

export function issueInvite(db) {
  const code = token();
  db.prepare('INSERT INTO invites VALUES (?,?)').run(digest(code), Date.now() + 7 * 86400000);
  return code;
}
