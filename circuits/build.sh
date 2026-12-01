#!/usr/bin/env bash
# Builds the PolicyCompliance circuit, runs a local Groth16 setup and exports
# the Solidity verifier + proving artifacts used by the agents.
# NOTE: the powers-of-tau here is a LOCAL development ceremony. For mainnet,
# swap in a public Hermez/PSE ptau (powersOfTau28_hez_final_14.ptau) and a
# multi-party phase-2 contribution.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
POW=${POW:-14}
ENTROPY=${ENTROPY:-$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")}

echo "▶ compiling circuit"
circom policy.circom --r1cs --wasm --sym -l node_modules -o build
npx snarkjs r1cs info build/policy.r1cs

if [ ! -f build/pot_final.ptau ]; then
  echo "▶ powers of tau (2^$POW, local dev ceremony)"
  npx snarkjs powersoftau new bn128 $POW build/pot_0000.ptau
  npx snarkjs powersoftau contribute build/pot_0000.ptau build/pot_0001.ptau --name="hspnet-dev-1" -e="$ENTROPY-1"
  npx snarkjs powersoftau prepare phase2 build/pot_0001.ptau build/pot_final.ptau
  rm -f build/pot_0000.ptau build/pot_0001.ptau
fi

echo "▶ groth16 phase 2"
npx snarkjs groth16 setup build/policy.r1cs build/pot_final.ptau build/policy_0000.zkey
npx snarkjs zkey contribute build/policy_0000.zkey build/policy_final.zkey --name="hspnet-dev-phase2" -e="$ENTROPY-2"
npx snarkjs zkey export verificationkey build/policy_final.zkey build/verification_key.json
npx snarkjs zkey export solidityverifier build/policy_final.zkey build/PolicyVerifier.sol
cp build/policy_js/policy.wasm build/policy.wasm

# Install verifier into the contracts package (rename contract for clarity)
sed -e 's/contract Groth16Verifier/contract PolicyVerifier/' -e 's/pragma solidity >=0.7.0 <0.9.0;/pragma solidity ^0.8.24;/' \
  build/PolicyVerifier.sol > ../contracts/contracts/verifiers/PolicyVerifier.sol
echo "✔ circuit artifacts ready in circuits/build"
