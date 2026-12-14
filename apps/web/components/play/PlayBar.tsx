"use client";

import type { PlayController, PlayView } from "../../lib/play/controller";
import { useMediaQuery } from "../../lib/hooks";
import { Ring } from "../Ring";
import { Button, Icon, IconButton, Pill, NetworkLabel } from "../ui";
import s from "./play.module.css";

function dotClass(v: PlayView): string | undefined {
  if (v.stage !== "playing") return "";
  if (v.owned) return s.dotReady;
  if (v.reason && ["payment-failed", "budget", "wallet-low", "connection", "unresponsive"].includes(v.reason)) return s.dotWarn;
  if (!v.running) return "";
  if (!v.inFreeMinutes) return s.dotLive;
  return v.wallet.phase === "ready" ? s.dotReady : s.dotLive;
}

/** Matches the compact bar in play.module.css: a landscape phone, where height is what the game lacks. */
const SHORT = "(max-height: 500px)";

export function PlayBar({
  c,
  view,
  drawerOpen,
  onToggleDrawer,
  fullscreen,
}: {
  c: PlayController;
  view: PlayView;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  fullscreen: { available: boolean; active: boolean; toggle(): void };
}) {
  const short = useMediaQuery(SHORT);
  const narrow = useMediaQuery("(max-width: 640px)");
  const own = view.ownership;
  const paidRows = view.receipts.filter((r) => r.kind === "paid" && r.status === "paid").length;
  // Only a session still playing can be resumed: an ended one keeps its last reason but offers no Resume.
  const userPaused = view.stage === "playing" && view.reason === "user";
  const canPause = view.stage === "playing" && (view.running || userPaused);
  return (
    <header className={s.bar}>
      {/* A plain link: the library is not cross-origin isolated, so it must load as its own document. */}
      <a href="/library" className={s.home} aria-label="Back to your Ownd library" title="Back to the library">
        <Icon name="arrow-left" size={18} />
      </a>
      <span className={s.gameTitle} title={view.game?.title}>
        {view.game?.title ?? " "}
      </span>
      <span className={`${s.sep} ${s.titleSep}`} aria-hidden="true" />
      <div className={s.owned} data-testid="ownership">
        <Ring size={short ? 30 : narrow ? 34 : 40} free={own?.freeFraction ?? 0} paid={own?.paidFraction ?? 0} owned={view.owned} ariaLabel={view.owned ? "Owned" : `${own?.percent ?? 0}% owned`} />
        {view.owned ? (
          <Pill tone="accent">Owned</Pill>
        ) : (
          <span className={s.pct} aria-hidden="true">
            <span className={s.pctNum} data-testid="percent">
              {own?.percent ?? 0}%
            </span>
            <span className={s.pctLabel}>owned</span>
          </span>
        )}
      </div>
      <span className={s.sep} aria-hidden="true" />
      <p className={s.status} role="status" aria-live="polite" data-testid="status-line">
        <span className={`${s.dot} ${dotClass(view)}`} aria-hidden="true" />
        <span className={s.statusText}>{view.statusLine}</span>
        <NetworkLabel compact={short ? "tiny" : true} className={s.barTestnetCompact} />
      </p>
      <div className={s.actions}>
        <NetworkLabel className={s.barTestnet} />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => (userPaused ? c.resume() : c.pause())}
          disabled={!canPause}
          aria-label={userPaused ? "Resume" : "Pause"}
          data-testid="pause-button"
        >
          <Icon name={userPaused ? "play" : "pause"} size={16} />
          <span className={s.actionLabel}>{userPaused ? "Resume" : "Pause"}</span>
        </Button>
        <Button variant={drawerOpen ? "secondary" : "ghost"} size="sm" onClick={onToggleDrawer} aria-expanded={drawerOpen} aria-controls="receipt-drawer" data-testid="drawer-toggle">
          <Icon name="receipt" size={16} />
          <span className={s.actionLabel}>Receipts</span>
          {paidRows > 0 && <span className={s.count}>{paidRows}</span>}
        </Button>
        {fullscreen.available && (
          <IconButton label={fullscreen.active ? "Exit full screen" : "Full screen"} className={s.barIcon} onClick={fullscreen.toggle} data-testid="fullscreen-button">
            <Icon name={fullscreen.active ? "fullscreen-exit" : "fullscreen"} size={16} />
          </IconButton>
        )}
        <Button variant="secondary" size="sm" onClick={() => void c.quit()} disabled={view.stage !== "playing" || view.ending} busy={view.ending} data-testid="quit-button">
          Quit
        </Button>
      </div>
    </header>
  );
}
