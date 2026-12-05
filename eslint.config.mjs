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
]);
