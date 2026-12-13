import { describe, expect, it } from "vitest";
import { scanCss, scanHtml, scanScript } from "../src/index";

const sorted = (s: Set<string>) => [...s].sort();

describe("external host scan", () => {
  it("finds loading URLs in HTML and ignores links, namespaces and comments", () => {
    const html = `<!DOCTYPE html>
<html><head>
<!-- served from https://commented.example.com/old.js -->
<script src="https://cdn.jsdelivr.net/npm/phaser.js"></script>
<link rel="stylesheet" href="//fonts.googleapis.com/css?family=Press+Start">
<link rel="canonical" href="https://my-game.example.com/">
<style>@font-face { src: url('https://fonts.gstatic.com/x.woff2') }</style>
<script>fetch("https://api.leaderboard.example/scores"); // docs: https://docs.example.org/api</script>
</head><body style="background: url(https://img.example.net/bg.png)">
<a href="https://itch.io/my-game">Play on itch</a>
<img src="sprites.png" srcset="sprites.png 1x, https://img2.example.net/s@2x.png 2x">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use href="#a"/><image href="HTTPS://Sprites.Example.COM:8443/a.png"/></svg>
<video poster="http://posters.example.org/p.jpg"></video>
<audio src="music.ogg"></audio>
</body></html>`;
    expect(sorted(scanHtml(html))).toEqual([
      "api.leaderboard.example",
      "cdn.jsdelivr.net",
      "fonts.googleapis.com",
      "fonts.gstatic.com",
      "img.example.net",
      "img2.example.net",
      "posters.example.org",
      "sprites.example.com",
    ]);
  });

  it("finds quoted URLs in scripts and JSON but not bare links in comments", () => {
    const js = `
      // Based on https://github.com/someone/engine (MIT)
      /* see http://docs.example.org/guide */
      import { x } from "https://esm.sh/lodash";
      const lib = await import('//unpkg.example.com/lib.js');
      fetch(\`https://api.example.com/v1/\${id}\`);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const base = "https://" + location.host; const proto = "http://";
      const local = "//"; const re = /https?:\\/\\//;
    `;
    expect(sorted(scanScript(js))).toEqual(["api.example.com", "esm.sh", "unpkg.example.com"]);
    expect(sorted(scanScript(`{"music": "https://cdn.example.com/a.ogg", "$schema": "./schema.json"}`))).toEqual(["cdn.example.com"]);
  });

  it("tokenizes tags as browsers do", () => {
    const html = `<p title="a>b"><img alt='x' src="https://one.example.com/a.png">
<p x"><img src="https://two.example.com/b.png">
<img src=https://three.example.com/c.png?a="b">
<!--><img src="https://four.example.com/d.png"><!-- -->
<!-- --!><img src="https://five.example.com/e.png">
<!DOCTYPE html PUBLIC "x><img src='https://six.example.com/f.png'>">
<textarea><img src="https://not-loaded.example.com/t.png"></textarea>
<script type="module">import "https://seven.example.com/m.js"</SCRIPT ><img src="//eight.example.com/g.png">
<style>.a{background:url(https://nine.example.com/h.png)}</style x>
<img src="https://cut.example.com/i.png"`;
    expect(sorted(scanHtml(html))).toEqual([
      "eight.example.com",
      "five.example.com",
      "four.example.com",
      "nine.example.com",
      "one.example.com",
      "seven.example.com",
      "six.example.com",
      "three.example.com",
      "two.example.com",
    ]);
  });

  it("scans adversarial input in linear time", () => {
    const MB = 1024 * 1024;
    const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
    // Each of these took seconds per 32 KB (and grew quadratically) with the old regular expressions.
    const cases: Array<[string, () => unknown]> = [
      ["<script", () => scanHtml(fill("<script"))],
      ["<style", () => scanHtml(fill("<style"))],
      ["<a ", () => scanHtml(fill("<a "))],
      ['<a x="', () => scanHtml(fill('<a x="'))],
      ["<a x='", () => scanHtml(fill("<a x='"))],
      ["<!--", () => scanHtml(fill("<!--"))],
      ["<!-->", () => scanHtml(fill("<!-->"))],
      ["</a", () => scanHtml(fill("</a"))],
      ["<!doctype", () => scanHtml(fill("<!doctype "))],
      ["</scrip", () => scanHtml(`<script>${fill("</scrip")}`)],
      ["many attributes", () => scanHtml(`<img ${fill('src= "//a.b" ')}`)],
      ["script url", () => scanScript(fill('"//a-'))],
      ["css url", () => scanCss(fill("url(  "))],
      ["css import", () => scanCss(fill("@import   "))],
    ];
    for (const [name, run] of cases) {
      const t0 = performance.now();
      run();
      // A quadratic scan of 1 MB takes minutes; linear takes about 0.1 s. The bound leaves room for a loaded,
      // shared machine (300 ms failed at load average 46) while still catching any super-linear regression.
      expect(performance.now() - t0, name).toBeLessThan(2_000);
    }
  });

  it("finds url() and @import in CSS", () => {
    const css = `@import url("https://fonts.googleapis.com/css2?family=Inter");
      @import 'https://cdn.example.com/reset.css';
      /* https://comment.example.com */
      .a { background: url( //img.example.com/a.png ) } .b { background: url(local.png) }`;
    expect(sorted(scanCss(css))).toEqual(["cdn.example.com", "fonts.googleapis.com", "img.example.com"]);
  });
});
