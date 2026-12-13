/**
 * The few pieces of the WHATWG HTML tokenizer that shim injection and the external-host scan need:
 * tags with their attributes, comments, doctypes, bogus comments and raw-text end tags.
 * Each function ends a construct exactly where a browser does (a doctype at its first `>`, a comment at
 * `-->`, `--!>`, `<!-->` or `<!--->`, a quote opening a value only after `=`), and each moves strictly
 * forward through the text, so a whole page is tokenized in linear time whatever its content.
 */

const TAB = 0x09;
const LF = 0x0a;
const FF = 0x0c;
const CR = 0x0d;
const SPACE = 0x20;
const BANG = 0x21;
const DQUOTE = 0x22;
const SQUOTE = 0x27;
const DASH = 0x2d;
const SLASH = 0x2f;
const LT = 0x3c;
const EQ = 0x3d;
const GT = 0x3e;
const QUESTION = 0x3f;

/** HTML whitespace. Browsers turn CR into LF before tokenizing, so CR counts too. */
export function isHtmlSpace(c: number): boolean {
  return c === SPACE || c === LF || c === TAB || c === FF || c === CR;
}

function isAsciiAlpha(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

/** Tag and attribute names fold ASCII letters only. */
function asciiLower(s: string): string {
  return /[A-Z]/.test(s) ? s.replace(/[A-Z]+/g, (m) => m.toLowerCase()) : s;
}

/** Whether `text` has the ASCII-lowercase `word` at `at`, ignoring ASCII case. */
function matchesAt(text: string, at: number, word: string): boolean {
  if (at + word.length > text.length) return false;
  for (let k = 0; k < word.length; k++) {
    // `| 0x20` folds A-Z onto a-z and maps no other code unit onto a lowercase letter.
    if ((text.charCodeAt(at + k) | 0x20) !== word.charCodeAt(k)) return false;
  }
  return true;
}

export interface Tag {
  /** ASCII-lowercased tag name. */
  name: string;
  /** Lowercased attribute names to values; the first of duplicate attributes wins, as in browsers. */
  attrs: Map<string, string>;
  /** Index just past the closing `>`. */
  end: number;
}

/** What starts at `lt`: a start or end tag, a comment, another markup declaration (`<!x`, `<?x`, `</x`), or text. */
export type MarkupKind = "start" | "end" | "comment" | "bogus" | "text";

export function markupKind(text: string, lt: number): MarkupKind {
  if (text.charCodeAt(lt) !== LT) return "text";
  const c = text.charCodeAt(lt + 1);
  if (isAsciiAlpha(c)) return "start";
  if (c === BANG) return text.startsWith("--", lt + 2) ? "comment" : "bogus";
  if (c === QUESTION) return "bogus";
  if (c === SLASH) return isAsciiAlpha(text.charCodeAt(lt + 2)) ? "end" : "bogus";
  return "text";
}

/**
 * Reads the start or end tag at `lt` (where `markupKind` said "start" or "end").
 * Returns null when the text ends inside the tag: browsers drop such a tag and everything after it.
 */
export function readTag(text: string, lt: number): Tag | null {
  const n = text.length;
  let i = text.charCodeAt(lt + 1) === SLASH ? lt + 2 : lt + 1;
  const nameStart = i;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (isHtmlSpace(c) || c === SLASH || c === GT) break;
    i++;
  }
  const name = asciiLower(text.slice(nameStart, i));
  const attrs = new Map<string, string>();
  for (;;) {
    // Before an attribute name: whitespace and stray solidi are skipped.
    while (i < n && (isHtmlSpace(text.charCodeAt(i)) || text.charCodeAt(i) === SLASH)) i++;
    if (i >= n) return null;
    if (text.charCodeAt(i) === GT) return { name, attrs, end: i + 1 };
    // Attribute name. A leading `=` belongs to the name; quotes and `<` are ordinary name characters.
    const attrStart = i;
    i++;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (isHtmlSpace(c) || c === SLASH || c === GT || c === EQ) break;
      i++;
    }
    const attr = asciiLower(text.slice(attrStart, i));
    let value = "";
    while (i < n && isHtmlSpace(text.charCodeAt(i))) i++;
    if (i < n && text.charCodeAt(i) === EQ) {
      i++;
      while (i < n && isHtmlSpace(text.charCodeAt(i))) i++;
      if (i >= n) return null;
      const q = text.charCodeAt(i);
      if (q === DQUOTE || q === SQUOTE) {
        const close = text.indexOf(q === DQUOTE ? '"' : "'", i + 1);
        if (close === -1) return null;
        value = text.slice(i + 1, close);
        i = close + 1;
      } else if (q !== GT) {
        // Unquoted: ends at whitespace or `>`; quotes, `=`, `<` and backticks are part of the value.
        const valueStart = i;
        while (i < n) {
          const c = text.charCodeAt(i);
          if (isHtmlSpace(c) || c === GT) break;
          i++;
        }
        value = text.slice(valueStart, i);
      }
    }
    if (!attrs.has(attr)) attrs.set(attr, value);
  }
}

/**
 * Index just past the comment that starts at `lt` with `<!--`: after `-->` or `--!>`, or after the
 * complete empty comments `<!-->` and `<!--->`. An unterminated comment runs to the end of the text.
 */
export function commentEnd(text: string, lt: number): number {
  const body = lt + 4;
  if (text.charCodeAt(body) === GT) return body + 1;
  if (text.charCodeAt(body) === DASH && text.charCodeAt(body + 1) === GT) return body + 2;
  for (let k = body; ; k++) {
    k = text.indexOf("--", k);
    if (k === -1) return text.length;
    const c = text.charCodeAt(k + 2);
    if (c === GT) return k + 3;
    if (c === BANG && text.charCodeAt(k + 3) === GT) return k + 4;
  }
}

/**
 * Index just past a doctype, bogus comment (`<!x`, `<?x`) or `</` followed by a non-letter that starts at `lt`.
 * All of them end at the first `>`, even one inside a quoted doctype identifier.
 */
export function bogusEnd(text: string, lt: number): number {
  const gt = text.indexOf(">", lt + 2);
  return gt === -1 ? text.length : gt + 1;
}

/** Whether a `<!doctype` starts at `lt`. */
export function isDoctype(text: string, lt: number): boolean {
  return text.charCodeAt(lt) === LT && matchesAt(text, lt + 1, "!doctype");
}

/**
 * Index of the end tag that closes the raw-text element `name` (lowercase) whose content starts at `from`:
 * `</name` followed by whitespace, `/` or `>`, in any case. The end of the text when there is none.
 */
export function rawTextEnd(text: string, from: number, name: string): number {
  for (let j = from; ; j += 2) {
    j = text.indexOf("</", j);
    if (j === -1) return text.length;
    if (matchesAt(text, j + 2, name)) {
      const c = text.charCodeAt(j + 2 + name.length);
      if (isHtmlSpace(c) || c === SLASH || c === GT) return j;
    }
  }
}
