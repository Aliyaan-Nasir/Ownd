/**
 * User-facing copy shared by the UI and its tests, so wording is changed in one place.
 * Money copy never shows a ticking cents counter: progress is "% owned".
 */
import type { Arm } from "./api";
import type { PauseReason } from "./meter";

export interface StoreCopyInput {
  price: string; // "$3.00"
  rate: string; // "3c"
  freeMinutes: number;
}

/** Two game-page headline arms for the A/B test, assigned per visitor. */
export function storeCopy(arm: Arm, c: StoreCopyInput): { headline: string; detail: string } {
  if (arm === "A")
    return {
      headline: `Own it for ${c.price}`,
      detail: `After ${c.freeMinutes} free minutes, playing pays it off at ${c.rate} a minute. You never pay more.`,
    };
  return {
    headline: `${c.rate} per minute, capped at ${c.price}`,
    detail: `The first ${c.freeMinutes} minutes are free. Billing stops at ${c.price} and the game is yours.`,
  };
}

export const PAUSE_COPY: Record<PauseReason, { title: string; body: string }> = {
  "not-ready": { title: "Loading the game", body: "You're not paying while it loads." },
  hidden: { title: "Paused - you're not paying", body: "Come back to this tab to keep playing." },
  idle: { title: "Paused - you're not paying", body: "No input for a while. Press any key or click to keep playing." },
  user: { title: "Paused - you're not paying", body: "Resume when you're ready." },
  consent: { title: "Keep playing - pay as you go?", body: "Your free minutes are used up." },
  "wallet-setup": { title: "Setting up your wallet", body: "Your free minutes are used up. Play continues as soon as the wallet is ready." },
  "awaiting-payment": { title: "Confirming...", body: "Paying for the next minute." },
  connection: { title: "Connection lost - paused, you're not paying", body: "Play resumes by itself once the connection is steady again." },
  "payment-failed": { title: "Payment didn't go through - not charged", body: "Nothing was taken for this minute. Try again, or come back later." },
  budget: { title: "Today's budget is used", body: "Raise your daily budget to keep playing, or come back tomorrow." },
  "wallet-low": { title: "Your wallet is low", body: "There isn't enough in your wallet for the next minute." },
  "other-tab": { title: "Open in another tab", body: "This game is being played in another tab or on another device." },
  unresponsive: { title: "The game isn't responding - you're not paying", body: "Reload the game, or report a problem." },
  reported: { title: "Thanks for the report - billing is paused", body: "Your next minute is on us." },
};
