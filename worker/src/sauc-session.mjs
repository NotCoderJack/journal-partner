/**
 * Shared SAUC streaming session + transcription endpoint logic, used by both
 * the Cloudflare Worker (worker/src/worker.js) and the Aliyun Function
 * Compute bundle (aliyun/fc-server.mjs). Platform differences are confined
 * to the `connect` transport adapter.
 */

import {
  MESSAGE_TYPE,
  buildAudioFrame,
  buildFullClientRequest,
  extractPcmS16leMono16k,
  parseServerResponse,
} from './sauc-protocol.mjs';

// Outbound WebSocket upgrades go out as https:// + `Upgrade: websocket` on
// Cloudflare (the Workers fetch API refuses wss:// URLs); the Node adapter
// dials wss:// directly.
export const SAUC_HOST = 'openspeech.bytedance.com';
export const SAUC_PATH = '/api/v3/sauc/bigmodel_async';
export const DEFAULT_RESOURCE_ID = 'volc.seedasr.sauc.duration';
// 200 ms of 16 kHz s16le mono — the packet size Volc recommends for
// bidirectional streaming. Near-zero pacing: the whole segment uploads in one
// burst (TCP buffers absorb it) so per-segment latency stays at one round trip.
const FRAME_BYTES = 16000 * 2 * 0.2;
const SEND_PACING_MS = 3;
// The server usually closes the session after the final result; if it
// doesn't, resolve once this grace period passes with what we have.
const FINAL_GRACE_MS = 5000;
// Base budget plus real headroom for the audio's own duration: a hung session
// still fails fast, but a long single-shot recording (non-realtime mode) gets
// proportional time. Capped at two minutes.
const BASE_SESSION_TIMEOUT_MS = 30000;
const MAX_SESSION_TIMEOUT_MS = 120000;

function sessionTimeoutMs(pcmBytes) {
  const durationMs = pcmBytes / 32; // 16 kHz s16le mono = 32 bytes per ms
  return Math.min(BASE_SESSION_TIMEOUT_MS + durationMs, MAX_SESSION_TIMEOUT_MS);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Stream `pcm` through one SAUC session and resolve with the final text.
 *
 * `connect(url, headers)` must return a WebSocket-like object with
 * addEventListener('message'|'close'|'error'), send(ArrayBuffer) and
 * close() — both the Cloudflare fetch-upgrade socket and the Node `ws`
 * adapter expose exactly that surface.
 */
export async function runSaucSession(pcm, { apiKey, resourceId, connect }) {
  const connectId = crypto.randomUUID();
  const { ws } = await connect(`https://${SAUC_HOST}${SAUC_PATH}`, {
    Upgrade: 'websocket',
    'X-Api-Key': apiKey,
    'X-Api-Resource-Id': resourceId,
    'X-Api-Connect-Id': connectId,
    'X-Api-Sequence': '-1',
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    let lastText = '';
    let graceTimer = null;
    const sessionTimer = setTimeout(() => {
      finish(reject, new Error('SAUC session timed out'));
    }, sessionTimeoutMs(pcm.length));
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(sessionTimer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      try { ws.close(1000, 'done'); } catch { /* already closed */ }
      settle(value);
    };

    ws.addEventListener('message', (event) => {
      Promise.resolve()
        .then(() => parseServerResponse(new Uint8Array(event.data)))
        .then((frame) => {
          if (frame.type === MESSAGE_TYPE.ERROR_RESPONSE) {
            finish(reject, new Error(`SAUC error ${frame.code}: ${frame.message}`));
            return;
          }
          if (frame.type === MESSAGE_TYPE.FULL_SERVER_RESPONSE) {
            const text = frame.json?.result?.text;
            // result_type=full → every response carries the text so far.
            if (typeof text === 'string' && text.length > 0) lastText = text;
            // Arm/refresh the grace window: once results flow, resolve soon
            // after the stream goes quiet even if the server never closes.
            if (graceTimer !== null) clearTimeout(graceTimer);
            graceTimer = setTimeout(() => finish(resolve, lastText), FINAL_GRACE_MS);
          }
        })
        .catch((error) => finish(reject, error));
    });
    ws.addEventListener('close', () => finish(resolve, lastText));
    ws.addEventListener('error', () => finish(reject, new Error('SAUC websocket error')));

    void (async () => {
      try {
        ws.send((await buildFullClientRequest()).buffer);
        // The gateway auto-assigns sequence 1 to the full client request, so
        // audio frames must start at 2 (the closing frame repeats the last
        // sequence negated).
        let sequence = 1;
        for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
          sequence += 1;
          const last = offset + FRAME_BYTES >= pcm.length;
          const chunk = pcm.subarray(offset, Math.min(offset + FRAME_BYTES, pcm.length));
          ws.send(buildAudioFrame(chunk, sequence, last).buffer);
          if (!last) await sleep(SEND_PACING_MS);
        }
        // Safety net for recordings where the server returns no frames at all.
        if (graceTimer === null) {
          graceTimer = setTimeout(() => finish(resolve, lastText), FINAL_GRACE_MS);
        }
      } catch (error) {
        finish(reject, error);
      }
    })();
  });
}

// Late binding comment removed: MESSAGE_TYPE is imported at the top like
// every other symbol.

/**
 * The OpenAI-compatible transcription endpoint shared by both platforms.
 * `env` must provide WORKER_SECRET, VOLC_API_KEY and optional
 * VOLC_RESOURCE_ID; `connect` is the platform WebSocket transport adapter.
 */
export async function handleTranscriptionRequest(request, env, { connect }) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  const jsonResponse = (body, status) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  const url = new URL(request.url);
  if (request.method !== 'POST' || !['/', '/v1/audio/transcriptions'].includes(url.pathname)) {
    return jsonResponse({ error: { message: 'POST /v1/audio/transcriptions with multipart/form-data is the only supported call.' } }, 404);
  }

  const secret = (env.WORKER_SECRET ?? '').trim();
  const apiKey = (env.VOLC_API_KEY ?? '').trim();
  if (!secret || !apiKey) {
    return jsonResponse({ error: { message: 'Server is not configured: set WORKER_SECRET and VOLC_API_KEY.' } }, 200);
  }
  const authorization = request.headers.get('Authorization') ?? '';
  if (authorization !== `Bearer ${secret}`) {
    return jsonResponse({ error: { message: 'Unauthorized.' } }, 200);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: { message: 'multipart/form-data body required.' } }, 200);
  }
  const file = form.get('file');
  if (!(file instanceof File)) {
    return jsonResponse({ error: { message: 'Missing "file" field.' } }, 200);
  }
  // NB: the multipart `prompt` field (cross-segment context from the plugin)
  // is deliberately NOT forwarded — passing it as SAUC corpus.context makes
  // the gateway fail every session with 55000000 after the first request.

  let pcm;
  try {
    pcm = extractPcmS16leMono16k(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    return jsonResponse({ error: { message: error instanceof Error ? error.message : String(error) } }, 200);
  }

  try {
    const text = await runSaucSession(pcm, {
      apiKey,
      resourceId: (env.VOLC_RESOURCE_ID ?? '').trim() || DEFAULT_RESOURCE_ID,
      connect,
    });
    return jsonResponse({ text }, 200);
  } catch (error) {
    // Errors ride in the body with HTTP 200: the Obsidian requestUrl client
    // throws on non-2xx and drops the body, which would hide the actual
    // reason (the plugin surfaces body.error.message in its failure notice).
    return jsonResponse({ error: { message: error instanceof Error ? error.message : String(error) } }, 200);
  }
}
