import { describe, expect, it } from "vitest";
import { Window as HappyWindow } from "happy-dom";
import { SHIM_PATH, SHIM_SCRIPT_TAG } from "@ownd/shim";
import { BuildError, injectShim } from "../src/index";

const inject = (html: string) => injectShim(Buffer.from(html, "utf8")).html.toString("utf8");

/** Parses like a browser would and checks the shim is the first child of <head> and the first script. */
function expectShimFirst(html: string): void {
  const win = new HappyWindow();
  const doc = new win.DOMParser().parseFromString(html, "text/html");
  const first = doc.head.firstElementChild;
  expect(first?.tagName).toBe("SCRIPT");
  expect(first?.getAttribute("src")).toBe(SHIM_PATH);
  expect(doc.querySelector("script")).toBe(first);
  expect(doc.querySelectorAll(`script[src="${SHIM_PATH}"]`)).toHaveLength(1);
  void win.happyDOM.close();
}

describe("injectShim", () => {
  it("puts the shim before everything else in a normal head", () => {
    const out = inject(`<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8"><script src="game.js"></script></head><body></body></html>`);
    expect(out).toBe(
      `<!DOCTYPE html>\n<html lang="en">\n<head>${SHIM_SCRIPT_TAG}\n<meta charset="utf-8"><script src="game.js"></script></head><body></body></html>`,
    );
    expectShimFirst(out);
  });

  it("handles uppercase tags and head attributes, including a > inside quotes", () => {
    const out = inject(`<!DOCTYPE HTML><HTML><HEAD LANG="en" data-x="a>b"><SCRIPT>var x=1</SCRIPT></HEAD></HTML>`);
    expect(out).toBe(`<!DOCTYPE HTML><HTML><HEAD LANG="en" data-x="a>b">${SHIM_SCRIPT_TAG}<SCRIPT>var x=1</SCRIPT></HEAD></HTML>`);
    expectShimFirst(out);
  });

  it("keeps a UTF-8 byte order mark first", () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const out = injectShim(Buffer.concat([bom, Buffer.from("<html><head><title>é</title></head></html>")])).html;
    expect(out.subarray(0, 3)).toEqual(bom);
    expect(out.subarray(3).toString("utf8")).toBe(`<html><head>${SHIM_SCRIPT_TAG}<title>é</title></head></html>`);
  });

  it("creates a head when there is none", () => {
    const cases = [
      `<!doctype html><html><body><canvas></canvas><script src="a.js"></script></body></html>`,
      `<canvas></canvas><script src="a.js"></script>`,
      `<!doctype html><title>t</title><script src="a.js"></script>`,
      `<html><body><header>not a head</header><script>1</script></body></html>`,
      ``,
    ];
    for (const html of cases) {
      const out = inject(html);
      expect(out).toContain(`<head>${SHIM_SCRIPT_TAG}</head>`);
      expectShimFirst(out);
    }
    expect(inject(`<!doctype html><html><body></body></html>`)).toBe(`<!doctype html><html><head>${SHIM_SCRIPT_TAG}</head><body></body></html>`);
  });

  it("skips comments and does not mistake <header> or a commented <head> for the head", () => {
    const html = `<!-- old <head> here --><!DOCTYPE html><!-- x --><html><head><script src="first.js"></script></head></html>`;
    const out = inject(html);
    expect(out).toBe(`<!-- old <head> here --><!DOCTYPE html><!-- x --><html><head>${SHIM_SCRIPT_TAG}<script src="first.js"></script></head></html>`);
    expectShimFirst(out);
  });

  it("stays first even when a script comes before the head tag", () => {
    const out = inject(`<!DOCTYPE html><script src="early.js"></script><html><head><script src="b.js"></script></head></html>`);
    expect(out.indexOf(SHIM_SCRIPT_TAG)).toBeLessThan(out.indexOf("early.js"));
    expectShimFirst(out);
  });

  it("ends comments, doctypes and tags where browsers do, so no script can run before the shim", () => {
    // Each page hides a script from a naive matcher; a browser runs evil() as markup. (happy-dom is not
    // spec-exact for these, so the check is the order of the two scripts in the output.)
    const pages = [
      `<!--><script>evil()</script><!-- --><html><head><script src="a.js"></script></head></html>`,
      `<!--->  <script>evil()</script><!-- --><head></head>`,
      `<!-- --!><script>evil()</script><!-- --><head></head>`,
      `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "x><script>evil()</script>"><html><head></head></html>`,
      `<!DOCTYPE html SYSTEM 'x><script>evil()</script>'><head></head>`,
      `<html x"><script>evil()</script>"><head></head></html>`,
      `<html a=b"><script>evil()</script>"><head></head></html>`,
      `<html lang="en"><head x"><script>evil()</script>"><title>t</title></head></html>`,
      `<?xml version="1.0"?><!-- a --!><script>evil()</script><head></head>`,
      `\u000b<script>evil()</script><head></head>`,
    ];
    for (const page of pages) {
      const out = inject(page);
      expect(out.split(SHIM_SCRIPT_TAG), page).toHaveLength(2);
      expect(out.indexOf(SHIM_SCRIPT_TAG), page).toBeLessThan(out.indexOf("evil()"));
    }
    expect(inject(`<html x"><script>evil()</script>"><head></head></html>`)).toBe(
      `<html x"><head>${SHIM_SCRIPT_TAG}</head><script>evil()</script>"><head></head></html>`,
    );
    expect(inject(`<head x"><script>evil()</script>">`)).toBe(`<head x">${SHIM_SCRIPT_TAG}<script>evil()</script>">`);
  });

  it("still skips the prologue a browser ignores", () => {
    const html = `<?xml version="1.0"?>\n<!--x--><!---->  <!DOCTYPE html>\r\n<HTML LANG="en" data-a='>'>\t<!-- y -->\n<head data-b="<x>">`;
    expect(inject(html)).toBe(`${html}${SHIM_SCRIPT_TAG}`);
  });

  it("injects in linear time", () => {
    const MB = 1024 * 1024;
    for (const unit of ["<!-->", "<html ", '<html x="', "<!--", "<!doctype", "<head "]) {
      const t0 = performance.now();
      injectShim(Buffer.from(unit.repeat(Math.ceil(MB / unit.length))));
      // A quadratic scan of 1 MB takes minutes; linear takes about 0.1 s. The bound leaves room for a loaded,
      // shared machine (300 ms failed at load average 46) while still catching any super-linear regression.
      expect(performance.now() - t0, unit).toBeLessThan(2_000);
    }
  });

  it("is idempotent", () => {
    const once = inject(`<html><head><script src="a.js"></script></head></html>`);
    expect(inject(once)).toBe(once);
    const r = injectShim(Buffer.from(once));
    expect(r.injected).toBe(false);
  });

  it("passes non-UTF-8 bytes through unchanged", () => {
    const sjis = Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x93, 0xfa]); // Shift-JIS text
    const html = Buffer.concat([Buffer.from('<html><head><meta charset="shift_jis"><title>'), sjis, Buffer.from("</title></head></html>")]);
    const out = injectShim(html).html;
    expect(out.length).toBe(html.length + SHIM_SCRIPT_TAG.length);
    expect(out.includes(sjis)).toBe(true);
  });

  it("rejects UTF-16 pages", () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<html></html>", "utf16le")]);
    expect(() => injectShim(utf16, "index.html")).toThrow(BuildError);
  });
});
