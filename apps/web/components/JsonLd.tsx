import { jsonLdText } from "../lib/structured-data";

/**
 * schema.org structured data for search engines and agents. A data block, never executed, so the CSP's script-src
 * does not apply and it carries no nonce (the browser hides a nonce from the DOM, which would fail hydration).
 */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}
