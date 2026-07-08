// ============================================================
// CONFIG — edit these values for your deployment
// ============================================================

const CONFIG = {
    CONTRACT_ADDRESS: "0x391c04C22185f00e32469a60b1f595A9a382E635",
    CHAIN_ID_HEX: "0x2105", // Base mainnet = 8453
    CHAIN_ID_DEC: 8453,
    CHAIN_NAME: "Base",
    RPC_URL: "https://mainnet.base.org",
    BLOCK_EXPLORER: "https://basescan.org",
    PROOFS_URL: "./proofs.json", // must be hosted alongside this page

    WALLETCONNECT_PROJECT_ID: "7ec6668cf3849c5a4a76ade0c63f7060", // get one free at https://cloud.reown.com

    POLL_INTERVAL_MS: 15000,
};

const ABI = [
    "function allowlistMint(bytes32[] proof) external",
    "function totalMinted() view returns (uint256)",
    "function mintOpen() view returns (bool)",
    "function mintCount(address) view returns (uint256)",
    "function MAX_SUPPLY() view returns (uint256)",
    "function MINT_PER_WALLET() view returns (uint256)",
    "error MintNotOpen()",
    "error MintSoldOut()",
    "error InvalidProof()",
    "error WalletCapExceeded()",
];

// ============================================================
// STATE
// ============================================================

let readProvider = null;
let browserProvider = null;
let signer = null;
let userAddress = null;
let proofsCache = null;
let pollTimer = null;

// ============================================================
// DOM SHORTCUTS
// ============================================================

const $ = (id) => document.getElementById(id);

const els = {
    connectBtn: $("connect-btn"),
    walletConnectBtn: $("walletconnect-btn"),
    noWalletHint: $("no-wallet-hint"),
    walletDisconnected: $("wallet-disconnected"),
    wrongNetwork: $("wrong-network"),
    switchNetworkBtn: $("switch-network-btn"),
    walletConnected: $("wallet-connected"),
    walletAddressDisplay: $("wallet-address-display"),
    mintNotOpen: $("mint-not-open"),
    checkingAllowlist: $("checking-allowlist"),
    notAllowlisted: $("not-allowlisted"),
    alreadyMinted: $("already-minted"),
    soldOut: $("sold-out"),
    readyToMint: $("ready-to-mint"),
    mintBtn: $("mint-btn"),
    mintingPending: $("minting-pending"),
    mintingSuccess: $("minting-success"),
    txLink: $("tx-link"),
    mintingError: $("minting-error"),
    errorText: $("error-text"),
    retryBtn: $("retry-btn"),
    odoMinted: $("odo-minted"),
    odoMax: $("odo-max"),
    contractLink: $("contract-link"),
};

function hideAll(...nodes) {
    nodes.forEach((n) => { if (n) n.hidden = true; });
}

function show(node) {
    if (node) node.hidden = false;
}

// ============================================================
// INIT
// ============================================================

function init() {
    els.contractLink.textContent = CONFIG.CONTRACT_ADDRESS;
    els.contractLink.href = `${CONFIG.BLOCK_EXPLORER}/address/${CONFIG.CONTRACT_ADDRESS}`;

    readProvider = new ethers.JsonRpcProvider(CONFIG.RPC_URL);

    els.connectBtn.addEventListener("click", connectWallet);
    els.walletConnectBtn.addEventListener("click", connectWithWalletConnect);
    els.switchNetworkBtn.addEventListener("click", switchNetwork);
    els.mintBtn.addEventListener("click", handleMint);
    els.retryBtn.addEventListener("click", () => refreshMintState());

    if (!window.ethereum) {
        show(els.noWalletHint);
    }

    // Kick off live odometer immediately, no wallet needed for read-only data.
    refreshOdometer();
    pollTimer = setInterval(refreshOdometer, CONFIG.POLL_INTERVAL_MS);

    // Reconnect automatically if the wallet already has this site authorized.
    if (window.ethereum && window.ethereum.selectedAddress) {
        connectWallet();
    }
}

// ============================================================
// READ-ONLY DATA (no wallet required)
// ============================================================

async function refreshOdometer() {
    try {
        const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, readProvider);
        const [minted, max] = await Promise.all([
            contract.totalMinted(),
            contract.MAX_SUPPLY(),
        ]);
        els.odoMinted.textContent = String(minted).padStart(3, "0");
        els.odoMax.textContent = String(max).padStart(3, "0");
    } catch (err) {
        console.error("Failed to fetch supply:", err);
    }
}

// ============================================================
// WALLET CONNECTION
// ============================================================

async function connectWallet() {
    if (!window.ethereum) {
        show(els.noWalletHint);
        return;
    }

    try {
        const rawProvider = window.ethereum;
        browserProvider = new ethers.BrowserProvider(rawProvider);
        await browserProvider.send("eth_requestAccounts", []);

        await finalizeConnection();

        rawProvider.on?.("accountsChanged", () => window.location.reload());
        rawProvider.on?.("chainChanged", () => window.location.reload());
    } catch (err) {
        console.error("Wallet connection failed:", err);
    }
}

// WalletConnect: for mobile browsers with no injected wallet extension
// (e.g. plain Safari/Chrome). Shows a QR code / deep-link to connect any
// WalletConnect-compatible wallet app instead of requiring window.ethereum.
async function connectWithWalletConnect() {
    try {
        const { EthereumProvider } = await import(
            "https://cdn.jsdelivr.net/npm/@walletconnect/ethereum-provider@2/+esm"
        );

        const wcProvider = await EthereumProvider.init({
            projectId: CONFIG.WALLETCONNECT_PROJECT_ID,
            chains: [CONFIG.CHAIN_ID_DEC],
            showQrModal: true,
            metadata: {
                name: "Shitboxes",
                description: "333 beat-up shitboxes from an America that was never quite real.",
                url: window.location.origin,
                icons: [],
            },
        });

        await wcProvider.enable();

        browserProvider = new ethers.BrowserProvider(wcProvider);
        await finalizeConnection();

        wcProvider.on("disconnect", () => window.location.reload());
        wcProvider.on("accountsChanged", () => window.location.reload());
        wcProvider.on("chainChanged", () => window.location.reload());
    } catch (err) {
        console.error("WalletConnect connection failed:", err);
    }
}

