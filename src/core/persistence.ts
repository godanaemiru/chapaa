import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Transaction } from "./types.js";

const SCHEMA_VERSION = 1;

export class Persistence {
  private db: DatabaseSync;
  private upsertTx: StatementSync;
  private upsertKv: StatementSync;
  private removeKv: StatementSync;

  constructor(path: string) {
    const sqlite = process.getBuiltinModule("node:sqlite");
    if (!sqlite) {
      throw new Error("SQLite persistence needs Node.js 22.13 or newer (node:sqlite is unavailable).");
    }
    this.db = new sqlite.DatabaseSync(path);

    const { user_version: version } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error(`Database schema version ${version} is newer than this mobisim supports (${SCHEMA_VERSION}).`);
    }

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);

    this.upsertTx = this.db.prepare(
      "INSERT INTO transactions (id, seq, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    );
    this.upsertKv = this.db.prepare(
      "INSERT INTO kv (namespace, key, value) VALUES (?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value",
    );
    this.removeKv = this.db.prepare("DELETE FROM kv WHERE namespace = ? AND key = ?");
  }

  loadTransactions(): { seq: number; tx: Transaction }[] {
    const rows = this.db.prepare("SELECT seq, data FROM transactions ORDER BY seq").all() as {
      seq: number;
      data: string;
    }[];
    return rows.map((row) => ({ seq: row.seq, tx: JSON.parse(row.data) as Transaction }));
  }

  loadNamespace(namespace: string): [string, string][] {
    const rows = this.db.prepare("SELECT key, value FROM kv WHERE namespace = ?").all(namespace) as {
      key: string;
      value: string;
    }[];
    return rows.map((row) => [row.key, row.value]);
  }

  saveTransaction(id: string, seq: number, json: string): void {
    this.upsertTx.run(id, seq, json);
  }

  saveKv(namespace: string, key: string, json: string): void {
    this.upsertKv.run(namespace, key, json);
  }

  deleteKv(namespace: string, key: string): void {
    this.removeKv.run(namespace, key);
  }

  clearTransactions(): void {
    this.db.exec("DELETE FROM transactions");
  }

  batch(fn: () => void): void {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
