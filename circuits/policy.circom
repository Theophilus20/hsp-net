pragma circom 2.1.6;

// ─────────────────────────────────────────────────────────────────────────────
// HSP-Net · PolicyCompliance
//
// Proves, in zero knowledge, that a SEALED trade intent satisfies the on-chain
// risk policy — without revealing the tokens, size or limit price.
//
//   Public  : commitment  = Poseidon(tokenIn, tokenOut, amountIn, minAmountOut, salt)
//             policyRoot  = Merkle root of leaves Poseidon(DOMAIN, token, cap)
//             mandateBind = Poseidon(mandateNonce, proposer)   (anti-replay / anti-theft)
//   Private : the intent, the salt, per-token caps and two Merkle paths.
//
//   Constraints enforced:
//     1. commitment opens to the private intent
//     2. tokenIn  ∈ policy tree with cap capIn  (cap > 0 ⇒ token is sellable)
//     3. tokenOut ∈ policy tree                  (token is on the allowlist)
//     4. 0 < amountIn ≤ capIn                    (per-asset position ceiling)
//     5. tokenIn ≠ tokenOut, minAmountOut > 0    (well-formed, slippage-bounded)
//     6. all amounts < 2^128                     (no field wrap-around tricks)
//     7. mandateBind = Poseidon(mandateNonce, proposer) — proof is bound to one
//        mandate slot of one proposer, so a leaked proof cannot be replayed.
// ─────────────────────────────────────────────────────────────────────────────

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

// Domain separator for policy leaves: ASCII "HSPNET_POLICY_LEAF_V1" as a field element.
function POLICY_DOMAIN() { return 0x4853504e45545f504f4c4943595f4c4541465f5631; }

template MerkleInclusion(depth) {
    signal input leaf;
    signal input pathElements[depth];
    signal input pathIndices[depth];
    signal output root;

    component hashers[depth];
    signal cur[depth + 1];
    signal left[depth];
    signal right[depth];
    cur[0] <== leaf;

    for (var i = 0; i < depth; i++) {
        // index bit must be boolean
        pathIndices[i] * (1 - pathIndices[i]) === 0;
        // idx = 0 → (cur, sibling); idx = 1 → (sibling, cur)
        left[i]  <== cur[i] + pathIndices[i] * (pathElements[i] - cur[i]);
        right[i] <== pathElements[i] + pathIndices[i] * (cur[i] - pathElements[i]);
        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== left[i];
        hashers[i].inputs[1] <== right[i];
        cur[i + 1] <== hashers[i].out;
    }
    root <== cur[depth];
}

template PolicyCompliance(depth) {
    // ── public ──
    signal input commitment;
    signal input policyRoot;
    signal input mandateBind;

    // ── private ──
    signal input tokenIn;
    signal input tokenOut;
    signal input amountIn;
    signal input minAmountOut;
    signal input salt;
    signal input capIn;
    signal input capOut;
    signal input mandateNonce;
    signal input proposer;
    signal input pathIn[depth];
    signal input idxIn[depth];
    signal input pathOut[depth];
    signal input idxOut[depth];

    // 1. commitment opening
    component c = Poseidon(5);
    c.inputs[0] <== tokenIn;
    c.inputs[1] <== tokenOut;
    c.inputs[2] <== amountIn;
    c.inputs[3] <== minAmountOut;
    c.inputs[4] <== salt;
    commitment === c.out;

    // 6. range checks (128-bit) on every amount used in a comparison
    component rAmt = Num2Bits(128);  rAmt.in <== amountIn;
    component rMin = Num2Bits(128);  rMin.in <== minAmountOut;
    component rCap = Num2Bits(128);  rCap.in <== capIn;
    component rTokIn  = Num2Bits(160); rTokIn.in  <== tokenIn;   // must be an EVM address
    component rTokOut = Num2Bits(160); rTokOut.in <== tokenOut;
    component rProp   = Num2Bits(160); rProp.in   <== proposer;

    // 2. tokenIn leaf membership
    component leafIn = Poseidon(3);
    leafIn.inputs[0] <== POLICY_DOMAIN();
    leafIn.inputs[1] <== tokenIn;
    leafIn.inputs[2] <== capIn;
    component mIn = MerkleInclusion(depth);
    mIn.leaf <== leafIn.out;
    for (var i = 0; i < depth; i++) { mIn.pathElements[i] <== pathIn[i]; mIn.pathIndices[i] <== idxIn[i]; }
    policyRoot === mIn.root;

    // 3. tokenOut leaf membership
    component leafOut = Poseidon(3);
    leafOut.inputs[0] <== POLICY_DOMAIN();
    leafOut.inputs[1] <== tokenOut;
    leafOut.inputs[2] <== capOut;
    component mOut = MerkleInclusion(depth);
    mOut.leaf <== leafOut.out;
    for (var i = 0; i < depth; i++) { mOut.pathElements[i] <== pathOut[i]; mOut.pathIndices[i] <== idxOut[i]; }
    policyRoot === mOut.root;

    // 4. 0 < amountIn ≤ capIn
    component le = LessEqThan(128);
    le.in[0] <== amountIn;
    le.in[1] <== capIn;
    le.out === 1;
    component amtZero = IsZero();
    amtZero.in <== amountIn;
    amtZero.out === 0;

    // 5. tokenIn ≠ tokenOut, minAmountOut > 0
    component same = IsEqual();
    same.in[0] <== tokenIn;
    same.in[1] <== tokenOut;
    same.out === 0;
    component minZero = IsZero();
    minZero.in <== minAmountOut;
    minZero.out === 0;

    // 7. mandate binding
    component b = Poseidon(2);
    b.inputs[0] <== mandateNonce;
    b.inputs[1] <== proposer;
    mandateBind === b.out;
}

component main { public [commitment, policyRoot, mandateBind] } = PolicyCompliance(4);
