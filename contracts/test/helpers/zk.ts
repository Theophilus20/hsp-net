/* Test-side mirror of agents/src/crypto/poseidon.ts + zk/prover.ts (CommonJS for Hardhat). */
import path from "path";
import { randomBytes } from "crypto";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildPoseidon } = require("circomlibjs");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const snarkjs = require("snarkjs");

export const BUILD = path.resolve(__dirname, "../../../circuits/build");
export const POLICY_DOMAIN = BigInt("0x" + Buffer.from("HSPNET_POLICY_LEAF_V1").toString("hex"));
export const DEPTH = 4;

let P: any;
export async function initPoseidon() {
  if (!P) P = await buildPoseidon();
}
export const H = (xs: bigint[]): bigint => P.F.toObject(P(xs));

export interface Intent {
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  minAmountOut: bigint;
  salt: bigint;
}

export const randomSalt = () => BigInt("0x" + randomBytes(31).toString("hex"));
export const commitmentOf = (i: Intent) => H([BigInt(i.tokenIn), BigInt(i.tokenOut), i.amountIn, i.minAmountOut, i.salt]);

export class PolicyTree {
  leaves: bigint[];
  layers: bigint[][];
  idx = new Map<string, number>();
  constructor(public entries: { token: string; cap: bigint }[]) {
    this.leaves = new Array(1 << DEPTH).fill(0n);
    entries.forEach((e, i) => {
      this.leaves[i] = H([POLICY_DOMAIN, BigInt(e.token), e.cap]);
      this.idx.set(e.token.toLowerCase(), i);
    });
    this.layers = [this.leaves];
    for (let d = 0; d < DEPTH; d++) {
      const prev = this.layers[d];
      const next: bigint[] = [];
      for (let i = 0; i < prev.length; i += 2) next.push(H([prev[i], prev[i + 1]]));
      this.layers.push(next);
    }
  }
  get root() {
    return this.layers[DEPTH][0];
  }
  proof(token: string) {
    let i = this.idx.get(token.toLowerCase());
    if (i === undefined) throw new Error("token not in tree");
    const cap = this.entries[i].cap;
    const pe: string[] = [];
    const pi: string[] = [];
    for (let d = 0; d < DEPTH; d++) {
      pe.push(this.layers[d][i ^ 1].toString());
      pi.push(String(i & 1));
      i >>= 1;
    }
    return { pe, pi, cap };
  }
}

export async function prove(intent: Intent, tree: PolicyTree, nonce: bigint, proposer: string, capOverride?: bigint) {
  const a = tree.proof(intent.tokenIn);
  const b = tree.proof(intent.tokenOut);
  const input = {
    commitment: commitmentOf(intent).toString(),
    policyRoot: tree.root.toString(),
    mandateBind: H([nonce, BigInt(proposer)]).toString(),
    tokenIn: BigInt(intent.tokenIn).toString(),
    tokenOut: BigInt(intent.tokenOut).toString(),
    amountIn: intent.amountIn.toString(),
    minAmountOut: intent.minAmountOut.toString(),
    salt: intent.salt.toString(),
    capIn: (capOverride ?? a.cap).toString(),
    capOut: b.cap.toString(),
    mandateNonce: nonce.toString(),
    proposer: BigInt(proposer).toString(),
    pathIn: a.pe,
    idxIn: a.pi,
    pathOut: b.pe,
    idxOut: b.pi,
  };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    path.join(BUILD, "policy.wasm"),
    path.join(BUILD, "policy_final.zkey"),
  );
  return {
    proof: {
      a: [proof.pi_a[0], proof.pi_a[1]],
      b: [
        [proof.pi_b[0][1], proof.pi_b[0][0]],
        [proof.pi_b[1][1], proof.pi_b[1][0]],
      ],
      c: [proof.pi_c[0], proof.pi_c[1]],
    },
    publicSignals: publicSignals as string[],
  };
}

export async function terminateCurves() {
  // snarkjs keeps worker threads alive; release them so mocha can exit
  const g = globalThis as any;
  if (g.curve_bn128) await g.curve_bn128.terminate();
}
