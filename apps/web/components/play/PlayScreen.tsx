"use client";

import { useCallback, useRef, useState, type CSSProperties } from "react";
import { fitFrame, wantsLandscape } from "../../lib/play/fit";
import { usePlayController } from "../../lib/play/use-controller";
import { useMediaQuery } from "../../lib/hooks";
import { useElementSize, useFullscreen } from "../../lib/play/use-fit";
import { Skeleton } from "../ui";
import { Celebration, MintPanel } from "./Celebration";
import { ConsentPrompt } from "./ConsentPrompt";
import { Notices } from "./Notices";
import { AdultGate, DepositBanner, DepositCard, ErrorCard, OtherTabCard, PauseOverlay, UnlockBanner, UnlockCard } from "./Overlays";
import { PlayBar } from "./PlayBar";
import { ReceiptDrawer } from "./ReceiptDrawer";
import { RotateHint } from "./RotateHint";
import { SessionReceipt } from "./SessionReceipt";
import s from "./play.module.css";

export function PlayScreen({ slug }: { slug: string }) {
  const { c, view } = usePlayController(slug);
  const [drawer, setDrawer] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const toggleDrawer = useCallback(() => setDrawer((d) => !d), []);
  const reloadGame = useCallback(() => {
    setFrameKey((k) => k + 1);
    c.frameReloaded();
  }, [c]);
  const frameRef = useCallback((el: HTMLIFrameElement | null) => c.attachFrame(el?.contentWindow ?? null), [c]);
  const screenRef = useRef<HTMLDivElement>(null);
  const fullscreen = useFullscreen(screenRef);
  const { ref: stageRef, size: stageSize, screen: screenSize } = useElementSize<HTMLElement>();
  const coarse = useMediaQuery("(pointer: coarse)");

  const game = view.game;
  const viewport = game?.viewport ?? null;
  // Games with a design viewport get at least that much room, scaled down to fit the stage (lib/play/fit.ts).
  const fit = stageSize ? fitFrame(stageSize, viewport) : null;
  const frameStyle = fit?.scaled
    ? ({ width: `${fit.width}px`, height: `${fit.height}px`, transform: `scale(${fit.scale})`, "--fit-scale": fit.scale } as CSSProperties)
    : undefined;
  const playing = view.stage === "playing";
  const showPrompt = playing && view.prompt.open && !view.owned;
  const showCelebration = playing && view.celebration;
  // Mainnet rules, during free minutes: the player opened "Add CKB" (the game is paused behind it).
  const showDeposit = playing && !!view.deposit?.open && view.deposit.closable && !showPrompt && !showCelebration;
  const showPause = playing && !view.running && !showPrompt && !showCelebration && !showDeposit && view.reason !== null;
  const unlockFirst = view.needsUnlock && view.stage === "loading";
  const layer = view.stage === "adult-gate" || view.stage === "other-tab" || view.stage === "error" || unlockFirst || showPrompt || showCelebration || showPause || showDeposit;
  const blurred = !playing || !view.running || showPrompt || showCelebration;
  const rotate = playing && !layer && !!stageSize && !!screenSize && wantsLandscape(screenSize, stageSize, viewport, coarse);

  return (
    <div className={s.screen} ref={screenRef}>
      <PlayBar c={c} view={view} drawerOpen={drawer} onToggleDrawer={toggleDrawer} fullscreen={fullscreen} />
      <main className={s.stage} id="main" ref={stageRef} data-testid="stage">
        {game && fit ? (
          <iframe
            key={frameKey}
            ref={frameRef}
            className={`${s.frame} ${fit.scaled ? s.frameScaled : ""} ${blurred ? s.frameBlur : ""}`}
            style={frameStyle}
            data-scale={fit.scale}
            src={game.gameUrl}
            title={`${game.title} (game)`}
            sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
            allow="fullscreen; gamepad; autoplay"
            referrerPolicy="origin"
            onLoad={() => c.frameLoaded(window.location.origin)}
            data-testid="game-frame"
          />
        ) : (
          <div className={s.stageLoading}>
            <Skeleton width="min(720px, 80%)" height="60%" radius={18} className={s.stageSkeleton} />
          </div>
        )}

        {layer && (
          <div className={s.layer}>
            {view.stage === "adult-gate" && <AdultGate c={c} />}
            {view.stage === "other-tab" && <OtherTabCard c={c} view={view} />}
            {view.stage === "error" && <ErrorCard c={c} message={view.error} />}
            {unlockFirst && <UnlockCard c={c} view={view} />}
            {showCelebration && <Celebration c={c} view={view} />}
            {showPrompt && !showCelebration && <ConsentPrompt c={c} view={view} />}
            {showPause && <PauseOverlay c={c} view={view} onReload={reloadGame} />}
            {showDeposit && <DepositCard c={c} view={view} closable />}
          </div>
        )}

        {playing && view.owned && !view.celebration && view.mint.step !== "done" && view.mint.step !== "idle" && (
          <div className={s.mintDock}>
            <MintPanel c={c} view={view} compact />
          </div>
        )}

        {rotate && <RotateHint />}

        {playing && view.needsUnlock && view.running && (
          <div className={s.notices}>
            <UnlockBanner c={c} view={view} />
          </div>
        )}
        {playing && !view.needsUnlock && view.running && view.deposit?.needed && !view.deposit.open && (
          <div className={s.notices}>
            <DepositBanner c={c} />
          </div>
        )}
        {!(playing && view.needsUnlock && view.running) && !(playing && view.running && view.deposit?.needed && !view.deposit.open) && <Notices c={c} notices={view.notices} />}
        <ReceiptDrawer c={c} view={view} open={drawer} onClose={closeDrawer} />
        {view.stage === "ended" && view.receipt && <SessionReceipt c={c} view={view} receipt={view.receipt} />}
      </main>
    </div>
  );
}
