/**
 * Finds external hosts a build would load at runtime. Game pages are served with COEP require-corp,
 * so files from other origins without CORP headers are blocked; the upload report asks for them to be bundled.
 *
 * A heuristic, not a parser for scripts and CSS. It looks for absolute and protocol-relative URLs where loading
 * happens: quoted strings in scripts and JSON (fetch, import, src assignments), url() and @import in CSS, and
 * loading attributes in HTML. Bare links in comments and XML namespace URIs (w3.org) are ignored.
 * HTML is tokenized as browsers do (`./html`). Every pattern here runs in linear time: uploads are scanned
 * on the API's event loop, so no input may make a scan quadratic.
 */
import { bogusEnd, commentEnd, markupKind, rawTextEnd, readTag, type Tag } from "./html";

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
/** A dotted host name or IPv4 address, with an optional port. */
const HOST = `(${LABEL}(?:\\.${LABEL})+)(?::\\d{1,5})?`;
const URL_START = `(?:https?:)?//`;

/** A string literal that starts with a URL: "https://cdn.example/x.js", '//cdn.example/x.js', `https://...`. */
const QUOTED_URL = new RegExp(`["'\`]${URL_START}${HOST}`, "gi");
const CSS_URL = new RegExp(`(?:url\\(\\s*["']?|@import\\s+["'])${URL_START}${HOST}`, "gi");
/** A URL at the start of an attribute value or of a srcset candidate. */
const ATTR_URL = new RegExp(`(?:^|[\\s,])${URL_START}${HOST}`, "gi");

/** Attributes that make the browser fetch something, on any element. */
const LOADING_ATTRS = new Set(["src", "srcset", "poster", "background", "data", "imagesrcset"]);
/** Elements whose href loads a resource (SVG images and uses, <base>). */
const HREF_LOADS = new Set(["image", "use", "feimage", "base", "script"]);
/** <link rel> values that fetch the target. */
const LINK_LOADS = /\b(?:stylesheet|icon|preload|modulepreload|prefetch|manifest|apple-touch-icon|mask-icon)\b/i;
/** Elements whose URLs are navigation, not loading. */
const NAVIGATION = new Set(["a", "area", "form", "meta"]);

function ignoredHost(host: string): boolean {
  return host === "w3.org" || host.endsWith(".w3.org");
}

function collect(re: RegExp, text: string, into: Set<string>): void {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const host = m[1]?.toLowerCase();
    if (host && !ignoredHost(host)) into.add(host);
  }
}

export function scanScript(text: string, into = new Set<string>()): Set<string> {
  collect(QUOTED_URL, text, into);
  return into;
}

export function scanCss(text: string, into = new Set<string>()): Set<string> {
  collect(CSS_URL, text, into);
  return into;
}

/** Elements whose content is text, not markup: it is skipped (script and style bodies are scanned as code). */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);

function scanTag(tag: Tag, into: Set<string>): void {
  if (NAVIGATION.has(tag.name)) return;
  for (const [key, value] of tag.attrs) {
    if (key.startsWith("xmlns")) continue;
    const loads =
      LOADING_ATTRS.has(key) ||
      ((key === "href" || key === "xlink:href") && (HREF_LOADS.has(tag.name) || (tag.name === "link" && LINK_LOADS.test(tag.attrs.get("rel") ?? ""))));
    if (loads) collect(ATTR_URL, value, into);
    else if (key === "style") scanCss(value, into);
  }
}

/** Tokenizes the page once, like a browser, so its cost is linear in its length whatever the markup. */
export function scanHtml(text: string, into = new Set<string>()): Set<string> {
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt === -1) break;
    const kind = markupKind(text, lt);
    if (kind === "comment") i = commentEnd(text, lt);
    else if (kind === "bogus") i = bogusEnd(text, lt);
    else if (kind === "text") i = lt + 1;
    else {
      const tag = readTag(text, lt);
      if (!tag) break; // the text ends inside a tag: browsers drop it
      i = tag.end;
      if (kind === "end") continue;
      scanTag(tag, into);
      if (tag.name === "plaintext") break;
      if (RAW_TEXT.has(tag.name)) {
        const close = rawTextEnd(text, i, tag.name);
        if (tag.name === "script" && !tag.attrs.has("src")) scanScript(text.slice(i, close), into);
        else if (tag.name === "style") scanCss(text.slice(i, close), into);
        i = close;
      }
    }
  }
  return into;
}

export type ScanKind = "html" | "script" | "css";

/** Which scanner applies to a file, by extension. */
export function scanKind(path: string): ScanKind | null {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "json") return "script";
  if (ext === "css") return "css";
  return null;
}

export function scanText(kind: ScanKind, text: string, into = new Set<string>()): Set<string> {
  if (kind === "html") return scanHtml(text, into);
  if (kind === "css") return scanCss(text, into);
  return scanScript(text, into);
}
