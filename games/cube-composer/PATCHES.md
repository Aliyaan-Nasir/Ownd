# Cube Composer: provenance and patches

Source: https://github.com/sharkdp/cube-composer at commit 83e5b66b05bd66b6ece56fd1b484f8cc73e136b1 (`index.html`, `LICENSE`, `img/`).
The compiled `dist/` is not in git; it was taken from the author's own deployment at https://david-peter.de/cube-composer/ (its `dist/` folder).
Original hashes: `main.js` sha256 1d0fba559f402f1d72622435f260a9de43a2f4f5b62158b89fa3a087f42086e2, `main.css` sha256 d7562db2bf07cf2b9110b410aeda47a9ee2e0e139b110793c313ca852f7e48d5.

Changes made so the game runs in Ownd's sandboxed, cross-origin-isolated frame:
- Removed the Google Fonts stylesheet (blocked under COEP); the CSS falls back to the system sans font.
- Removed the GitHub star-button iframe (blocked under COEP).
- Replaced the two footer links with plain-text credit, because links would navigate the frame away.
- Replaced the Google Analytics snippet with a no-op `window.ga` stub, because `main.js` calls `ga()` unguarded.
- In `dist/main.js`, replaced the final level's link to the GitHub repository with plain text (new sha256 7bc2ad20d8a02ce3b4c48ec5ea0702ad7ab64b55be205f5b6534f8d2c637c995).
- In `dist/main.css`, the font stack `'Roboto Condensed', sans` (where `sans` is not a valid generic family, so browsers fell back to a serif font once the web font was removed) became `'Roboto Condensed', 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif` (new sha256 53866c0b4e88dc1c00176c5998761861ad389e0c02577b7545ad5cac34d519a5).
- Added one inline script before `</body>` that reports the selected level through the optional Ownd SDK (`window.ownd.level(n)`), so the developer dashboard can show drop-off by level; the game itself is unchanged.
- Ownd's upload step injects `/__ownd/shim.js` as the first script in `<head>` (pause shim; see packages/shim).
