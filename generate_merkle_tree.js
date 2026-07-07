/**
 * Merkle tree generator for Shitboxes allowlist.
 *
 * Matches the contract's leaf format EXACTLY:
 *   bytes32 leaf = keccak256(abi.encodePacked(msg.sender));
 *
 * This is a single-hash scheme (Lanyard-compatible), NOT OpenZeppelin's
 * default double-hash scheme. Do not swap in OZ's merkle-tree lib defaults
 * without changing the leaf-hashing step below to match.
 *
 * Usage:
 *   1. npm install merkletreejs ethers
 *   2. Put your allowlist addresses in addresses.json (JSON array of strings)
 *   3. node generate_merkle_tree.js
 *
 * Output:
 *   - Prints the Merkle root (pass this to setMerkleRoot on-chain)
 *   - Writes proofs.json: { "<address>": ["0x...", "0x...", ...], ... }
 *     Your mint site looks up the connected wallet in this file and passes
 *     the matching proof array into allowlistMint(proof).
 */

const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const { MerkleTree } = require('merkletreejs');

// ---- 1. Load and validate addresses ----

const ADDRESSES_FILE = path.join(__dirname, 'addresses.json');

if (!fs.existsSync(ADDRESSES_FILE)) {
    console.error(`Missing ${ADDRESSES_FILE}.`);
    console.error('Create it as a JSON array of addresses, e.g.:');
    console.error('["0xAbC...123", "0xDeF...456"]');
    process.exit(1);
}

const rawAddresses = JSON.parse(fs.readFileSync(ADDRESSES_FILE, 'utf8'));

if (!Array.isArray(rawAddresses) || rawAddresses.length === 0) {
    console.error('addresses.json must be a non-empty JSON array of address strings.');
    process.exit(1);
}

// Normalize (checksum), validate, and dedupe.
const seen = new Set();
const addresses = [];
const invalid = [];

for (const raw of rawAddresses) {
    let checksummed;
    try {
        checksummed = ethers.getAddress(raw.trim());
    } catch (e) {
        invalid.push(raw);
        continue;
    }
    const lower = checksummed.toLowerCase();
    if (!seen.has(lower)) {
        seen.add(lower);
        addresses.push(checksummed);
    }
}

if (invalid.length > 0) {
    console.error(`\n⚠️  ${invalid.length} invalid address(es) found and skipped:`);
    invalid.forEach((a) => console.error(`   ${a}`));
    console.error('Fix these in addresses.json before trusting the output.\n');
}

const dupeCount = rawAddresses.length - invalid.length - addresses.length;
if (dupeCount > 0) {
    console.log(`Note: removed ${dupeCount} duplicate address(es).`);
}

console.log(`Building tree for ${addresses.length} unique valid address(es).\n`);

// ---- 2. Hash leaves EXACTLY like the contract ----
// Solidity: keccak256(abi.encodePacked(address))
// This is equivalent to: keccak256(the 20 raw address bytes, no padding)

function hashAddress(address) {
    // solidityPacked(['address'], [addr]) encodes as raw 20 bytes,
    // matching abi.encodePacked(address) in Solidity exactly.
    return ethers.keccak256(ethers.solidityPacked(['address'], [address]));
}

const leaves = addresses.map(hashAddress);

// ---- 3. Build the tree ----
// sortPairs: true matches OpenZeppelin's MerkleProof, which sorts each pair
// before hashing (commutative hashing) so proof order doesn't matter.
// hashLeaves: false because we already hashed the leaves ourselves above,
// in the exact format the contract expects — we don't want the library
// re-hashing them in some other format.

const tree = new MerkleTree(leaves, ethers.keccak256, {
    sortPairs: true,
    hashLeaves: false,
});

const root = tree.getHexRoot();

console.log('=== MERKLE ROOT ===');
console.log(root);
console.log('\nSet this on-chain with:');
console.log(`cast send <CONTRACT_ADDRESS> "setMerkleRoot(bytes32)" ${root} --rpc-url $RPC_URL --private-key $DEPLOYER_PRIVATE_KEY\n`);

// ---- 4. Generate per-address proofs ----

const proofs = {};
addresses.forEach((address, i) => {
    const leaf = leaves[i];
    const proof = tree.getHexProof(leaf);
    proofs[address] = proof;
});

const outFile = path.join(__dirname, 'proofs.json');
fs.writeFileSync(outFile, JSON.stringify(proofs, null, 2));
console.log(`Wrote ${Object.keys(proofs).length} proofs to ${outFile}`);

// ---- 5. Self-check: verify every proof reconstructs the root ----
// This catches any leaf-hashing mismatch BEFORE you set the root on-chain.

let allValid = true;
addresses.forEach((address, i) => {
    const leaf = leaves[i];
    const proof = tree.getHexProof(leaf);
    const valid = tree.verify(proof, leaf, root);
    if (!valid) {
        allValid = false;
        console.error(`❌ Proof verification FAILED for ${address}`);
    }
});

if (allValid) {
    console.log('\n✅ All proofs verified locally against the root.');
} else {
    console.error('\n⚠️  One or more proofs failed local verification. DO NOT set this root on-chain until fixed.');
    process.exit(1);
}