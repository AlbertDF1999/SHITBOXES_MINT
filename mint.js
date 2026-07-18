// ============================================================
// CONFIG — edit CONTRACT_ADDRESS after deploying ShitboxesV2
// ============================================================

const CONFIG = {
    CONTRACT_ADDRESS: "0x0000000000000000000000000000000000000000", // <-- set after deploy
    CHAIN_ID_HEX: "0x2105", // Base mainnet = 8453
    CHAIN_ID_DEC: 8453,
    CHAIN_NAME: "Base",
    RPC_URL: "https://mainnet.base.org",
    BLOCK_EXPLORER: "https://basescan.org",

    WALLETCONNECT_PROJECT_ID: "7ec6668cf3849c5a4a76ade0c63f7060",

    POLL_INTERVAL_MS: 15000,
};

const ABI = [
    "function mint() external",
    "function totalMinted() view returns (uint256)",
    "function mintOpen() view returns (bool)",
    "function mintCount(address) view returns (uint256)",
    "function mintPerWallet() view returns (uint256)",
    "function MAX_SUPPLY() view returns (uint256)",
    "function remainingSupply() view returns (uint256)",
    "error MintNotOpen()",
    "error MintSoldOut()",
    "error WalletCapExceeded()",
    "event RandomMint(address indexed to, uint256 tokenId)",
];

// ============================================================
// STATE
// ============================================================

let readProvider = null;
let browserProvider = null;
let signer = null;
let userAddress = null;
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
    walletConnected: $("wallet-connected"),
    wrongNetwork: $("wrong-network"),
    switchNetworkBtn: $("switch-network-btn"),

    walletAddressDisplay: $("wallet-address"),

    odometerMinted: $("odometer-minted"),
    odometerTotal: $("odometer-total"),

    mintNotOpen: $("mint-not-open"),
    soldOut: $("sold-out"),
    alreadyMinted: $("already-minted"),
    readyToMint: $("ready-to-mint"),
    mintBtn: $("mint-btn"),
    mintStatus: $("mint-status"),

    contractLink: $("contract-link"),
};

// ============================================================
// UTILS
// ============================================================

function show(el) { if (el) el.hidden = false; }
function hide(el) { if (el) el.hidden = true; }
function hideAll(...elements) { elements.forEach(hide); }

function short(addr) {
    return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "";
}

function formatOdometer(n) {
    return String(n).padStart(3, "0");
}

// ============================================================
// INIT
// ============================================================

async function init() {
    if (els.contractLink) {
        els.contractLink.href = `${CONFIG.BLOCK_EXPLORER}/address/${CONFIG.CONTRACT_ADDRESS}`;
        els.contractLink.textContent = CONFIG.CONTRACT_ADDRESS;
    }

    // Read-only provider for public state (mint counter, mint open status).
    readProvider = new ethers.JsonRpcProvider(CONFIG.RPC_URL);

    els.connectBtn.addEventListener("click", connectWallet);
    els.walletConnectBtn.addEventListener("click", connectWithWalletConnect);
    els.switchNetworkBtn.addEventListener("click", switchNetwork);
    els.mintBtn.addEventListener("click", handleMint);

    await refreshPublicState();
    startPolling();

    if (window.ethereum && window.ethereum.selectedAddress) {
        connectWallet();
    }
}

function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
        try {
            await refreshPublicState();
            if (signer) await refreshMintState();
        } catch (e) {
            console.warn("Poll error:", e);
        }
    }, CONFIG.POLL_INTERVAL_MS);
}

// ============================================================
// PUBLIC STATE (odometer)
// ============================================================

async function refreshPublicState() {
    try {
        const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, readProvider);
        const [minted, max] = await Promise.all([
            contract.totalMinted(),
            contract.MAX_SUPPLY(),
        ]);
        els.odometerMinted.textContent = formatOdometer(Number(minted));
        els.odometerTotal.textContent = formatOdometer(Number(max));
    } catch (e) {
        console.warn("Failed to read public state:", e);
    }
}

// ============================================================
// WALLET CONNECT — injected (MetaMask, Coinbase, etc.)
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

// ============================================================
// WALLET CONNECT — WalletConnect (mobile browsers, other wallets)
// ============================================================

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
    els.walletAddressDisplay.textContent = short(userAddress);

    await refreshMintState();
}

async function switchNetwork() {
    if (!window.ethereum) return;
    try {
        await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: CONFIG.CHAIN_ID_HEX }],
        });
        window.location.reload();
    } catch (e) {
        // If chain isn't in wallet yet, offer to add it.
        if (e.code === 4902) {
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
            } catch (addErr) {
                console.error("Failed to add network:", addErr);
            }
        }
    }
}

// ============================================================
// MINT STATE — for the connected wallet
// ============================================================

async function refreshMintState() {
    hideAll(els.mintNotOpen, els.soldOut, els.alreadyMinted, els.readyToMint);

    try {
        const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, readProvider);

        const [mintOpen, minted, max, myCount, cap] = await Promise.all([
            contract.mintOpen(),
            contract.totalMinted(),
            contract.MAX_SUPPLY(),
            contract.mintCount(userAddress),
            contract.mintPerWallet(),
        ]);

        if (!mintOpen) {
            show(els.mintNotOpen);
            return;
        }
        if (Number(minted) >= Number(max)) {
            show(els.soldOut);
            return;
        }
        if (Number(myCount) >= Number(cap)) {
            show(els.alreadyMinted);
            return;
        }

        show(els.readyToMint);
    } catch (e) {
        console.error("Failed to read mint state:", e);
    }
}

// ============================================================
// MINT ACTION
// ============================================================

async function handleMint() {
    if (!signer) return;

    els.mintBtn.disabled = true;
    els.mintStatus.textContent = "Confirm the transaction in your wallet…";

    try {
        const contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, signer);
        const tx = await contract.mint();
        els.mintStatus.textContent = `Minting… tx: ${tx.hash.slice(0, 10)}…`;

        const receipt = await tx.wait();

        // Try to parse RandomMint event to show the assigned token ID.
        let mintedTokenId = null;
        try {
            const iface = new ethers.Interface(ABI);
            for (const log of receipt.logs) {
                try {
                    const parsed = iface.parseLog(log);
                    if (parsed && parsed.name === "RandomMint") {
                        mintedTokenId = Number(parsed.args.tokenId);
                        break;
                    }
                } catch (_) { /* not our event */ }
            }
        } catch (_) { /* ignore parse errors */ }

        if (mintedTokenId !== null) {
            els.mintStatus.innerHTML =
                `Minted Shitbox #${mintedTokenId}! ` +
                `<a href="${CONFIG.BLOCK_EXPLORER}/tx/${tx.hash}" target="_blank" rel="noopener">View tx</a>`;
        } else {
            els.mintStatus.innerHTML =
                `Minted! ` +
                `<a href="${CONFIG.BLOCK_EXPLORER}/tx/${tx.hash}" target="_blank" rel="noopener">View tx</a>`;
        }

        await refreshPublicState();
        await refreshMintState();
    } catch (err) {
        console.error("Mint failed:", err);
        const reason = err?.shortMessage || err?.reason || err?.message || "Mint failed.";
        els.mintStatus.textContent = reason;
        els.mintBtn.disabled = false;
    }
}

// ============================================================
// GO
// ============================================================

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
