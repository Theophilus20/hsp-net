import { Wallet } from "ethers";

export function privateKeyToAddress(pk: string): string {
  if (!pk) throw new Error("DEPLOYER_PRIVATE_KEY missing in ../.env");
  return new Wallet(pk.trim().split(/\s+/)[0]).address;
}
