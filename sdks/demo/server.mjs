// A stand-in Crumb for the demo apps and their tests: the calls the SDKs make,
// with everything kept in memory. No packages needed.
// Run: node sdks/demo/server.mjs [port]
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const ago = min => new Date(Date.now() - min * 60_000).toISOString();

function seed() {
  const msg = (kind, author_name, body, min) => ({ id: randomUUID(), kind, author_name, body, created_at: ago(min), attachments: [] });
  return {
    next: 15,
    items: [
      { short_id: "FB-14", title: "Let me split an order between two drivers", type: "idea", status: "planned", turn: "team", min: 60 * 24 * 20, messages: [
        msg("customer", "Dana Reyes", "On busy Fridays one driver can’t carry a catering order.", 60 * 24 * 22),
        msg("vendor", "Priya", "Good idea. We planned it for the next release.", 60 * 24 * 20),
      ] },
      { short_id: "FB-12", title: "The order screen freezes after a refund", type: "bug", status: "progress", turn: "you", min: 9, messages: [
        msg("customer", "Dana Reyes", "I refunded order 1182, and the screen stopped answering. I had to close the app.", 60 * 5),
        msg("vendor", "Marcus", "Thanks Dana. Does it also happen when you refund only part of an order?", 9),
      ] },
      { short_id: "FB-9", title: "Can I export last month’s tips?", type: "question", status: "resolved", turn: null, min: 60 * 24 * 30, messages: [] },
    ],
    files: new Map(),
    refs: new Map(),
  };
}

export function start(port = 4700, { accent = "#5B2EE5", draftMs = 2500 } = {}) {
  let db = seed();
  const log = [];
  let down = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;
    const json = (status, body) => {
      if (!path.startsWith("/__")) log.push({ method: req.method, path, status });
      res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "OPTIONS") return json(200, {});
    if (path === "/__reset") { db = seed(); log.length = 0; down = false; return json(200, {}); }
    // Drops every connection, for a device that can't turn its network off.
    if (path === "/__down") { down = true; return json(200, {}); }
    if (path === "/__up") { down = false; return json(200, {}); }
    if (down) return req.socket.destroy();
    if (path === "/__log") return json(200, log);
    if (path === "/__reply") { // the team answers: { short_id, body }
      const b = JSON.parse(raw);
      const it = db.items.find(i => i.short_id === b.short_id);
      it.messages.push({ id: randomUUID(), kind: "vendor", author_name: "Marcus", body: b.body, created_at: ago(0), attachments: [] });
      it.min = 0;
      return json(200, {});
    }
    if (path.startsWith("/files/")) {
      const f = db.files.get(path.slice(7));
      if (!f) return json(404, { error: "not_found" });
      res.writeHead(200, { "content-type": f.mime, "access-control-allow-origin": "*" });
      return res.end(f.data);
    }
    if (!/^Bearer .+/.test(req.headers.authorization ?? "")) return json(401, { error: "jwt_missing" });

    if (path === "/api/v1/me") return json(200, { workspace: { name: "Plateful", accent, voice: true }, user: { name: "Dana Reyes" } });
    if (path === "/api/v1/uploads") {
      const f = part(req, raw);
      if (!f?.data.length) return json(400, { error: "missing_file" });
      const id = randomUUID();
      db.files.set(id, f);
      return json(201, { id });
    }
    if (path === "/api/v1/voice-drafts") {
      const f = part(req, raw);
      if (!f?.mime.startsWith("audio/")) return json(415, { error: "unsupported_type" });
      await new Promise(r => setTimeout(r, draftMs));
      return json(200, { type: "bug", title: "Tips are missing from the daily report", body: "Yesterday’s report shows no tips. The day before it was correct." });
    }
    const attach = ids => (ids ?? []).map(id => {
      const f = db.files.get(id);
      return { id, filename: f.name, content_type: f.mime, size_bytes: f.data.length, url: `${url.origin}/files/${id}` };
    });
    if (path === "/api/v1/items" && req.method === "GET") {
      const items = [...db.items].sort((a, b) => a.min - b.min).map(i => ({
        short_id: i.short_id, title: i.title, type: i.type, status: i.status, turn: i.turn, updated_at: ago(i.min), merged: false,
        last_vendor_reply_at: i.messages.filter(m => m.kind === "vendor").pop()?.created_at ?? null,
      }));
      return json(200, { items });
    }
    if (path === "/api/v1/items") {
      const b = JSON.parse(raw);
      if (db.refs.has(b.client_ref)) return json(200, { short_id: db.refs.get(b.client_ref) });
      if (!b.type && !b.voice) return json(400, { error: "invalid_body" });
      const short_id = `FB-${db.next++}`;
      db.refs.set(b.client_ref, short_id);
      const messages = b.body || b.attachment_ids?.length
        ? [{ id: randomUUID(), kind: "customer", author_name: "Dana Reyes", body: b.body ?? "", created_at: ago(0), attachments: attach(b.attachment_ids) }] : [];
      db.items.push({ short_id, title: b.title, type: b.type ?? "idea", status: "open", turn: "team", min: 0, messages });
      return json(201, { short_id });
    }
    const it = db.items.find(i => path === `/api/v1/items/${i.short_id}`);
    if (!it) return json(404, { error: "item_not_found" });
    if (req.method === "POST") {
      const b = JSON.parse(raw);
      if (!b.body && !b.attachment_ids?.length) return json(400, { error: "missing_body" });
      it.messages.push({ id: randomUUID(), kind: "customer", author_name: "Dana Reyes", body: b.body ?? "", created_at: ago(0), attachments: attach(b.attachment_ids) });
      it.min = 0;
      return json(201, {});
    }
    json(200, { item: { short_id: it.short_id, title: it.title, type: it.type, status: it.status, status_reason: null, merged: false }, workspace: { name: "Plateful" }, messages: it.messages });
  });
  return new Promise(r => server.listen(port, () => r({ port: server.address().port, log, close: () => server.close() })));
}

// The one `file` in a multipart body.
function part(req, raw) {
  const mark = /boundary="?([^";]+)/.exec(req.headers["content-type"] ?? "")?.[1];
  if (!mark) return null;
  const at = raw.indexOf('name="file"') < 0 ? raw.indexOf("name=file") : raw.indexOf('name="file"');
  const from = raw.indexOf("\r\n\r\n", at);
  const to = raw.indexOf(`\r\n--${mark}`, from);
  if (at < 0 || from < 0 || to < 0) return null;
  const head = raw.subarray(raw.lastIndexOf(`--${mark}`, at), from).toString();
  return { name: /filename="?([^"\r\n;]+)/i.exec(head)?.[1] ?? "file", mime: /content-type:\s*([^\r\n;]+)/i.exec(head)?.[1] ?? "", data: raw.subarray(from + 4, to) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await start(Number(process.argv[2] ?? 4700));
  console.log(`Stand-in Crumb on http://localhost:${s.port}`);
}
