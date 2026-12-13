# Elevator Saga: provenance and patches

Source: https://github.com/magwo/elevatorsaga, branch gh-pages at commit 220fe48515f576f266dcb1b97e8de91734ae1d2a (the author's own static build).
Excluded from the copy: `.git`, `CNAME`, `autopublish.sh`, `testcommitfile.txt`, `test/`, `README.md`.

Changes made so the game runs in Ownd's sandboxed, cross-origin-isolated frame:
- Removed the Oswald Google Fonts stylesheet from `index.html` and `documentation.html` (blocked under COEP); the CSS falls back to Arial.
- Removed the Google Analytics snippet from both pages (no game code calls `ga`).
- Replaced the "Wiki & Solutions" and "Source code" links with plain text and removed the "Run tests" link (the tests are not shipped).
- Added `target="_blank"` to the remaining outbound links in the documentation, which makes them inert in a sandbox without popups instead of navigating the frame away.
- Added one inline script to `index.html` that remembers the current challenge in `localStorage` and restores it on the next visit, because the game keeps the challenge only in the URL hash and the player would otherwise restart at challenge 1 every session.
- Removed CodeMirror's demo and unit-test pages in `libs/codemirror/mode/javascript/` (`index.html`, `json-ld.html`, `typescript.html`, `test.js`); the game never loads them.
- The two code-reset buttons used `confirm()`, which a sandboxed frame without modal dialogs always answers with "no"; in `app.js` they now confirm with a second tap within 3 seconds (the button reads "Tap again to reset" or "Tap again to undo" meanwhile).
- Ownd's upload step injects `/__ownd/shim.js` as the first script in `<head>` of every HTML file (pause shim; see packages/shim).
