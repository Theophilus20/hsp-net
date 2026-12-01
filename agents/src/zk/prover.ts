/**
 * Groth16 prover for the PolicyCompliance circuit.
 *
 * Performance notes
 *  - wasm + zkey are read ONCE into memory and handed to snarkjs as in-memory files
 *    (no disk I/O per proof).
 *  - the first proof pays the bn128 curve/WASM initialisation; `warmup()` moves that cost
 *    to boot so the first real mandate is proven at steady-state latency.
 *  - proving is CPU-bound and independent per mandate, so the orchestrator may run several
 *    provers concurrently (snarkjs uses worker threads internally).
 */
// @ts-expect-error — snarkjs ships no types
import * as snarkjs from "snarkjs";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { intentCommitment, mandateBind, type Intent, type PolicyTree } from "../crypto/poseidon.js";
import type { Address } from "viem";

export interface SolidityProof {
  a: [bigint, bigint];
  b: [[bigint, bigint], [bigint, bigint]];
  c: [bigint, bigint];
}

export interface PolicyProofResult {
  proof: SolidityProof;
  publicSignals: [bigint, bigint, bigint]; // commitment, policyRoot, mandateBind
  provingMs: number;
}

export class PolicyProver {
  private wasm: Uint8Array;
  private zkey: Uint8Array;
  private vkey: unknown;
  public stats = { proofs: 0, totalMs: 0, lastMs: 0, minMs: Infinity, maxMs: 0 };

  constructor(buildDir: string) {
    const w = resolve(buildDir, "policy.wasm");
    const z = resolve(buildDir, "policy_final.zkey");
    const v = resolve(buildDir, "verification_key.json");
    for (const f of [w, z, v]) if (!existsSync(f)) throw new Error(`missing circuit artifact ${f} — run circuits/build.sh`);
    this.wasm = new Uint8Array(readFileSync(w));
    this.zkey = new Uint8Array(readFileSync(z));
    this.vkey = JSON.parse(readFileSync(v, "utf8"));
  }

  buildInput(intent: Intent, tree: PolicyTree, nonce: bigint, proposer: Address) {
    const pin = tree.proof(intent.tokenIn);
    const pout = tree.proof(intent.tokenOut);
    return {
      commitment: intentCommitment(intent).toString(),
      policyRoot: tree.root.toString(),
      mandateBind: mandateBind(nonce, proposer).toString(),
      tokenIn: BigInt(intent.tokenIn).toString(),
      tokenOut: BigInt(intent.tokenOut).toString(),
      amountIn: intent.amountIn.toString(),
      minAmountOut: intent.minAmountOut.toString(),
      salt: intent.salt.toString(),
      capIn: pin.cap.toString(),
      capOut: pout.cap.toString(),
      mandateNonce: nonce.toString(),
      proposer: BigInt(proposer).toString(),
      pathIn: pin.pathElements.map(String),
      idxIn: pin.pathIndices.map(String),
      pathOut: pout.pathElements.map(String),
      idxOut: pout.pathIndices.map(String),
    };
  }

  /** Generates a proof. Throws if the intent violates the policy (witness generation fails). */
  async prove(intent: Intent, tree: PolicyTree, nonce: bigint, proposer: Address): Promise<PolicyProofResult> {
    const input = this.buildInput(intent, tree, nonce, proposer);
    const t0 = performance.now();
    // the circom witness calculator prints assertion failures to the console; an unsatisfiable
    // witness is an expected outcome (policy violation) and is surfaced as a thrown error instead
    const origLog = console.log, origErr = console.error;
    let proof, publicSignals;
    try {
      console.log = console.error = () => {};
      ({ proof, publicSignals } = await snarkjs.groth16.fullProve(input, { type: "mem", data: this.wasm }, { type: "mem", data: this.zkey }));
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
    const ms = performance.now() - t0;
    this.stats.proofs++;
    this.stats.totalMs += ms;
    this.stats.lastMs = ms;
    this.stats.minMs = Math.min(this.stats.minMs, ms);
    this.stats.maxMs = Math.max(this.stats.maxMs, ms);
    return { proof: toSolidity(proof), publicSignals: publicSignals.map(BigInt) as [bigint, bigint, bigint], provingMs: ms };
  }

  async verifyLocal(r: PolicyProofResult): Promise<boolean> {
    const p = fromSolidity(r.proof);
    return snarkjs.groth16.verify(this.vkey, r.publicSignals.map(String), p);
  }

  async warmup(tree: PolicyTree, sample: Intent, proposer: Address): Promise<number> {
    const t0 = performance.now();
    try {
      await this.prove(sample, tree, 0n, proposer);
    } finally {
      // do not count warmup in stats
      this.stats = { proofs: 0, totalMs: 0, lastMs: 0, minMs: Infinity, maxMs: 0 };
    }
    return performance.now() - t0;
  }
}

// snarkjs → Solidity calldata ordering (G2 coordinates are swapped for the EVM precompile)
function toSolidity(p: { pi_a: string[]; pi_b: string[][]; pi_c: string[] }): SolidityProof {
  return {
    a: [BigInt(p.pi_a[0]), BigInt(p.pi_a[1])],
    b: [
      [BigInt(p.pi_b[0][1]), BigInt(p.pi_b[0][0])],
      [BigInt(p.pi_b[1][1]), BigInt(p.pi_b[1][0])],
    ],
    c: [BigInt(p.pi_c[0]), BigInt(p.pi_c[1])],
  };
}

function fromSolidity(s: SolidityProof) {
  return {
    pi_a: [s.a[0].toString(), s.a[1].toString(), "1"],
    pi_b: [
      [s.b[0][1].toString(), s.b[0][0].toString()],
      [s.b[1][1].toString(), s.b[1][0].toString()],
      ["1", "0"],
    ],
    pi_c: [s.c[0].toString(), s.c[1].toString(), "1"],
    protocol: "groth16",
    curve: "bn128",
  };
}
