"use client";

import type { ReactNode } from "react";
import { badgeHtml, gameUrl } from "../../lib/dev/badge";
import { useHydrated } from "../../lib/hooks";
import { CopyButton, ui } from "../ui";
import s from "./dev.module.css";

/** The link to share and the "Play on Ownd" badge, with a live preview of the exact snippet. */
export function SharePanel({ slug, title, heading, children }: { slug: string; title: string; heading?: ReactNode; children?: ReactNode }) {
  const hydrated = useHydrated();
  const origin = hydrated ? window.location.origin : "";
  const url = gameUrl(origin, slug);
  const snippet = badgeHtml(url, title);
  return (
    <section className={`${ui.panel} ${s.share}`} aria-label={`Share ${title}`} data-testid="share-panel">
      {heading ?? (
        <div>
          <h2 className={ui.panelTitle}>Share</h2>
          <p className={ui.panelDescription}>The game&apos;s link, and a badge that opens it from anywhere.</p>
        </div>
      )}
      <div className={ui.field}>
        <span className={ui.fieldLabel}>
          Game link
        </span>
        <div className={s.copyRow}>
          <span className={s.copyText} data-testid="share-link">
            {hydrated ? url : `/g/${slug}`}
          </span>
          <CopyButton value={url} label="Copy link" />
        </div>
      </div>
      <div className={ui.field}>
        <div className={s.snippetHead}>
          <span className={ui.fieldLabel}>&quot;Play on Ownd&quot; badge</span>
          <CopyButton value={snippet} label="Copy badge HTML" />
        </div>
        {/* The preview renders the exact snippet the developer copies; the URL and title are escaped in badgeHtml. */}
        <div className={s.badgePreview} data-testid="badge-preview" dangerouslySetInnerHTML={{ __html: snippet }} />
        <pre className={s.snippet} data-testid="badge-snippet">
          {snippet}
        </pre>
        <span className={ui.fieldHint}>Paste it into an itch.io page, a website or a devlog. It links straight to the game page.</span>
      </div>
      {children}
    </section>
  );
}
