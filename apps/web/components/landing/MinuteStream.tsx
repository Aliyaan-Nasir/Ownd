import { MinuteDots } from "./MinuteDots";
import { StillOffscreen } from "./StillOffscreen";

/* Styles: .ow-minutes* in app/(site)/site.css. */

/** Minutes of the two pilot games, for the picture. Words and minute numbers only: no amounts, since none would be real. */
const MINUTES = [
  { game: "Elevator Saga", minute: 14 },
  { game: "Cube Composer", minute: 23 },
  { game: "Elevator Saga", minute: 15 },
  { game: "Cube Composer", minute: 24 },
  { game: "Elevator Saga", minute: 16 },
  { game: "Cube Composer", minute: 25 },
  { game: "Elevator Saga", minute: 17 },
];


function Played({ m }: { m: (typeof MINUTES)[number] }) {
  return (
    <div className="ow-minutes-card">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-[13px] text-mute">{m.game}</span>
        <span className="shrink-0 text-[12px] text-faint">Your minute</span>
      </div>
      <div>
        <p className="tnum text-[15px] text-foreground">Minute {m.minute}</p>
        <p className="mt-1 text-[13px] text-mute">A few cents toward owning it</p>
      </div>
    </div>
  );
}

function Paid() {
  return (
    <div className="ow-minutes-card">
      <div className="flex items-center justify-between">
        <span className="font-code text-[12.5px] text-mute">send_payment</span>
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-gold">
          <span className="h-1.5 w-1.5 rounded-full bg-gold-deep" />
          Arrived
        </span>
      </div>
      <div>
        <p className="text-[15px] text-foreground">
          payment hash <MinuteDots n={6} className="ml-1 text-foreground/70" />
        </p>
        <p className="mt-1 text-[13px] text-mute">Paid on the developer&apos;s node</p>
      </div>
    </div>
  );
}

/** A row of cards drifting right: each minute of play turns, behind a frosted pane, into the Fiber payment for it. */
export function MinuteStream() {
  const loop = [...MINUTES, ...MINUTES];
  return (
    <StillOffscreen className="ow-minutes" role="img" aria-label="An illustration: minutes of play going in, and Fiber payments that arrived coming out">
      <div className="ow-minutes-half ow-minutes-played" aria-hidden>
        <div className="ow-minutes-track ow-minutes-move">
          {loop.map((m, i) => (
            <Played key={i} m={m} />
          ))}
        </div>
      </div>
      <div className="ow-minutes-half ow-minutes-paid" aria-hidden>
        <div className="ow-minutes-track ow-minutes-move">
          {loop.map((_, i) => (
            <Paid key={i} />
          ))}
        </div>
      </div>
      <div className="ow-minutes-slab" aria-hidden>
        <div className="ow-minutes-glow" />
      </div>
    </StillOffscreen>
  );
}
