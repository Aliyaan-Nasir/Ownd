"use client";

import { useMemo, useState } from "react";
import { colourJs } from "./jsColours";

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Copies the snippet and shows "Copied" for 1.6 seconds. */
function CopySnippet({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        });
      }}
      className="ow-touch inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium text-mute transition-colors hover:bg-surface-2 hover:text-foreground"
      aria-label={copied ? "Copied" : "Copy code"}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** JavaScript in a card with a title bar, syntax colours and a copy button. */
export function SnippetCard({ code, title, meta, className = "" }: { code: string; title: string; meta?: string; className?: string }) {
  const html = useMemo(() => colourJs(code), [code]);
  return (
    <div className={`overflow-hidden rounded-[16px] border border-line bg-panel ${className}`}>
      <div className="flex items-center justify-between gap-3 border-b border-line py-1.5 pl-5 pr-2 text-[12.5px] text-mute">
        <span className="min-w-0 truncate">{title}</span>
        <span className="flex items-center gap-2">
          {meta && <span className="max-sm:hidden">{meta}</span>}
          <CopySnippet text={code} />
        </span>
      </div>
      <pre className="tnum overflow-x-auto px-5 py-4 text-[12.5px] leading-[1.8] text-soft sm:text-[13px]">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}
