// ESLint flat config — uses the official Obsidian plugin guidelines.
// Docs: https://github.com/obsidianmd/eslint-plugin
import tsparser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  ...obsidianmd.configs.recommended,
  {
    // worker/worker.js is a generated single-file bundle (npm run build:worker)
    // for the Cloudflare Workers runtime — Obsidian timer/requestUrl rules do
    // not apply there; the lintable source lives in worker/src/.
    ignores: ["dist/**", "node_modules/**", "main.js", "styles.css", "test/**", "worker/worker.js", "worker/.wrangler/**", "aliyun/dist/**"],
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsparser,
      parserOptions: { project: "./tsconfig.json" },
    },
  },
  {
    // image-flow.ts / card-layout.ts are deliberately framework-free: they
    // are also bundled into headless-Chrome tests that run without Obsidian,
    // where the plugin's DOM helpers (createDiv / win.createDiv) don't exist.
    files: ["src/image-flow.ts", "src/card-layout.ts"],
    rules: {
      "obsidianmd/prefer-create-el": "off",
    },
  },
  {
    // share-card-modal.ts fetches LOCAL same-origin resource URLs (app:// on
    // desktop, the capacitor scheme on mobile) for standard-markdown images;
    // requestUrl's network stack cannot resolve those protocols.
    files: ["src/share-card-modal.ts"],
    rules: {
      "no-restricted-globals": ["warn", {
        name: "fetch",
        message: "Use requestUrl for network requests. Local same-origin resource fetches (app:// / capacitor) are exempt here — restrict to those schemes.",
      }],
    },
  },
  {
    // worker/src and aliyun/fc-server.mjs run on the Cloudflare Workers /
    // Aliyun FC runtimes, not inside Obsidian: bare setTimeout and a
    // WebSocket-upgrade fetch (or the ws package dial) are the platform's own
    // primitives there — the custom auth headers reach
    // openspeech.bytedance.com only through them.
    files: ["worker/src/**/*.mjs", "worker/src/**/*.js", "aliyun/**/*.mjs"],
    rules: {
      "no-restricted-globals": "off",
      "obsidianmd/prefer-window-timers": "off",
      "obsidianmd/rule-custom-message": "off",
    },
  },
  {
    // The FC server runs in full Node: process/Buffer are its own globals.
    files: ["aliyun/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", Buffer: "readonly" },
    },
  },
]);
