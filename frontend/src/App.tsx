import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserProvider, Contract, JsonRpcProvider, getAddress } from 'ethers';
import {
  BLOCK_EXPLORER_URL,
  CHAIN_ID,
  CHAIN_ID_HEX,
  CHAIN_NAME,
  CONTRACT_ADDRESS,
  CUSDC_MOCK_ADDRESS,
  IS_CONTRACT_CONFIGURED,
  NATIVE_CURRENCY,
  PAYMENT_SCALE,
  RPC_URL,
  SETTLEMENT_DEPLOYED,
  USDC_MOCK_ADDRESS,
} from './config';
import { CUSDC_ABI, SALE_STATE, SALE_STATE_LABEL, SEALED_BID_ABI, USDC_MOCK_ABI } from './abi';
import { encryptBid, publicDecryptTotalDemand, userDecryptHandles } from './fhe';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const fmt = (n: number | bigint) =>
  Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });

/** Format cUSDCMock base units (6 decimals) as whole tokens, trimmed. */
const fmtCusdc = (base: bigint) => {
  const whole = base / PAYMENT_SCALE;
  const frac = (base % PAYMENT_SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${fmt(whole)}.${frac}` : fmt(whole);
};

const shortAddr = (a: string) =>
  a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;

const shortHandle = (h: string) =>
  h && h.length > 18 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h;

function humanError(err: unknown): string {
  const e = err as {
    code?: number | string;
    reason?: string;
    shortMessage?: string;
    message?: string;
  };
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED') {
    return 'You rejected the request in your wallet — nothing was sent.';
  }
  if (e?.reason) return `Contract reverted: ${e.reason}`;
  const msg = e?.shortMessage || e?.message || String(err);
  if (/insufficient funds/i.test(msg)) {
    return 'Not enough tBNB for gas. Grab free testnet tBNB from a BNB Chain faucet, then retry.';
  }
  if (/user rejected|denied/i.test(msg)) {
    return 'You rejected the request in your wallet — nothing was sent.';
  }
  return msg.length > 220 ? `${msg.slice(0, 220)}…` : msg;
}

/** Animated ciphertext-looking scramble for sealed values. */
function CipherText({ label }: { label: string }) {
  const [text, setText] = useState('0x••••••••');
  useEffect(() => {
    const chars = '0123456789abcdef';
    const id = window.setInterval(() => {
      let s = '0x';
      for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * 16)];
      setText(s);
    }, 140);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="cipher" title={label} aria-label={label}>
      {text}
    </span>
  );
}

/** Count-up number for the aggregate reveal moment. */
function CountUp({ value, suffix }: { value: number; suffix?: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const dur = 1100;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      setShown(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span>
      {fmt(shown)}
      {suffix ?? ''}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Practice mode — a full sealed-bid sale against bots, no wallet      */
/* ------------------------------------------------------------------ */

type Phase = 'setup' | 'open' | 'closed' | 'revealed' | 'allocated' | 'claimed';

interface Bot {
  name: string;
  tag: string;
  hue: number;
  amount: number;
  price: number;
  delayMs: number;
  arrived: boolean;
}

const BOT_POOL: { name: string; tag: string; hue: number; min: number; max: number }[] = [
  { name: 'Whale-9', tag: 'the whale everyone usually copies', hue: 262, min: 26000, max: 48000 },
  { name: 'Quant Fox', tag: 'algorithmic desk', hue: 199, min: 12000, max: 24000 },
  { name: 'DAO Treasury', tag: 'governance multisig', hue: 152, min: 9000, max: 20000 },
  { name: 'Retail Ana', tag: 'small but early', hue: 330, min: 1500, max: 5000 },
  { name: 'Sniper Bot', tag: 'usually front-runs open sales', hue: 16, min: 6000, max: 15000 },
  { name: 'Lowball Larry', tag: 'bids under the reserve', hue: 45, min: 8000, max: 16000 },
];

function makeBots(reserve: number): Bot[] {
  return BOT_POOL.map((b, i) => {
    const amount = Math.round((b.min + Math.random() * (b.max - b.min)) / 100) * 100;
    const under = b.name === 'Lowball Larry';
    const price = under
      ? Math.max(1, reserve - 1 - Math.floor(Math.random() * 3))
      : reserve + Math.floor(Math.random() * 9);
    return {
      name: b.name,
      tag: b.tag,
      hue: b.hue,
      amount,
      price,
      delayMs: 900 + i * 1100 + Math.random() * 500,
      arrived: false,
    };
  });
}

const STEPS = [
  'Create sale',
  'Sealed bids in',
  'Close sale',
  'Reveal aggregate only',
  'Pro-rata allocation',
  'Pay & claim (cUSDC)',
];

function stepIndex(phase: Phase): number {
  switch (phase) {
    case 'setup': return 0;
    case 'open': return 1;
    case 'closed': return 2;
    case 'revealed': return 3;
    case 'allocated': return 4;
    case 'claimed': return 5;
  }
}

function PracticeSale() {
  const [phase, setPhase] = useState<Phase>('setup');
  const [tokenName, setTokenName] = useState('Aurora Protocol');
  const [symbol, setSymbol] = useState('AUR');
  const [supply, setSupply] = useState(50000);
  const [reserve, setReserve] = useState(10);
  const [myAmount, setMyAmount] = useState(8000);
  const [myPrice, setMyPrice] = useState(12);
  const [bots, setBots] = useState<Bot[]>([]);
  const [lockedNote, setLockedNote] = useState<string | null>(null);
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  const qualifying = useMemo(() => {
    const mine = myPrice >= reserve ? myAmount : 0;
    const theirs = bots
      .filter((b) => b.arrived && b.price >= reserve)
      .reduce((s, b) => s + b.amount, 0);
    return mine + theirs;
  }, [bots, myAmount, myPrice, reserve]);

  const fillRatio = qualifying > 0 ? Math.min(1, supply / qualifying) : 1;
  const myAllocation =
    myPrice >= reserve ? Math.floor(myAmount * fillRatio) : 0;
  const myPayment = myAllocation * reserve; // uniform price: everyone pays the reserve
  const arrivedCount = bots.filter((b) => b.arrived).length;
  const allArrived = bots.length > 0 && arrivedCount === bots.length;

  const launch = () => {
    clearTimers();
    const fresh = makeBots(reserve);
    setBots(fresh);
    setLockedNote(null);
    setPhase('open');
    fresh.forEach((bot, i) => {
      const t = window.setTimeout(() => {
        setBots((prev) =>
          prev.map((b, j) => (j === i ? { ...b, arrived: true } : b)),
        );
      }, bot.delayMs);
      timers.current.push(t);
    });
  };

  const reset = () => {
    clearTimers();
    setBots([]);
    setLockedNote(null);
    setPhase('setup');
  };

  const idx = stepIndex(phase);

  return (
    <div className="practice">
      <ol className="steps" aria-label="Sale progress">
        {STEPS.map((s, i) => (
          <li key={s} className={i < idx ? 'done' : i === idx ? 'active' : ''}>
            <span className="step-dot">{i < idx ? '✓' : i + 1}</span>
            <span className="step-label">{s}</span>
          </li>
        ))}
      </ol>

      <div className="practice-grid">
        <section className="panel control-panel">
          <h3>
            {phase === 'setup'
              ? 'Design your sale, place your sealed bid'
              : `${tokenName} (${symbol}) — ${fmt(supply)} tokens, reserve ${fmt(reserve)} cUSDC`}
          </h3>

          {phase === 'setup' && (
            <>
              <div className="field-row">
                <label>
                  Token name
                  <input value={tokenName} onChange={(e) => setTokenName(e.target.value)} />
                </label>
                <label>
                  Symbol
                  <input
                    value={symbol}
                    maxLength={8}
                    onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  />
                </label>
              </div>
              <div className="field-row">
                <label>
                  Supply (tokens)
                  <input
                    type="number"
                    min={1000}
                    step={1000}
                    value={supply}
                    onChange={(e) => setSupply(Math.max(0, Number(e.target.value)))}
                  />
                </label>
                <label>
                  Reserve price (cUSDC)
                  <input
                    type="number"
                    min={1}
                    value={reserve}
                    onChange={(e) => setReserve(Math.max(1, Number(e.target.value)))}
                  />
                </label>
              </div>
              <div className="sealed-box">
                <div className="sealed-box-head">
                  <span className="lock-badge">Your sealed bid</span>
                  <span className="muted">encrypted before it leaves your browser</span>
                </div>
                <div className="field-row">
                  <label>
                    Amount (tokens)
                    <input
                      type="number"
                      min={1}
                      step={100}
                      value={myAmount}
                      onChange={(e) => setMyAmount(Math.max(0, Number(e.target.value)))}
                    />
                  </label>
                  <label>
                    Price per token (cUSDC)
                    <input
                      type="number"
                      min={1}
                      value={myPrice}
                      onChange={(e) => setMyPrice(Math.max(0, Number(e.target.value)))}
                    />
                  </label>
                </div>
                {myPrice < reserve && (
                  <p className="warn">
                    Your price is below the reserve — the contract would allocate you
                    zero, and nobody would ever know why. Try {reserve} or more.
                  </p>
                )}
              </div>
              <button
                className="btn btn-gold btn-big"
                onClick={launch}
                disabled={supply <= 0 || myAmount <= 0 || myPrice <= 0 || !symbol}
              >
                Launch practice sale &amp; seal my bid
              </button>
              <p className="muted small">
                Six bots will bid against you. In a public sale the whale&apos;s size
                would move everyone&apos;s price. Here, nobody sees anything.
              </p>
            </>
          )}

          {phase === 'open' && (
            <>
              <p className="lead">
                Bids are landing… <strong>{arrivedCount + 1}</strong> sealed envelopes
                so far. Amounts and prices are ciphertext — even the seller sees
                nothing but handles.
              </p>
              <button
                className="btn btn-gold btn-big"
                onClick={() => setPhase('closed')}
                disabled={!allArrived}
              >
                {allArrived ? 'Close the sale' : 'Waiting for bids…'}
              </button>
            </>
          )}

          {phase === 'closed' && (
            <>
              <p className="lead">
                Sale closed. Now the contract makes <strong>one</strong> value publicly
                decryptable: the aggregate qualifying demand. Every individual bid
                stays sealed forever.
              </p>
              <button className="btn btn-gold btn-big" onClick={() => setPhase('revealed')}>
                Reveal total demand (aggregate only)
              </button>
            </>
          )}

          {phase === 'revealed' && (
            <>
              <div className="reveal-stat">
                <span className="reveal-label">Total qualifying demand</span>
                <span className="reveal-value">
                  <CountUp value={qualifying} suffix={` ${symbol}`} />
                </span>
                <span className="muted">
                  Supply {fmt(supply)} {symbol} · pro-rata fill{' '}
                  {(fillRatio * 100).toFixed(1)}% for every qualifying bidder
                </span>
              </div>
              <p className="lead">
                That single number is all the public ever learns. Your allocation is
                computed on ciphertext and sealed to your key alone.
              </p>
              <button className="btn btn-gold btn-big" onClick={() => setPhase('allocated')}>
                Decrypt my allocation (only I can)
              </button>
            </>
          )}

          {(phase === 'allocated' || phase === 'claimed') && (
            <>
              <div className="reveal-stat gold">
                <span className="reveal-label">Your allocation — decrypted by you alone</span>
                <span className="reveal-value">
                  {fmt(myAllocation)} {symbol}
                </span>
                <span className="muted">
                  {myPrice >= reserve
                    ? `You asked for ${fmt(myAmount)} at ${fmt(myPrice)} cUSDC · payment due ${fmt(myPayment)} cUSDC at the uniform reserve price · fill ${(fillRatio * 100).toFixed(1)}%`
                    : 'Your price was below the reserve, so your allocation is zero.'}
                </span>
              </div>
              {phase === 'allocated' ? (
                <button className="btn btn-gold btn-big" onClick={() => setPhase('claimed')}>
                  Pay {fmt(myPayment)} cUSDC confidentially &amp; claim my {symbol}
                </button>
              ) : (
                <p className="success">
                  Settled. Your {fmt(myPayment)} cUSDC moved to the seller as an
                  encrypted ERC-7984 transfer — the amount never appeared in
                  plaintext. The whale never saw your bid, you never saw theirs,
                  and the allocation was still provably fair.
                </p>
              )}
              <button className="btn btn-ghost" onClick={reset}>
                Run it again with fresh bots
              </button>
            </>
          )}
        </section>

        <section className="panel envelopes-panel">
          <h3>
            Sealed envelopes{' '}
            <span className="muted">
              {phase === 'setup' ? '— launch the sale to fill the room' : `· ${arrivedCount + 1} in the vault`}
            </span>
          </h3>
          <div className="envelope-grid">
            <article className={`envelope you ${phase === 'setup' ? 'dim' : ''}`}>
              <header>
                <span className="avatar gold-avatar">You</span>
                <div>
                  <strong>You</strong>
                  <span className="muted small">your key, your numbers</span>
                </div>
                <span className="seal">✦</span>
              </header>
              {phase === 'setup' ? (
                <p className="muted small">Your envelope seals the moment you launch.</p>
              ) : phase === 'allocated' || phase === 'claimed' ? (
                <div className="env-values open-values">
                  <div><span>Bid</span><strong>{fmt(myAmount)} @ {fmt(myPrice)}</strong></div>
                  <div><span>Allocation</span><strong className="gold-text">{fmt(myAllocation)} {symbol}</strong></div>
                </div>
              ) : (
                <div className="env-values">
                  <div><span>Amount</span><CipherText label="Your encrypted amount" /></div>
                  <div><span>Price</span><CipherText label="Your encrypted price" /></div>
                </div>
              )}
            </article>

            {(phase === 'setup' ? BOT_POOL.map((b) => ({ ...b, arrived: false, amount: 0, price: 0, delayMs: 0 })) : bots).map(
              (bot) => (
                <article
                  key={bot.name}
                  className={`envelope ${bot.arrived ? 'arrived' : 'waiting'}`}
                  onClick={() =>
                    bot.arrived &&
                    setLockedNote(
                      `${bot.name}'s envelope is sealed to ${bot.name}'s key. Not the seller, not you, not a block explorer can open it — only the aggregate total was ever revealed.`,
                    )
                  }
                >
                  <header>
                    <span
                      className="avatar"
                      style={{ background: `linear-gradient(135deg, hsl(${bot.hue} 80% 55%), hsl(${bot.hue + 40} 80% 40%))` }}
                    >
                      {bot.name.slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <strong>{bot.name}</strong>
                      <span className="muted small">{bot.tag}</span>
                    </div>
                    <span className="seal">{bot.arrived ? '✦' : '…'}</span>
                  </header>
                  {bot.arrived ? (
                    <div className="env-values">
                      <div><span>Amount</span><CipherText label={`${bot.name} encrypted amount`} /></div>
                      <div><span>Price</span><CipherText label={`${bot.name} encrypted price`} /></div>
                      {(phase === 'allocated' || phase === 'claimed') && (
                        <p className="locked-line">Allocation sealed to owner 🔒</p>
                      )}
                    </div>
                  ) : (
                    <p className="muted small">
                      {phase === 'setup' ? 'Waiting in the lobby' : 'Sealing a bid…'}
                    </p>
                  )}
                </article>
              ),
            )}
          </div>
          {lockedNote && <p className="locked-note">{lockedNote}</p>}

          <div className="privacy-ledger">
            <div>
              <h4>What the public sees</h4>
              <ul>
                <li>✓ Sale terms: supply &amp; reserve price (cUSDC)</li>
                <li className="never">✕ Settlement amount — encrypted ERC-7984 transfer</li>
                <li>✓ How many envelopes arrived</li>
                <li>
                  {phase === 'revealed' || phase === 'allocated' || phase === 'claimed'
                    ? `✓ Aggregate demand: ${fmt(qualifying)} ${symbol}`
                    : '· Aggregate demand — only after close'}
                </li>
                <li className="never">✕ Any individual amount or price — never</li>
              </ul>
            </div>
            <div>
              <h4>What only you see</h4>
              <ul>
                <li>✓ Your amount and price</li>
                <li>
                  {phase === 'allocated' || phase === 'claimed'
                    ? `✓ Your allocation: ${fmt(myAllocation)} ${symbol}`
                    : '· Your allocation — after you decrypt it'}
                </li>
                <li className="never">✕ Anyone else&apos;s allocation — never</li>
              </ul>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* On-chain mode — BNB Smart Chain testnet (chain 97)                  */
/* ------------------------------------------------------------------ */

interface Sale {
  id: number;
  seller: string;
  tokenName: string;
  tokenSymbol: string;
  supply: bigint;
  reservePrice: bigint;
  deadline: bigint;
  state: number;
  bidCount: bigint;
  totalDemandClear: bigint;
}

interface MyBid {
  amount: string;
  price: string;
  allocation: string;
  payment: string;
  exists: boolean;
  allocationComputed: boolean;
  claimed: boolean;
  settledAmount: string;
}

interface LogEntry {
  id: number;
  kind: 'info' | 'ok' | 'error';
  text: string;
  hash?: string;
}

type Eip1193 = {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
  on?: (event: string, handler: (...a: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...a: unknown[]) => void) => void;
};

function getEthereum(): Eip1193 | null {
  return ((window as unknown as { ethereum?: Eip1193 }).ethereum ?? null);
}

function readContract() {
  return new Contract(
    getAddress(CONTRACT_ADDRESS),
    SEALED_BID_ABI as unknown as string[],
    new JsonRpcProvider(RPC_URL, CHAIN_ID),
  );
}

async function writeContract() {
  const eth = getEthereum();
  if (!eth) throw new Error('No browser wallet found. Install MetaMask to continue.');
  const provider = new BrowserProvider(eth as never);
  const signer = await provider.getSigner();
  return new Contract(
    getAddress(CONTRACT_ADDRESS),
    SEALED_BID_ABI as unknown as string[],
    signer,
  );
}

function OnChain() {
  const [account, setAccount] = useState<string | null>(null);
  const [chainOk, setChainOk] = useState(false);
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [myBid, setMyBid] = useState<MyBid | null>(null);
  const [decrypted, setDecrypted] = useState<{ allocation: bigint; payment: bigint } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const logId = useRef(0);

  // create-sale form
  const [cName, setCName] = useState('');
  const [cSymbol, setCSymbol] = useState('');
  const [cSupply, setCSupply] = useState('50000');
  const [cReserve, setCReserve] = useState('10');
  const [cHours, setCHours] = useState('24');
  // bid form
  const [bAmount, setBAmount] = useState('8000');
  const [bPrice, setBPrice] = useState('12');

  const pushLog = useCallback((kind: LogEntry['kind'], text: string, hash?: string) => {
    logId.current += 1;
    const id = logId.current;
    setLog((prev) => [{ id, kind, text, hash }, ...prev].slice(0, 8));
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadSales = useCallback(async () => {
    if (!IS_CONTRACT_CONFIGURED) return;
    setLoading(true);
    try {
      const c = readContract();
      const count = Number(await c.getFunction('saleCount')());
      // Sale IDs are 1-based on-chain (saleId = ++_saleCount) and getSale
      // reverts SaleNotFound for ID 0 or any ID above the count, so read
      // count, count-1, ... 1 — never 0.
      const ids = Array.from({ length: Math.min(count, 24) }, (_, i) => count - i);
      const settled = await Promise.allSettled(
        ids.map(async (id) => {
          const s = await c.getFunction('getSale')(id);
          return {
            id,
            seller: String(s[0]),
            tokenName: String(s[1]),
            tokenSymbol: String(s[2]),
            supply: BigInt(s[3]),
            reservePrice: BigInt(s[4]),
            deadline: BigInt(s[5]),
            state: Number(s[6]),
            bidCount: BigInt(s[7]),
            totalDemandClear: BigInt(s[8]),
          } satisfies Sale;
        }),
      );
      const rows = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      setSales(rows);
      if (rows.length && selected === null) setSelected(rows[0].id);
    } catch (err) {
      pushLog('error', `Could not load sales: ${humanError(err)}`);
    } finally {
      setLoading(false);
    }
  }, [pushLog, selected]);

  useEffect(() => {
    void loadSales();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMyBid = useCallback(
    async (saleId: number, who: string) => {
      try {
        const c = readContract();
        const b = await c.getFunction('getBidHandles')(saleId, getAddress(who));
        setMyBid({
          amount: String(b[0]),
          price: String(b[1]),
          allocation: String(b[2]),
          payment: String(b[3]),
          exists: Boolean(b[4]),
          allocationComputed: Boolean(b[5]),
          claimed: Boolean(b[6]),
          settledAmount: b[7] ? String(b[7]) : '',
        });
      } catch {
        setMyBid(null);
      }
    },
    [],
  );

  useEffect(() => {
    setDecrypted(null);
    if (selected !== null && account && IS_CONTRACT_CONFIGURED) {
      void loadMyBid(selected, account);
    } else {
      setMyBid(null);
    }
  }, [selected, account, loadMyBid]);

  const ensureChain = useCallback(async (eth: Eip1193) => {
    try {
      await eth.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: CHAIN_ID_HEX }],
      });
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 4902) {
        await eth.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: CHAIN_ID_HEX,
              chainName: CHAIN_NAME,
              nativeCurrency: NATIVE_CURRENCY,
              rpcUrls: [RPC_URL],
              blockExplorerUrls: [BLOCK_EXPLORER_URL],
            },
          ],
        });
      } else {
        throw err;
      }
    }
    const current = (await eth.request({ method: 'eth_chainId' })) as string;
    setChainOk(parseInt(current, 16) === CHAIN_ID);
  }, []);

  const connect = async () => {
    const eth = getEthereum();
    if (!eth) {
      pushLog('error', 'No browser wallet found. Install MetaMask, then connect — or stay in practice mode, which needs no wallet.');
      return;
    }
    setBusy('Connecting wallet…');
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (!accounts.length) throw new Error('Wallet returned no account.');
      await ensureChain(eth);
      setAccount(getAddress(accounts[0]));
      pushLog('ok', `Connected ${shortAddr(accounts[0])} on ${CHAIN_NAME}.`);
      void loadSales();
    } catch (err) {
      pushLog('error', humanError(err));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const eth = getEthereum();
    if (!eth?.on) return;
    const onAccounts = (...args: unknown[]) => {
      const accs = args[0] as string[];
      setAccount(accs.length ? getAddress(accs[0]) : null);
    };
    const onChain = (...args: unknown[]) => {
      setChainOk(parseInt(args[0] as string, 16) === CHAIN_ID);
    };
    eth.on('accountsChanged', onAccounts);
    eth.on('chainChanged', onChain);
    return () => {
      eth.removeListener?.('accountsChanged', onAccounts);
      eth.removeListener?.('chainChanged', onChain);
    };
  }, []);

  /** Run a write tx with status logging; returns true on success. */
  const runTx = async (
    label: string,
    send: () => Promise<{ hash: string; wait: () => Promise<unknown> }>,
  ): Promise<boolean> => {
    setBusy(label);
    try {
      const tx = await send();
      pushLog('info', `${label} — transaction sent, waiting for confirmation…`, tx.hash);
      await tx.wait();
      pushLog('ok', `${label} — confirmed on BNB Smart Chain testnet.`, tx.hash);
      await loadSales();
      if (selected !== null && account) await loadMyBid(selected, account);
      return true;
    } catch (err) {
      pushLog('error', `${label} failed: ${humanError(err)}`);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sale = sales.find((s) => s.id === selected) ?? null;
  const isSeller =
    !!account && !!sale && getAddress(account) === getAddress(sale.seller);
  const deadlinePassed = !!sale && now >= Number(sale.deadline);

  const createSale = async () => {
    const supply = BigInt(cSupply || '0');
    const reserve = BigInt(cReserve || '0');
    const duration = BigInt(Math.max(1, Math.round(Number(cHours || '0') * 3600)));
    if (!cName.trim() || !cSymbol.trim() || supply <= 0n || reserve <= 0n) {
      pushLog('error', 'Fill in token name, symbol, a positive supply and reserve price.');
      return;
    }
    await runTx('Create sale', async () => {
      const c = await writeContract();
      return c.getFunction('createSale')(
        cName.trim(),
        cSymbol.trim().toUpperCase(),
        supply,
        reserve,
        duration,
      );
    });
  };

  const placeBid = async () => {
    if (!sale || !account) return;
    const amount = BigInt(bAmount || '0');
    const price = BigInt(bPrice || '0');
    if (amount <= 0n || price <= 0n) {
      pushLog('error', 'Bid amount and price must both be positive.');
      return;
    }
    setBusy('Encrypting your bid with FHE (amount + price, one proof)…');
    try {
      const enc = await encryptBid(CONTRACT_ADDRESS, account, amount, price);
      pushLog('ok', 'Bid encrypted locally — only ciphertext handles leave your browser.');
      await runTx('Place sealed bid', async () => {
        const c = await writeContract();
        return c.getFunction('placeBid')(sale.id, enc.encAmount, enc.encPrice, enc.inputProof);
      });
    } catch (err) {
      pushLog('error', `Encryption failed: ${humanError(err)}`);
      setBusy(null);
    }
  };

  const closeSale = async () => {
    if (!sale) return;
    await runTx('Close sale', async () => {
      const c = await writeContract();
      return c.getFunction('closeSale')(sale.id);
    });
  };

  const finalize = async () => {
    if (!sale) return;
    setBusy('Publicly decrypting aggregate total demand via the Zama relayer…');
    try {
      const c = readContract();
      const handle = String(await c.getFunction('getTotalDemandHandle')(sale.id));
      const { totalDemand, decryptionProof } = await publicDecryptTotalDemand(handle);
      pushLog('ok', `Aggregate demand revealed: ${fmt(totalDemand)} (individual bids stay sealed). Submitting proof…`);
      await runTx('Finalize sale', async () => {
        const w = await writeContract();
        return w.getFunction('finalizeSale')(sale.id, totalDemand, decryptionProof);
      });
    } catch (err) {
      pushLog('error', `Finalize failed: ${humanError(err)}`);
      setBusy(null);
    }
  };

  const computeAllocation = async () => {
    if (!sale || !account) return;
    await runTx('Compute my allocation (on ciphertext)', async () => {
      const c = await writeContract();
      return c.getFunction('computeAllocation')(sale.id, getAddress(account));
    });
  };

  const decryptMine = async () => {
    if (!sale || !myBid) return;
    setBusy('Decrypting your allocation — sign the permit in your wallet…');
    try {
      const [allocation, payment] = await userDecryptHandles(CONTRACT_ADDRESS, [
        myBid.allocation,
        myBid.payment,
      ]);
      setDecrypted({ allocation, payment });
      pushLog('ok', 'Allocation decrypted. Only you can see these numbers.');
    } catch (err) {
      pushLog('error', `Decryption failed: ${humanError(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const claim = async () => {
    if (!sale) return;
    await runTx(
      SETTLEMENT_DEPLOYED ? 'Pay confidentially & claim' : 'Claim allocation',
      async () => {
        const c = await writeContract();
        return c.getFunction('claim')(sale.id);
      },
    );
  };

  // --- confidential settlement (cUSDCMock, ERC-7984) ---
  const [cusdcBalance, setCusdcBalance] = useState<bigint | null>(null);
  const [operatorOk, setOperatorOk] = useState<boolean | null>(null);

  const tokenContract = async (write: boolean) => {
    if (!write) {
      return new Contract(
        getAddress(CUSDC_MOCK_ADDRESS),
        CUSDC_ABI as unknown as string[],
        new JsonRpcProvider(RPC_URL, CHAIN_ID),
      );
    }
    const eth = getEthereum();
    if (!eth) throw new Error('No browser wallet found. Install MetaMask to continue.');
    const signer = await new BrowserProvider(eth as never).getSigner();
    return new Contract(getAddress(CUSDC_MOCK_ADDRESS), CUSDC_ABI as unknown as string[], signer);
  };

  const refreshSettlement = useCallback(async () => {
    if (!account || !SETTLEMENT_DEPLOYED) return;
    try {
      const t = await tokenContract(false);
      setOperatorOk(
        Boolean(await t.getFunction('isOperator')(getAddress(account), getAddress(CONTRACT_ADDRESS))),
      );
      const handle = String(await t.getFunction('confidentialBalanceOf')(getAddress(account)));
      if (/^0x0{64}$/.test(handle)) {
        setCusdcBalance(0n);
      } else {
        const [bal] = await userDecryptHandles(CUSDC_MOCK_ADDRESS, [handle]);
        setCusdcBalance(bal);
      }
    } catch {
      // Balance stays unknown; the UI asks the user to decrypt explicitly.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  useEffect(() => {
    setCusdcBalance(null);
    setOperatorOk(null);
    void refreshSettlement();
  }, [refreshSettlement, selected]);

  const authorizeOperator = async () => {
    await runTx('Authorize launchpad as cUSDC operator (30 days)', async () => {
      const t = await tokenContract(true);
      const until = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
      return t.getFunction('setOperator')(getAddress(CONTRACT_ADDRESS), until);
    });
    void refreshSettlement();
  };

  /** Free test funds: mint USDCMock -> approve -> wrap into cUSDCMock. */
  const topUpCusdc = async (wholeTokens: bigint) => {
    if (!account) return;
    const amount = wholeTokens * PAYMENT_SCALE;
    const eth = getEthereum();
    if (!eth) return;
    const signer = await new BrowserProvider(eth as never).getSigner();
    const usdc = new Contract(
      getAddress(USDC_MOCK_ADDRESS),
      USDC_MOCK_ABI as unknown as string[],
      signer,
    );
    const ok1 = await runTx(`Mint ${fmt(wholeTokens)} test USDCMock (free)`, async () =>
      usdc.getFunction('mint')(getAddress(account), amount),
    );
    if (!ok1) return;
    const ok2 = await runTx('Approve cUSDCMock wrapper', async () =>
      usdc.getFunction('approve')(getAddress(CUSDC_MOCK_ADDRESS), amount),
    );
    if (!ok2) return;
    const ok3 = await runTx(`Wrap into ${fmt(wholeTokens)} cUSDCMock (shield)`, async () => {
      const t = await tokenContract(true);
      return t.getFunction('wrap')(getAddress(account), amount);
    });
    if (ok3) {
      pushLog('ok', 'cUSDCMock balance topped up. Decrypt it below to verify before settling.');
      void refreshSettlement();
    }
  };

  const remaining = (deadline: bigint) => {
    const secs = Number(deadline) - now;
    if (secs <= 0) return 'deadline passed';
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m}m left` : `${m}m ${s}s left`;
  };

  return (
    <div className="onchain">
      {!IS_CONTRACT_CONFIGURED && (
        <div className="notice">
          <strong>Contract not deployed yet.</strong> The launchpad contract address in{' '}
          <code>src/config.ts</code> is still the zero-address placeholder, so the app
          runs in practice mode. Deploy to BNB Smart Chain testnet, paste the
          checksummed address there, rebuild — this panel goes live automatically.
          You can already connect a wallet and switch to chain 97 below.
        </div>
      )}

      <div className="wallet-bar panel">
        <div>
          <strong>{CHAIN_NAME}</strong>
          <span className="muted"> · chain ID {CHAIN_ID} · gas in tBNB</span>
          {account && (
            <div className="muted small">
              {shortAddr(account)} {chainOk ? '· on the right chain ✓' : '· wrong chain — reconnect to switch'}
            </div>
          )}
        </div>
        <div className="wallet-actions">
          {IS_CONTRACT_CONFIGURED && (
            <button className="btn btn-ghost" onClick={() => void loadSales()} disabled={loading || !!busy}>
              {loading ? 'Loading…' : '↻ Refresh sales'}
            </button>
          )}
          <button className="btn btn-gold" onClick={() => void connect()} disabled={!!busy}>
            {account ? 'Reconnect / switch chain' : 'Connect wallet'}
          </button>
        </div>
      </div>

      {busy && <div className="busy-bar" role="status">{busy}</div>}

      {IS_CONTRACT_CONFIGURED && (
        <div className="onchain-grid">
          <section className="panel">
            <h3>Sales on-chain {loading && <span className="muted">· loading…</span>}</h3>
            {sales.length === 0 && !loading && (
              <p className="muted">No sales yet. Create the first sealed-bid sale →</p>
            )}
            <div className="sale-list">
              {sales.map((s) => (
                <button
                  key={s.id}
                  className={`sale-card ${s.id === selected ? 'selected' : ''}`}
                  onClick={() => setSelected(s.id)}
                >
                  <header>
                    <strong>{s.tokenName} <span className="gold-text">({s.tokenSymbol})</span></strong>
                    <span className={`state-badge state-${s.state}`}>
                      {['Open', 'Closed', 'Resolved'][s.state] ?? s.state}
                    </span>
                  </header>
                  <span className="muted small">
                    #{s.id} · supply {fmt(s.supply)} · reserve {fmt(s.reservePrice)} cUSDC ·{' '}
                    {fmt(s.bidCount)} sealed bids
                  </span>
                  <span className="muted small">
                    {s.state === SALE_STATE.Resolved
                      ? `aggregate demand revealed: ${fmt(s.totalDemandClear)}`
                      : remaining(s.deadline)}
                    {' · seller '}{shortAddr(s.seller)}
                  </span>
                </button>
              ))}
            </div>

            <h3 className="spaced">Create a sale</h3>
            <div className="field-row">
              <label>Token name<input value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Aurora Protocol" /></label>
              <label>Symbol<input value={cSymbol} maxLength={8} onChange={(e) => setCSymbol(e.target.value.toUpperCase())} placeholder="AUR" /></label>
            </div>
            <div className="field-row">
              <label>Supply<input type="number" min={1} value={cSupply} onChange={(e) => setCSupply(e.target.value)} /></label>
              <label>Reserve price (cUSDC)<input type="number" min={1} value={cReserve} onChange={(e) => setCReserve(e.target.value)} /></label>
              <label>Duration (hours)<input type="number" min={0.01} step={0.5} value={cHours} onChange={(e) => setCHours(e.target.value)} /></label>
            </div>
            <button className="btn btn-gold" onClick={() => void createSale()} disabled={!account || !chainOk || !!busy}>
              Create sale on-chain
            </button>
            {!account && <p className="muted small">Connect your wallet to create a sale.</p>}
          </section>

          <section className="panel">
            {sale ? (
              <>
                <h3>
                  {sale.tokenName} ({sale.tokenSymbol}){' '}
                  <span className={`state-badge state-${sale.state}`}>
                    {SALE_STATE_LABEL[sale.state]}
                  </span>
                </h3>
                <dl className="kv">
                  <div><dt>Supply</dt><dd>{fmt(sale.supply)} {sale.tokenSymbol}</dd></div>
                  <div><dt>Reserve price</dt><dd>{fmt(sale.reservePrice)} cUSDC</dd></div>
                  <div><dt>Sealed bids</dt><dd>{fmt(sale.bidCount)}</dd></div>
                  <div><dt>Deadline</dt><dd>{new Date(Number(sale.deadline) * 1000).toLocaleString()} ({remaining(sale.deadline)})</dd></div>
                  <div><dt>Seller</dt><dd>{shortAddr(sale.seller)}{isSeller ? ' (you)' : ''}</dd></div>
                  {sale.state === SALE_STATE.Resolved && (
                    <div><dt>Aggregate demand</dt><dd className="gold-text">{fmt(sale.totalDemandClear)} {sale.tokenSymbol}</dd></div>
                  )}
                </dl>

                {sale.state === SALE_STATE.Open && (
                  <div className="action-box">
                    <h4>Place a sealed bid</h4>
                    <p className="muted small">
                      Amount and price are FHE-encrypted in your browser (two euint64
                      values, one proof). The chain only ever sees ciphertext handles.
                    </p>
                    <div className="field-row">
                      <label>Amount<input type="number" min={1} value={bAmount} onChange={(e) => setBAmount(e.target.value)} /></label>
                      <label>Price per token (cUSDC)<input type="number" min={1} value={bPrice} onChange={(e) => setBPrice(e.target.value)} /></label>
                    </div>
                    {BigInt(bPrice || '0') < sale.reservePrice && (
                      <p className="warn">Below the reserve price — this bid would allocate zero.</p>
                    )}
                    <button className="btn btn-gold" onClick={() => void placeBid()} disabled={!account || !chainOk || !!busy || deadlinePassed}>
                      {deadlinePassed ? 'Deadline passed' : 'Encrypt & place sealed bid'}
                    </button>
                    {(isSeller || deadlinePassed) && (
                      <button className="btn btn-ghost" onClick={() => void closeSale()} disabled={!account || !!busy}>
                        Close sale
                      </button>
                    )}
                  </div>
                )}

                {sale.state === SALE_STATE.Closed && (
                  <div className="action-box">
                    <h4>Reveal the aggregate, finalize</h4>
                    <p className="muted small">
                      Anyone can finalize: the relayer publicly decrypts only the
                      total-demand handle, and the contract verifies the KMS proof
                      on-chain. Individual bids remain sealed.
                    </p>
                    <button className="btn btn-gold" onClick={() => void finalize()} disabled={!account || !chainOk || !!busy}>
                      Public-decrypt total demand &amp; finalize
                    </button>
                  </div>
                )}

                {account && myBid?.exists && (
                  <div className="action-box">
                    <h4>Your sealed envelope</h4>
                    <dl className="kv mono">
                      <div><dt>Amount handle</dt><dd>{shortHandle(myBid.amount)}</dd></div>
                      <div><dt>Price handle</dt><dd>{shortHandle(myBid.price)}</dd></div>
                      <div><dt>Allocation handle</dt><dd>{myBid.allocationComputed ? shortHandle(myBid.allocation) : 'not computed yet'}</dd></div>
                    </dl>
                    {sale.state === SALE_STATE.Resolved && !myBid.allocationComputed && (
                      <button className="btn btn-gold" onClick={() => void computeAllocation()} disabled={!!busy}>
                        Compute my allocation (on ciphertext)
                      </button>
                    )}
                    {myBid.allocationComputed && !decrypted && (
                      <button className="btn btn-gold" onClick={() => void decryptMine()} disabled={!!busy}>
                        Decrypt my allocation (only I can)
                      </button>
                    )}
                    {decrypted && (
                      <div className="reveal-stat gold">
                        <span className="reveal-label">Your allocation</span>
                        <span className="reveal-value">{fmt(decrypted.allocation)} {sale.tokenSymbol}</span>
                        <span className="muted">
                          payment due {fmtCusdc(decrypted.payment)} cUSDC
                          {SETTLEMENT_DEPLOYED
                            ? ' — settled confidentially at claim'
                            : ''}
                        </span>
                      </div>
                    )}
                    {myBid.allocationComputed && !myBid.claimed && !SETTLEMENT_DEPLOYED && (
                      <>
                        <p className="muted small">
                          Confidential cUSDC settlement is built and tested; this
                          deployed contract is the previous build, so claim here
                          records your allocation only. The settlement build goes
                          live at the next redeploy.
                        </p>
                        <button className="btn btn-gold" onClick={() => void claim()} disabled={!!busy}>
                          Claim
                        </button>
                      </>
                    )}
                    {myBid.allocationComputed && !myBid.claimed && SETTLEMENT_DEPLOYED && (
                      <div className="settlement-box">
                        <h4>Confidential settlement — cUSDCMock (ERC-7984)</h4>
                        <p className="muted small">
                          Claim pays your encrypted payment due straight to the
                          seller. The amount never appears in plaintext. First
                          hold enough cUSDC and authorize the launchpad as
                          operator — ERC-7984 moves only what your balance
                          covers, so check it before settling.
                        </p>
                        <dl className="kv">
                          <div>
                            <dt>Your cUSDC balance</dt>
                            <dd>
                              {cusdcBalance === null
                                ? 'encrypted — decrypt to check'
                                : `${fmtCusdc(cusdcBalance)} cUSDC`}
                            </dd>
                          </div>
                          <div>
                            <dt>Launchpad operator</dt>
                            <dd>{operatorOk === null ? '…' : operatorOk ? 'authorized ✓' : 'not authorized yet'}</dd>
                          </div>
                          {decrypted && (
                            <div>
                              <dt>Payment due</dt>
                              <dd>{fmtCusdc(decrypted.payment)} cUSDC</dd>
                            </div>
                          )}
                        </dl>
                        {decrypted && cusdcBalance !== null && cusdcBalance < decrypted.payment && (
                          <p className="warn">
                            Balance below payment due — top up first, or only part
                            of the payment would move.
                          </p>
                        )}
                        <div className="wallet-actions">
                          <button className="btn btn-ghost" onClick={() => void refreshSettlement()} disabled={!!busy}>
                            Decrypt my cUSDC balance
                          </button>
                          <button
                            className="btn btn-ghost"
                            onClick={() =>
                              void topUpCusdc(
                                decrypted
                                  ? decrypted.payment / PAYMENT_SCALE + 100n
                                  : 1000n,
                              )
                            }
                            disabled={!!busy}
                          >
                            Get free test cUSDC (mint + wrap)
                          </button>
                          {!operatorOk && (
                            <button className="btn btn-ghost" onClick={() => void authorizeOperator()} disabled={!!busy}>
                              Authorize operator
                            </button>
                          )}
                        </div>
                        <button
                          className="btn btn-gold"
                          onClick={() => void claim()}
                          disabled={
                            !!busy ||
                            !operatorOk ||
                            (decrypted !== null &&
                              cusdcBalance !== null &&
                              cusdcBalance < decrypted.payment)
                          }
                        >
                          Pay confidentially &amp; claim
                        </button>
                      </div>
                    )}
                    {myBid.claimed && (
                      <p className="success">
                        {SETTLEMENT_DEPLOYED
                          ? 'Settled ✓ — payment moved to the seller as an encrypted cUSDC transfer.'
                          : 'Claimed ✓'}
                      </p>
                    )}
                  </div>
                )}
                {account && myBid && !myBid.exists && sale.state !== SALE_STATE.Open && (
                  <p className="muted small">You did not bid in this sale.</p>
                )}
              </>
            ) : (
              <p className="muted">Select a sale to see its details and actions.</p>
            )}
          </section>
        </div>
      )}

      {log.length > 0 && (
        <section className="panel log-panel" aria-live="polite">
          <h3>Activity</h3>
          <ul className="log">
            {log.map((entry) => (
              <li key={entry.id} className={entry.kind}>
                <span>{entry.text}</span>
                {entry.hash && (
                  <a href={`${BLOCK_EXPLORER_URL}/tx/${entry.hash}`} target="_blank" rel="noreferrer">
                    view on BscScan ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* App shell                                                           */
/* ------------------------------------------------------------------ */

export default function App() {
  const [mode, setMode] = useState<'practice' | 'onchain'>(
    IS_CONTRACT_CONFIGURED ? 'onchain' : 'practice',
  );

  return (
    <div className="app">
      <header className="hero">
        <img className="hero-img" src="./hero-sealedbid.webp" alt="" />
        <div className="hero-shade" />
        <div className="hero-content">
          <div className="badges">
            <span className="badge badge-gold">BNB Chain Testnet</span>
            <span className="badge">Encrypted bids</span>
            <span className="badge">Pro-rata allocation</span>
            <span className="badge">Confidential cUSDC settlement</span>
            <span className="badge">Powered by Zama FHE</span>
          </div>
          <h1>
            SealedBid <span className="gold-text">Launchpad</span>
          </h1>
          <p className="hero-sub">
            Token sales where nobody can see your bid. Amounts and prices stay
            FHE-encrypted while the sale runs — whales can&apos;t be copied, snipers
            can&apos;t front-run, and small buyers bid without fear. Only the
            aggregate demand is ever revealed, and your allocation can be decrypted
            by you alone.
          </p>
          <div className="hero-cta">
            <button
              className="btn btn-gold btn-big"
              onClick={() => {
                setMode('practice');
                document.getElementById('arena')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              Try the sealed sale — no wallet
            </button>
            <button
              className="btn btn-ghost btn-big"
              onClick={() => {
                setMode('onchain');
                document.getElementById('arena')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              Go on-chain (chain 97)
            </button>
          </div>
          {!IS_CONTRACT_CONFIGURED && (
            <p className="hero-note">
              Contract deployment pending — practice mode is fully live; on-chain mode
              activates the moment the deployed address lands in config.
            </p>
          )}
        </div>
      </header>

      <main id="arena" className="main">
        <div className="mode-tabs" role="tablist" aria-label="Mode">
          <button
            role="tab"
            aria-selected={mode === 'practice'}
            className={mode === 'practice' ? 'active' : ''}
            onClick={() => setMode('practice')}
          >
            Practice sale <span className="muted">· vs bots, no wallet</span>
          </button>
          <button
            role="tab"
            aria-selected={mode === 'onchain'}
            className={mode === 'onchain' ? 'active' : ''}
            onClick={() => setMode('onchain')}
          >
            On-chain <span className="muted">· BNB Smart Chain testnet</span>
          </button>
        </div>

        {mode === 'practice' ? <PracticeSale /> : <OnChain />}

        <section className="how">
          <h2>Why sealed bids need encryption</h2>
          <div className="how-grid">
            <article className="panel how-card">
              <span className="how-icon">✉</span>
              <h3>Public sales leak intent</h3>
              <p>
                In an open launchpad every bid is visible the moment it lands. Whales
                get copied, bots snipe the clearing price, and retail either overpays
                or stays out. The mechanism breaks precisely because the data is public.
              </p>
            </article>
            <article className="panel how-card">
              <span className="how-icon">⬢</span>
              <h3>FHE keeps bids sealed</h3>
              <p>
                Bid amount and price are encrypted in the browser with Zama FHE and
                submitted as ciphertext. The contract adds demand and computes
                pro-rata allocations directly on encrypted values — no trusted
                auctioneer, no reveal phase to game.
              </p>
            </article>
            <article className="panel how-card">
              <span className="how-icon">✦</span>
              <h3>Only the aggregate opens</h3>
              <p>
                At close, exactly one number becomes publicly decryptable: total
                qualifying demand, verified on-chain with a KMS proof. Each
                allocation stays sealed to its owner&apos;s key, and settlement
                itself is an encrypted ERC-7984 cUSDC transfer from buyer to
                seller. Fairness is provable; positions and payments stay
                private.
              </p>
            </article>
          </div>
        </section>
      </main>

      <footer className="footer">
        <span>SealedBid Launchpad — confidential token sales on BNB Smart Chain testnet (chain 97), powered by the Zama Protocol.</span>
        <span className="muted">
          {IS_CONTRACT_CONFIGURED ? (
            <a href={`${BLOCK_EXPLORER_URL}/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer">
              Contract on BscScan ↗
            </a>
          ) : (
            'Contract address: pending deployment'
          )}
        </span>
      </footer>
    </div>
  );
}
