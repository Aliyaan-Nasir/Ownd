import { CHANNEL_RESERVE, type ChannelView } from "@ownd/core";
import { ckbShort } from "../../lib/format";

/**
 * What the player owns but cannot spend right now, and what it is made of. An open channel keeps its reserve and any
 * payment in flight; a channel still opening holds all of it (the wallet never reports a closing channel); an earlier
 * channel lost with cleared browser data counts what the hub reports, which already includes its reserve.
 */
export function lockedBalance(channel: ChannelView | null, ready: boolean, earlier: bigint): { total: bigint; parts: string[] } {
  const parts: string[] = [];
  let total = earlier;
  if (channel && ready) {
    total += CHANNEL_RESERVE + channel.offeredTlcBalance;
    parts.push(`${ckbShort(CHANNEL_RESERVE)} reserve`);
    if (channel.offeredTlcBalance > 0n) parts.push(`${ckbShort(channel.offeredTlcBalance)} in flight`);
  } else if (channel) {
    total += channel.localBalance + CHANNEL_RESERVE;
    parts.push(`${ckbShort(channel.localBalance + CHANNEL_RESERVE)} in a channel that is opening`);
  }
  if (earlier > 0n) parts.push(`${ckbShort(earlier, 2)} in your earlier channel`);
  return { total, parts };
}
