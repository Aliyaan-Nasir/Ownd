# Bundled games

Two MIT-licensed HTML5 games, each from a different author, listed with their authors' permission and credited on every page that shows them.

| Slug | Game | Author | Licence | Price | Median playthrough | Free | Own after |
|---|---|---|---|---|---|---|---|
| `elevator-saga` | Elevator Saga | Magnus Wolffelt | MIT | $3.00 | 147 min | 10 min | 110 min (3c a minute) |
| `cube-composer` | Cube Composer | David Peter | MIT | $1.00 | 60 min | 10 min | 45 min (about 2.9c a minute) |

Each folder holds `files/` (the static game exactly as served, with the authors' LICENSE and THIRD_PARTY notices), `game.json` (listing metadata) and `PATCHES.md` (provenance, original hashes and every change made for the sandbox).
`pnpm ops src/games.ts` imports both builds into the game host and seeds them into the API.

Not listed: Black Hole Square (MIT) takes 15-30 minutes, and with 10 free minutes and the $1 minimum price its rate would be over the 5c a minute cap; Captain Callisto's music is a transcription of a commercial soundtrack, so its MIT licence cannot cover it.
