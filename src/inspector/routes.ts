import type { FastifyPluginAsync } from "fastify";
import type { ChaosPatch } from "../core/types.js";
import type { ProviderContext } from "../providers/types.js";

const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>jaribio inspector</title>
<style>
  body{font:14px system-ui;margin:2rem;max-width:960px}
  table{border-collapse:collapse;width:100%}
  td,th{border-bottom:1px solid #ddd;padding:.4rem;text-align:left;vertical-align:top}
  code{font-size:12px}
</style>
<h1>jaribio</h1>
<p><button onclick="fetch('/__jaribio/reset',{method:'POST'}).then(load)">Reset</button></p>
<table>
  <thead><tr><th>Time</th><th>Provider</th><th>Phone</th><th>Amount</th><th>Scenario</th><th>State</th><th>Callbacks</th><th></th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<script>
async function load() {
  const txs = await (await fetch('/__jaribio/transactions')).json();
  document.getElementById('rows').innerHTML = txs.map(t => '<tr><td>' + t.createdAt.slice(11, 19) + '</td><td>' + t.provider + ' ' + t.kind + '</td><td>' + t.phone + '</td><td>' + t.amount + '</td><td>' + t.scenario + '</td><td>' + t.state + '</td><td>' + t.attempts.map(a => '<code>' + (a.status ?? a.error) + '</code>').join(' ') + '</td><td><button onclick="resend(\\'' + t.id + '\\')">Resend</button></td></tr>').join('');
}
async function resend(id) { await fetch('/__jaribio/transactions/' + id + '/resend', {method: 'POST'}); load(); }
load(); setInterval(load, 1000);
</script>`;

export const inspectorRoutes =
  (ctx: ProviderContext): FastifyPluginAsync =>
  async (app) => {
    app.get("/__jaribio/", async (_req, reply) => reply.type("text/html").send(PAGE));
    app.get("/__jaribio/transactions", async () => ctx.store.list());

    app.get("/__jaribio/chaos", async () => ctx.chaos.config);

    app.put<{ Body: ChaosPatch }>("/__jaribio/chaos", async (req, reply) => {
      try {
        ctx.chaos.update(req.body ?? {});
        return ctx.chaos.config;
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    app.post("/__jaribio/reset", async () => {
      ctx.dispatcher.clear();
      ctx.store.reset();
      return { ok: true };
    });

    app.post<{ Params: { id: string } }>("/__jaribio/transactions/:id/resend", async (req, reply) => {
      const tx = ctx.store.get(req.params.id);
      if (!tx?.callbackPayload) return reply.code(404).send({ error: "no callback to resend" });
      await ctx.dispatcher.send(tx, tx.callbackPayload);
      return { ok: true };
    });
  };
