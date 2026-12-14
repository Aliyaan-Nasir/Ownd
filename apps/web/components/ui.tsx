"use client";

import { useEffect, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { DISPLAY_RATE, IS_MAINNET, NETWORK, rateNote } from "../lib/env";
import { shortHash } from "../lib/format";
import s from "./ui.module.css";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

function btnClass(variant: Variant, size: Size, block?: boolean, extra?: string): string {
  return [s.btn, s[variant], size !== "md" ? s[size] : "", block ? s.block : "", extra ?? ""].filter(Boolean).join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: Variant;
  size?: Size;
  block?: boolean;
  busy?: boolean;
}

export function Button({ variant = "secondary", size = "md", block, busy, className, children, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={btnClass(variant, size, block, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy && <Spinner />}
      {children}
    </button>
  );
}

export interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: Variant;
  size?: Size;
  block?: boolean;
}

/**
 * A plain anchor styled as a button. Use it for links into /play and /wallet: those pages are
 * cross-origin isolated, so they must load as a full document, never a client-side transition.
 */
export function LinkButton({ variant = "secondary", size = "md", block, className, ...rest }: LinkButtonProps) {
  return <a className={btnClass(variant, size, block, className)} {...rest} />;
}

export function IconButton({ label, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button type="button" className={`${s.btn} ${s.ghost} ${s.icon} ${className ?? ""}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span className={s.spinner} role={label ? "status" : undefined} aria-label={label} />;
}

/**
 * The deployment's network and its dollar rate. `compact` shortens it for tight bars; "tiny" (a landscape phone's play
 * bar) keeps only the word. Mainnet is marked in the accent colour: real CKB.
 */
export function NetworkLabel({ className, compact }: { className?: string; compact?: boolean | "tiny" }) {
  const word = IS_MAINNET ? "Mainnet" : "Testnet";
  const title = IS_MAINNET
    ? `Ownd on CKB mainnet: real CKB, shown in dollars at ${rateNote()}. Every amount is capped for this pilot.`
    : "Ownd's pilot runs on CKB testnet. Test CKB is shown in dollars at a fixed 1 CKB = 1 cent.";
  const demo = DISPLAY_RATE.kind === "demo";
  const text =
    compact === "tiny"
      ? word
      : IS_MAINNET
        ? compact
          ? "Mainnet - real CKB"
          : "Mainnet - real CKB, capped"
        : !demo
          ? `Testnet - ${rateNote()}`
          : compact
            ? "Testnet - 1 CKB = 1c"
            : "Testnet - 1 CKB shown as 1 cent";
  return (
    <span className={`${s.testnet} ${IS_MAINNET ? s.mainnet : ""} ${className ?? ""}`} title={title} data-network={NETWORK}>
      {text}
    </span>
  );
}

export function Pill({ tone = "neutral", children, className }: { tone?: "neutral" | "accent" | "ok" | "warn"; children: ReactNode; className?: string }) {
  const t = tone === "accent" ? s.pillAccent : tone === "ok" ? s.pillOk : tone === "warn" ? s.pillWarn : "";
  return <span className={`${s.pill} ${t} ${className ?? ""}`}>{children}</span>;
}

export function Skeleton({ width, height, className, radius }: { width?: number | string; height?: number | string; className?: string; radius?: number }) {
  return <span className={`${s.skeleton} ${className ?? ""}`} style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <button
      type="button"
      className={`${s.copy} ${copied ? s.copied : ""}`}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(
          () => {
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1600);
          },
          () => undefined,
        );
      }}
    >
      {copied ? <Icon name="check" size={14} /> : <Icon name="copy" size={14} />}
    </button>
  );
}

export function Hash({ value, head = 6, tail = 4, copy = true }: { value: string; head?: number; tail?: number; copy?: boolean }) {
  return (
    <span className={s.hash}>
      <span title={value}>{shortHash(value, head, tail)}</span>
      {copy && <CopyButton value={value} label="Copy hash" />}
    </span>
  );
}

export function Field({ label, hint, error, htmlFor, children }: { label: ReactNode; hint?: ReactNode; error?: string | null; htmlFor?: string; children: ReactNode }) {
  return (
    <div className={s.field}>
      <label className={s.fieldLabel} htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <span className={s.fieldError} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className={s.fieldHint}>{hint}</span>
      ) : null}
    </div>
  );
}

/** A page's big title (the display serif with its ink gradient), its one-line description, and optional actions on the right. */
export function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className={s.pageHeader}>
      <div className={s.pageHeaderText}>
        {eyebrow ? <p className={s.eyebrow}>{eyebrow}</p> : null}
        <h1 className={s.pageTitle}>
          <span className={s.gradientText}>{title}</span>
        </h1>
        {description ? <p className={s.pageDescription}>{description}</p> : null}
      </div>
      {actions ? <div className={s.pageActions}>{actions}</div> : null}
    </header>
  );
}

/** A row of figures in one ruled surface. */
export function StatRow({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <dl className={s.statRow} aria-label={label}>
      {children}
    </dl>
  );
}

/**
 * One figure with its label. `icon` sits in a small gold disc beside the label; `bar` (0..1) draws a thin meter under
 * the figure, for a real share such as how much of a game is owned.
 */
export function Stat({ label, value, note, tone, icon, bar }: { label: ReactNode; value: ReactNode; note?: ReactNode; tone?: "accent" | "ok"; icon?: IconName; bar?: number }) {
  return (
    <div className={s.stat}>
      <dt className={s.statLabel}>
        <span>{label}</span>
        {icon ? (
          <span className={s.statIcon} aria-hidden="true">
            <Icon name={icon} size={15} />
          </span>
        ) : null}
      </dt>
      <dd className={`${s.statValue} ${tone === "accent" ? s.statAccent : tone === "ok" ? s.statOk : ""}`}>{value}</dd>
      {note ? <dd className={s.statNote}>{note}</dd> : null}
      {bar !== undefined ? (
        <dd className={s.statBar} aria-hidden="true">
          <span style={{ width: `${Math.round(Math.min(1, Math.max(0, bar)) * 100)}%` }} />
        </dd>
      ) : null}
    </div>
  );
}

/** Nothing here yet: an icon, a title, a line on why, and the next step. */
export function EmptyState({ icon, title, description, action, compact, titleAs: Title = "h2", testId }: { icon: IconName; title: ReactNode; description?: ReactNode; action?: ReactNode; compact?: boolean; titleAs?: "h2" | "h3" | "p"; testId?: string }) {
  return (
    <div className={`${s.empty} ${compact ? s.emptyCompact : ""}`} data-testid={testId}>
      <span className={s.emptyIcon} aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <div className={s.emptyText}>
        <Title className={s.emptyTitle}>{title}</Title>
        {description ? <div className={s.emptyDescription}>{description}</div> : null}
      </div>
      {action ? <div>{action}</div> : null}
    </div>
  );
}

/** A quiet note with an icon: context to know. `tone` marks a warning or a failure; `action` sits at the end. */
export function Note({ children, tone = "neutral", icon, action, role, className, testId }: { children: ReactNode; tone?: "neutral" | "accent" | "warn" | "danger"; icon?: IconName; action?: ReactNode; role?: "alert" | "status"; className?: string; testId?: string }) {
  const t = tone === "accent" ? s.noteAccent : tone === "warn" ? s.noteWarn : tone === "danger" ? s.noteDanger : "";
  return (
    <div className={`${s.note} ${t} ${className ?? ""}`} role={role} data-testid={testId}>
      <Icon name={icon ?? (tone === "danger" || tone === "warn" ? "alert" : "info")} size={16} />
      <div className={s.noteBody}>{children}</div>
      {action ? <div className={s.noteAction}>{action}</div> : null}
    </div>
  );
}

/** A white panel with an optional title row. */
export function Panel({ title, description, actions, children, className, id }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`${s.panel} ${className ?? ""}`} id={id} aria-label={typeof title === "string" ? title : undefined}>
      {title || actions ? (
        <div className={s.panelHead}>
          <div>
            {title ? <h2 className={s.panelTitle}>{title}</h2> : null}
            {description ? <p className={s.panelDescription}>{description}</p> : null}
          </div>
          {actions ? <div className={s.panelActions}>{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export const ui = s;

export type IconName =
  | "check"
  | "copy"
  | "pause"
  | "play"
  | "receipt"
  | "close"
  | "arrow-left"
  | "arrow-right"
  | "external"
  | "lock"
  | "wifi-off"
  | "alert"
  | "tabs"
  | "wallet"
  | "spark"
  | "upload"
  | "file"
  | "refresh"
  | "flag"
  | "key"
  | "fullscreen"
  | "fullscreen-exit"
  | "rotate"
  | "grid"
  | "seal"
  | "settings"
  | "chart"
  | "book"
  | "menu"
  | "sliders"
  | "search"
  | "more"
  | "chevron-left"
  | "info"
  | "clock"
  | "users"
  | "coin"
  | "flask"
  | "funnel";

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  grid: (
    <>
      <rect x="3.5" y="3.5" width="5.5" height="5.5" rx="1.5" />
      <rect x="11" y="3.5" width="5.5" height="5.5" rx="1.5" />
      <rect x="3.5" y="11" width="5.5" height="5.5" rx="1.5" />
      <rect x="11" y="11" width="5.5" height="5.5" rx="1.5" />
    </>
  ),
  seal: (
    <>
      <circle cx="10" cy="8" r="4.8" />
      <path d="M7.2 11.9L6 17l4-2 4 2-1.2-5.1" />
      <path d="M8.1 8l1.4 1.4 2.5-2.6" />
    </>
  ),
  settings: (
    <>
      <circle cx="10" cy="10" r="2.4" />
      <path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" />
    </>
  ),
  chart: <path d="M3.5 16.5h13M5.5 13.5v-3M9 13.5V6.5M12.5 13.5v-5M16 13.5V4" />,
  book: (
    <>
      <path d="M4 4.5a1.5 1.5 0 0 1 1.5-1.5H16v12.5H5.5A1.5 1.5 0 0 0 4 17z" />
      <path d="M4 17a1.5 1.5 0 0 1 1.5-1.5H16" />
    </>
  ),
  menu: <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />,
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13 13l4 4" />
    </>
  ),
  more: (
    <>
      <circle cx="4.5" cy="10" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="10" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  "chevron-left": <path d="M12 5l-5 5 5 5" />,
  info: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 9v4.5" />
      <circle cx="10" cy="6.6" r=".8" fill="currentColor" stroke="none" />
    </>
  ),
  clock: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 2" />
    </>
  ),
  users: (
    <>
      <circle cx="7.5" cy="7" r="2.6" />
      <path d="M2.8 16c.6-2.6 2.4-4 4.7-4s4.1 1.4 4.7 4" />
      <path d="M13 4.6a2.6 2.6 0 0 1 0 4.8M14.6 12.2c1.4.5 2.3 1.8 2.6 3.8" />
    </>
  ),
  coin: (
    <>
      <circle cx="10" cy="10" r="7" />
      <circle cx="10" cy="10" r="4" />
    </>
  ),
  flask: (
    <>
      <path d="M8 3.5h4M8.5 3.5v4.2L4.3 15a1 1 0 0 0 .9 1.5h9.6a1 1 0 0 0 .9-1.5l-4.2-7.3V3.5" />
      <path d="M6.2 12h7.6" />
    </>
  ),
  funnel: <path d="M3.5 4.5h13l-5 6v4.5l-3 1.5v-6z" />,
  sliders: (
    <>
      <path d="M4 6h7M15 6h1M4 14h1M9 14h7" />
      <circle cx="13" cy="6" r="2" />
      <circle cx="7" cy="14" r="2" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="9" height="9" rx="2" />
      <path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" />
    </>
  ),
  pause: (
    <>
      <path d="M7.5 5v10" />
      <path d="M12.5 5v10" />
    </>
  ),
  play: <path d="M7 5.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L7.9 4.7a.6.6 0 0 0-.9.5z" />,
  receipt: (
    <>
      <path d="M5.5 3.5h9v13l-2.25-1.5L10 16.5 7.75 15 5.5 16.5z" />
      <path d="M8 7.5h4M8 10.5h4" />
    </>
  ),
  close: <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />,
  "arrow-left": <path d="M11.5 5L6.5 10l5 5" />,
  "arrow-right": <path d="M8.5 5l5 5-5 5" />,
  external: (
    <>
      <path d="M11 4.5h4.5V9" />
      <path d="M15.5 4.5L9 11" />
      <path d="M13.5 12v2.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H8" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="9" width="10" height="7.5" rx="1.75" />
      <path d="M7 9V7a3 3 0 0 1 6 0v2" />
    </>
  ),
  "wifi-off": (
    <>
      <path d="M3.5 3.5l13 13" />
      <path d="M2.8 8.2a11 11 0 0 1 4.1-2.5M10 5.5a11 11 0 0 1 7.2 2.7" />
      <path d="M5.3 10.9a7 7 0 0 1 3.4-1.8M14.7 10.9a7 7 0 0 0-1.6-1.1" />
      <circle cx="10" cy="14.6" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  alert: (
    <>
      <path d="M10 3.8l7 12.4H3z" />
      <path d="M10 8.5v3.5" />
      <circle cx="10" cy="14" r=".8" fill="currentColor" stroke="none" />
    </>
  ),
  tabs: (
    <>
      <rect x="3.5" y="6" width="13" height="10" rx="1.75" />
      <path d="M6 6V4.5h8.5" />
    </>
  ),
  wallet: (
    <>
      <path d="M4 6.5h11.5a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path d="M4 6.5l9-2.5v2.5" />
      <circle cx="13.25" cy="11.25" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  spark: <path d="M10 3v4M10 13v4M3 10h4M13 10h4M5.6 5.6l2.1 2.1M12.3 12.3l2.1 2.1M5.6 14.4l2.1-2.1M12.3 7.7l2.1-2.1" />,
  upload: (
    <>
      <path d="M10 13V4.5" />
      <path d="M6.5 8L10 4.5 13.5 8" />
      <path d="M4.5 13.5v1.75c0 .7.55 1.25 1.25 1.25h8.5c.7 0 1.25-.55 1.25-1.25V13.5" />
    </>
  ),
  file: (
    <>
      <path d="M6 3.5h5l3.5 3.5v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-11.5a1 1 0 0 1 1-1z" />
      <path d="M11 3.5V7h3.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M15.5 9.5a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M15.5 3.8v3.4h-3.4" />
    </>
  ),
  flag: (
    <>
      <path d="M5.5 17V3.5" />
      <path d="M5.5 4h9l-1.8 3.25L14.5 10.5h-9" />
    </>
  ),
  key: (
    <>
      <circle cx="7" cy="12.5" r="3" />
      <path d="M9.2 10.3L15.5 4M13 6.5l1.75 1.75" />
    </>
  ),
  fullscreen: <path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4" />,
  "fullscreen-exit": <path d="M7.5 3.5v4h-4M16.5 7.5h-4v-4M12.5 16.5v-4h4M3.5 12.5h4v4" />,
  rotate: (
    <>
      <rect x="2.5" y="9" width="15" height="8.5" rx="1.8" />
      <path d="M4.5 6.5a6.5 6.5 0 0 1 10.6-2.2" />
      <path d="M15.6 1.8v2.9h-2.9" />
    </>
  ),
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {PATHS[name]}
    </svg>
  );
}
