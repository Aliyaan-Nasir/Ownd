# How Ownd works

Ownd is a play page and small store for short indie web games.
Players play first and own the game as they play: they never pay more than the price.
{{MONEY_NOTE}}

## Free minutes

Every game starts with free minutes (10 for the live games).
Play begins at once, before any wallet exists; meanwhile the page sets up a wallet in the background.

## Paying per minute over Fiber

The play page runs a Fiber Network node inside the browser, with a one-way payment channel to Ownd's hub.
After the free minutes, each minute of active play is paid one minute ahead: at second 45 of each paid minute, the page pays for the next one.
If a payment does not arrive in time, play pauses at the minute boundary, so nobody plays an unpaid second and nobody prepays more than one minute.
Only real play is paid: the meter pauses when the tab is hidden, when the player is idle, and when a payment fails.
A daily budget (default $1) stops play for the day when it is used.

## The 90/10 split

For each paid minute, Ownd's API creates an invoice on the developer's own Fiber node for about 90% of the minute's charge.
The payment routes through Ownd's hub, which keeps a forwarding fee of 111,111 parts per million of what it forwards: exactly 10% of what the player pays.
Developers receive each minute within a second.
Ownd's backend never holds a wallet's keys or a player balance: money stays in the player's channel until each minute is paid.

## The cap at the price

The developer sets a price and a typical playthrough length.
Minutes to own are 75% of the typical playthrough; the free minutes come first and the rest are paid.
The price is spread over the paid minutes so that they add up to exactly the price, to the shannon.
When the paid minutes reach the price, billing stops for good and the game is owned: progress shows as "% owned", never as a running cost.

## The Spore licence

At the price, the player's own key mints an ownership licence on CKB: a Spore cell held by the player's lock.
Its content is a compact JSON record of the game, the player's lock hash, the total paid and the time, signed by Ownd's licence key on {{NETWORK}}, `{{LICENCE_PUBKEY}}`.
The cell holds a refundable CKB deposit of about 434 CKB, owned by the player.
Anyone can check a licence from public chain data alone, with the `verify_licence` tool of this server.

## What this server can do

It is read-only: it lists games and prices, works out what owning a game costs, shows the public dashboards of the live games, reports the network's status and verifies licences.
It cannot pay, sign, play or see any player's account.
To play, open a game's `playUrl` in a browser on a computer or phone (Chrome, Safari, Edge or Firefox with passkeys).
