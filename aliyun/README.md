# Journal Partner STT Proxy — 阿里云函数计算版（大陆直连，免 VPN）

与 Cloudflare Worker 版**同一套转写核心**（`worker/src/sauc-*.mjs`），部署到阿里云函数计算（FC 3.0 Web 函数）。函数实例在阿里云机房内直连火山引擎，没有跨境链路——延迟更低、不存在 workers.dev 域名被墙的问题。

## 一、准备（一次性，约 5 分钟）

1. **开通函数计算**：登录 [阿里云 FC 控制台](https://fcnext.console.aliyun.com) → 按引导开通（免费开通，按量付费，个人日记量级每月免费额度用不完）
2. **创建 AccessKey**（推荐 RAM 子账号）：
   - [RAM 访问控制台](https://ram.console.aliyun.com/users) → 创建用户 → 勾选「**OpenAPI 调用访问**」→ 授权 `AliyunFCFullAccess`
   - 复制 **AccessKeyId** 和 **AccessKeySecret**（Secret 只显示一次）

## 二、部署（二选一）

### 方式 A：Serverless Devs 命令行（我可直接代执行）

```bash
npm i -g @serverless-devs/s
s config add --AccessKeyID <AK-ID> --AccessKeySecret <AK-Secret> --force
cd aliyun && s deploy
```

部署后 FC 会输出公网 URL（形如 `https://<funcName>.<region>.fcapp.run`），把它填进插件即可。环境变量（`VOLC_API_KEY` / `WORKER_SECRET`）在 `s.yaml` 中预置。

### 方式 B：控制台手动

1. FC 控制台 → 创建函数 → **Web 函数** → 运行环境 Node.js 20 → 上传代码包 `aliyun/dist/fc-deploy.zip`
2. 环境变量添加：`VOLC_API_KEY`、`WORKER_SECRET`
3. 创建后进入函数详情 → 「URL」公网访问地址即为插件端点（路径拼 `/v1/audio/transcriptions`）

## 三、插件配置

- STT 端点：`https://<fc公网地址>/v1/audio/transcriptions`
- API Key：`WORKER_SECRET` 的值（不是火山 Key）
- 实时转写：开

## 四、本地构建

```bash
npm run build:fc   # 产出 aliyun/dist/index.cjs（单文件）与 fc-deploy.zip
node aliyun/dist/index.cjs   # 本地起 :9000 直接验证
```

源码：`aliyun/fc-server.mjs`（Node `ws` 传输适配）+ `worker/src/sauc-*.mjs`（共享核心，与 CF 版同源，协议修复两端同时生效）。
