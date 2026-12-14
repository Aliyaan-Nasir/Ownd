import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

const config = [
  { ignores: [".next/**", ".next-*/**", "node_modules/**", "test-results/**", "playwright-report/**", "next-env.d.ts"] },
  ...nextCoreWebVitals,
  ...nextTypescript,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
    },
  },
  {
    // The play, wallet and phone-check pages are cross-origin isolated (COOP/COEP): leaving them must load a
    // fresh document, so their links (and the app shell's, which also renders on the wallet page) are plain anchors on purpose.
    files: ["components/play/**", "components/check/**", "components/shell/**"],
    rules: { "@next/next/no-html-link-for-pages": "off" },
  },
];

export default config;
