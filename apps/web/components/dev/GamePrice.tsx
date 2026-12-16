"use client";

import { shannonsToCents, type Dashboard } from "@ownd/core";
import { useId, useMemo, useState } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { previewPlan, priceBounds } from "../../lib/dev/plan";
import { expireDevSession } from "../../lib/dev/session";
import { Button, Field, Panel, ui } from "../ui";
import s from "./dev.module.css";
import { GameHeader, OwnerGame } from "./GameHeader";
import { PlanPanel } from "./PlanPanel";

/** The prices this deployment accepts. */
const BOUNDS = priceBounds();

/** The price and typical playthrough of a listed game, with the live rate they give. */
function PriceEditor({ data, onSaved }: { data: Dashboard; onSaved(): void }) {
  const g = data.game;
  const id = useId();
  const [price, setPrice] = useState((shannonsToCents(BigInt(g.priceShannons)) / 100).toFixed(2));
  const [median, setMedian] = useState(String(g.medianMinutes));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const priceCents = Math.round(Number(price) * 100);
  const medianN = /^\d+$/.test(median) ? Number(median) : NaN;
  const preview = useMemo(() => previewPlan({ priceCents, medianMinutes: medianN, freeMinutes: g.freeMinutes }), [priceCents, medianN, g.freeMinutes]);
  const valid = preview.errors.length === 0;
  return (
    <Panel title="Price and length" description="Players who already started keep the price they started with; a lower price lowers their cap at once, and anyone already past it owns the game.">
      <form
        className={s.priceForm}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid) return;
          setBusy(true);
          setMsg(null);
          try {
            await getApi().updatePrice(g.id, { priceCents, medianMinutes: medianN });
            setMsg({ ok: true, text: "Saved. New players see the new price now." });
            onSaved();
          } catch (err) {
            if (isApiError(err, "unauthorized")) expireDevSession();
            setMsg({ ok: false, text: describeError(err) });
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className={s.priceFields}>
          <div className={s.grid2}>
            <Field label="Price" htmlFor={`${id}-p`} hint={BOUNDS.hint}>
              <div className={s.prefixed}>
                <span className={s.prefix}>$</span>
                <input id={`${id}-p`} className={`${ui.input} tnum`} value={price} inputMode="decimal" onChange={(e) => setPrice(e.target.value)} />
              </div>
            </Field>
            <Field label="Typical playthrough" htmlFor={`${id}-m`} hint="Minutes, 20-300">
              <input id={`${id}-m`} className={`${ui.input} tnum`} value={median} inputMode="numeric" onChange={(e) => setMedian(e.target.value)} />
            </Field>
          </div>
          <div className={s.saveRow}>
            <Button type="submit" variant="primary" busy={busy} disabled={!valid} data-testid="price-save">
              Save price
            </Button>
            {msg && (
              <span className={msg.ok ? s.saved : s.error} role="status">
                {msg.text}
              </span>
            )}
          </div>
          <p className={s.fine}>Players see the price, the rate and the cap before their first paid minute. Increases never apply to players who already started.</p>
        </div>
        <PlanPanel preview={preview} priceCents={Number.isFinite(priceCents) ? priceCents : 0} freeMinutes={g.freeMinutes} title="With this price" />
      </form>
    </Panel>
  );
}

export function GamePricePage({ gameId }: { gameId: string }) {
  return (
    <OwnerGame gameId={gameId} signInTitle="Sign in to change the price">
      {(data, reload) => (
        <>
          <GameHeader game={data.game} current="price" />
          <PriceEditor data={data} onSaved={reload} />
        </>
      )}
    </OwnerGame>
  );
}
