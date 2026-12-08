/**
 * Journal Partner STT proxy — Aliyun Function Compute (FC 3.0, Web 函数).
 *
 * Same shared logic as the Cloudflare Worker (sauc-protocol.mjs /
 * sauc-session.mjs) with a Node transport: the outbound WebSocket dials
 * wss:// directly via the `ws` package — full custom-header support, and the
 * domestic function instance reaches openspeech.bytedance.com without any
 * cross-border hop. Deployed as a single bundled index.cjs (see
 * aliyun/README.md); configuration comes from environment variables
 * VOLC_API_KEY / WORKER_SECRET / VOLC_RESOURCE_ID.
 */

import { createServer } from 'node:http';
import WebSocket from 'ws';
import { SAUC_HOST, SAUC_PATH, handleTranscriptionRequest } from '../worker/src/sauc-session.mjs';

/** Node transport: dial the SAUC gateway with the `ws` package. */
function connect(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace(/^https:/, 'wss:'), { headers, handshakeTimeout: 15000 });
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    ws.once('open', () => settle(resolve, {
      ws: {
        // Normalized EventTarget-ish surface matching the Cloudflare socket.
        addEventListener: (type, cb) => ws.on(type, (arg) => {
          if (type === 'message') cb({ data: arg.data ?? arg }); // Buffer is a Uint8Array
          else cb({});
        }),
        send: (data) => ws.send(data),
        close: () => ws.close(),
      },
    }));
    ws.once('error', (err) => settle(reject, new Error(`SAUC handshake failed: ${err.message}`)));
    ws.once('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => settle(reject, new Error(`SAUC handshake failed (HTTP ${res.statusCode}): ${body.slice(0, 300) || res.statusMessage || 'no upgrade'}`)));
    });
  });
}

const PORT = Number(process.env.FC_SERVER_PORT ?? process.env.PORT ?? 9000);
const server = createServer(async (req, res) => {
  try {
    const url = `http://127.0.0.1:${PORT}${req.url}`;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = new Request(url, {
      method: req.method,
      headers: new Headers(req.headers),
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
      duplex: 'half',
    });
    const env = {
      WORKER_SECRET: process.env.WORKER_SECRET ?? '',
      VOLC_API_KEY: process.env.VOLC_API_KEY ?? '',
      VOLC_RESOURCE_ID: process.env.VOLC_RESOURCE_ID ?? '',
    };
    const response = await handleTranscriptionRequest(request, env, { connect });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : String(error) } }));
  }
});

server.listen(PORT, () => {
  console.log(`journal-partner-stt listening on :${PORT}`);
});
