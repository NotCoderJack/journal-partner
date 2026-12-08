/**
 * Journal Partner STT proxy — Cloudflare Worker.
 *
 * Thin platform shell: the OpenAI-compatible endpoint and the SAUC session
 * live in shared modules (sauc-protocol.mjs / sauc-session.mjs) and are also
 * used by the Aliyun Function Compute bundle (aliyun/). This file provides
 * only the Cloudflare pieces — the fetch handler and the outbound WebSocket
 * transport (a fetch() with `Upgrade: websocket` returns response.webSocket;
 * custom auth headers reach openspeech.bytedance.com this way, which a
 * mobile WebView could never set itself).
 *
 * Configuration (Worker environment variables):
 *   VOLC_API_KEY    — Volcengine console API Key (x-api-key auth)
 *   WORKER_SECRET   — shared secret; the plugin sends it as the Bearer token
 *   VOLC_RESOURCE_ID— optional, defaults to volc.seedasr.sauc.duration
 *
 * Deploy: see worker/README.md (dashboard paste or wrangler). The bundle is
 * built with `npm run build:worker` into worker/worker.js (single file,
 * paste-ready).
 */

import { handleTranscriptionRequest } from './sauc-session.mjs';

/** Cloudflare transport: upgrade an https:// fetch into a client WebSocket. */
async function connect(url, headers) {
  const upgrade = await fetch(url, { headers });
  if (!upgrade.webSocket) {
    const detail = await upgrade.text().catch(() => '');
    throw new Error(`SAUC handshake failed (HTTP ${upgrade.status}): ${detail.slice(0, 300) || upgrade.statusText || 'no websocket'}`);
  }
  const ws = upgrade.webSocket;
  ws.accept();
  return { ws };
}

export default {
  async fetch(request, env) {
    return handleTranscriptionRequest(request, env, { connect });
  },
};
