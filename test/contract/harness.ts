import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { buildServer } from "../../src/server.js";

export interface Reply {
  status?: number;
  body: unknown;
}

export class Harness {
  app!: FastifyInstance;
  base = "";
  private receiver!: FastifyInstance;
  private received: { tag: string; body: unknown }[] = [];
  private counter = 0;

  async start() {
    this.receiver = Fastify();
    for (const method of ["post", "put"] as const) {
      this.receiver[method]("/cb", async (req) => {
        this.received.push({ tag: String((req.query as Record<string, string>).c), body: req.body });
        return {};
      });
    }
    this.receiver.post("/validate", async () => ({ ResultCode: "0", ResultDesc: "Accepted" }));
    await this.receiver.listen({ port: 0, host: "127.0.0.1" });
    this.base = `http://127.0.0.1:${(this.receiver.server.address() as AddressInfo).port}`;
    this.app = buildServer({ callbackDelayMs: 100 });
    await this.app.ready();
  }

  async stop() {
    await this.app.close();
    await this.receiver.close();
  }

  next(): number {
    return ++this.counter;
  }

  tag(): string {
    return `t${this.next()}`;
  }

  cb(tag: string): string {
    return `${this.base}/cb?c=${tag}`;
  }

  async call(
    method: "GET" | "POST" | "PUT",
    url: string,
    opts: { headers?: Record<string, string>; payload?: unknown } = {},
  ): Promise<Reply> {
    const res = await this.app.inject({
      method,
      url,
      headers: opts.headers,
      payload: opts.payload as object | undefined,
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : "" };
  }

  async callbacks(tag: string, count = 1, ms = 5000): Promise<unknown[]> {
    const end = Date.now() + ms;
    for (;;) {
      const hits = this.received.filter((r) => r.tag === tag);
      if (hits.length >= count) return hits.map((r) => r.body);
      if (Date.now() > end) throw new Error(`timed out waiting for ${count} callback(s) tagged ${tag}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}
