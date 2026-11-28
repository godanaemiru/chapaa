import type { Persistence } from "./persistence.js";
import type { Transaction } from "./types.js";

const SEP = "\u0000";

export class Store {
  private txs = new Map<string, Transaction>();
  private seqs = new Map<string, number>();
  private saved = new Map<string, string>();
  private nextSeq = 1;
  private namespaces = new Map<string, Map<string, unknown>>();
  private savedKv = new Map<string, string>();
  private timer?: NodeJS.Timeout;

  constructor(
    private persistence?: Persistence,
    flushMs = 200,
  ) {
    if (!persistence) return;

    for (const { seq, tx } of persistence.loadTransactions()) {
      if (tx.state === "pending") this.interrupt(tx);
      else this.saved.set(tx.id, JSON.stringify(tx));
      this.txs.set(tx.id, tx);
      this.seqs.set(tx.id, seq);
      this.nextSeq = Math.max(this.nextSeq, seq + 1);
    }
    this.flush();

    this.timer = setInterval(() => {
      try {
        this.flush();
      } catch (err) {
        console.error("mobisim: failed to persist state", err);
      }
    }, flushMs);
    this.timer.unref();
  }

  add(tx: Transaction): void {
    this.txs.set(tx.id, tx);
    this.seqs.set(tx.id, this.nextSeq++);
  }

  get(id: string): Transaction | undefined {
    return this.txs.get(id);
  }

  findByExternalId(key: string, value: string): Transaction | undefined {
    for (const tx of this.txs.values()) {
      if (tx.ids[key] === value) return tx;
    }
    return undefined;
  }

  findByReceipt(receipt: string): Transaction | undefined {
    for (const tx of this.txs.values()) {
      if (tx.receipt === receipt) return tx;
    }
    return undefined;
  }

  list(): Transaction[] {
    return [...this.txs.values()].reverse();
  }

  /** A map that survives restarts when persistence is on. Mutations are picked up by the next flush. */
  namespace<T>(name: string): Map<string, T> {
    let ns = this.namespaces.get(name);
    if (!ns) {
      ns = new Map();
      for (const [key, json] of this.persistence?.loadNamespace(name) ?? []) {
        ns.set(key, JSON.parse(json));
        this.savedKv.set(name + SEP + key, json);
      }
      this.namespaces.set(name, ns);
    }
    return ns as Map<string, T>;
  }

  reset(): void {
    this.txs.clear();
    this.seqs.clear();
    this.saved.clear();
    this.persistence?.clearTransactions();
  }

  flush(): void {
    const p = this.persistence;
    if (!p) return;

    const txUpdates = new Map<string, string>();
    const kvUpdates = new Map<string, string>();
    const kvRemovals: string[] = [];

    p.batch(() => {
      for (const [id, tx] of this.txs) {
        const json = JSON.stringify(tx);
        if (this.saved.get(id) === json) continue;
        p.saveTransaction(id, this.seqs.get(id)!, json);
        txUpdates.set(id, json);
      }

      const live = new Set<string>();
      for (const [name, ns] of this.namespaces) {
        for (const [key, value] of ns) {
          const id = name + SEP + key;
          live.add(id);
          const json = JSON.stringify(value);
          if (this.savedKv.get(id) === json) continue;
          p.saveKv(name, key, json);
          kvUpdates.set(id, json);
        }
      }
      for (const id of this.savedKv.keys()) {
        if (live.has(id)) continue;
        const [name, key] = id.split(SEP) as [string, string];
        p.deleteKv(name, key);
        kvRemovals.push(id);
      }
    });

    for (const [id, json] of txUpdates) this.saved.set(id, json);
    for (const [id, json] of kvUpdates) this.savedKv.set(id, json);
    for (const id of kvRemovals) this.savedKv.delete(id);
  }

  close(): void {
    if (!this.persistence) return;
    clearInterval(this.timer);
    this.flush();
    this.persistence.close();
  }

  private interrupt(tx: Transaction): void {
    tx.state = "timeout";
    if (tx.provider === "daraja") tx.resultCode = 1037;
    tx.resultDesc = "Interrupted: mobisim restarted before this transaction settled";
  }
}
