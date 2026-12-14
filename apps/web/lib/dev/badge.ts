/**
 * The "Play on Ownd" badge a developer pastes on their own site or itch.io page.
 * Inline styles only, so it renders the same anywhere; the preview renders this exact string.
 */

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function gameUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/g/${encodeURIComponent(slug)}`;
}

export function badgeHtml(url: string, title: string): string {
  const ring =
    '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style="display:block">' +
    '<circle cx="9" cy="9" r="6.5" fill="none" stroke="rgba(22,20,15,0.22)" stroke-width="3"/>' +
    '<path d="M9 2.5A6.5 6.5 0 1 1 3.37 12.25" fill="none" stroke="#b8862f" stroke-width="3" stroke-linecap="round"/></svg>';
  return (
    `<a href="${esc(url)}" title="Play ${esc(title)} on Ownd" ` +
    'style="display:inline-flex;align-items:center;gap:9px;padding:9px 16px 9px 12px;border-radius:999px;' +
    "background:#ffffff;border:1px solid rgba(22,20,15,0.16);color:#16140f;" +
    'font:600 14px/1 system-ui,-apple-system,Segoe UI,sans-serif;text-decoration:none">' +
    `${ring}Play on Ownd</a>`
  );
}
