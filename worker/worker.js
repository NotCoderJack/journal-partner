// worker/src/sauc-protocol.mjs
var MESSAGE_TYPE = {
  FULL_CLIENT_REQUEST: 1,
  AUDIO_ONLY_REQUEST: 2,
  FULL_SERVER_RESPONSE: 9,
  ERROR_RESPONSE: 15
};
var FLAG = {
  NONE: 0,
  // no sequence field follows the header
  POSITIVE_SEQ: 1,
  // header + int32 positive sequence
  LAST_NO_SEQ: 2,
  // last packet, no sequence field
  NEGATIVE_SEQ: 3
  // last packet, header + int32 negative sequence
};
var SERIALIZATION = { NONE: 0, JSON: 1 };
var COMPRESSION = { NONE: 0, GZIP: 1 };
var GZIP_NOT_SUPPORTED = "gzip/deflate are not available in this runtime";
async function gzipBytes(bytes) {
  if (typeof CompressionStream !== "function") throw new Error(GZIP_NOT_SUPPORTED);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzipBytes(bytes) {
  if (typeof DecompressionStream !== "function") throw new Error(GZIP_NOT_SUPPORTED);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function assembleFrame(type, flags, serComp, payload, sequence) {
  const body = payload ?? new Uint8Array(0);
  const prefixLength = sequence === null ? 8 : 12;
  const prefix = new Uint8Array(prefixLength);
  const view = new DataView(prefix.buffer);
  prefix[0] = 17;
  prefix[1] = (type & 15) << 4 | flags & 15;
  prefix[2] = serComp & 255;
  prefix[3] = 0;
  let offset = 4;
  if (sequence !== null) {
    view.setInt32(offset, sequence, false);
    offset += 4;
  }
  view.setUint32(offset, body.length, false);
  const out = new Uint8Array(prefixLength + body.length);
  out.set(prefix);
  out.set(body, prefixLength);
  return out;
}
async function buildFullClientRequest({ uid = "journal-partner", context = "" } = {}) {
  const payload = {
    user: { uid, platform: "cloudflare-worker" },
    audio: { format: "pcm", rate: 16e3, bits: 16, channel: 1 },
    request: {
      model_name: "bigmodel",
      enable_punc: true,
      enable_itn: true,
      result_type: "full",
      ...context ? { corpus: { context } } : {}
    }
  };
  const compressed = await gzipBytes(new TextEncoder().encode(JSON.stringify(payload)));
  return assembleFrame(
    MESSAGE_TYPE.FULL_CLIENT_REQUEST,
    FLAG.NONE,
    SERIALIZATION.JSON << 4 | COMPRESSION.GZIP,
    compressed,
    null
  );
}
function buildAudioFrame(pcm, sequence, last = false) {
  return assembleFrame(
    MESSAGE_TYPE.AUDIO_ONLY_REQUEST,
    last ? FLAG.NEGATIVE_SEQ : FLAG.POSITIVE_SEQ,
    SERIALIZATION.NONE << 4 | COMPRESSION.NONE,
    pcm,
    last ? -sequence : sequence
  );
}
async function parseServerResponse(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 4) throw new Error("SAUC frame too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== 17) throw new Error(`SAUC: unexpected protocol byte 0x${view.getUint8(0).toString(16)}`);
  const type = view.getUint8(1) >> 4;
  const flags = view.getUint8(1) & 15;
  const compression = view.getUint8(2) & 15;
  let offset = 4;
  let sequence = null;
  if (flags === FLAG.POSITIVE_SEQ || flags === FLAG.NEGATIVE_SEQ) {
    sequence = view.getInt32(offset, false);
    offset += 4;
  }
  if (type === MESSAGE_TYPE.ERROR_RESPONSE) {
    const code = view.getInt32(offset, false);
    const size2 = view.getUint32(offset + 4, false);
    const message = new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + size2));
    return { type, sequence, code, message };
  }
  const size = view.getUint32(offset, false);
  offset += 4;
  let payload = bytes.subarray(offset, offset + size);
  if (compression === COMPRESSION.GZIP) payload = await gunzipBytes(payload);
  return { type, sequence, json: JSON.parse(new TextDecoder().decode(payload)) };
}
function extractPcmS16leMono16k(bytes) {
  const tag = (offset2, length) => String.fromCharCode(...bytes.subarray(offset2, offset2 + length));
  if (bytes.byteLength < 44 || tag(0, 4) !== "RIFF" || tag(8, 4) !== "WAVE") {
    throw new Error("Only WAV audio is supported — the worker cannot decode compressed containers (m4a/webm/mp3).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      format = {
        codec: view.getUint16(offset + 8, true),
        channels: view.getUint16(offset + 10, true),
        sampleRate: view.getUint32(offset + 12, true),
        bits: view.getUint16(offset + 22, true)
      };
    } else if (id === "data") {
      data = bytes.subarray(offset + 8, Math.min(offset + 8 + size, bytes.byteLength));
    }
    offset += 8 + size + size % 2;
  }
  if (!format || !data) throw new Error("Malformed WAV: missing fmt/data chunk.");
  if (format.codec !== 1) throw new Error(`Only uncompressed PCM WAV is supported (codec ${format.codec}).`);
  if (format.channels !== 1) throw new Error(`Only mono WAV is supported (${format.channels} channels).`);
  if (format.bits !== 16) throw new Error(`Only 16-bit WAV is supported (${format.bits}-bit).`);
  if (format.sampleRate !== 16e3) throw new Error(`Only 16 kHz WAV is supported (got ${format.sampleRate} Hz) — update the journal-partner plugin.`);
  if (data.length === 0) throw new Error("WAV carries no audio data.");
  return data;
}

