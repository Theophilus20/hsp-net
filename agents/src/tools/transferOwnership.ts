/**
 * Hand the operator role to your own wallet (Ownable2Step — two steps, so a typo can't lose control).
 *
 *   step 1 (here, signed by the deployer key):
 *     npx tsx src/tools/transferOwnership.ts --network hskTestnet 0xYourWallet
 *   step 2 (in the dashboard, signed by YOUR wallet):
 *     connect → the "Accept ownership" card appears → approve 3 transactions
 *
 * Until step 2 the deployer stays owner; you can re-run step 1 with a different address.
 */
import { getAddress, type Address } from "viem";
import { CFG } from "../config.js";
import { abi, agentKey, loadDeployment, publicClient, send, walletFor } from "../chain.js";

async function main() {
  const to = process.argv.find((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
  if (!to) throw new Error("usage: transferOwnership.ts --network <net> 0xNewOwner");
  const newOwner = getAddress(to);
  const dep = loadDeployment(CFG.network);
  if (!dep) throw new Error(`no deployment for ${CFG.network}`);
  const pc = publicClient(CFG.network);
  const d = walletFor(agentKey("deployer", CFG.network), CFG.network);
  const targets: Array<[string, Address]> = [["AgentVault", dep.contracts.vault], ["RiskGovernor", dep.contracts.governor], ["AgentRegistry", dep.contracts.registry]];
  for (const [name, addr] of targets) {
    const owner = getAddress((await pc.readContract({ address: addr, abi: abi(name), functionName: "owner" })) as Address);
    if (owner === newOwner) {
      console.log(`  · ${name} already owned by ${newOwner}`);
      continue;
    }
    if (owner !== d.account.address) throw new Error(`${name} is owned by ${owner}, not the deployer — cannot transfer from here`);
    const pending = getAddress((await pc.readContract({ address: addr, abi: abi(name), functionName: "pendingOwner" })) as Address);
    if (pending === newOwner) {
      console.log(`  · ${name} transfer to ${newOwner} already pending`);
      continue;
    }
    await send(d, pc, addr, name, "transferOwnership", [newOwner]);
    console.log(`  ✓ ${name}: ${newOwner} proposed as owner`);
  }
  console.log(`\nNext: open the dashboard, connect ${newOwner} and click "Accept ownership".`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
