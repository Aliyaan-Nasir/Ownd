/**
 * Colours the landing's JavaScript snippet: wraps tokens in `ow-code-*` spans (styled in app/(site)/site.css). Every
 * piece of input is HTML-escaped, so the output can go into dangerouslySetInnerHTML.
 */

const KEYWORDS = new Set([
  "import", "from", "export", "default", "const", "let", "var", "await", "async", "function", "return", "if", "else",
  "for", "of", "in", "new", "try", "catch", "throw", "typeof", "void",
]);
const LITERALS = new Set(["true", "false", "null", "undefined", "this"]);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (cls: string, s: string) => `<span class="ow-code-${cls}">${esc(s)}</span>`;

export function colourJs(code: string): string {
  const re =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d[\d_]*(?:\.\d+)?n?\b)|([A-Za-z_$][\w$]*)|([{}()[\];,.:=<>+\-*/!?&|%^~@]+)|(\s+)|([\s\S])/g;
  let out = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const [tok, com, str, num, word, punc, ws] = m;
    if (com) out += span("com", com);
    else if (str) out += span("str", str);
    else if (num) out += span("num", num);
    else if (word) {
      const rest = code.slice(re.lastIndex);
      if (KEYWORDS.has(word) || LITERALS.has(word)) out += span("kw", word);
      else if (/^\s*\(/.test(rest)) out += span("fn", word);
      else if (/^\s*:/.test(rest)) out += span("prop", word);
      else out += esc(word);
    } else if (punc) out += span("punc", punc);
    else if (ws) out += ws;
    else out += esc(tok);
  }
  return out;
}
