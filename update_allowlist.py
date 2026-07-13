#!/usr/bin/env python3
"""
update_allowlist.py

One-shot allowlist updater for Shitboxes. Does everything that's been done
by hand all night, in one command:

  1. Reads new addresses (from a file, or pasted args)
  2. Merges into addresses.json, deduping case-insensitively
  3. Regenerates the Merkle tree (calls generate_merkle_tree.js)
  4. Independently re-verifies the root and every proof from scratch
  5. Rebuilds allowlist.html with the new full list
  6. Prints the cast command, ready to copy-paste

Usage:
  python3 update_allowlist.py 0xabc... 0xdef...
  python3 update_allowlist.py --file new_addresses.txt

Requires (in the same folder): addresses.json, generate_merkle_tree.js,
node_modules (ethers + merkletreejs already installed).
"""

import sys
import json
import subprocess
import argparse
from pathlib import Path

CONTRACT_ADDRESS = "0x391c04C22185f00e32469a60b1f595A9a382E635"
HERE = Path(__file__).parent


def load_new_addresses(args):
    addrs = list(args.addresses)
    if args.file:
        with open(args.file) as f:
            addrs += [line.strip() for line in f if line.strip()]
    return addrs


def validate(addr):
    return addr.startswith("0x") and len(addr) == 42


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("addresses", nargs="*", help="Addresses to add, space-separated")
    parser.add_argument("--file", help="Path to a file with one address per line")
    args = parser.parse_args()

    new_addrs = load_new_addresses(args)
    if not new_addrs:
        print("No addresses given. Pass them as args or --file.")
        sys.exit(1)

    bad = [a for a in new_addrs if not validate(a)]
    if bad:
        print("These don't look like valid addresses (wrong length / missing 0x):")
        for b in bad:
            print(" ", b)
        sys.exit(1)

    addresses_path = HERE / "addresses.json"
    if not addresses_path.exists():
        proofs_path = HERE / "proofs.json"
        if proofs_path.exists():
            print("No addresses.json found — deriving it from proofs.json's keys...")
            with open(proofs_path) as f:
                existing_proofs = json.load(f)
            with open(addresses_path, "w") as f:
                json.dump(list(existing_proofs.keys()), f, indent=2)
            print(f"Created addresses.json with {len(existing_proofs)} addresses.\n")
        else:
            print("No addresses.json or proofs.json found. Starting fresh with just the new addresses.")
            with open(addresses_path, "w") as f:
                json.dump([], f)

    with open(addresses_path) as f:
        current = json.load(f)

    current_lower = {a.lower() for a in current}
    added, skipped = [], []
    for a in new_addrs:
        if a.lower() not in current_lower:
            current.append(a)
            current_lower.add(a.lower())
            added.append(a)
        else:
            skipped.append(a)

    print(f"Previous total: {len(current) - len(added)}")
    print(f"Added: {len(added)}")
    if skipped:
        print(f"Already present, skipped: {len(skipped)}")
        for s in skipped:
            print("   ", s)
    print(f"New total: {len(current)}")

    with open(addresses_path, "w") as f:
        json.dump(current, f, indent=2)

    # Regenerate tree
    print("\nRegenerating Merkle tree...")
    result = subprocess.run(
        ["node", "generate_merkle_tree.js"],
        cwd=HERE, capture_output=True, text=True
    )
    print(result.stdout)
    if result.returncode != 0:
        print("generate_merkle_tree.js failed:")
        print(result.stderr)
        sys.exit(1)

    # Extract root from output
    root = None
    for line in result.stdout.splitlines():
        line = line.strip()
        if line.startswith("0x") and len(line) == 66:
            root = line
            break
    if not root:
        print("Couldn't parse root from generator output — check manually.")
        sys.exit(1)

    # Independent re-verification
    print("Independently re-verifying...")
    verify_js = f"""
const fs = require('fs');
const {{ ethers }} = require('ethers');
const {{ MerkleTree }} = require('merkletreejs');

const addresses = JSON.parse(fs.readFileSync('addresses.json', 'utf8'));
const proofs = JSON.parse(fs.readFileSync('proofs.json', 'utf8'));
const expectedRoot = '{root}';

function hashAddress(address) {{
    return ethers.keccak256(ethers.solidityPacked(['address'], [address]));
}}

const leaves = addresses.map(hashAddress);
const tree = new MerkleTree(leaves, ethers.keccak256, {{ sortPairs: true, hashLeaves: false }});
const rebuiltRoot = tree.getHexRoot();

let ok = rebuiltRoot === expectedRoot;
let allValid = true;
addresses.forEach((address) => {{
    const checksummed = ethers.getAddress(address);
    const proof = proofs[checksummed];
    const leaf = hashAddress(address);
    if (!tree.verify(proof, leaf, rebuiltRoot)) {{
        allValid = false;
        console.log('FAILED:', address);
    }}
}});

const lower = addresses.map(a => a.toLowerCase());
const dupes = lower.length - new Set(lower).size;

console.log('Total addresses:', addresses.length);
console.log('Root matches:', ok);
console.log('All proofs valid:', allValid);
console.log('Duplicates:', dupes);

if (!ok || !allValid || dupes > 0) process.exit(1);
"""
    verify_path = HERE / "_verify_tmp.js"
    verify_path.write_text(verify_js)
    v = subprocess.run(["node", str(verify_path)], cwd=HERE, capture_output=True, text=True)
    print(v.stdout)
    verify_path.unlink()
    if v.returncode != 0:
        print("VERIFICATION FAILED — do not use this root. Check output above.")
        sys.exit(1)

    # Rebuild allowlist.html
    print("Rebuilding allowlist.html...")
    with open(HERE / "proofs.json") as f:
        proofs = json.load(f)
    addrs_sorted = sorted(proofs.keys(), key=str.lower)

    rows = "\n".join(
        f'''            <li class="plate-row">
                <span class="plate-num">{str(i+1).zfill(3)}</span>
                <span class="plate-addr">{addr}</span>
            </li>'''
        for i, addr in enumerate(addrs_sorted)
    )

    html = f'''<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Shitboxes — Allowlist</title>
    <meta name="description" content="The {len(addrs_sorted)} wallets allowlisted to mint a Shitbox — Phase 2.">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
    <style>
        :root {{
            --asphalt: #16130f; --asphalt-raised: #201c16; --rust: #b0592e; --rust-bright: #c96b3c;
            --plate-cream: #ede3c6; --plate-cream-dim: #d9cca8; --evergreen: #3e5c4c;
            --chrome: #9a9c99; --chrome-dim: #6b6d69;
            --font-display: 'Anton', 'Arial Narrow', sans-serif;
            --font-body: 'Inter', -apple-system, sans-serif;
            --font-mono: 'JetBrains Mono', 'SF Mono', Consolas, monospace;
        }}
        * {{ box-sizing: border-box; }}
        html, body {{ margin: 0; padding: 0; background: var(--asphalt); color: var(--plate-cream); font-family: var(--font-body); -webkit-font-smoothing: antialiased; }}
        a {{ color: var(--rust-bright); }}
        header {{ padding: 56px 24px 32px; text-align: center; border-bottom: 3px solid var(--rust); background: radial-gradient(ellipse at 30% 20%, #2a2117 0%, #16130f 60%); }}
        .eyebrow {{ font-family: var(--font-mono); font-size: 0.7rem; letter-spacing: 0.28em; color: var(--chrome-dim); margin-bottom: 14px; }}
        h1 {{ font-family: var(--font-display); font-size: clamp(2.2rem, 8vw, 3.6rem); margin: 0; letter-spacing: 0.02em; text-shadow: 0 2px 0 rgba(0,0,0,0.4), 0 0 40px rgba(176,89,46,0.25); }}
        .count {{ font-family: var(--font-mono); font-size: 1rem; color: var(--rust-bright); margin-top: 12px; letter-spacing: 0.05em; }}
        .warning {{ font-family: var(--font-mono); font-size: 0.72rem; color: var(--chrome); margin-top: 10px; max-width: 420px; margin-left: auto; margin-right: auto; }}
        main {{ max-width: 640px; margin: 0 auto; padding: 32px 20px 64px; }}
        .search-box {{ width: 100%; font-family: var(--font-mono); font-size: 0.85rem; color: var(--plate-cream); background: var(--asphalt-raised); border: 1px solid #322b21; border-radius: 6px; padding: 12px 14px; margin-bottom: 20px; }}
        .search-box:focus {{ outline: none; border-color: var(--rust-bright); }}
        .search-box::placeholder {{ color: var(--chrome-dim); }}
        .plate-list {{ list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }}
        .plate-row {{ display: flex; align-items: center; gap: 14px; background: var(--asphalt-raised); border: 1px solid #322b21; border-radius: 6px; padding: 10px 14px; }}
        .plate-num {{ font-family: var(--font-mono); font-size: 0.78rem; font-weight: 700; color: #0c0a08; background: var(--plate-cream-dim); border-radius: 3px; padding: 3px 7px; flex-shrink: 0; min-width: 34px; text-align: center; }}
        .plate-addr {{ font-family: var(--font-mono); font-size: 0.82rem; color: var(--plate-cream); word-break: break-all; }}
        .no-results {{ text-align: center; color: var(--chrome-dim); font-family: var(--font-mono); font-size: 0.85rem; padding: 24px 0; display: none; }}
        footer {{ text-align: center; margin-top: 40px; font-size: 0.78rem; color: var(--chrome-dim); }}
        footer a {{ color: var(--rust-bright); }}
        @media (max-width: 420px) {{ .plate-addr {{ font-size: 0.72rem; }} }}
    </style>
</head>
<body>
    <header>
        <p class="eyebrow">SHITBOXES · PHASE 2</p>
        <h1>ALLOWLIST</h1>
        <p class="count" id="visible-count">{len(addrs_sorted)} / {len(addrs_sorted)} WALLETS</p>
        <p class="warning">Being on this list does not guarantee a mint — 333 max supply, first come first served.</p>
    </header>
    <main>
        <input type="text" id="search" class="search-box" placeholder="Search your wallet address...">
        <ul class="plate-list" id="plate-list">
{rows}
        </ul>
        <p class="no-results" id="no-results">No matching wallet found.</p>
        <footer>
            <p>Contract: <a href="https://basescan.org/address/{CONTRACT_ADDRESS}" target="_blank" rel="noopener">{CONTRACT_ADDRESS[:10]}...{CONTRACT_ADDRESS[-6:]}</a></p>
            <p>Mint: <a href="https://albertdf1999.github.io/Shitboxes_mint/" target="_blank" rel="noopener">albertdf1999.github.io/Shitboxes_mint</a></p>
        </footer>
    </main>
    <script>
        const searchInput = document.getElementById('search');
        const rows = Array.from(document.querySelectorAll('.plate-row'));
        const noResults = document.getElementById('no-results');
        const countLabel = document.getElementById('visible-count');
        const total = rows.length;
        searchInput.addEventListener('input', () => {{
            const q = searchInput.value.trim().toLowerCase();
            let visible = 0;
            rows.forEach(row => {{
                const addr = row.querySelector('.plate-addr').textContent.toLowerCase();
                const match = addr.includes(q);
                row.style.display = match ? '' : 'none';
                if (match) visible++;
            }});
            noResults.style.display = visible === 0 ? 'block' : 'none';
            countLabel.textContent = `${{visible}} / ${{total}} WALLETS`;
        }});
    </script>
</body>
</html>
'''
    (HERE / "allowlist.html").write_text(html)

    # Write the new root to merkle_root_phase_2.txt automatically
    root_file = HERE / "merkle_root_phase_2.txt"
    root_file.write_text(root + "\n")

    print("\n" + "=" * 60)
    print("DONE.")
    print("=" * 60)
    print(f"\nNew Merkle root:\n{root}\n")
    print(f"Written to {root_file.name}")
    print("\nCast command:")
    print(f'cast send {CONTRACT_ADDRESS} "setMerkleRoot(bytes32)" {root} '
          f'--rpc-url $RPC_URL --private-key $NEW_OWNER_PRIVATE_KEY')
    print("\nFiles ready to push: addresses.json, proofs.json, allowlist.html, merkle_root_phase_2.txt")


if __name__ == "__main__":
    main()