// Shared by both connection paths once browserProvider is set.
async function finalizeConnection() {
    signer = await browserProvider.getSigner();
    userAddress = await signer.getAddress();

    const network = await browserProvider.getNetwork();
    if (Number(network.chainId) !== CONFIG.CHAIN_ID_DEC) {
        hideAll(els.walletDisconnected, els.walletConnected);
        show(els.wrongNetwork);
        return;
    }

    hideAll(els.walletDisconnected, els.wrongNetwork);
    show(els.walletConnected);
    els.walletAddressDisplay.textContent =
        `${userAddress.slice(0, 6)}…${userAddress.slice(-4)}`;

    await refreshMintState();
}

async function switchNetwork() {
    try {
        await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: CONFIG.CHAIN_ID_HEX }],
        });
        window.location.reload();
    } catch (switchError) {
        // Chain not added to wallet yet — try adding it.
        if (switchError.code === 4902) {
            try {
                await window.ethereum.request({
                    method: "wallet_addEthereumChain",
                    params: [{
                        chainId: CONFIG.CHAIN_ID_HEX,
                        chainName: CONFIG.CHAIN_NAME,
                        rpcUrls: [CONFIG.RPC_URL],
                        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                        blockExplorerUrls: [CONFIG.BLOCK_EXPLORER],
                    }],
                });
                window.location.reload();
            } catch (addError) {
                console.error("Failed to add network:", addError);
            }
        } else {
            console.error("Failed to switch network:", switchError);
        }
    }
}

// ============================================================
// ALLOWLIST LOOKUP
// ============================================================

async function loadProofs() {
    if (proofsCache) return proofsCache;
    const res = await fetch(CONFIG.PROOFS_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`Could not load proofs.json (${res.status})`);
    proofsCache = await res.json();
    return proofsCache;
}

function findProofForAddress(proofs, address) {
    const checksummed = ethers.getAddress(address);
    return proofs[checksummed] || null;
}

// ============================================================
// MAIN STATE MACHINE — decides which block to show
// ============================================================

async function refreshMintState() {
    hideAll(
        els.mintNotOpen, els.checkingAllowlist, els.notAllowlisted,
        els.alreadyMinted, els.soldOut, els.readyToMint,
        els.mintingPending, els.mintingSuccess, els.mintingError
    );

    const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, readProvider);

    let mintOpen, totalMinted, maxSupply, myMintCount;
    try {
        [mintOpen, totalMinted, maxSupply, myMintCount] = await Promise.all([
            contract.mintOpen(),
            contract.totalMinted(),
            contract.MAX_SUPPLY(),
            contract.mintCount(userAddress),
        ]);
    } catch (err) {
        showError("Couldn't read contract state. Try refreshing the page.");
        return;
    }

    if (!mintOpen) {
        show(els.mintNotOpen);
        return;
    }

    if (totalMinted >= maxSupply) {
        show(els.soldOut);
        return;
    }

    if (myMintCount > 0n) {
        show(els.alreadyMinted);
        return;
    }

    show(els.checkingAllowlist);
    try {
        const proofs = await loadProofs();
        const proof = findProofForAddress(proofs, userAddress);
        hideAll(els.checkingAllowlist);

        if (!proof) {
            show(els.notAllowlisted);
            return;
        }

        els.mintBtn.dataset.proof = JSON.stringify(proof);
        show(els.readyToMint);
    } catch (err) {
        console.error(err);
        hideAll(els.checkingAllowlist);
        showError("Couldn't load the allowlist. Try refreshing the page.");
    }
}

// ============================================================
// MINT TRANSACTION
// ============================================================

async function handleMint() {
    hideAll(els.readyToMint);
    show(els.mintingPending);

    const proof = JSON.parse(els.mintBtn.dataset.proof || "[]");
    const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, signer);

    try {
        const tx = await contract.allowlistMint(proof);
        const receipt = await tx.wait();

        hideAll(els.mintingPending);
        els.txLink.href = `${CONFIG.BLOCK_EXPLORER}/tx/${receipt.hash}`;
        show(els.mintingSuccess);
        refreshOdometer();
    } catch (err) {
        console.error(err);
        hideAll(els.mintingPending);

        const friendly = decodeContractError(err, contract);
        showError(friendly);
    }
}

function decodeContractError(err, contract) {
    // Try to decode a Solidity custom error from the revert data.
    const data = err?.data ?? err?.error?.data ?? err?.info?.error?.data;
    if (data) {
        try {
            const parsed = contract.interface.parseError(data);
            if (parsed) {
                switch (parsed.name) {
                    case "MintNotOpen": return "Mint isn't open yet.";
                    case "MintSoldOut": return "All 333 have been claimed.";
                    case "InvalidProof": return "This wallet isn't on the allowlist for this phase.";
                    case "WalletCapExceeded": return "This wallet has already minted.";
                    default: return `Transaction reverted: ${parsed.name}`;
                }
            }
        } catch (_) {
            // fall through to generic handling below
        }
    }

    if (err?.code === "ACTION_REJECTED") {
        return "Transaction cancelled.";
    }

    return "Something went wrong sending the transaction. Please try again.";
}

function showError(message) {
    els.errorText.textContent = message;
    show(els.mintingError);
}

// ============================================================

init();