# Journal Partner STT Proxy（豆包语音识别中转 Worker）

一个 Cloudflare Worker，把插件发出的 OpenAI 兼容转写请求转发给**火山引擎大模型流式语音识别**（doubao-seed-asr）。

**为什么需要它**：火山网关要求在 WebSocket 握手时携带 `x-api-key` 等自定义请求头，而浏览器 / 手机 WebView 的 WebSocket 无法自定义头。服务端 fetch 没有这个限制，所以由 Worker 完成握手和鉴权。

- 手机 + 桌面同一套配置，逐句实时出字
- 全程零转码：插件发 16 kHz PCM WAV，火山吃 PCM，Worker 只搬运字节
- 费用：Cloudflare Workers 免费层（每天 10 万次请求，个人用量远够）；火山 ASR 按识别时长计费

---

## 一、准备两个 Key

1. **火山引擎 API Key**：打开 [语音技术控制台 → API Keys](https://console.volcengine.com/speech/new/setting/apikeys?projectName=default)，创建一个 API Key 并复制（这就是 `x-api-key`）。同时确认已开通「大模型流式语音识别模型」（按量计费）。
2. **自定义一个共享密钥**：随便一串长随机文本即可（比如 `openssl rand -hex 24` 生成），用来防止别人盗用你的 Worker 烧火山额度。这是 `WORKER_SECRET`。

## 二、部署 Worker（二选一）

### 方式 A：控制台粘贴（推荐，不装任何工具）

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → 选 **"Hello World!"** 模板 → 给 Worker 起名（如 `journal-partner-stt`）→ **Deploy**。
2. 部署后点 **Edit code**（编辑代码），全选删除默认代码，粘贴本仓库 `worker/worker.js` 的**全部内容**，点右上 **Deploy**。
3. 回到 Worker 页面 → **Settings** → **Variables and Secrets**（变量和机密）→ 添加两条：
   - `VOLC_API_KEY` = 火山 API Key（类型选 Secret）
   - `WORKER_SECRET` = 你自定义的共享密钥（类型选 Secret）
4. 保存后你得到一个地址，形如 `https://journal-partner-stt.<你的子域>.workers.dev`。

> 也可命令行部署：`npm i -g wrangler && wrangler login`，然后在 `worker/` 目录执行
> `wrangler secret put VOLC_API_KEY`、`wrangler secret put WORKER_SECRET`、`wrangler deploy`。

### 验证 Worker

```bash
# 用一段 16 kHz 单声道 16bit WAV 测试（无正文时返回 {"text": "..."}）
curl -s -X POST "https://journal-partner-stt.<你的子域>.workers.dev/v1/audio/transcriptions" \
  -H "Authorization: Bearer <WORKER_SECRET>" \
  -F "file=@test.wav" -F "model=whisper-1"
```

返回 `{"text":"..."}` 即部署成功；401 说明 WORKER_SECRET 不匹配；400 会带具体音频格式原因。

## 三、插件配置（手机 / 桌面相同）

Obsidian → 设置 → Journal Partner → 语音识别：

| 设置项 | 填什么 |
|---|---|
| 启用语音识别 | 开 |
| STT 端点 | `https://journal-partner-stt.<你的子域>.workers.dev/v1/audio/transcriptions` |
| API Key | `WORKER_SECRET` 的值（不是火山 Key！火山 Key 只在 Worker 环境变量里） |
| 模型名 | 随意（Worker 统一走豆包 bigmodel） |
| 实时转写 | 开（边说边逐句出字） |

之后录音条里的语音会经 Worker 转给豆包识别，识别文本逐句追加到日记。

## 四、说明与注意

- **音频要求**：插件始终上传 16 kHz 单声道 16-bit WAV（本版起插件自动重采样，对 OpenAI 官方接口同样兼容）。Worker 收到非此规格的 WAV 会返回 400 并说明原因。
- **上下文**：插件逐句发送时会把上一句末尾文本作为 `prompt` 传入，Worker 映射为热词上下文（corpus.context），提高跨句连贯性。
- **安全**：`VOLC_API_KEY` 只存在于 Worker 环境变量（Secret），插件和笔记里都不会出现；`WORKER_SECRET` 泄露时直接在 CF 控制台换一个即可。
- **本地源码**：`worker/src/`（`worker.js` + `sauc-protocol.mjs`）是可读源码；`worker/worker.js` 是 `npm run build:worker` 产出的单文件部署包（两者同仓库维护，改源码后重新构建）。
- **测试**：`node --test test/sauc-protocol.test.mjs` 覆盖协议编解码与 WAV 解析。
