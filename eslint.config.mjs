// Lint for every package except apps/web, which has its own Next.js config.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "apps/web/**", "var/**", "games/**", "internal/**", ".claude/**", "**/dist/**", "**/drizzle/**", "**/*.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-non-null-assertion": "off",
      "no-constant-condition": ["error", { checkLoops: false }],
      // Control characters in regexes are deliberate: path validation rejects them and logs strip ANSI codes.
      "no-control-regex": "off",
    },
  },
  {
    // Example game clients: plain browser scripts with no build step.
    files: ["examples/*/game/**/*.js"],
    languageOptions: { sourceType: "script", globals: globals.browser },
  },
  {
    files: ["**/test/**/*.ts"],
    rules: { "@typescript-eslint/no-this-alias": "off" },
  },
);
