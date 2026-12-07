/** Prints on-chain balances of every operator key, each on its own network (mainnet keys end in "-main"). */
import { ROLES } from "./lib/keys";
import { formatCkb, signer } from "./lib/ckb";

for (const role of ROLES) {
  const s = signer(role);
  const [address, balance] = await Promise.all([s.getRecommendedAddress(), s.getBalance()]);
  console.log(`${role.padEnd(13)} ${formatCkb(balance).padStart(22)}  ${address}`);
}
