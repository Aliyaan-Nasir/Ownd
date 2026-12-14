"use client";

import { useState } from "react";
import { Icon, IconButton } from "../ui";
import s from "./play.module.css";

const KEY = "ownd:rotate-hint-dismissed";

function dismissedBefore(): boolean {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * A quiet, dismissible suggestion to turn the phone sideways, shown while a desktop-sized game is
 * shrunk small on a portrait phone. It never blocks the game; once dismissed it stays away for the tab.
 */
export function RotateHint() {
  const [dismissed, setDismissed] = useState(dismissedBefore);
  if (dismissed) return null;
  return (
    <div className={s.rotateHint} role="status" data-testid="rotate-hint">
      <span className={s.rotateIcon} aria-hidden="true">
        <Icon name="rotate" size={18} />
      </span>
      <span className={s.rotateText}>Turn sideways for a bigger game</span>
      <IconButton
        label="Dismiss"
        className={s.rotateClose}
        onClick={() => {
          setDismissed(true);
          try {
            sessionStorage.setItem(KEY, "1");
          } catch {
            // Storage can be blocked; the hint then just returns on the next page load.
          }
        }}
        data-testid="rotate-hint-dismiss"
      >
        <Icon name="close" size={14} />
      </IconButton>
    </div>
  );
}
