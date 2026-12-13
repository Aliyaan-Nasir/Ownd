import { SHIM_SCRIPT_TAG } from "@ownd/shim";
import { BuildError } from "./errors";
import { bogusEnd, commentEnd, isDoctype, isHtmlSpace, markupKind, readTag } from "./html";

const UTF8_BOM = "ï»¿";

/**
 * Index of the first markup a browser does not ignore before <head>: it skips whitespace, comments,
 * doctypes, `<?...>` and `<html>` start tags, each tokenized exactly as a browser does (`./html`).
 * Stopping early is always safe, because the shim is then inserted earlier; stopping late would not be.
 */
function prologueEnd(text: string, from: number): number {
  let pos = from;
  while (pos < text.length) {
    const c = text.charCodeAt(pos);
    if (isHtmlSpace(c)) {
      pos++;
      continue;
    }
    if (c !== 0x3c) break;
    const kind = markupKind(text, pos);
    if (kind === "comment") pos = commentEnd(text, pos);
    else if (isDoctype(text, pos) || text.startsWith("<?", pos)) pos = bogusEnd(text, pos);
    else if (kind === "start") {
      const tag = readTag(text, pos);
      if (tag?.name !== "html") break;
      pos = tag.end;
    } else break;
  }
  return pos;
}

/**
 * Inserts the shim tag as the very first child of <head>, creating a <head> when the page has none.
 * Works on raw bytes through latin1 so pages in any ASCII-compatible encoding pass through byte for byte.
 * Idempotent: a page that already starts its <head> with the shim is returned unchanged.
 */
export function injectShim(html: Buffer, fileName = "page"): { html: Buffer; injected: boolean } {
  if ((html[0] === 0xff && html[1] === 0xfe) || (html[0] === 0xfe && html[1] === 0xff)) {
    throw new BuildError("unsupported_html_encoding", `${fileName} is saved as UTF-16; save it as UTF-8.`);
  }
  const text = html.toString("latin1");
  const pos = prologueEnd(text, text.startsWith(UTF8_BOM) ? UTF8_BOM.length : 0);

  const head = markupKind(text, pos) === "start" ? readTag(text, pos) : null;
  let out: string;
  if (head?.name === "head") {
    if (text.startsWith(SHIM_SCRIPT_TAG, head.end)) return { html, injected: false };
    out = text.slice(0, head.end) + SHIM_SCRIPT_TAG + text.slice(head.end);
  } else {
    out = `${text.slice(0, pos)}<head>${SHIM_SCRIPT_TAG}</head>${text.slice(pos)}`;
  }
  return { html: Buffer.from(out, "latin1"), injected: true };
}
