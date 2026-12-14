import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  // Some suites run in the node environment (Blob streams, DecompressionStream, WebCrypto).
  if (typeof window === "undefined") return;
  cleanup();
  window.localStorage.clear();
});