// worker/src/sauc-session.mjs
var SAUC_HOST = "openspeech.bytedance.com";
var SAUC_PATH = "/api/v3/sauc/bigmodel_async";
var DEFAULT_RESOURCE_ID = "volc.seedasr.sauc.duration";
var FRAME_BYTES = 16e3 * 2 * 0.2;
var SEND_PACING_MS = 3;
var FINAL_GRACE_MS = 5e3;
var BASE_SESSION_TIMEOUT_MS = 3e4;
var MAX_SESSION_TIMEOUT_MS = 12e4;
function sessionTimeoutMs(pcmBytes) {
  const durationMs = pcmBytes / 32;
  return Math.min(BASE_SESSION_TIMEOUT_MS + durationMs, MAX_SESSION_TIMEOUT_MS);
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function runSaucSession(pcm, { apiKey, resourceId, connect: connect2 }) {
  const connectId = crypto.randomUUID();
  const { ws } = await connect2(`https://${SAUC_HOST}${SAUC_PATH}`, {
    Upgrade: "websocket",
    "X-Api-Key": apiKey,
    "X-Api-Resource-Id": resourceId,
    "X-Api-Connect-Id": connectId,
    "X-Api-Sequence": "-1"
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    let lastText = "";
    let graceTimer = null;
    const sessionTimer = setTimeout(() => {
      finish(reject, new Error("SAUC session timed out"));
    }, sessionTimeoutMs(pcm.length));
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(sessionTimer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      try {
        ws.close(1e3, "done");
      } catch {
      }
      settle(value);
    };
    ws.addEventListener("message", (event) => {
      Promise.resolve().then(() => parseServerResponse(new Uint8Array(event.data))).then((frame) => {
        if (frame.type === MESSAGE_TYPE.ERROR_RESPONSE) {
          finish(reject, new Error(`SAUC error ${frame.code}: ${frame.message}`));
          return;
        }
        if (frame.type === MESSAGE_TYPE.FULL_SERVER_RESPONSE) {
          const text = frame.json?.result?.text;
          if (typeof text === "string" && text.length > 0) lastText = text;
          if (graceTimer !== null) clearTimeout(graceTimer);
          graceTimer = setTimeout(() => finish(resolve, lastText), FINAL_GRACE_MS);
        }
      }).catch((error) => finish(reject, error));
    });
    ws.addEventListener("close", () => finish(resolve, lastText));
    ws.addEventListener("error", () => finish(reject, new Error("SAUC websocket error")));
    void (async () => {
      try {
        ws.send((await buildFullClientRequest()).buffer);
        let sequence = 1;
        for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
          sequence += 1;
          const last = offset + FRAME_BYTES >= pcm.length;
          const chunk = pcm.subarray(offset, Math.min(offset + FRAME_BYTES, pcm.length));
          ws.send(buildAudioFrame(chunk, sequence, last).buffer);
          if (!last) await sleep(SEND_PACING_MS);
        }
        if (graceTimer === null) {
          graceTimer = setTimeout(() => finish(resolve, lastText), FINAL_GRACE_MS);
        }
      } catch (error) {
        finish(reject, error);
      }
    })();
  });
}
async function handleTranscriptionRequest(request, env, { connect: connect2 }) {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };
  const jsonResponse = (body, status) => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders }
  });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  const url = new URL(request.url);
  if (request.method !== "POST" || !["/", "/v1/audio/transcriptions"].includes(url.pathname)) {
    return jsonResponse({ error: { message: "POST /v1/audio/transcriptions with multipart/form-data is the only supported call." } }, 404);
  }
  const secret = (env.WORKER_SECRET ?? "").trim();
  const apiKey = (env.VOLC_API_KEY ?? "").trim();
  if (!secret || !apiKey) {
    return jsonResponse({ error: { message: "Server is not configured: set WORKER_SECRET and VOLC_API_KEY." } }, 200);
  }
  const authorization = request.headers.get("Authorization") ?? "";
  if (authorization !== `Bearer ${secret}`) {
    return jsonResponse({ error: { message: "Unauthorized." } }, 200);
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: { message: "multipart/form-data body required." } }, 200);
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return jsonResponse({ error: { message: 'Missing "file" field.' } }, 200);
  }
  let pcm;
  try {
    pcm = extractPcmS16leMono16k(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    return jsonResponse({ error: { message: error instanceof Error ? error.message : String(error) } }, 200);
  }
  try {
    const text = await runSaucSession(pcm, {
      apiKey,
      resourceId: (env.VOLC_RESOURCE_ID ?? "").trim() || DEFAULT_RESOURCE_ID,
      connect: connect2
    });
    return jsonResponse({ text }, 200);
  } catch (error) {
    return jsonResponse({ error: { message: error instanceof Error ? error.message : String(error) } }, 200);
  }
}

// worker/src/worker.js
async function connect(url, headers) {
  const upgrade = await fetch(url, { headers });
  if (!upgrade.webSocket) {
    const detail = await upgrade.text().catch(() => "");
    throw new Error(`SAUC handshake failed (HTTP ${upgrade.status}): ${detail.slice(0, 300) || upgrade.statusText || "no websocket"}`);
  }
  const ws = upgrade.webSocket;
  ws.accept();
  return { ws };
}
var worker_default = {
  async fetch(request, env) {
    return handleTranscriptionRequest(request, env, { connect });
  }
};
export {
  worker_default as default
};
