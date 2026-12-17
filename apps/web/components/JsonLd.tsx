import { headers } from "next/headers";
import { jsonLdText } from "../lib/structured-data";

/** schema.org structured data for search engines and agents; it carries the page's CSP nonce like every other script. */
export async function JsonLd({ data }: { data: Record<string, unknown> }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <script type="application/ld+json" nonce={nonce} dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}
