/**
 * Free CKB (no type script) at addresses, for watching a force-closed channel's settlement come back.
 * Usage: tsx src/rehearsal/balances.ts <address...>
 */
import { ccc } from "@ckb-ccc/core";
import { testnetClient } from "../lib/ckb";

const client = testnetClient();
for (const a of process.argv.slice(2)) {
  const { script } = await ccc.Address.fromString(a, client);
  const free = await client.getCellsCapacity({ script, scriptType: "lock", scriptSearchMode: "exact", filter: { scriptLenRange: [0, 1] } });
  console.log(`${a.slice(0, 16)}...${a.slice(-8)} ${ccc.fixedPointToString(free)} CKB`);
}
