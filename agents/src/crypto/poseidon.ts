/**
 * Poseidon commitments and the policy Merkle tree, byte-compatible with circuits/policy.circom
 * and poseidon-solidity (PoseidonT3 / PoseidonT6) used by RiskGovernor.
 */
// @ts-expect-error — circomlibjs ships no types
import { buildPoseidon } from "circomlibjs";
import { randomBytes } from "node:crypto";
import type { Address } from "viem";

export const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const POLICY_DOMAIN = BigInt("0x" + Buffer.from("HSPNET_POLICY_LEAF_V1").toString("hex"));
export const TREE_DEPTH = 4;

type PoseidonFn = ((inputs: bigint[]) => unknown) & { F: { toObject(x: unknown): bigint } };
let _poseidon: PoseidonFn | null = null;

export async function initPoseidon(): Promise<void> {
  if (!_poseidon) _poseidon = (await buildPoseidon()) as PoseidonFn;
}

export function poseidon(inputs: bigint[]): bigint {
  if (!_poseidon) throw new Error("call initPoseidon() first");
  return _poseidon.F.toObject(_poseidon(inputs));
}

export interface Intent {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minAmountOut: bigint;
  salt: bigint;
}

export function randomSalt(): bigint {
  return BigInt("0x" + randomBytes(31).toString("hex")); // 248 bits < field
}

export function intentCommitment(i: Intent): bigint {
  return poseidon([BigInt(i.tokenIn), BigInt(i.tokenOut), i.amountIn, i.minAmountOut, i.salt]);
}

export function mandateBind(nonce: bigint, proposer: Address): bigint {
  return poseidon([nonce, BigInt(proposer)]);
}

export interface PolicyLeaf {
  token: Address;
  cap: bigint; // max amountIn per trade in token raw units (0 ⇒ buy-only)
}

export class PolicyTree {
  readonly leaves: bigint[];
  readonly layers: bigint[][];
  readonly index = new Map<string, number>();

  constructor(readonly entries: PolicyLeaf[]) {
    const size = 1 << TREE_DEPTH;
    if (entries.length > size) throw new Error(`policy tree holds at most ${size} tokens`);
    this.leaves = new Array(size).fill(0n);
    entries.forEach((e, i) => {
      this.leaves[i] = poseidon([POLICY_DOMAIN, BigInt(e.token), e.cap]);
      this.index.set(e.token.toLowerCase(), i);
    });
    this.layers = [this.leaves];
    for (let d = 0; d < TREE_DEPTH; d++) {
      const prev = this.layers[d];
      const next: bigint[] = [];
      for (let i = 0; i < prev.length; i += 2) next.push(poseidon([prev[i], prev[i + 1]]));
      this.layers.push(next);
    }
  }

  get root(): bigint {
    return this.layers[TREE_DEPTH][0];
  }

  entry(token: Address): PolicyLeaf | undefined {
    const i = this.index.get(token.toLowerCase());
    return i === undefined ? undefined : this.entries[i];
  }

  proof(token: Address): { pathElements: bigint[]; pathIndices: number[]; cap: bigint } {
    const i0 = this.index.get(token.toLowerCase());
    if (i0 === undefined) throw new Error(`token ${token} is not in the policy tree`);
    const pathElements: bigint[] = [];
    const pathIndices: number[] = [];
    let i = i0;
    for (let d = 0; d < TREE_DEPTH; d++) {
      const sibling = i ^ 1;
      pathElements.push(this.layers[d][sibling]);
      pathIndices.push(i & 1);
      i >>= 1;
    }
    return { pathElements, pathIndices, cap: this.entries[i0].cap };
  }
}
