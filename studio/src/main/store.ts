import type { ProjectRun } from '../shared/project-run.js';
import { DatabaseSync } from 'node:sqlite';
import type { Approval, Artifact, Conversation, Member, Message, Organization, Project, Task } from '../shared/domain.js';

interface Tables {
  organizations: Organization; projects: Project; conversations: Conversation; members: Member;
  runs: ProjectRun; tasks: Task; messages: Message; approvals: Approval; artifacts: Artifact;
}
type Table = keyof Tables;

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > 2) throw new Error('This database requires a newer AOM Studio.');
    if (version === 0) this.db.exec(`
      BEGIN;
      CREATE TABLE organizations(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE projects(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES organizations(id), payload TEXT NOT NULL);
      CREATE TABLE conversations(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES projects(id), payload TEXT NOT NULL);
      CREATE TABLE members(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES projects(id), payload TEXT NOT NULL);
      CREATE TABLE tasks(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL);
      CREATE TABLE messages(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL);
      CREATE TABLE approvals(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL);
      CREATE TABLE artifacts(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL);
      CREATE TABLE calls(task TEXT NOT NULL REFERENCES tasks(id), key TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(task,key));
      CREATE INDEX tasks_scope ON tasks(scope);
      CREATE INDEX messages_scope ON messages(scope);
      CREATE INDEX approvals_scope ON approvals(scope);
      CREATE INDEX artifacts_scope ON artifacts(scope);
      PRAGMA user_version=1;
      COMMIT;
    `);
    if (version < 2) this.db.exec(`
      BEGIN;
      CREATE TABLE runs(id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES conversations(id), payload TEXT NOT NULL);
      CREATE INDEX runs_scope ON runs(scope);
      PRAGMA user_version=2;
      COMMIT;
    `);
  }

  all<K extends Table>(table: K, scope?: string): Tables[K][] {
    const rows = scope === undefined
      ? this.db.prepare(`SELECT payload FROM ${table} ORDER BY rowid`).all()
      : this.db.prepare(`SELECT payload FROM ${table} WHERE scope=? ORDER BY rowid`).all(scope);
    return rows.map(row => JSON.parse(String(row.payload)));
  }

  get<K extends Table>(table: K, id: string): Tables[K] | undefined {
    const row = this.db.prepare(`SELECT payload FROM ${table} WHERE id=?`).get(id);
    return row && JSON.parse(String(row.payload));
  }

  put<K extends Table>(table: K, row: Tables[K], scope?: string) {
    const payload = JSON.stringify(row);
    if (table === 'organizations') {
      this.db.prepare('INSERT INTO organizations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(row.id, payload);
    } else {
      if (!scope) throw new Error('A storage scope is required.');
      this.db.prepare(`INSERT INTO ${table} VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE scope=excluded.scope`)
        .run(row.id, scope, payload);
    }
    return row;
  }

  removeMember(id: string) { this.db.prepare('DELETE FROM members WHERE id=?').run(id); }

  once<T>(task: string, key: string, action: () => T): T {
    return this.atomic(() => {
      const call = this.db.prepare('SELECT result FROM calls WHERE task=? AND key=?').get(task, key);
      if (call) return JSON.parse(String(call.result));
      const result = action();
      this.db.prepare('INSERT INTO calls VALUES (?,?,?)').run(task, key, JSON.stringify(result));
      return result;
    });
  }

  atomic<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() { this.db.close(); }
}
