// ESLint flat config — uses the official Obsidian plugin guidelines.
// Docs: https://github.com/obsidianmd/eslint-plugin
import tsparser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  ...obsidianmd.configs.recommended,
  {
    ignores: ["dist/**", "node_modules/**", "main.js", "styles.css", "test/**"],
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
]);
