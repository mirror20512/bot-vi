// ============================================================================
//  WALLET WATCH BOT - theo dõi ví smart money + ví dự án, báo về Telegram
//  - Hyperliquid: mọi lệnh khớp (real-time), nạp/rút/chuyển/staking/vault
//  - DEX + chuyển tiền + staking trên các mạng EVM
//  Chỉ ĐỌC dữ liệu công khai. Không cần private key, không kết nối ví của bạn.
//  Cần Node.js 22 trở lên. Không cần cài thêm thư viện nào.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

const ENV = process.env;
const TOKEN = (ENV.TELEGRAM_TOKEN || '').trim();
const ALCHEMY = (ENV.ALCHEMY_KEY || '').trim();
const BSKEY = (ENV.BLOCKSCOUT_KEY || '').trim();
const OWNER_CODE = (ENV.OWNER_CODE || '').trim(); // mật khẩu nhận quyền chủ bot, dùng một lần
const SHARED = ENV.SHARED_HOST === '1'; // chạy chung máy với trang arbitrage: nhường bớt lượt gọi API dùng chung IP
const DATA_DIR = ENV.DATA_DIR || './data';
const FILE = path.join(DATA_DIR, 'state.json');
export const VERSION = '4.6.1';

// ---------------------------------------------------------------- tiện ích ---
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();
// Địa chỉ Solana (base58) phân biệt hoa thường nên không được đổi chữ
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', B58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, SIG = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
export const isSol = s => { if (typeof s !== 'string' || !B58_RE.test(s)) return false; let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); let z = 0; while (s[z] === '1') z++; return (n ? Math.ceil(n.toString(16).length / 2) : 0) + z === 32; };
const lc = s => { const x = String(s || ''); return x.length < 45 && x.length > 31 && !x.startsWith('0x') && isSol(x) ? x : x.toLowerCase(); };
const isAddr = s => /^0x[0-9a-fA-F]{40}$/.test(s || ''), isWal = s => isAddr(s) || isSol(s);
const hex = n => '0x' + BigInt(n).toString(16);
const pad = a => '0x' + lc(a).replace('0x', '').padStart(64, '0');
const unpad = t => '0x' + t.slice(-40).toLowerCase();
const short = a => a.slice(0, 6) + '…' + a.slice(-4);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Tên token và nhãn ví do người lạ đặt: bỏ link, @tên, dấu chấm kiểu tên miền để không thành link lừa đảo trong tin nhắn
const cleanSym = s => (/^(USDC|USDT|DAI|WETH|WBTC|BTC|ETH)\.(e|b|bnb)$/i.test(s) ? String(s) : String(s ?? '?').replace(/\./g, '')).replace(/[^\p{L}\p{N}.$+\-₮]/gu, '').slice(0, 16) || '?';
export const cleanLabel = s => String(s ?? '').replace(/https?:\/\/\S*/gi, '').replace(/[@\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\.(?!eth\b)(?=[\p{L}\p{N}])/giu, ' ').replace(/\/+/g, ' ').trim().slice(0, 40);
// Che token và API key khỏi mọi nhật ký, thông báo lỗi
const SECRETS = [TOKEN, ALCHEMY, BSKEY, OWNER_CODE].filter(x => x.length > 5);
export const redact = t => { let x = String(t); for (const k of SECRETS) x = x.split(k).join('***'); return x.replace(/\d{6,}:[A-Za-z0-9_-]{30,}/g, '***'); };
const log = (...a) => console.log(new Date().toISOString().slice(5, 19), ...a.map(x => typeof x === 'number' ? x : redact(x)));
export const usd = n => {
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${a.toFixed(a < 10 ? 2 : 0)}`;
};
export const num = n => {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(1) + 'K';
  if (a >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return a === 0 ? '0' : Number(n.toPrecision(4)).toString();
};
const full2 = n => (n >= 1e6 ? num(n) : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : 2 }));
const price = p => p >= 1 ? '$' + p.toLocaleString('en-US', { maximumFractionDigits: p > 100 ? 1 : 3 }) : '$' + Number(p.toPrecision(4)).toFixed(12).replace(/0+$/, '');
const clock = (t = now()) => new Date(t).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });

// Băng thông: máy chủ tính tiền khi vượt gói, nên bot tự đếm và tự giãn nhịp để không vượt NET_GB mỗi tháng
export const net = { in: 0, out: 0, log: [[Date.now(), 0, 0]], f: 1 };
const NET_GB = Number(ENV.NET_GB) || 800;
export const netRate = () => { const a = net.log[0], sec = Math.max(60, (now() - a[0]) / 1000); return Math.max(net.in - a[1], net.out - a[2]) / sec; }; // byte/giây, chiều lớn hơn
export const netMonth = () => netRate() * 2.63e6 / 1e9; // GB/tháng
export function netTick() { net.log.push([now(), net.in, net.out]); while (net.log.length > 11) net.log.shift(); const over = netMonth() / NET_GB; net.f = over > 1 ? Math.min(12, net.f * Math.min(1.5, over)) : over < 0.8 ? Math.max(1, net.f * 0.93) : net.f; }
const beat = (ms, n = 3.5) => Math.max(ms, n * 60000 * net.f); // bot tự giãn nhịp vì băng thông thì khoảng nhớ cũng phải dài theo, không thì hai lượt đo không bao giờ gặp nhau và bot im
const MAX_BODY = 30e6; // máy chủ lạ trả về gói quá lớn thì cắt, tránh bị làm tràn bộ nhớ
async function http(url, opt = {}, timeout = 20000) {
  net.out += 700 + url.length + (opt.body?.length || 0); net.in += 600;
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(timeout), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 wallet-watch', ...(opt.headers || {}) } });
  if (!r.ok) { r.body?.cancel().catch(() => {}); const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
  const parts = []; let n = 0;
  for await (const c of r.body) { n += c.length; if (n > MAX_BODY) throw new Error('dữ liệu trả về quá lớn'); parts.push(c); }
  net.in += r.headers.get('content-encoding') ? n / 3 : n;
  const body = Buffer.concat(parts).toString('utf8'); return opt.raw ? body : JSON.parse(body);
}
const post = (url, body, timeout) => http(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeout);
async function retry(fn, n = 3, wait = 2000) {
  for (let i = 0; ; i++) try { return await fn(); } catch (e) { if (i >= n - 1) throw e; await sleep(wait * 2 ** i); }
}
// Giới hạn tốc độ gọi API: mỗi `cost` điểm, tối đa `perMin` điểm một phút
export function limiter(perMin) {
  let next = 0;
  return async (cost = 1) => {
    const t = Math.max(now(), next); next = t + cost * 60000 / perMin;
    if (t > now()) await sleep(t - now());
  };
}
class LRU extends Map {
  constructor(max) { super(); this.max = max; }
  set(k, v) { super.delete(k); super.set(k, v); if (this.size > this.max) super.delete(this.keys().next().value); return this; }
}

// ------------------------------------------------------- danh sách mạng EVM ---
const PN = s => `https://${s}.publicnode.com`, DR = s => `https://${s}.drpc.org`, PK = s => `https://${s}.api.pocket.network`;
export const CHAINS = {
  eth:    { id: 1, name: 'Ethereum', nat: 'ETH', cg: 'ethereum', bt: 12, rpc: [PN('ethereum-rpc'), DR('eth'), 'https://eth.merkle.io', 'https://rpc.mevblocker.io'], al: 'eth-mainnet', ll: 'ethereum', ds: 'ethereum', gt: 'eth', bs: 'eth.blockscout.com', ex: 'https://etherscan.io' },
  bsc:    { id: 56, name: 'BNB Chain', nat: 'BNB', cg: 'binancecoin', bt: 0.45, rpc: [PN('bsc-rpc'), DR('bsc'), PK('bsc'), 'https://public.1rpc.io/bnb', 'https://bsc.meowrpc.com', 'https://rpc-bsc.48.club', 'https://api.zan.top/bsc-mainnet', 'https://bsc-mainnet.gateway.tatum.io', 'https://bsc.rpc.blxrbdn.com'], lite: [1, 2, 3, 4].map(i => `https://bsc-dataseed${i}.bnbchain.org`), al: 'bnb-mainnet', ll: 'bsc', ds: 'bsc', gt: 'bsc', ex: 'https://bscscan.com' },
  base:   { id: 8453, name: 'Base', nat: 'ETH', cg: 'ethereum', bt: 2, rpc: [PN('base-rpc'), 'https://mainnet.base.org', DR('base'), PK('base'), 'https://public.1rpc.io/base', 'https://base.meowrpc.com', 'https://api.zan.top/base-mainnet', 'https://base-mainnet.gateway.tatum.io', 'https://base.rpc.blxrbdn.com'], al: 'base-mainnet', ll: 'base', ds: 'base', gt: 'base', bs: 'base.blockscout.com', ex: 'https://basescan.org' },
  arb:    { id: 42161, name: 'Arbitrum', nat: 'ETH', cg: 'ethereum', bt: 0.25, rpc: ['https://arb1.arbitrum.io/rpc', PN('arbitrum-one-rpc'), DR('arbitrum')], al: 'arb-mainnet', ll: 'arbitrum', ds: 'arbitrum', gt: 'arbitrum', bs: 'arbitrum.blockscout.com', ex: 'https://arbiscan.io' },
  op:     { id: 10, name: 'Optimism', nat: 'ETH', cg: 'ethereum', bt: 2, rpc: ['https://mainnet.optimism.io', PN('optimism-rpc'), DR('optimism')], al: 'opt-mainnet', ll: 'optimism', ds: 'optimism', gt: 'optimism', bs: 'optimism.blockscout.com', ex: 'https://optimistic.etherscan.io' },
  poly:   { id: 137, name: 'Polygon', nat: 'POL', cg: 'polygon-ecosystem-token', bt: 2, rpc: [PN('polygon-bor-rpc'), DR('polygon')], al: 'polygon-mainnet', ll: 'polygon', ds: 'polygon', gt: 'polygon_pos', bs: 'polygon.blockscout.com', ex: 'https://polygonscan.com' },
  avax:   { id: 43114, name: 'Avalanche', nat: 'AVAX', cg: 'avalanche-2', bt: 1.5, rpc: ['https://api.avax.network/ext/bc/C/rpc', PN('avalanche-c-chain-rpc'), DR('avalanche')], al: 'avax-mainnet', ll: 'avax', ds: 'avalanche', gt: 'avax', ex: 'https://snowtrace.io' },
  hyper:  { id: 999, name: 'HyperEVM', nat: 'HYPE', cg: 'hyperliquid', bt: 1, rpc: ['https://rpc.hyperliquid.xyz/evm', DR('hyperliquid')], al: 'hyperliquid-mainnet', ll: 'hyperliquid', ds: 'hyperevm', gt: 'hyperevm', ex: 'https://hyperevmscan.io', every: 40 },
  rbh:    { id: 4663, name: 'Robinhood Chain', nat: 'ETH', cg: 'ethereum', bt: 0.1, rpc: ['https://rpc.mainnet.chain.robinhood.com', DR('robinhood')], al: 'robinhood-mainnet', ll: 'robinhood', ds: 'robinhood', gt: 'robinhood', bs: 'robinhoodchain.blockscout.com', ex: 'https://robinhoodchain.blockscout.com', every: 40 },
  monad:  { id: 143, name: 'Monad', nat: 'MON', cg: 'monad', bt: 0.4, rpc: ['https://rpc.monad.xyz', DR('monad-mainnet')], al: 'monad-mainnet', ll: 'monad', ds: 'monad', gt: 'monad', ex: 'https://monadscan.com', every: 40 },
  linea:  { id: 59144, name: 'Linea', nat: 'ETH', cg: 'ethereum', bt: 2, rpc: ['https://rpc.linea.build', PN('linea-rpc'), DR('linea')], al: 'linea-mainnet', ll: 'linea', ds: 'linea', gt: 'linea', ex: 'https://lineascan.build', every: 40 },
  scroll: { id: 534352, name: 'Scroll', nat: 'ETH', cg: 'ethereum', bt: 3, rpc: ['https://rpc.scroll.io', PN('scroll-rpc'), DR('scroll')], al: 'scroll-mainnet', ll: 'scroll', ds: 'scroll', gt: 'scroll', bs: 'scroll.blockscout.com', ex: 'https://scrollscan.com', every: 40 },
  mantle: { id: 5000, name: 'Mantle', nat: 'MNT', cg: 'mantle', bt: 2, rpc: ['https://rpc.mantle.xyz', PN('mantle-rpc'), DR('mantle')], al: 'mantle-mainnet', ll: 'mantle', ds: 'mantle', gt: 'mantle', ex: 'https://mantlescan.xyz', every: 40 },
  sonic:  { id: 146, name: 'Sonic', nat: 'S', cg: 'sonic-3', bt: 0.6, rpc: ['https://rpc.soniclabs.com', PN('sonic-rpc'), DR('sonic')], al: 'sonic-mainnet', ll: 'sonic', ds: 'sonic', gt: 'sonic', ex: 'https://sonicscan.org', every: 40 },
  bera:   { id: 80094, name: 'Berachain', nat: 'BERA', cg: 'berachain-bera', bt: 2, rpc: ['https://rpc.berachain.com', PN('berachain-rpc'), DR('berachain')], al: 'berachain-mainnet', ll: 'berachain', ds: 'berachain', gt: 'berachain', ex: 'https://berascan.com', every: 40 },
  uni:    { id: 130, name: 'Unichain', nat: 'ETH', cg: 'ethereum', bt: 1, rpc: ['https://mainnet.unichain.org', PN('unichain-rpc'), DR('unichain')], al: 'unichain-mainnet', ll: 'unichain', ds: 'unichain', gt: 'unichain', bs: 'unichain.blockscout.com', ex: 'https://uniscan.xyz', every: 40 },
  world:  { id: 480, name: 'World Chain', nat: 'ETH', cg: 'ethereum', bt: 2, rpc: ['https://worldchain-mainnet.g.alchemy.com/public', DR('worldchain')], al: 'worldchain-mainnet', ll: 'wc', ds: 'worldchain', gt: 'world-chain', ex: 'https://worldscan.org', every: 60 },
  blast:  { id: 81457, name: 'Blast', nat: 'ETH', cg: 'ethereum', bt: 2, rpc: [PK('blast'), 'https://rpc.blast.io', PN('blast-rpc'), DR('blast')], al: 'blast-mainnet', ll: 'blast', ds: 'blast', gt: 'blast', ex: 'https://blastscan.io', every: 60 },
  gno:    { id: 100, name: 'Gnosis', nat: 'xDAI', cg: 'xdai', bt: 5, rpc: ['https://rpc.gnosischain.com', PN('gnosis-rpc'), DR('gnosis')], al: 'gnosis-mainnet', ll: 'xdai', ds: 'gnosischain', gt: 'xdai', bs: 'gnosis.blockscout.com', ex: 'https://gnosisscan.io', every: 60 },
  celo:   { id: 42220, name: 'Celo', nat: 'CELO', cg: 'celo', bt: 1, rpc: ['https://forno.celo.org', DR('celo')], al: 'celo-mainnet', ll: 'celo', ds: 'celo', gt: 'celo', bs: 'celo.blockscout.com', ex: 'https://celoscan.io', every: 60 },
  pls:    { id: 369, name: 'PulseChain', nat: 'PLS', cg: 'pulsechain', bt: 10, rpc: ['https://rpc.pulsechain.com', PN('pulsechain-rpc')], ll: 'pulse', ds: 'pulsechain', gt: 'pulsechain', ex: 'https://ipfs.scan.pulsechain.com/#', every: 40 },
  zks:    { id: 324, name: 'zkSync', nat: 'ETH', cg: 'ethereum', bt: 1, rpc: ['https://mainnet.era.zksync.io', DR('zksync')], al: 'zksync-mainnet', ll: 'era', ds: 'zksync', gt: 'zksync', ex: 'https://explorer.zksync.io', mc: '0xF9cda624FBC7e059355ce98a31693d299FACd963', every: 40 },
  opbnb:  { id: 204, name: 'opBNB', nat: 'BNB', cg: 'binancecoin', bt: 0.5, rpc: ['https://opbnb-mainnet-rpc.bnbchain.org', PN('opbnb-rpc'), DR('opbnb')], al: 'opbnb-mainnet', ll: 'op_bnb', ds: 'opbnb', gt: 'opbnb', ex: 'https://opbnb.bscscan.com', every: 40 },
  abst:   { id: 2741, name: 'Abstract', nat: 'ETH', cg: 'ethereum', bt: 1, rpc: ['https://api.mainnet.abs.xyz', DR('abstract')], al: 'abstract-mainnet', ll: 'abstract', ds: 'abstract', gt: 'abstract', ex: 'https://abscan.org', mc: '0xAa4De41dba0Ca5dCBb288b7cC6b708F3aaC759E7', every: 40 },
  ink:    { id: 57073, name: 'Ink', nat: 'ETH', cg: 'ethereum', bt: 1, rpc: ['https://rpc-gel.inkonchain.com', 'https://rpc-qnd.inkonchain.com', DR('ink')], al: 'ink-mainnet', ll: 'ink', ds: 'ink', gt: 'ink', bs: 'explorer.inkonchain.com', ex: 'https://explorer.inkonchain.com', every: 40 },
  plasma: { id: 9745, name: 'Plasma', nat: 'XPL', cg: 'plasma', bt: 1, rpc: ['https://rpc.plasma.to', DR('plasma')], al: 'plasma-mainnet', ll: 'plasma', ds: 'plasma', gt: 'plasma', ex: 'https://plasmascan.to', every: 40 },
  mega:   { id: 4326, name: 'MegaETH', nat: 'ETH', cg: 'ethereum', bt: 1, rpc: ['https://mainnet.megaeth.com/rpc', DR('megaeth')], al: 'megaeth-mainnet', ll: 'megaeth', ds: 'megaeth', gt: 'megaeth', ex: 'https://mega.etherscan.io', every: 40 },
  // Stable và Arc dùng stablecoin làm coin gốc, cùng một khoản tiền hiện hai lần (coin gốc + ERC-20)
  stable: { id: 988, name: 'Stable', nat: 'USDT0', cg: 'tether', bt: 0.7, rpc: ['https://rpc.stable.xyz', DR('stable')], al: 'stable-mainnet', ll: 'stable', ds: 'stable', gt: 'stable', ex: 'https://stablescan.xyz', dual: true, every: 40 },
  arc:    { id: 5042, name: 'Arc', nat: 'USDC', cg: 'usd-coin', bt: 0.5, rpc: ['https://rpc.mainnet.arc.io', 'https://rpc.drpc.mainnet.arc.io', 'https://rpc.quicknode.mainnet.arc.io', DR('arc')], al: 'arc-mainnet', ll: 'arc', ds: 'arc', gt: 'arc', ex: 'https://explorer.arc.io', noNat: true, skip: ['0x3600000000000000000000000000000000000000'], fix: { ['0x' + 'f'.repeat(39) + 'e']: { p: 1, sym: 'USDC', dec: 18, liq: Infinity, mc: 0 } }, every: 40 },
  // Solana không phải EVM: có bộ đọc riêng (SolScanner). id là mã mạng của Jumper
  sol:    { id: 1151111081099710, sol: true, name: 'Solana', nat: 'SOL', cg: 'solana', bt: 0.4, rpc: ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com', 'https://solana.drpc.org', PK('solana')], wss: ['wss://solana-rpc.publicnode.com', 'wss://api.mainnet-beta.solana.com', 'wss://solana.drpc.org'], ll: 'solana', ds: 'solana', gt: 'solana', ex: 'https://solscan.io' },
};
const TAG = { sol: 'SOL', eth: 'ETH', bsc: 'BNB', base: 'BASE', arb: 'ARB', op: 'OP', poly: 'Polygon', avax: 'AVAX', hyper: 'HYPE-EVM', rbh: 'ROBINHOOD', monad: 'MON', linea: 'LINEA', scroll: 'SCROLL', mantle: 'MNT', sonic: 'SONIC', bera: 'BERA', uni: 'UNI', world: 'WORLD', blast: 'BLAST', gno: 'GNOSIS', celo: 'CELO', pls: 'PLS', zks: 'ZKS', opbnb: 'OPBNB', abst: 'ABST', ink: 'INK', plasma: 'PLASMA', mega: 'MEGAETH', stable: 'STABLE', arc: 'ARC' };
const ZK_ETH = '0x000000000000000000000000000000000000800a'; // zkSync/Abstract: ETH cũng sinh log Transfer
const skipLog = (c, a) => a === ZK_ETH || c.skip?.includes(a);
// Tên nền tảng của CoinMarketCap / CoinGecko -> mạng của bot
const PLATFORM = [[/^ethereum$/i, 'eth'], [/^opbnb/i, 'opbnb'], [/bnb|binance-smart/i, 'bsc'], [/^base$/i, 'base'], [/^arbitrum(-one)?$/i, 'arb'], [/optimis/i, 'op'], [/polygon/i, 'poly'], [/avalanche/i, 'avax'],
  [/hyperevm|^hyperliquid$/i, 'hyper'], [/robinhood/i, 'rbh'], [/^monad$/i, 'monad'], [/^linea$/i, 'linea'], [/^scroll$/i, 'scroll'], [/^mantle$/i, 'mantle'], [/^sonic$/i, 'sonic'], [/berachain/i, 'bera'],
  [/unichain/i, 'uni'], [/world ?-?chain/i, 'world'], [/^blast$/i, 'blast'], [/^(gnosis|xdai)/i, 'gno'], [/^celo$/i, 'celo'], [/pulse ?chain/i, 'pls'], [/^zksync/i, 'zks'], [/^abstract$/i, 'abst'], [/^ink$/i, 'ink'], [/^plasma$/i, 'plasma'], [/^megaeth$/i, 'mega'], [/^stable$/i, 'stable'], [/^arc$/i, 'arc']];
export const platformKey = p => { for (const n of [p?.name, p?.slug, p]) if (typeof n === 'string') for (const [re, k] of PLATFORM) if (re.test(n.trim())) return k; return null; };

// ------------------------------------------------------------- nhãn có sẵn ---
// Ví nóng, ví kho của sàn: danh sách công khai của Dune (spellbook), bỏ 0x ở đầu. Thứ tự: 29 ví ghi tay bên dưới đứng trước
const CXH = {"Binance": "3f5ce5fbfe3e9af3971dd833d26ba9b5c936f0be d551234ae421e3bcba99a0da6d736074f22192ff 564286362092d8e7936f0549571a803b203aaced 0681d8db095565fe8a346fa0277bffde9c0edbbf fe9e8709d3215310075d67e3ed32a380ccf451c8 4e9ce36e442e55ecd9025b9a6e0d88485d628a67 001866ae5b3de6caa5a51543fd9fb64f524f5478 85b931a32a0725be14285b66f1a22178c672d69b 708396f17127c42383e3b9014072679b2f60b82f e0f0cfde7ee664943906f17f7f14342e76a5cec7 8f22f2063d253846b53609231ed80fa571bc0c8f 56eddb7aa87536c09ccc2793473599fd21a8b17f 4d9ff50ef4da947364bb9650892b2554e7be5e2b 4976a4a02f38326660d17bf34b431dc6e2eb2327 d88b55467f58af508dbfdc597e8ebd2ad2de49b3 7dfe9a368b6cf0c0309b763bb8d16da326e8f46e 345d8e3a1f62ee6b1d483890976fd66168e390f2 c3c8e0a39769e2308869f7461364ca48155d1d9e 2e581a5ae722207aa59acd3939771e7c7052dd3d 44592b81c05b4c35efb8424eb9d62538b949ebbf a344c7ada83113b3b56941f6e85bf2eb425949f3 06a0048079ec6571cd1b537418869cde6191d42d 892e9e24aea3f27f4c6e9360e312cce93cc98ebe 00799bbc833d5b168f0410312d2a8fd9e0e3079c 141fef8cd8397a390afe94846c8bd6f4ab981c48 50d669f43b484166680ecc3670e4766cdb0945ce 2f7e209e0f5f645c7612d7610193fe268f118b28 d9d93951896b4ef97d251334ef2a0e39f6f6d7d7 19184ab45c40c2920b0e0e31413b9434abd243ed 294b9b133ca7bc8ed2cdd03ba661a4c6d3a834d9 5d7f34372fa8708e09689d400a613eee67f75543 631fc1ea2270e98fbd9d92658ece0f5a269aa161 e7804c37c13166ff0b37f5ae0bb07a3aebb6e245 9f8c163cba728e99993abe7495f06c0a3c8ac8b9 b1256d6b31e4ae87da1d56e5890c66be7f1c038e 01c952174c24e1210d26961d456a77a39e1f0bb0 082489a616ab4d46d1947ee3f912e080815b08da b38e8c17e38363af6ebdcb3dae12e0243582891d acd03d601e5bb1b275bb94076ff46ed9d753435a 1b5b4e441f5a22bfd91b7772c780463f66a74b35 17b692ae403a8ff3a3b2ed7676cf194310dde9af 8ff804cc2143451f454779a40de386f913dcff20 ad9ffffd4573b642959d3b854027735579555cbc 7a8a34db9acd10c3b6277473b192fe47192569ca 1d40b233cdf2cc0cdc347d5401d5b02c2831a0c1 4fabb145d64652a948d72533023f6e7a623c7c53 f2de20dbf4b224af77aa4ff446f43318800bd6b4 7ab33ad1e91ddf6d5edf69a79d5d97a9c49015d4 4d072a68d0428a9a3054e03ad7ee61c557b537ab 1763f1a93815ee6e6bc3c4475d31cc9570716db2 972bed5493f7e7bdc760265fbb4d8e73ea89e453 290275e3db66394c52272398959845170e4dcb88 505e71695e9bc45943c58adec1650577bca68fd9 001ceb373c83ae75b9f5cf78fc2aba3e185d09e2 07b664c8af37eddaa7e3b6030ed1f494975e9dfb 0e4158c85ff724526233c1aeb4ff6f0c46827fbe b32e9a84ae0b55b8ab715e4ac793a61b277bafa3 a7c0d36c4698981fab42a7d8c783674c6fe2592d a84fd90d8640fa63d194601e0b2d1c9094297083 3304e22ddaa22bcdc5fca2269b418046ae7b566a 923fc76cb13a14e5a87843d309c9f401ec498e2d 3cdfb47b0e910d9190ed788726cd72489bf10499 417850c1cd0fb428eb63649e9dc4c78ede9a34e8 4a9e49a45a4b2545cb177f79c7381a30e1dc261f 4aefa39caeadd662ae31ab0ce7c8c2c9c0a013e8 87917d879ba83ce3ada6e02d49a10c1ec1988062 7aed074ca56f5050d5a2e512ecc5bf7103937d76 835678a611b28684005a5e2233695fb6cbbb0007 6d8be5cdf0d7dee1f04e25fd70b001ae3b907824 7e278a68a35d76a7e4b2c9d8b778acd775c6d832 6be5a267b04e9f24cdc1824fd38d63c436be91ab eb25df7c79a85640c4420680461dcdfd91f0dfad 3931dab967c3e2dbb492fe12460a66d0fe4cc857 25681ab599b4e2ceea31f8b498052c53fc2d74db 29fe6c66097f7972d8e47c4f691576327fcf9a12 fdd2ba77db02caa6a9869735dac577d809cadd11 9bf4001d307dfd62b26a2f1307ee0c0307632d59 dee6238780f98c0ca2c2c28453149bea49a3abc9 6d9348910e6ed90c1bb170c47965f5f7b8e19763 a4e471dbfe8c95d4c44f520b19cee436c01c3267 d2c0b70b9b451f7e2688d72460215d84caa6cbe4 f6436829cf96ea0f8bc49d300c536fcc4f84c4ed cc71dd74183ea325f537665678263565c0b7e493 e4b5b2667e049ac8c79ae6c5a7e3300815aa32be 00f9451385bf75910d80374eb42edf36d1a3f243 4fdfe365436b5273a42f135c6a6244a20404271e 18e226459ccf0eec276514a4fd3b226d8961e4d1 ef268b5c05452d63a17da12f562368e88a036ef1 cddc5d0ebeb71a08fff26909aa6c0d4e256b4fe1 aba2d404c5c41da5964453a368aff2604ae80a14 ab72bd3eb3b5cc90165fa39da85ad0d496330c00 a64b436964e7415c0e70b9989a53e1fb9a90e726 978b21a854dbefcd6d51dfd269875d158046240b 64de13c46f627d9c86212050d48756fb65c06d8a 4aec0e98fc1fb55b9cc2faaa7a81acca42cb4e96 43839fe6bb18eae45c4228e5d6c8521a9ab57b6e 43684d03d81d3a4c70da68febdd61029d426f042 3bce63c6c9abf7a47f52c9a3a7950867700b0158 308a2a0712570daeea77c8ba9c27a32cdc4000d4 1b46970cfe6a271e884f636663c257a5a571fb2c 030e37ddd7df1b43db172b23916d523f1599c6cb", "Bybit": "1db92e2eebc8e0c075a02bea49a2935bcd2dfcf4 a7a93fd0a276fc1c0197a5b5623ed117786eed06 e1ab8c08294f8ee707d4efa458eab8bbeeb09215 ee5b5b923ffce93a870b3104b7ca09c3db80047a baed383ede0e5d9d72430661f3285daa77e9439f f5f3436a05b5ced2490dae07b86eb5bbd02782aa 4230c402c08cb66dcf3820649a115e54661fce9d 3d5202a0564de9b05ecd07c955bcca964585ea03 1e32760a3285550278aeafa776e5641bc581c845 88a1493366d48225fc3cefbdae9ebb23e323ade3 12136e543b551ecdfdea9a0ed23ed0eff5505ee0 4ce053dfe58541e08f149c1050eb3df09d7a40bc d8db73f025adf9f1f6a754a4b0b7a9349b7ff128 57b83aaff113ef81a729b63274ed6f17404c9ba6 3ddb5d1247adc837cec3ba81edc923a4a230aa8f 0d4dc3b8becc98782309e443a6da4b9455b5ca48 1c3944173abee256456b1498299fc501ad5bbd6f a6a9f45518881a788e29f82a032f9d400177d2b6 b5873e333161e5b45adac57379ec2b15d861178d 0051ef9259c7ec0644a80e866ab748a2f30841b3 828424517f9f04015db02169f4026d57b2b07229 869bcee3a0bad2211a65c63ec47dbd3d85a84d68 318d2aae4c99c2e74f7b5949fa1c34df837789b8 18e296053cbdf986196903e889b7dca7a73882f6 3bd0e57e2917d3d9a93f479b3a23b28c3f31a789 4865d4bcf4ab92e1c9ba5011560e7d4c36f54106 a1abfa21f80ecf401bd41365adbb6fef6fefdf09 72187db55473b693ded367983212fe2db3768829 cab3f132a11e5b723fc20ddab8bb1b858d00a8e8 ec949f12a3acab835f3eed8b54b7361a8fbb3ee0 25c7d768a7d53e6ebe5590c621437126c766e1ea c22166664e820cda6bf4cedbdbb4fa1e6a84c440 f2f40c3bb444288f6f64d8336dcc14dbd929fd94 63bee4a7e4aa5d76dc6ab9b9d1852aabb9a40936 6b9b774502e6afaafcac84f840ac8a0844a1abe3", "OKX": "236f9f97e0e62388479bf9e5ba4889e46b0273c3 a7efae728d2936e78bda97dc267687568dd593f3 2c8fbb630289363ac80705a1a61273f76fd5a161 59fae149a8f8ec74d5bc038f8b76d25b136b9573 98ec059dc3adfbdd63429454aeb0c990fba4a128 5041ed759dd4afc3a72b8192c143f72f4724081a cba38020cd7b6f51df6afaf507685add148f6ab6 461249076b88189f8ac9418de28b365859e46bfd c5451b523d5fffe1351337a221688a62806ad91a 42436286a9c8d63aafc2eebbca193064d68068f2 69a722f0b5da3af02b4a205d6f0c285f4ed8f396 c708a1c712ba26dc618f972ad7a187f76c8596fd 6fb624b48d9299674022a23d92515e76ba880113 f59869753f41db720127ceb8dbb8afaf89030de4 65a0947ba5175359bb457d3b34491edf4cbf7997 4d19c0a5357bc48be0017095d3c871d9afc3f21d 5c52cc7c96bde8594e5b77d5b76d042cb5fae5f2 e9172daf64b05b26eb18f07ac8d6d723acb48f99 7eb6c83ab7d8d9b8618c0ed973cbef71d1921ef2 bda23b750dd04f792ad365b5f2a6f1d8593796f2 276cdba3a39abf9cedba0f1948312c0681e6d5fd 3d55ccb2a943d88d39dd2e62daf767c69fd0179f bf94f0ac752c739f623c463b5210a7fb2cbb420b f7858da8a6617f7c6d0ff2bcafdb6d2eedf64840 68841a1806ff291314946eebd0cda8b348e73d6d 5c891d76584b46bc7f1e700169a76569bb77d2db 4e7b110335511f662fdbb01bf958a7844118c0d4 f51cd688b8744b1bfd2fba70d050de85ec4fb9fb cbffcb2c38ecd19468d366d392ac0c1dc7f04bb6 c3ae71fe59f5133ba180cbbd76536a70dec23d40 4b4e14a3773ee558b6597070797fd51eb48606e5 e95f6604a591f6ba33accb43a8a885c9c272108c d7efcbb86efdd9e8de014dafa5944aae36e817e4 0938c63109801ee4243a487ab84dffa2bba4589e 06959153b974d0d5fdfd87d561db6d8d4fa0bb0b", "Coinbase": "ddfabcdc4d8ffc6d5beaf154f18b778f892a0740 3cd751e6b0078be393132286c442345e5dc49699 b5d85cbf7cb3ee0d56b3bb207d5fc4b82f43f511 eb2629a2734e272bcc07bda959863f316f4bd4cf d688aea8f7d450909ade10c47faa95707b0682d9 02466e547bfdab679fc49e96bbfc62b9747d997c 6b76f8b1e9e59913bfe758821887311ba1805cab 77696bb39917c91a0c3908d577d5e322095425ca 7c195d981abfdc3ddecd2ca0fed0958430488e34 95a9bd206ae52c4ba8eecfc93d18eacdd41c88cc b739d0895772dbb71a89a3754a160269068f0d45 4a4e859565d9b563afc8e63641542455cff0dfd2 e1a0ddeb9b5b55e489977b438764e60e314e917c 19ab546e77d0cd3245b2aad46bd80dc4707d6307 c070a61d043189d99bbf4baa58226bf0991c7b11 c8373edfad6d5c5f600b6b2507f78431c5271ff5 b624219480543c54603fb6b07d5eb347e51bffe0 20fe51a9229eef2cf8ad9e89d91cab9312cf3b7a 333d17d3b42bf7930dbc6e852ca7bcf560a69003 9810762578accf1f314320cca5b72506ae7d7630 3dd1d15b3c78d6acfd75a254e857cbe5b9ff0af2 f491d040110384dbcf7f241ffe2a546513fd873d c7bf35c9a3bdd1b1c19a6963de669cb45191a019 05e3a758fdd29d28435019ac453297ea37b61b62 a3682fe8fd73b90a7564585a436ec2d2aeb612ee 739120ade7ed878fca5bbdb806263a8258fe2360 8af8485e1f178be06386cd3877fde20626e0284f 6dcbce46a8b494c885d0e7b6817d2b519df64467 a656f7d2a93a6f5878aa768f24eb38ec8c827fe2 7830c87c02e56aff27fa8ab1241711331fa86f43 d34ea7278e6bd48defe656bbe263aef11101469c e68ee8a12c611fd043fb05d65e1548dc1383f2b9 28c5b0445d0728bc25f143f8eba5c5539fae151a c9aaa6ca0e05b87d53a3e51edbc44b406eeaf299 7ed53f6e3de6b2b4156fa8e618506e60d8e65843", "Bitget": "1ae3739e17d8500f2b2d80086ed092596a116e0b 2bf7494111a59bd51f731dcd4873d7d71f8feeec 31a36512d4903635b7dd6828a934c3915a5809be 461f6dcdd5be42d41fe71611154279d87c06b406 9e00816f61a709fa124d36664cd7b6f14c13ee05 dfe4b89cf009bffa33d9bca1f19694fc2d4d943d bc942e2250ec7ab83bfc4516bca4e281dbfbb393 1a96e5da1315efcf9b75100f5757d5e8b76abb0c 1d5ba5414f2983212e03bf7725add9eb4cdb00dc 4dfc15890972ecea7a213bda2b478dabc382e7a1 5051e9860c1889eb1bfa394365364b3dd61787f1 731309e453972598ea05d706c6ee6c3c21ab4d2a 842ea89f73add9e4fe963ae7929fdc1e80acdb52 b8cda8d72da558ef8f76a0d928f9652d2b003e2e 0639556f03714a74a5feeaf5736a4a64ff70d206 97b9d2102a9a65a26e1ee82d59e42d1b73b68689 5bdf85216ec1e38d6458c870992a69e38e03f7ef e2b406ec9227143a8830229eeb3eb6e24b5c60be e6a421f24d330967a3af2f4cdb5c34067e7e4d75 e80623a9d41f2f05780d9cd9cea0f797fd53062a f646d9b7d20babe204a89235774248ba18086dae 51971c86b04516062c1e708cdc048cb04fbe959f 149ded7438caf5e5bfdc507a6c25436214d445e1 1ab4973a48dc892cd9971ece8e01dcc7688f8f23 7651fc1605a58fe9a99f1fe0d6db05d4182a9a93 6a3f28c47542bd5811ae37ab358d5d7e3ab84127 bff5092f83bd810e0926068b89633bf66eaa037b 092fe28430bade62c7c044b9c77d0aaa06241319 dbe46a02322e636b92296954637e1d7db9d5ed26 70213959a644baa94840bbfb4129550bceceb3c2 4d216d2682f3997f6c19420beee4530d08d0ea5f 0edd5b0de0fe748be331186bf0aa878f47f601db 54a679e853281a440911f72eae0e24107e9413dc 59708733fbbf64378d9293ec56b977c011a08fd2 ffa8db7b38579e6a2d14f9b347a9ace4d044cd54", "Gate": "7793cd85c11a924478d358d49b05b37e91b5810f 1c4b70a3968436b9a0a9cf5205c787eb81bb558c 234ee9e35f8e9749a002fc42970d570db716453b c882b111a75c0c657fc507c04fbfcd2cc984f071 05ee546c1a62f90d7acbffd6d846c9c54c7cf94c 85faa6c1f2450b9caea300838981c2e6e120c35c 925206b8a707096ed26ae47c84747fe0bb734f59 eb01f8cdae433e7b55023ff0b2da44c4c712dce2 b7715cb185990a1d7fede7bb5a3c369296018279", "KuCoin": "2b5634c42055806a59e9107ed44d43c426e58258 689c56aef474df92d44a1b70850f808488f9769c a1d8d972560c2f8144af871db508f0b0b10a3fbf 4ad64983349c49defe8d7a4686202d24b25d0ce8 1692e170361cefd1eb7240ec13d048fd9af6d667 e59cd29be3be4461d79c0881d238cbe87d64595a 899b5d52671830f567bf43a14684eb14e1f945fe f16e9b0d03470827a95cdfd0cb8a8a3b46969b91 cad621da75a66c7a8f4ff86d30a2bf981bfc8fdd ec30d02f10353f8efc9601371f56e808751f396f 738cf6903e6c4e699d1c2dd9ab8b67fcdb3121ea d89350284c7732163765b23338f2ff27449e0bf5 88bd4d3e2997371bceefe8d9386c6b5b4de60346 b8e6d31e7b212b2b7250ee9c26c56cebbfbe6b23 e66845fd840fc7e489bcb61241fff5b7fc5f1f0e 03e6fa590cadcf15a38e86158e9b3d06ff3399ba f3f094484ec6901ffc9681bcb808b96bafd0b8a8 a3f45e619ce3aae2fa5f8244439a66b203b78bcc ebb8ea128bbdff9a1780a4902a9380022371d466 45300136662dd4e58fc0df61e6290dffd992b785 635308e731a878741bfec299e67f5fd28c7553d9 9ac5637d295fea4f51e086c329d791cc157b1c84 cd5f3c15120a1021155174719ec5fcf2c75adf5b b9f79fc4b7a2f5fb33493ab5d018db811c9c2f02 d91efec7e42f80156d1d9f660a69847188950747 4e75e27e5aa74f0c7a9d4897dc10ef651f3a3995 14ea40648fc8c1781d19363f5b9cc9a877ac2469 17a30350771d02409046a683b18fe1c13ccfc4a8 2a8c8b09bd77c13980495a959b26c1305166a57f 53f78a071d04224b8e254e243fffc6d9f2f3fa23 58edf78281334335effa23101bbe3371b6a36a51 7491f26a0fcb459111b3a1db2fbfc4035d096933 77f59b595cac829575e262b4c8bbcb17abadb33a 7b915c27a0ed48e2ce726ee40f20b2bf8a88a1b3 83c41363cbee0081dab75cb841fa24f3db46627e", "MEXC": "75e89d5979e4f6fba9f97c104c2f0afb3f1dcb88 0211f3cedbef3143223d3acf0e589747933e8527 3cc936b795a188f0e246cbb2d74c5bd190aecf18 4982085c9e2f89f2ecb8131eca71afad896e89cb 2e8f79ad740de90dc5f5a9f0d8d9661a60725e64 83c1c224044ef8573e9a728dbb91013cf80827e6 df90c9b995a3b10a5b8570a47101e6c6a29eb945 51e3d44172868acc60d68ca99591ce4230bc75e0 ffb3118124cdaebd9095fa9a479895042018cac2 9b64203878f24eb0cdf55c8c6fa7d08ba0cf77e5 576b81f0c21edbc920ad63feeeb2b0736b018a58 8e1701cfd85258ddb8dfe89bc4c7350822b9601d 0162cd2ba40e23378bf0fd41f919e1be075f025f 4e3ae00e8323558fa5cac04b152238924aa31b60 9bb6a22da110c6c9bab745bcaf0ee142ee83af37 b86f1061e0d79e8319339d5fdbb187d4e7ad3300 4b68038e910941b7438e70a3943dcc4fd543715c 680178d61d910736153991660c5710841c440ec7 016c685d3379a515c64e7d85de8c0be11127f1d5 5c30940a4544ca845272fe97c4a27f2ed2cd7b64 9642b23ed1e01df1092b92641051881a322f5d4e", "Kraken": "2910543af39aba0cd09dbb2d50200b3e800a63d2 e853c56864a2ebe4576a807d26fdc4a0ada51919 fa52274dd61e1643d2205169732f29114bc240b3 53d284357ec70ce289d6d64134dfac8e511c8a3d 89e51fa8ca5d66cd220baed62ed01e8951aa7c40 c6bed363b30df7f35b601a5547fe56cd31ec63da 29728d0efd284d85187362faa2d4d76c2cfc2612 ae2d4617c862309a3d75a0ffb358c7a5009c673f 43984d578803891dfa9706bdeee6078d80cfc79e 66c57bf505a85a74609d2c83e94aabb26d691e1f da9dfa130df4de4673b89022ee50ff26f6ea73cf a83b11093c858c86321fbc4c20fe82cdbd58e09e 79990a901281bee059bb3f4d7db477f7495e2049 1f7bc4da1a0c2e49d7ef542f74cd46a3fe592cb1 2d070ed1321871841245d8ee5b84bd2712644322 8f9c79b9de8b0713dcac3e535fc5a1a92db6ea2d b874005cbea25c357b31c62145b3aef219d105cf 555e179d64335945fc6b155b7235a31b0a595542 62ac55b745f9b08f1a81dcbbe630277095cf4be1 92927a664c88449318e14d0fd582c787ae2cd934 9c2bd617b77961ee2c5e3038dfb0c822cb75d82a e84f75fc9caa49876d0ba18d309da4231d44e94d 490b1e689ca23be864e55b46bf038e007b528208 098cae2debcedcedcaf71e43c1c055c0ec369492 9da5812111dcbd65ff9b736874a89751a4f0a2f8 e7178ad747f2c12ab1f8332e61cf6e756815d5c6 adae2f3b0db76cb3eafe76a8bf99b93f099c140a 52f5f2add61c835ff10550402a46621ebd1071d5 098cbdd8eb01b19d37539644821772e9bde12d55 f1f7648f81f5219c36d75d24d33811f16b426dbe e850b7c87f66371035e184c72d4b99e7b2ca4865 0e33be39b13c576ff48e14392fbf96b02f40cd34 53ab4a93b31f480d17d3440a6329bda86869458a 10593a64b7b7bb0ea29b8c01f1619ca8ff294b2f 808e5374106e820ae54662fcf8a5e3cca6afa13d", "HTX": "ab5c66752a9e8167967685f1450532fb96d5d24f 6748f50f686bfbca6fe8ad62b22228b87f31ff2b fdb16996831753d5331ff813c29a93c76834a0ad eee28d484628d41a82d01e21d12e2e78d69920da 5c985e89dde482efe97ea9f1950ad149eb73829b dc76cd25977e0a5ae17155770273ad58648900d3 adb2b42f6bd96f5c65920b9ac88619dce4166f94 a8660c8ffd6d578f657b72c0c811284aef0b735e 1062a747393198f70f71ec65a582423dba7e5ab3 e93381fb4c4f14bda253907b18fad305d799241a fa4b5be3f2f84f56703c42eb22142744e95a2c58 46705dfff24256421a05d056c29e81bdc09723b8 32598293906b5b17c27d657db3ad2c9b3f3e4265 5861b8446a2f6e19a067874c133f04c578928727 926fc576b7facf6ae2d08ee2d4734c134a743988 eec606a66edb6f497662ea31b5eb1610da87ab5f 7ef35bb398e0416b81b019fea395219b65c52164 229b5c097f9b35009ca1321ad2034d4b3d5070f6 d8a83b72377476d0a66683cde20a8aad0b628713 90e9ddd9d8d5ae4e3763d0cf856c97594dea7325 30741289523c2e4d2a62c7d6722686d14e723851 6f48a3e70f0251d1e83a989e62aaa2281a6d5380 f056f435ba0cc4fcd2f1b17e3766549ffc404b94 137ad9c4777e1d36e4b605e745e8f37b2b62e9c5 5401dbf7da53e1c9dbf484e3d69505815f2f5e6e 034f854b44d28e26386c1bc37ff9b20c6380b00d 0577a79cfc63bbc0df38833ff4c4a3bf2095b404 0c6c34cdd915845376fb5407e0895196c9dd4eec 794d28ac31bcb136294761a556b68d2634094153 34189c75cbb13bdb4f5953cda6c3045cfca84a9e b4cd0386d2db86f30c1a11c2b8c4f4185c1dade9 4d77a1144dc74f26838b69391a6d3b1e403d0990 28ffe35688ffffd0659aee2e34778b0ae4e193ad cac725bef4f114f728cbcfd744a731c2a463c3fc 73f8fc2e74302eb2efda125a326655acf0dc2d1b", "Upbit": "1938a448d105d26c40a52a1bfe99b8ca7a745ad0 03747f06215b44e498831da019b27f53e483599f 5fbe6f686cccbf2a978926d135448ede0b71bb41 8c266cf2e163443b1d6b183321e7f166f92579ba 52c6e1ddbbc132c7d10eec5d0d8bf5c4d0617f6e 1c1a7ce2b24db65c0b6747d616fdffbacffc3132 39275f5ccaf27bdbf40059926d42c6a09a03f40a ade85038d52eedebd46af89df6d606012ce3ec69 9653785c2d902d4837e82387fc5b1a22b953d429 0bd71dc11edef3207a6f74b7cfbae5b8713f3f43 8dbcab4f83643f324e09769ff93f733f0af074b9 bdf51daa5529b40f9b5c37b66f61275e58f04532 54014ce170a7f1ba3d937b4e1b1638ba82be41f1 33966c7445cbb26999b73a2427d97f8d06f6b3e4 ab2109ad7f82bffe7c3cab3fda25e4799c28ea5b 5c3f261290e02ba328af0dcfe2586dba61a358ec 00d7f2709c7b305a64b8e49a476fead84d159366 12352dce4985ffb2074b4cb4399901c9d2fd5582 1d791f12bb6808dc08ab365e2ec8913273c00193 377b8ce04761754e8ac153b47805a9cf6b190873", "Bithumb": "88d34944cf554e9cccf4a24292d891f620e9c94f 2140efd7ba31169c69dfff6cdc66c542f0211825 a0ff1e0f30b5dda2dc01e7e828290bc72b71e57d c1da8f69e4881efe341600620268934ef01a3e63 b4460b75254ce0563bb68ec219208344c7ea838c 15878e87c685f866edfaf454be6dc06fa517b35b 31d03f07178bcd74f9099afebd23b0ae30184ab5 ed48dc0628789c2956b1e41726d062a86ec45bff 186549a4ae594fc1f70ba4cffdac714b405be3f9 d273bd546b11bd60214a2f9d71f22a088aafe31b 558553d54183a8542f7832742e7b4ba9c33aa1e6 0016c0d0343e8f2c3a7b6a51606b84b1545ec606 0f863d0bbc760d7ef8d47c43639c13fc4b0f2e04 26bc3d0bb634e242359849fe257a4cf76444d504 f1bafefded83fe7d2b754b3393445d01a7d3573b 2fffb384d9bfb5f824958503b60d0d5962b080ce 771a2da83236a230c15ce3eb07be4de7164e3cff 22b84d5ffea8b801c0422afe752377a64aa738c2 e320d449f11560ed9ff917799cb7cf10ffd7d6ba 97122ddca38c29b7653d52b07998d06a7128fa0b 2f41ea745c67724fdc65ff909318edeb73cfd6e7 3fbe1f8fc5ddb27d428aa60f661eaaab0d2000ce 6fc48de8f167456b7aa27dd4ecfabba329ea623d b08f3dc596fe40be860cee549b5c0a2f61de9f9f 7be98e1d8f29d23338e61694007d50d67144c7ef efb2e870b14d7e555a31b392541acf002dae6ae9 d5a11a51fd0cda5f119b78d87eaeaa970d77c55e d341dd814eb0937caf3517ff2203c6d26f306898 c257274276a4e539741ca11b590b9447b26a8051 c7bc2c957a6465332135ea14518df766a476a1c3 3d7fa68469da832a7cb4ed80c9ed26584e0e1aa2 025bc0c05c939bce0f738856e50f6ec07e9d1d49 d874e6bc44ff1fab6d0db8e7c347201834a35628 fcd1513edea4f6f8ccae7f0cbc54978bdf0478db 17a242944ff9a4aff9a24abad4b038019d65d118", "Crypto.com": "46340b20830761efd32832a74d7169b29feb9758 72a53cdbbcc1b9efa39c834a540550e23463aacb 7758e507850da48cd47df1fb5f875c23e3340c50 cffad3200574698b78f32232aa9d63eabd290703 f3b0073e3a7f747c7a38b36b805247b222c302a3 9fb538820d4fde2fcc509dc01ae73a192f36cfcc 0ecc16d3fa38e1a59c10e44cda4e2e9d9941275a d7a827fbaf38c98e8336c5658e4bcbcd20a4fd2d 20fa1822a87d4e7a3ccf20f86e716ef3772ecff1 d3d877fc323de661ff9e1a38147a1ac679ce7c64 1714400ff23db4af24f9fd64e7039e6597f18c2b 625b02b687ec38f3085af5b108dda410775fa76a fa0b641678f5115ad8a8de5752016bd1359681b9 7aad7840f119f3876ee3569e488c7c4135f695fa 92bd687953da50855aee2df0cff282cc2d5f226b 187b2d576ba7ec2141c180a96edd0f202492f36b 9a552417cfc942a5c88ab474756d3d9962f917c0 a0b73e1ff0b80914ab6fe0444e65848c4c34450b 2c2301fdb0bfa06eaabaa0122cbceb2265337c25 8a161a996617f130d0f37478483afc8c1914db6d ce2cc46682e9c6d5f174af598fb4931a9c0be68e b428523cdda53640a62e9f26c2d8613a9159b282 17e49502febdf7b3bd3a9842a325036d729b7654 8bc87020028a07e5ed17824b4fe0e2afcd823b2e a023f08c70a23abc7edfc5b6b5e171d78dfc947e cbf25a7c3f305ce9d0747b933ea314568abee40b 09fa1f3461152d243ca1e5c59d0e228caaf1f2b8 f8422385032dcded2e8af849058ae32543a3665e 4c9df57276dc17dee5635ded208c07b0be32afd0 c043fb6cb57acd89635d54802c2f8a95daf210e8 42ed232dc3e65b3534dbb42d07a3f67a618f66a3 b7333d779c6ecdfc4507a53706b0e173bd086a18 5b71d5fd6bb118665582dd87922bf3b9de6c75f9 589abd0cdcd897240f311f1eff8635271f6c605b d3e0341b361134014e0c89378b3e36bc5020cd97"};
const CEX = Object.fromEntries([...Object.entries({
  '0x8894e0a0c962cb723c1976a4421c95949be2d4e3': 'Binance', '0xe2fc31f816a9b94326492132018c3aecc4a93ae1': 'Binance', '0x3c783c21a0383057d128bae431894a5c19f9cf06': 'Binance', '0xbd612a3f30dca67bf60a39fd0d35e39b7ab80774': 'Binance', '0x161ba15a5f335c9f06bb5bbb0a9ce14076fbb645': 'Binance', '0x515b72ed8a97f42c568d6a143232775018f133c8': 'Binance', '0x5a52e96bacdabb82fd05763e25335261b270efcb': 'Binance', '0x9696f59e4d72e237be84ffd425dcad154bf96976': 'Binance',
  '0x390de26d772d2e2005c6d1d24afc902bae37a4bb': 'Upbit', '0x0e58e8993100f1cbe45376c410f97f4893d9bfcd': 'Upbit', '0x5e032243d507c743b061ef021e2ec7fcc6d3ab89': 'Upbit', '0xba826fec90cefdf6706858e5fbafcb27a290fbe0': 'Upbit', '0x17e5545b11b468072283cee1f066a059fb0dbf24': 'Bithumb', '0x3052cd6bf951449a984fe4b5a38b46aef9455c8e': 'Bithumb',
  '0x28c6c06298d514db089934071355e5743bf21d60': 'Binance', '0x21a31ee1afc51d94c2efccaa2092ad1028285549': 'Binance', '0xdfd5293d8e347dfe59e90efd55b2956a1343963d': 'Binance',
  '0xf977814e90da44bfa03b6295a0616a897441acec': 'Binance', '0xbe0eb53f46cd790cd13851d5eff43d12404d33e8': 'Binance',
  '0x71660c4005ba85c37ccec55d0c4493e66fe775d3': 'Coinbase', '0x503828976d22510aad0201ac7ec88293211d23da': 'Coinbase', '0xa9d1e08c7793af67e9d92fe308d5697fb81d3e43': 'Coinbase',
  '0x267be1c1d684f78cb4f6a176c4911b741e4ffdc0': 'Kraken', '0x0a869d79a7052c7f1b55a8ebabbea3420f0d1e13': 'Kraken',
  '0x6cc5f688a315f3dc28a7781717a9a798a59fda7b': 'OKX', '0xf89d7b9c864f589bbf53a82105107622b35eaa40': 'Bybit',
  '0x0d0707963952f2fba59dd06f2b425ace40b492fe': 'Gate', '0xd6216fc19db775df9774a6e33526131da7d19a2c': 'KuCoin', '0x6262998ced04146fa42253a5c0af90ca02dfd2a3': 'Crypto.com',
}), ...Object.entries(CXH).flatMap(([n, l]) => l.split(' ').map(a => ['0x' + a, n]))].map(([a, n]) => [a, 'Sàn ' + n]));
const CEX_RE = /binance|coinbase|kraken|okx|okex|bybit|kucoin|gate\.?io|bitget|upbit|bithumb|crypto\.com|bitfinex|mexc|htx|huobi|robinhood|gemini|bitstamp|exchange|hot ?wallet|cold ?wallet/i;
const HL_BRIDGE = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7';
const FOUNDERS = [
  { a: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045', label: 'Vitalik Buterin (ETH)' },
  { a: '0x176f3dab24a159341c0509bb36b833e7fdd0a132', label: 'Justin Sun (TRX)' },
  { a: '0x5be9a4959308a0d0c7bc0870e319314d8d957dbb', label: 'World Liberty Fi (WLFI)' },
];
// NFT: không theo dõi. Riêng NFT đại diện vị thế thanh khoản (Uniswap v3/v4...) vẫn tính là gửi LP
const T_1155 = ['0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb'];
// Ví nhà tạo lập thị trường (MM): nhãn công khai trên Etherscan hoặc do chính họ công bố; (?) là theo bên phân tích thứ ba, chưa chắc. `no`: mạng mà địa chỉ này không phải của họ
const MMS = [
  { a: '0xd4b69e8d62c880e9dd55d419d5e07435c3538342', label: 'DWF Labs 1' },
  { a: '0xddacad3b1edee8e2f5b2e84f658202534fcb0374', label: 'DWF Labs 2' },
  { a: '0x53c902a9ef069f3b85e5e71f918c4d582f3063fa', label: 'DWF Labs 3' },
  { a: '0xf0984860f1f31a784c0ff0bb4d1322e377f97631', label: 'DWF Labs (ví mua gom)' },
  { a: '0xdbf5e9c5206d0db70a90108bf936da60221dc080', label: 'Wintermute 1' },
  { a: '0x000002cba8dfb0a86a47a415592835e17fac080a', label: 'Wintermute 2' },
  { a: '0xf8191d98ae98d2f7abdfb63a9b0b812b93c873aa', label: 'Wintermute 4' },
  { a: '0xce84449a8ebec019ac110a4b6662e55d0fd9f228', label: 'Wintermute 5' },
  { a: '0x4f3a120e72c76c22ae802d129f599bfdbc31cb81', label: 'Wintermute Multisig', no: ['op'] }, // trên Optimism địa chỉ này từng bị kẻ trộm chiếm (2022)
  { a: '0xba019c30f79eb93a0058c6d3333160091db22cef', label: 'Wintermute 6 (?)' }, // Spot On Chain, 2023
  { a: '0xcce300c0a6a2757c66f6e8b83515834689ef06c0', label: 'Wintermute 7 (?)' },
  { a: '0xf584f8728b874a6a5c7a8d4d387c9aae9172d621', label: 'Jump Trading 1' },
  { a: '0x9507c04b10486547584c37bcbd931b2a4fee9a41', label: 'Jump Trading 2' },
  ...['0x0716a17fbaee714f1e6ab0f9d59edbc5f09815c0', '0x1090258dd4af971adccf0b465bf770e3f0e0a940', '0x2efb50e952580f4ff32d8d2122853432bbf2e204', '0x4f1a5a5d258522254933a6da9648c57fe230d17e', '0x9b4bf7ec2883b80784295a4aa0a0f6d02fc37fb5', '0xf8aae8d5dd1d7697a4ec6f561737e68a2ab8539e'].map((a, i) => ({ a, label: `Jump Trading ${i + 3} (?)` })), // CabalSpy
  { a: '0xd8d6ffe342210057bf4dcc31da28d006f253cef0', label: 'GSR 1' },
  { a: '0xad6eaa735d9df3d7696fd03984379dae02ed8862', label: 'Cumberland 1' },
  { a: '0x87b49a99cbce4a9030e67919b776aa97d538adda', label: 'Cumberland 2' },
  { a: '0xe11970f2f3de9d637fb786f2d869f8fea44195ac', label: 'Amber Group 1' },
  { a: '0x5b990c664ae7e759763acfec76e11c289c53be77', label: 'Amber Group 2' },
  ...['0x011d19410fc79f140c08ffa8301e4153f17f4e27', '0x0a293614cadc1b899ceb460d5d05a4afd881a9b5', '0x0ca23fa8804ec591cbb17c8b18b6e14c8be85088', '0x12b5c9191e186658841f2431943c47278f68e075', '0x759462b7ba7507214f7ca0354d78b89794e2cd79', '0xa03d3cd7c02417893e144161a71654eedc578000', '0xb63c5883ebdb56dbf1381dbeb7b7ad8b7e40759d', '0xcba0074a77a3ad623a80492bb1d8d932c62a8bab'].map((a, i) => ({ a, label: `Amber Group ${i + 3} (?)` })), // CabalSpy
  { a: '0xa337321a3b9909aec6e7053ef8e8fdb24e4614f2', label: 'Amber Group 11' },
  { a: '0x6c73b1ca08bbc3f44340603b1fb9e331c2abaca7', label: 'GSR 2 (?)' }, // Binance Square, niêm yết ACX
  { a: '0xc333e80ef2dec2805f239e3f1e810612d294f771', label: 'B2C2 1' },
  ...['0x15abb66ba754f05cbc0165a64a11cded1543de48', '0x46f34c24a7ba7a2ac6dd76c3f09b32d41c144d08', '0x4adf44961a7cbe8ee46b2bf04e7198e879677825', '0x5797f722b1fee36e3d2c3481d938d1372bcd99a7', '0x6ae55181f90c954993789546956a8453e63b0015', '0xb9c3832e688736ed8c8954d158cb6b00fca6c8f2', '0xcaf66b3c3c343064f19c697e53b126cbb9e7ad99', '0xf4561c710ba450aab302ffc3557ee59bbce94ca6'].map((a, i) => ({ a, label: `Galaxy Digital ${i + 1}` })),
  { a: '0x33566c9d8be6cf0b23795e0d380e112be9d75836', label: 'Galaxy Digital OTC' },
  ...['0x1157a2076b9bb22a85cc2c162f20fab3898f4101', '0xe1ed4da4284924ddaf69983b4d813fb1be58c380', '0x9fc6bef0702cf47dcd2e5a42b48e19aed8732499', '0xf9ef3d2bbeacdd439653096c18a199305f8bee19', '0xf85856147bac1fd760e6b8e81fae4c2e4a02dc8d', '0xbb017c48a3184146ae05815365e9fa680832c330'].map((a, i) => ({ a, label: `FalconX ${i + 1}` })),
  { a: '0x27ff78b98a8f0d3bc8735d9ad3a4aec75da1da55', label: 'Flow Traders 1 (?)' }, // Binance Square, niêm yết ACX
  ...['0xb3da28717944d3bfd8056ab7a2f16569953f466a', '0x7391375e8b8cbbe1e03a7ec1b3ee65961b38a2a6', '0x768e1c2554461904222aad24e30ea51eb0a738a3'].map((a, i) => ({ a, label: `Flowdesk ${i + 1} (?)` })), // The Data Nerd, ai_9684xtpa qua blockchain.news
];
const T_LP = new Set(['0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f', '0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec', '0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde']);
const ZERO = '0x' + '0'.repeat(40);
const STABLE = new Set('USDC USDT USDT0 USD₮0 USD₮ DAI USDE USDS FDUSD USD1 PYUSD USDBC USDC.E USDT.E BUSD FRAX USDG USDH USDB CUSD TUSD CRVUSD GHO RLUSD USDAI'.split(' '));
const NATIVE = new Set('SOL WSOL ETH WETH BNB WBNB POL WPOL WMATIC AVAX WAVAX HYPE WHYPE MNT WMNT S WS BERA WBERA MON WMON PLS WPLS XPL WXPL XDAI WXDAI CELO WBTC CBBTC BTCB'.split(' '));
const isBase = s => STABLE.has(s.toUpperCase()) || NATIVE.has(s.toUpperCase());
const LST = /^(st|wst|r|we|ez|cb|rs|w?be|ank|sfrx|os|m|k|wk|st)?(ETH|HYPE|BNB|AVAX|POL|MATIC|MON|S)$/i;
// Coin bị ẩn: so đúng tên. Bản bọc, bản stake (WETH, stETH, JitoSOL...) là coin khác, vẫn báo. Chỉ USDT, USDC bản cầu nối mới tính là một
const BIG_AS = { USDT0: 'USDT', 'USD₮0': 'USDT', 'USD₮': 'USDT', 'USDT.E': 'USDT', 'USDC.E': 'USDC', USDBC: 'USDC' };
export const bigOf = s => { s = String(s || '').split('/')[0].replace(/^k(?=(PEPE|SHIB|BONK|FLOKI|LUNC|DOGS|NEIRO)$)/, '').toUpperCase(); return BIG_AS[s] || s; };
const BIG_WAS = ['BTC,ETH,SOL,BNB,XRP,DOGE,ADA,TRX,HYPE,LINK,AVAX,SUI,LTC,BCH,TON,XLM', 'USDT,BTC,ETH,SOL,BNB,XRP,DOGE,ADA,TRX,HYPE,LINK,AVAX,SUI,LTC,BCH,TON,XLM', 'USDT,BTC,ETH,SOL,BNB'];
const bigUp = (l, st) => (BIG_WAS.includes(l.join()) ? [...USER.big] : !st || l.includes('USDT') ? [...new Set(['USDT', 'USDC', 'DAI', ...l])] : l); // danh sách từ 4.2.0 đến 4.2.2: gốc thì thay, đã tự chỉnh thì giữ
const big3 = l => [...new Set([...l, 'HYPE', 'WBTC', 'WETH', 'WHYPE'])]; // 4.5: thêm một lần các coin chủ bot đã xin bỏ
// Top coin theo hạng CoinMarketCap, tự cập nhật. bigOn: coin trong top nhưng người này vẫn muốn nhận tin
const TOP0 = 'BTC ETH USDT XRP BNB USDC SOL TRX DOGE HYPE ADA BCH LINK XLM LTC SUI AVAX TON'.split(' '), TOP_N = [0, 10, 20, 30, 50, 100];
const setTop = l => { const s = [...new Set(l.filter(Boolean).map(bigOf))].slice(0, 100); if (s.length >= 50 && s.slice(0, 5).includes('BTC')) S.top = s; };
export const inTop = (b, n) => n > 0 && (S.top?.length ? S.top : TOP0).slice(0, n).includes(b);
export const isOff = (sym, u = me()) => { if (!u.noBig) return false; const b = bigOf(sym); return u.big.includes(b) || (inTop(b, u.topN) && !u.bigOn.includes(b)); }; // người này đang ẩn coin này
const T_WRAP = '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c', T_UNWRAP = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65';
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SEL_STAKE = new Set(['0xa694fc3a', '0xa1903eab', '0x3a4b66f1', '0xb6b55f25', '0x6e553f65', '0xd0e30db0', '0x617ba037', '0xe8eda9df', '0x7b0472f0', '0xadc9772e', '0x5c19a95c', '0xe7a050aa', '0x47e7ef24', '0x2b83cccd', '0x88316456']);
const SEL_UNSTAKE = new Set(['0x2e1a7d4d', '0x2e17de78', '0x69328dec', '0xe9fad8ee', '0xba087652', '0xb460af94', '0x3d18b912', '0x441a3e70', '0xf3fef3a3']);

// -------------------------------------------------------------- bộ nhớ bot ---
// Phần CHUNG cho cả bot (dữ liệu thị trường, quyền) tách khỏi phần RIÊNG của từng người (ví, cài đặt)
export const USER = {
  chat: null, paused: false, n: { hl: 100, dex: 100, proj: 200 }, perCoin: 3, hlWin: 'month', hideMM: true,
  min: { hl: 100000, smart: 10000, proj: 50000, mm: 10000, manual: 10, cx: 500000, mag: 100000, gom: 50000 },
  groups: { hl: true, dex: true, proj: true, founder: true, mm: true, manual: true }, projAll: false, mmAll: false, mmFlow: true, mmFut: true, mmOpt: true, cx: true, gom: true, rdU: true, rdD: true, rdF: true, rdP: 30, pegU: true, pegW: true, pegUp: 1, pegWp: 2, hw: true, hwP: 30, hwR: 60, noBig: true, bigV: 3, big: ['BTC', 'ETH', 'SOL', 'BNB', 'HYPE', 'USDT', 'USDC', 'DAI', 'WBTC', 'WETH', 'WHYPE'], topN: 20, bigOn: [], topM: true, topP: 10, lean: true,
  events: { perp: true, buy: true, sell: true, swap: true, transfer: true, cex: true, lp: true, opt: true, stake: true, ledger: true },
  chainsOff: [], manual: {}, hidden: {}, muted: {}, cfg: {}, sent: 0,
};
const DEFAULTS = {
  admin: null, users: {}, invites: {}, maxGuests: 10, guestMax: 500,
  lists: { hl: {}, dex: [] }, coins: [], coinWallets: {}, dexPnl: {}, tr: {}, lab: {}, krSeen: {}, ties: {}, mmW: {}, mmT: {}, mmG: {}, mmI: {}, futAs: {}, sig: [], optSeen: {}, cx: {}, cxHot: {}, cxAt: 0, gom: {}, act: {}, op: {}, opSeen: {}, opB: {}, opR: {}, pegB: {}, pegX: {}, hw: { tg: {}, ll: null, seen: [] }, mf: {}, mfW: {}, altDec: {}, mag: { b: {}, w: {}, r: [], s: [], cp: 0, at: 0 }, hlOff: true, extraRpc: {}, ts: {}, // hlOff: chủ bot tắt nhóm ví top Hyperliquid cho mọi người
};
export let S = structuredClone(DEFAULTS);
export const als = new AsyncLocalStorage(); // "đang làm việc cho người dùng nào"
const me = () => als.getStore();
const as = (u, fn) => als.run(u, fn);
const users = () => Object.values(S.users);
const RT = new Map(); // phần chạy tạm của mỗi người, không lưu xuống đĩa
const newRt = () => ({ W: new Map(), q: [], dropped: 0, busy: false, pending: null, nav: ['my', 0], find: '', hits: [], chain: Promise.resolve() });
const rt = (u = me()) => { let x = RT.get(u.id); if (!x) RT.set(u.id, x = newRt()); return x; };
var botName = '';
const NONE = new Map(), ww = () => (me() ? rt().W : NONE); // bảng ví của người đang xét
const isOwner = (u = me()) => u.id === S.admin;
const maxManual = (u = me()) => (isOwner(u) ? MAX_MANUAL : S.guestMax);
export function newUser(id, name) { S.users[id] ||= { ...structuredClone(USER), id, name: cleanLabel(name) || 'Người dùng ' + id, joined: now() }; save(); as(S.users[id], rebuild); return S.users[id]; }
export function removeUser(id) { delete S.users[id]; RT.delete(Number(id)); index(); save(); }
export function migrate() { // bản cũ chỉ có một người dùng -> chuyển nguyên ví và cài đặt sang chủ bot
  if (S.manual) { if (S.admin) { const u = S.users[S.admin] ||= { ...structuredClone(USER), id: S.admin, name: 'Chủ bot', joined: now() }; for (const k in USER) if (S[k] !== undefined) u[k] = S[k]; u.sent = S.stats?.sent || 0; } for (const k of [...Object.keys(USER), 'stats']) delete S[k]; save(); }
  if (Array.isArray(S.lists.hl)) { S.lists.hl = {}; S.ts.hl = 0; }
  for (const u of users()) {
    u.addAt ||= Object.fromEntries(Object.keys(u.manual || {}).map(a => [a, 1])); // ví có từ trước: không rõ lúc thêm
    if (u.big && !(u.bigV >= 3)) { u.big = big3(u.bigV >= 2 ? u.big : bigUp(u.big, u.bigSt)); u.bigV = 3; delete u.bigSt; }
    for (const k in USER) if (u[k] === undefined) u[k] = structuredClone(USER[k]);
    if (u.events.lp === undefined) { u.events.lp = u.events.stake; for (const a in u.cfg) if (u.cfg[a].ev?.stake !== undefined) u.cfg[a].ev.lp = u.cfg[a].ev.stake; } // tin LP tách ra từ tin staking: giữ nguyên lựa chọn cũ
    for (const k of ['min', 'groups', 'events']) for (const j in USER[k]) if (u[k][j] === undefined) u[k][j] = USER[k][j];
  }
}
function loadState() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    for (const k in d) S[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? { ...(S[k] || {}), ...d[k] } : d[k];
  } catch (e) { if (e.code !== 'ENOENT') { log('Không đọc được state.json, giữ bản cũ thành state.bad.json:', e.message); try { fs.copyFileSync(FILE, FILE.replace('.json', '.bad.json')); } catch {} } }
  migrate();
  if (ENV.ADMIN_ID) { S.admin = Number(ENV.ADMIN_ID); newUser(S.admin, 'Chủ bot'); }
}
let dirty = false;
const save = () => { dirty = true; };
function flush() {
  if (!dirty) return; dirty = false;
  try { fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(S), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { log('Lỗi lưu state:', e.message); }
}

// Chỉ mục chung: địa chỉ -> những người đang theo dõi nó. Mỗi ví chỉ quét một lần dù nhiều người cùng theo dõi
export let W = new Map();
function index() { const m = new Map(); for (const u of users()) for (const a of rt(u).W.keys()) { const l = m.get(a); if (l) l.push(u); else m.set(a, [u]); } W = m; ver++; }
export function rebuildAll() { for (const u of users()) as(u, build); index(); }
export function rebuild() { if (me()) { build(); index(); } else rebuildAll(); }
let soon = false; const rebuildSoon = () => { if (soon) return; soon = true; setTimeout(() => { soon = false; rebuildAll(); }, 10000); };
function build() {
  const m = new Map();
  const add = (a, g, label, info = '') => {
    a = lc(a); if (!isWal(a) || a === ZERO || me().hidden[a] || ((CEX[a] || SCEX[a]) && g !== 'manual')) return;
    const o = m.get(a);
    if (o) { if (!o.g.includes(g)) { o.g.push(g); o.label += ' + ' + label; } } else m.set(a, { a, g: [g], label, info });
  };
  if (me().groups.manual) for (const a in me().manual) add(a, 'manual', me().manual[a]);
  const ad = me().addAt ||= {}; for (const a in me().manual) ad[a] ||= now(); for (const a in ad) if (!me().manual[a]) delete ad[a]; // lúc thêm ví, để giải thích vì sao không báo
  if (me().groups.founder) for (const f of FOUNDERS) add(f.a, 'founder', f.label);
  if (me().groups.mm) for (const f of mmList()) { add(f.a, 'mm', f.label); if (f.no && m.has(f.a)) m.get(f.a).no = f.no; }
  if (me().groups.hl && !S.hlOff) for (const x of hlTop(S.lists.hl[me().hlWin] || [], me().hlWin, me().n.hl, me().hideMM)) add(x.a, 'hl', x.label, x.info);
  if (me().groups.dex) for (const x of S.lists.dex.slice(0, me().n.dex)) add(x.a, 'dex', x.label, x.info);
  if (me().groups.proj) {
    const coins = S.coins.slice(0, me().n.proj), seen = {};
    // Ví nằm trong top holder của nhiều coin khác nhau thường là sàn hoặc quỹ lưu ký -> bỏ
    for (const c of coins) for (const w of S.coinWallets[c.key]?.w || []) seen[w.a] = (seen[w.a] || 0) + 1;
    for (const c of coins) {
      let k = 0;
      for (const w of S.coinWallets[c.key]?.w || []) { if (k >= me().perCoin) break; if (seen[w.a] >= 4) continue; add(w.a, 'proj', `${c.sym} · ${w.role}`, `CMC #${c.rank}`); k++; }
    }
  }
  for (const a in me().cfg) if (me().cfg[a].name && m.has(a)) m.get(a).label = me().cfg[a].name;
  rt().W = m;
}
var ver = 0;
// Cài đặt riêng của một ví: { name, fav, mute, off: [mạng tắt], ev: { loại tin: true/false }, min }
const cfg = a => me().cfg[a] || {}, setCfg = (a, o) => { me().cfg[a] = { ...cfg(a), ...o }; for (const k in me().cfg[a]) if (me().cfg[a][k] === undefined) delete me().cfg[a][k]; };
const isMuted = a => !!cfg(a).mute || (me().muted[a] || 0) > now();
const mmOnly = w => w.g.every(g => g === 'mm'); // ví MM giao dịch liên tục: mặc định chỉ báo thanh khoản và quyền mua/bán
const quiet = w => !me().projAll && w.g.every(g => g === 'proj'), PROJ_EV = new Set(['cex', 'sell', 'swap', 'perp', 'ledger']); // ví dự án CMC: chỉ báo nạp lên sàn và bán ra
const evBase = (w, e) => (quiet(w) && !PROJ_EV.has(e) ? false : mmOnly(w) && !me().mmAll && e !== 'lp' && e !== 'opt' ? false : me().events[e]), evOn = (w, e) => cfg(w.a).ev?.[e] ?? evBase(w, e);
const netOn = (a, ck) => !cfg(a).off?.includes(ck);
const setCache = {};
const fits = (a, ck) => (ck === 'sol') === isSol(a); // ví Solana chỉ quét Solana, ví 0x chỉ quét EVM và Hyperliquid
const active = (w, ck) => w && fits(w.a, ck) && !w.no?.includes(ck) && !(ck === 'hl' && mmOnly(w) && !me().mmAll) && !me().paused && !isMuted(w.a) && netOn(w.a, ck) && !me().chainsOff.includes(ck);
const chainUsed = ck => users().some(u => !u.paused && !u.chainsOff.includes(ck));
export function walletsOn(ck) { // các ví cần quét trên một mạng: gộp của mọi người
  const h = setCache[ck]; if (h && h.v === ver && now() - h.t < 60000) return h.s;
  const s = new Set(); for (const u of users()) as(u, () => { for (const w of ww().values()) if (active(w, ck)) s.add(w.a); });
  setCache[ck] = { v: ver, t: now(), s }; return s;
}
// Chạy fn cho từng người đang theo dõi ví a trên mạng ck
const watchers = (a, ck, fn) => (W.get(a) || []).map(u => as(u, () => { const w = ww().get(a); return active(w, ck) ? fn(w) : undefined; }));
export const minAll = (a, ck) => Math.min(Infinity, ...watchers(a, ck, w => minFor(w, ck === 'hl' ? 'hl' : 'evm')).filter(x => x !== undefined));
const minFor = (w, kind) => {
  if (cfg(w.a).min !== undefined) return cfg(w.a).min;
  const t = [];
  if (w.g.includes('manual')) t.push(me().min.manual);
  if (kind === 'hl') t.push(me().min.hl);
  else { if (w.g.includes('hl') || w.g.includes('dex')) t.push(me().min.smart); if (w.g.includes('proj') || w.g.includes('founder')) t.push(me().min.proj); if (w.g.includes('mm')) t.push(me().min.mm); }
  return Math.min(...t);
};

// ------------------------------------------------------------------ Telegram ---
const tgUrl = m => `https://api.telegram.org/bot${TOKEN}/${m}`;
async function tg(method, body = {}, timeout = 30000) {
  const r = await fetch(tgUrl(method), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const j = await r.json();
  if (!j.ok) { const e = new Error(j.description || 'Telegram lỗi'); e.code = j.error_code; e.wait = j.parameters?.retry_after; throw e; }
  return j.result;
}
export const drain = () => users().flatMap(u => rt(u).q.splice(0).map(x => ({ ...x, uid: u.id })));
let sending = false;
// Tắt mọi thông báo khi vắng mặt: vẫn theo dõi bình thường, chỉ ghi lại 10 tin lớn nhất để báo gộp lúc chủ quay lại
function missed(u, text, value) {
  const w = u.away, v = Math.min(value, 1e15) || 0; w.n++; save(); if (w.top.length >= 10 && v <= w.top.at(-1).v) return;
  const l = text.split('\n'), tx = /<a href="[^"]*\/(?:tx|block)\/[^"]*">/.exec(text)?.[0]; // chỉ giữ hai dòng đầu và link giao dịch
  w.top.push({ v, t: now(), s: l.slice(0, 2).join('\n') + (tx ? `\n${tx}Tx hash</a>` : '') }); w.top.sort((a, b) => b.v - a.v); w.top.length = Math.min(10, w.top.length);
}
export function goAway() { const u = me(), r = rt(); if (u.away) return; u.away = { t: now(), n: 0, top: [] }; for (const x of r.q.splice(0)) missed(u, x.text, x.value); r.dropped = 0; save(); }
export function comeBack() { // trả về bản tóm tắt những gì đã xảy ra lúc vắng
  const w = me().away; if (!w) return null; me().away = null; save(); const m = Math.max(1, Math.round((now() - w.t) / 60000)), dur = m < 60 ? `${m} phút` : `${Math.floor(m / 60)} giờ ${m % 60} phút`;
  const k = [[{ text: '📋 Mở menu', callback_data: 'p:main' }]]; if (!w.n) return { t: `🔔 <b>Đã bật lại thông báo.</b>\n\nTrong ${dur} bạn vắng mặt không có tin nào.`, k };
  return { t: `🔔 <b>Đã bật lại thông báo.</b>\n\nTrong ${dur} bạn vắng mặt có <b>${w.n}</b> tin.${w.n > w.top.length ? ` ${w.top.length} tin lớn nhất:` : ''}\n\n${[...w.top].sort((a, b) => a.t - b.t).map(x => `🕐 ${clock(x.t).slice(0, 5)}\n${x.s}`).join('\n\n')}`, k };
}
// Tin gọn: bỏ dòng giải thích và dòng lặp, gộp phần cuối còn hai dòng. Tin hack, mất peg và các bảng giữ nguyên
const LEAN_NO = /^(👋|🛰|🌙|📊|🛡|⚖️)|VỤ HACK|MẤT PEG|LỆCH PEG|VỀ LẠI PEG|CẢNH BÁO TỪ|THỊ TRƯỜNG RƠI|TOP COIN GIẬT|RƠI \d+% TRONG|VÍ NÀY CÓ THỂ|VÍ MM MỚI|VÍ PHỤ MỚI/;
const LEAN_CUT = /^(Coin (lên|rời) sàn|Tính cả mua|Trước giờ kho|🔒 Escrow:|📄 |🤝 |↕️|\s+Nạp .* rút |🏦 24 giờ qua|📜 (<b>)?Mạng lớn nhất|🔎 Soi |🔎 Chưa )/;
export function lean(s) {
  if (!s || LEAN_NO.test(s)) return s; const A = s.replace(/(^|\n)⚠️ <i>([^<.]+)\.?[^<]*<\/i>/g, '$1⚠️ $2').replace(/<i>(?:(?!<\/i>)[\s\S])*<\/i>/g, '').split('\n'), out = [], f = {}, hasV = A.some(x => x.startsWith('💵 ')); let sec = '', net = '', cnt = 0;
  for (let i = 0; i < A.length; i++) {
    let x = A[i].trimEnd(), m; if (!x.trim()) { sec = ''; continue; }
    if ((m = /^(Giá|FDV|KL 24h): <b>(.*)<\/b>$/.exec(x))) { f[m[1]] = m[2]; continue; } if ((m = /^Buy: (.+)$/.exec(x))) { f.buy = m[1]; continue; } if ((m = /^TXID: (.+)$/.exec(x))) { f.tx = /<a href="([^"]+)"/.exec(m[1])?.[1]; continue; }
    if (x.startsWith('⛓ ')) { net = x.split(' · ').filter(y => !/^\d\d:\d\d(:\d\d)?$/.test(y)).join(' · '); continue; }
    if (sec === 'story' && /^\s+\d/.test(x)) { const y = x.replace(/^\s+(\d\d[-/]\d\d )?\d\d:\d\d( \d\d[-/]\d\d)?\s+/, ''); out.at(-1).l.push(y); continue; } if (sec === 'cut' && /^\s/.test(x)) continue;
    if ((sec === 'gom' || sec === 'xa') && x.startsWith('• ')) { if (out.at(-1).l.length < 2) out.at(-1).l.push(x.slice(2).replace(/(<b>[+-][^<]+<\/b>).*$/, '$1').replace(/: (<b>[+-])/, ' $1')); continue; } sec = '';
    if (x.startsWith('📜 ') && / 72 giờ qua:$/.test(x)) { sec = 'story'; out.push({ h: '📜 72 giờ: ', l: [], j: ' → ', k: 3 }); continue; } if (LEAN_CUT.test(x)) { sec = 'cut'; continue; }
    if ((m = /^(🕸 <b>Đang gom|🔻 <b>Đang xả)/.exec(x))) { sec = m[1].startsWith('🕸') ? 'gom' : 'xa'; out.push({ h: sec === 'gom' ? '🕸 Gom: ' : '🔻 Xả: ', l: [], j: ', ' }); continue; }
    if (i > 0 && i < 4 && /^<code>[^<]+<\/code>$/.test(x)) continue; // địa chỉ ví: đã có link Ví
    if (x.startsWith('🧮 ')) { if (hasV) continue; x = x.replace(' (bot mới bắt đầu ghi)', ''); } if (x.startsWith('• ') && ++cnt > 3) continue;
    x = x.replace(/^📈 Futures \S+: OI /, '📈 OI ').replace(/\(24h ([^)]+)\)/, '($1)').replace(/, bằng ([\d.,]+%) vốn hoá · funding/, ' = $1 vốn hoá · funding').replace(/(funding [+-]?[\d.]+%) mỗi (\d+ giờ( \(quy ra 8 giờ: [^)]*\))?|kỳ)/, '$1').replace(/ · 1 giờ qua OI [^·]*$/, '')
      .replace('<b>Dễ bị ép giá:</b>', '<b>Dễ ép giá:</b>').replace(/funding âm sâu, phe short đang quá đông/, 'funding âm sâu').replace(/^🎯 (?:<b>)?(\d+) dấu hiệu dễ bị làm giá(?:<\/b>)?:.*$/, '🎯 <b>$1 dấu hiệu làm giá</b>').replace(/^👥 Tài khoản lớn: (<b>[^<]+<\/b>) long · đám đông: (<b>[^<]+<\/b>) long/, '👥 Ví lớn $1 long · đám đông $2')
      .replace(' (chưa trừ phí mua quyền)', '').replace(/^🎯 Giá mua theo quyền: /, '🎯 Giá mua ').replace(/^💲 Giá /, '💲 ').replace(/ · khối lượng futures /, ' · KL futures ').replace(/((?:TĂNG|GIẢM) \S+) TRONG 24 GIỜ/, '$1 / 24H').replace(', bằng 0.0% vốn hoá', '').replace(' (0.0% vốn hoá)', '').replace(', bằng khoảng ', ', ');
    out.push({ h: x, l: null });
  }
  const L = out.filter(y => !y.l || y.l.length).map(y => (y.l ? y.h + (y.k ? y.l.slice(-y.k) : y.l).join(y.j) : y.h)), v = [f['Giá'], f.FDV && !/chưa có|⏳/.test(f.FDV) ? 'FDV ' + f.FDV : '', f['KL 24h'] && !/chưa có|⏳/.test(f['KL 24h']) ? 'KL ' + f['KL 24h'] : ''].filter(Boolean);
  if (v.length && !/chưa có/.test(v[0])) L.push('💲 ' + v.join(' · ')); const e = [net, f.buy, f.tx && `<a href="${f.tx}">TX</a>`].filter(Boolean).join(' · '); if (e) L.push(e); return L.join('\n');
}
export function alert(text, value = 0, addr = null, bare = false, later = null, mark = null, o = {}) { // later: các bản đầy đủ hơn, tới đâu sửa tin tới đó; o.slow: bản có thể tới rất muộn; o.kb: nút riêng // gửi cho người đang xét; bare: không kèm nút
  const u = me(), r = rt(); if (u.paused || (addr && isMuted(addr))) return; if (u.lean && !(addr && u.manual[addr])) { text = lean(text); const g = p => p.then(lean); later = [].concat(later || []).map(g); if (o.slow) o = { ...o, slow: g(o.slow) }; for (const p of [...later, ...(o.slow ? [o.slow] : [])]) p.catch(() => {}); } if (u.away) { // đang tắt thông báo: chỉ tin MM dồn coin lên sàn mới được gọi dậy, tối đa 6 lần mỗi giờ
    missed(u, text, value); if (!o.sos || !sosOn(u)) return; r.sosT = (r.sosT || []).filter(t => now() - t < 36e5); if (r.sosT.length >= 6) return; r.sosT.push(now());
    const up = x => x && '🚨 <b>TIN GẤP</b>\n' + x; r.q.unshift({ text: up(text), value: Infinity, addr: null, bare: true, mark, to: u.id, sos: true, kb: SOS_KB, later: [].concat(later || []).map(p => p.then(up).catch(() => null)), slow: o.slow ? o.slow.then(up).catch(() => null) : null }); return pump(u, r);
  }
  const fav = addr && cfg(addr).fav; const star = x => (fav ? '⭐ ' + x : x), it = { text: star(text), value: fav ? Infinity : value, addr, bare, mark, kb: o.kb, quiet: !!o.quiet, later: [].concat(later || []).map(p => p.then(x => (x ? star(x) : null)).catch(() => null)), slow: o.slow ? o.slow.then(x => (x ? star(x) : null)).catch(() => null) : null };
  const own = addr && me().manual[addr], at = own ? r.q.findIndex(x => !x.addr || !me().manual[x.addr]) : -1; it.hot = bare && value >= 1e12 && !o.quiet; const hi = it.hot ? r.q.findIndex(x => !x.hot && !x.sos) : -1; if (hi >= 0) r.q.splice(hi, 0, it); else if (at < 0) r.q.push(it); else r.q.splice(at, 0, it); // hack, mất peg, top coin giật: đi trước mọi tin thường; // ví tự thêm không phải xếp hàng sau tin smart money
  if (r.q.length > 80) { r.q.sort((a, b) => b.value - a.value); r.dropped += r.q.length - 60; r.q.length = 60; }
  pump(u, r);
}
function pump(u, r) { if (sending && !r.busy) { r.busy = true; sender(u, r).catch(e => log('Gửi tin:', e.message)).finally(() => { r.busy = false; }); } }
// Tin gấp: nhắc lại mỗi phút tới khi chủ bấm Đã xem hoặc dùng bot, nhiều nhất 10 lần
export const SOS = { gap: 60000, max: 10 }; const SOS_KB = [[{ text: '✅ Đã xem', callback_data: 'ok' }]];
function ring(u, r, test = false) { const x = r.sos ||= { n: 0, k: 0, msg: 0, test }; x.n++; x.k = 0; x.test ||= test; if (!x.timer) x.timer = setTimeout(() => again(u, r), SOS.gap); x.timer.unref?.(); }
async function again(u, r) {
  const x = r.sos; if (!x) return; if (S.users[u.id] !== u || u.paused || (!u.away && !x.test)) return hush(u, r); if (++x.k > SOS.max) { x.msg = 0; return hush(u, r); } // hết lượt: để lại lời nhắc cuối cho chủ thấy
  try { const old = x.msg; x.msg = (await tg('sendMessage', { chat_id: u.id, text: `🚨 Còn <b>${x.n}</b> tin gấp bạn chưa xem ở phía trên. (nhắc ${x.k}/${SOS.max})`, parse_mode: 'HTML', reply_markup: { inline_keyboard: SOS_KB } })).message_id; if (old) tg('deleteMessage', { chat_id: u.id, message_id: old }).catch(() => {}); if (r.sos !== x) { tg('deleteMessage', { chat_id: u.id, message_id: x.msg }).catch(() => {}); return; } }
  catch (e) { if (e.code === 403) return hush(u, r); }
  x.timer = setTimeout(() => again(u, r), SOS.gap); x.timer.unref?.();
}
export function hush(u, r = rt(u)) { const x = r.sos; if (!x) return false; r.sos = null; clearTimeout(x.timer); if (x.msg) tg('deleteMessage', { chat_id: u.id, message_id: x.msg }).catch(() => {}); return true; }
const tgLim = limiter(1200); // cả bot tối đa 20 tin/giây, mỗi người 1 tin/giây
async function sender(u, r) {
  r.tok ??= 5; r.tokAt ??= now();
  while (r.q.length && S.users[u.id] === u) {
    const it = r.q.shift(), chat = it.to || u.chat || u.id; let text = it.text;
    if (r.dropped) { text += `\n<i>(đã lược ${r.dropped} tin nhỏ hơn vì quá nhiều tin cùng lúc)</i>`; r.dropped = 0; }
    const kb = it.kb || (it.addr && !it.bare ? [[{ text: '⚙️ Chỉnh ví này', callback_data: 'wx:' + it.addr }, { text: '🔕 Tắt 24h', callback_data: 'mu:' + it.addr }]] : undefined);
    try {
      await tgLim(); const kbd = kb && { inline_keyboard: kb }, sentMsg = await tg('sendMessage', { chat_id: chat, text, disable_notification: !!it.quiet, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kb && { inline_keyboard: kb } });
      u.sent++; save(); it.mark?.(); if (it.sos) ring(u, r, it.test);
      let shown = text, line = Promise.resolve(); const edit = async t => {
        if (t && t !== shown) for (let k = 0; k < 4; k++) try { await tgLim(); await tg('editMessageText', { chat_id: chat, message_id: sentMsg.message_id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kbd }); shown = t; return; }
        catch (e) { if (/not modified|not found|can't be edited/i.test(e.message)) return; if (k === 3) return log('Điền số liệu:', e.message); await sleep(e.wait ? (e.wait + 1) * 1000 : 3000); }
      };
      for (const p of [...it.later, it.slow]) p?.then(t => { line = line.then(() => edit(t)); });
    } catch (e) {
      if (e.wait) { r.q.unshift(it); await sleep((e.wait + 1) * 1000); }
      else if (e.code === 403 || /chat not found/i.test(e.message)) { // chặn bot, hoặc bot bị đuổi khỏi nhóm
        if (u.chat && !it.to) { u.chat = null; r.q.unshift(it); } else { u.paused = true; r.q.length = 0; as(u, rebuild); log('Người dùng', u.id, 'đã chặn bot, tạm dừng'); } save();
      } else { log('Gửi Telegram lỗi:', e.message); if (!e.code) { r.q.unshift(it); await sleep(5000); } }
    }
    if (/^[-@]/.test(String(chat))) { await sleep(3100); continue; } // nhóm/kênh: tối đa 20 tin/phút
    const t = now(); r.tok = Math.min(5, r.tok + (t - r.tokAt) / 1100) - 1; r.tokAt = t; await sleep(r.tok >= 1 ? 60 : Math.max(60, (1 - r.tok) * 1100)); // Telegram cho dồn vài tin liền, lâu dài khoảng 1 tin/giây
  }
}

// ---------------------------------------------------------------------- giá ---
export const pcache = new LRU(20000), llamaLim = limiter(200), dsLim = limiter(SHARED ? 100 : 200);
let known = new Set(); // token có trong danh sách CMC: "mạng:địa chỉ"
const okAge = h => now() - h.t < (h.p ? 120000 : 900000), stale = h => h.p && now() - h.t < (STABLE.has(String(h.sym).toUpperCase()) ? 36e5 : 300000);
export async function getPrices(ck, addrs, fast = false) {
  const c = CHAINS[ck], out = {}, needD = [], needL = [], unsure = new Set();
  for (let a of new Set(addrs.map(lc))) {
    if (c.fix?.[a]) { out[a] = c.fix[a]; continue; }
    const hit = pcache.get(ck + ':' + a);
    if (hit && (okAge(hit) || (fast && stale(hit)))) { out[a] = hit; if (!okAge(hit)) keep(`px${ck}${a}`, 20000, () => getPrices(ck, [a])).catch(() => {}); continue; }
    (known.has(ck + ':' + a) ? needL : needD).push(a);
  }
  const put = (a, o) => { const v = { t: now(), ...o }; pcache.set(ck + ':' + a, v); out[a] = v; };
  for (let i = 0; i < needD.length; i += 30) {
    const part = needD.slice(i, i + 30); let pairs = null, down = false;
    try { if (!fast) await dsLim(); pairs = await http(`https://api.dexscreener.com/tokens/v1/${c.ds}/${part.join(',')}`, {}, fast ? 4000 : 20000); } catch (e) { down = true; log('dexscreener', ck, e.message); }
    const best = {};
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const liq = p.liquidity?.usd || 0, b = lc(p.baseToken?.address), q = lc(p.quoteToken?.address), pu = +p.priceUsd, pn = +p.priceNative;
      if (part.includes(b) && pu > 0 && liq > (best[b]?.liq || 0)) best[b] = { p: pu, sym: p.baseToken.symbol, liq, mc: p.marketCap || p.fdv || 0, cap: p.marketCap || 0 };
      if (part.includes(q) && pu > 0 && pn > 0 && liq > (best[q]?.liq || 0)) best[q] = { p: pu / pn, sym: p.quoteToken.symbol, liq, mc: 0 };
    }
    for (const a of part) if (best[a]?.liq >= 50000) put(a, { ...best[a], sym: cleanSym(best[a].sym) }); else { needL.push(a); if (down) unsure.add(a); }
  }
  for (let i = 0; i < needL.length; i += 60) {
    const part = needL.slice(i, i + 60); let r;
    try { if (!fast) await llamaLim(); r = (await http('https://coins.llama.fi/prices/current/' + part.map(a => `${c.ll}:${a}`).join(','), {}, fast ? 4000 : 20000)).coins; } catch (e) { log('llama', ck, e.message); continue; }
    for (const a of part) {
      const x = r[`${c.ll}:${a}`] || Object.entries(r).find(([k]) => lc(k) === `${c.ll}:${a}`)?.[1];
      if (x && x.price > 0 && (x.confidence ?? 1) >= 0.9) put(a, { p: x.price, sym: cleanSym(x.symbol), dec: x.decimals, liq: Infinity, mc: 0 }); else if (!unsure.has(a)) put(a, { p: 0 }); // DexScreener đang lỗi thì để trống, lát hỏi lại
    }
  }
  return out;
}
const natCache = {};
export async function nativePrice(ck) {
  const id = 'coingecko:' + CHAINS[ck].cg, h = natCache[id];
  if (h && now() - h.t < 120000) return h.p;
  const p = keep('nat', 5000, async () => {
    const ids = [...new Set(Object.values(CHAINS).map(c => 'coingecko:' + c.cg))];
    const r = (await http('https://coins.llama.fi/prices/current/' + ids.join(','))).coins; for (const k of ids) if (r[k]?.price) natCache[k] = { p: r[k].price, t: now() };
  }).catch(e => log('giá coin gốc:', e.message));
  if (!h || now() - h.t > 600000) await p; // có giá trong 10 phút thì dùng luôn, làm mới ngầm
  return natCache[id]?.p || 0;
}

// ------------------------------------- thông số coin ở cuối mỗi tin báo ---
// Giá · FDV · KL 24h · Buy · TXID
const STAT_ID = { USDC: 'usd-coin', USDT: 'tether', DAI: 'dai', USDE: 'ethena-usde', USDS: 'usds', FDUSD: 'first-digital-usd', USD1: 'usd1-wlfi', PYUSD: 'paypal-usd', WBTC: 'wrapped-bitcoin' };
const statSym = x => { const u = String(x).toUpperCase().replace(/^USD₮0?$/, 'USDT').replace(/^(USDC|USDT|DAI)(0|\.E|\.B)$/, '$1').replace(/^USDBC$/, 'USDC').replace(/^(CBBTC|BTCB|UBTC)$/, 'WBTC').replace(/^UETH$/, 'ETH'); return NATIVE.has(u) && /^W(?!BTC)/.test(u) ? u.slice(1) : u; };
const slow = new LRU(500); // kết quả dùng lại trong `ms`; lỗi thì không giữ
const keep = (k, ms, fn) => { const h = slow.get(k); if (h && now() - h.t < ms) return h.p; const p = fn(); slow.set(k, { t: now(), p }); p.catch(() => slow.delete(k)); return p; };
const baseStats = () => keep('cg', 600000, async () => { // coin gốc và stablecoin: một lần gọi cho tất cả
  const id = { ...STAT_ID }; for (const c of Object.values(CHAINS)) id[c.nat.toUpperCase()] ||= c.cg;
  const l = await http('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&per_page=250&ids=' + [...new Set(Object.values(id))].join(',')), by = Object.fromEntries(l.map(x => [x.id, x]));
  return Object.fromEntries(Object.entries(id).filter(([, i]) => by[i]).map(([k, i]) => [k, { fdv: +by[i].fully_diluted_valuation || +by[i].market_cap || 0, vol: +by[i].total_volume || 0 }]));
});
export async function tokenStats(ck, m) { // m: { t: địa chỉ hoặc undefined nếu là coin gốc, sym, p }
  if (!m.t || isBase(m.sym)) { const b = (await baseStats())[statSym(m.sym)]; if (b) return { p: m.p, ...b }; if (!m.t) return { p: m.p }; }
  const l = await keep(`ds${ck}${m.t}`, 60000, async () => { await dsLim(); return http(`https://api.dexscreener.com/tokens/v1/${CHAINS[ck].ds}/${m.t}`); });
  const own = (Array.isArray(l) ? l : []).filter(x => lc(x.baseToken?.address) === m.t), top = [...own].sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  const pr = m.p || +top?.priceUsd || 0, sup = known.has(ck + ':' + m.t) ? S.sup?.[statSym(m.sym)] : 0;
  return { p: pr, fdv: +top?.fdv || +top?.marketCap || (sup || 0) * pr, vol: own.reduce((x, y) => x + (+y.volume?.h24 || 0), 0), cap: +top?.marketCap || 0, liq: +top?.liquidity?.usd || 0 };
}
const hlStats = dex => keep('hl' + dex, 60000, async () => {
  const [m, c] = await info(dex === 'spot' ? { type: 'spotMetaAndAssetCtxs' } : { type: 'metaAndAssetCtxs', ...(dex && { dex }) }, 20);
  return Object.fromEntries(c.map((x, i) => [dex === 'spot' ? x.coin : m.universe[i]?.name, { p: +x.markPx || +x.midPx || 0, vol: +x.dayNtlVlm || 0 }]));
});
export async function hlCoinStats(coin) {
  const spot = !!HL.names[coin] || coin.includes('/'), dex = spot ? 'spot' : coin.includes(':') ? coin.split(':')[0] : '';
  const x = (await hlStats(dex))[coin] || {}; if (dex && !spot) return x; // thị trường phụ (cổ phiếu, vàng...) không có FDV
  let sym = (HL.names[coin] || coin).split('/')[0], k = 1; if (/^k[A-Z]/.test(sym)) { sym = sym.slice(1); k = 1000; }
  sym = sym.replace(/^U(?=(BTC|ETH|SOL)$)/, ''); return { ...x, fdv: (S.sup?.[sym.toUpperCase()] || 0) * (x.p || 0) / k };
}
const JUMPER = (id, t) => `https://jumper.exchange/?toChain=${id}&toToken=${t || ZERO}`;
const UNI = { eth: 'ethereum', base: 'base', arb: 'arbitrum', uni: 'unichain' };
export function buyLinks(ck, t) {
  const l = [], out = t || 'NATIVE'; if (t) for (const b of S.buyBots || []) l.push([b.name, b.url.split('{ca}').join(t)]);
  if (ck === 'sol') { l.length = 0; l.push(['Jupiter', `https://jup.ag/swap/${t ? 'SOL-' + t : 'USDC-SOL'}`]); if (t) l.push(['Raydium', `https://raydium.io/swap/?inputMint=sol&outputMint=${t}`]); return l; }
  if (UNI[ck] && t) l.push(['Uniswap', `https://app.uniswap.org/swap?chain=${UNI[ck]}&inputCurrency=ETH&outputCurrency=${out}`]);
  if (ck === 'bsc' && t) l.push(['PancakeSwap', `https://pancakeswap.finance/swap?chain=bsc&outputCurrency=${out}`]);
  l.push(['Jumper', JUMPER(CHAINS[ck].id, t)]); return l;
}
const lnk = (t, u) => `<a href="${esc(u)}">${esc(t)}</a>`, NA = 'chưa có dữ liệu';
async function stats(get) { // nguồn số liệu chậm hay lỗi thì vẫn gửi tin
  let timer; try { return await Promise.race([get(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('quá lâu')), 15000); })]) || {}; } catch (e) { log('Thông số coin:', e.message); return {}; } finally { clearTimeout(timer); }
}
const within = (p, ms, other) => { let t; return Promise.race([p, new Promise(r => { t = setTimeout(() => r(other), ms); })]).finally(() => clearTimeout(t)); };
const WAITING = '⏳';
// Gửi ngay với những gì đang có, số liệu về sau thì sửa vào chính tin đó
async function twoStep(get, p, make) { const all = stats(get), q = await within(all, 150, null); return q ? [make({ p, ...q }), null] : [make({ p, wait: true }), all.then(x => make({ ...x, p: x.p || p }))]; }
const full = n => (n >= 1e6 ? usd(n).replace(/([BMT])$/, ' $1') : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const facts = (x, f) => `\nGiá: <b>${x.p > 0 ? price(x.p) : x.wait ? WAITING : NA}</b>\nFDV: <b>${x.fdv > 0 ? f(x.fdv) : x.wait ? WAITING : NA}</b>\nKL 24h: <b>${x.vol > 0 ? f(x.vol) : x.wait ? WAITING : NA}</b>${x.safe ? `\nAn toàn: ${esc(x.safe)}` : ''}`;
const buyText = b => b.map(([n, u]) => lnk(n, u)).join(' / ');
export const footer = (get, p, buy, tx, make = x => x) => twoStep(get, p, x => make(`${facts(x, usd)}\nBuy: ${buyText(buy)}\nTXID: ${tx || NA}`));
// Mẫu gọn cho ví cá nhân: TÊN VÍ · MẠNG | ✏️ rồi "Đã gửi: ... Đến: ..."
const isMine = w => w.g.includes('manual');
export async function sendMine(w, net, url, lines, value, get, buy, tx, chart, o = {}) { // o: { p: giá đã biết, re, slow: dòng mới khi tra được nhãn, mark }
  const pen = botName ? ` | <a href="https://t.me/${botName}?start=w_${w.a}">✏️</a>` : '', end = [tx, chart, `Buy with ${buyText(buy)}`].filter(Boolean).join(' · ');
  const [t, later] = await twoStep(get, o.p, x => L => `<b>${lnk(w.label, url)}</b> · ${net}${pen}\n${L.join('\n')}\n${facts(x, full)}\n${end}`);
  let cur = t, L = lines; const swap = l => (l ? cur(L = l) : null), out = []; if (later) out.push(later.then(m => (cur = m)(L))); if (o.re) out.push(o.re.then(swap));
  alert(t(lines), value, w.a, !!botName, out, o.mark, { slow: o.slow?.then(swap), sos: o.sos });
}

// ---------------------------------------------------------------------- RPC ---
const alLim = limiter(120);
// RPC công cộng là máy chủ của người lạ: dữ liệu sai khuôn dạng thì bỏ, không đưa vào tin nhắn
const HASH = /^0x[0-9a-f]{64}$/i, HEX = /^0x[0-9a-f]*$/i;
const okLog = l => l && isAddr(l.address) && Array.isArray(l.topics) && l.topics.every(t => HASH.test(t)) && HEX.test(l.data || '0x') && (!l.transactionHash || HASH.test(l.transactionHash));
export function checkRpc(m, x) {
  const bad = () => { throw new Error('RPC trả dữ liệu sai khuôn dạng'); }; if (x === null || x === undefined) return null;
  if (m === 'eth_getLogs') return Array.isArray(x) ? x.filter(okLog) : bad();
  if (m === 'eth_getTransactionReceipt') { if (!HEX.test(x.blockNumber) || !Array.isArray(x.logs)) bad(); return { ...x, logs: x.logs.filter(okLog) }; }
  if (m === 'eth_getTransactionByHash') return HASH.test(x.hash) && isAddr(x.from) && (!x.to || isAddr(x.to)) ? x : bad();
  if (m === 'eth_getBlockByNumber') return Array.isArray(x.transactions) ? { ...x, transactions: x.transactions.filter(t => HASH.test(t?.hash) && isAddr(t.from)) } : bad();
  return typeof x === 'string' && HEX.test(x) ? x : bad();
}
export const safeRpcUrl = u => { try { const x = new URL(u), h = x.hostname; return x.protocol === 'https:' && !x.username && !x.port && /[a-z]$/i.test(h) && h.includes('.') && !/(^|\.)(localhost|local|internal|lan|home|test|arpa)$/i.test(h); } catch { return false; } };
export class Rpc {
  // Mỗi máy chủ có hai mức nghỉ: until = hỏng hẳn (không trả lời, chặn), lu = chỉ không tra được log. Máy "lite" không bao giờ dùng để tra log
  constructor(ck) {
    this.ck = ck; this.turn = 0; this.top = 0; this.topAt = 0; this.bt = CHAINS[ck].bt; const c = CHAINS[ck];
    const ep = (u, pri, o) => ({ u, range: 200, good: 0, tp: 1000, bad: 0, until: 0, lbad: 0, lu: 0, pri, ...o });
    this.eps = [...(S.extraRpc[ck] || []), ...c.rpc].map((u, i) => ep(u, i)).concat((c.lite || []).map((u, i) => ep(u, 50 + i, { lite: true })));
    if (ALCHEMY && c.al) this.eps.push(ep(`https://${c.al}.g.alchemy.com/v2/${ALCHEMY}`, 99, { range: 10, al: true }));
  }
  list(logs = false) {
    const t = now(), w = e => (logs ? Math.max(e.until, e.lu) : e.until), all = this.eps.filter(e => !e.dead && !(logs && e.lite));
    const ok = all.filter(e => w(e) < t).sort((a, b) => a.bad + (logs ? a.lbad : 0) - b.bad - (logs ? b.lbad : 0) || a.pri - b.pri);
    return ok.length ? ok : all.sort((a, b) => w(a) - w(b)).slice(0, 2); // tất cả đang nghỉ thì vẫn thử hai máy sắp hết hạn nghỉ, không bỏ cuộc
  }
  rest(ep, ms) { if (now() - (ep.hit || 0) > 1000) { ep.bad++; ep.hit = now(); } ep.until = Math.max(ep.until, now() + Math.min(120000, ms * 2 ** Math.min(ep.bad, 5))); } // nhiều lượt gọi cùng hỏng một lúc chỉ tính một lần
  async raw(ep, method, params, timeout = 15000) {
    if (ep.al) await alLim();
    let j;
    try { j = await post(ep.u, { jsonrpc: '2.0', id: 1, method, params }, timeout); }
    catch (e) { ep.err = e.message; if (method === 'eth_getLogs') this.noLogs(ep); else this.rest(ep, e.status === 429 ? 10000 : [401, 402, 403, 404].includes(e.status) ? 60000 : 3000); throw e; }
    if (j.error) { const e = new Error(String(j.error.message || JSON.stringify(j.error)).slice(0, 160)); e.rpc = true; ep.err = e.message; throw e; }
    if (ep.bad && now() - (ep.hit || 0) > 60000) { ep.bad--; ep.hit = now(); }
    return checkRpc(method, j.result);
  }
  noLogs(ep, ms = 8000) { ep.lbad++; ep.lu = now() + Math.min(600000, ms * 2 ** Math.min(ep.lbad, 5)); }
  async check(ep) { if (ep.ok) return true; const id = await this.raw(ep, 'eth_chainId', []); if (Number(id) !== CHAINS[this.ck].id) { ep.dead = true; ep.err = 'sai mạng'; return false; } return ep.ok = true; }
  // Độ cao block: máy nào tụt lại quá 90 giây so với máy nhanh nhất thì bỏ qua, không thì bot tưởng "không có gì mới"
  async height(ep) {
    const h = Number(await this.raw(ep, 'eth_blockNumber', [])), due = this.top + (now() - this.topAt) / 1000 / this.bt;
    if (this.top && now() - this.topAt < 600000 && h < due - 90 / this.bt - 5) { ep.err = 'chậm hơn các máy khác'; ep.until = now() + 300000; throw new Error(ep.err); }
    if (h > this.top || now() - this.topAt >= 600000) { this.top = h; this.topAt = now(); } return h;
  }
  async pick() {
    for (const ep of this.list(true)) try { if (await this.check(ep)) return { ep, head: await this.height(ep) }; } catch (e) { this.err = e.message; if (e.rpc) this.rest(ep, 5000); }
    return null;
  }
  // Việc nhẹ (số dư, độ cao block): xoay vòng các máy, tránh máy đang gánh việc tra log
  async light(busy) {
    const l = this.list().filter((e, i, a) => e !== busy || a.length === 1), k = l.length > 1 ? this.turn++ % l.length : 0;
    for (const ep of [...l.slice(k), ...l.slice(0, k)].slice(0, 4)) try { if (await this.check(ep)) return { ep, head: await this.height(ep) }; } catch (e) { if (e.rpc) this.rest(ep, 5000); }
    return null;
  }
  // Gọi lần lượt các RPC cho tới khi có kết quả khác null
  async call(method, params, prefer) {
    const l = this.list(method === 'eth_getLogs'), i = l.indexOf(prefer); if (i > 0) { l.splice(i, 1); l.unshift(prefer); }
    let last = null, got = 0;
    for (const ep of l.slice(0, 6)) try { if (!await this.check(ep)) continue; const r = await this.raw(ep, method, params); if (r !== null) return r; if (++got >= 4) return null; } catch (e) { last = e; }
    if (got) return null; throw last || new Error('không còn RPC nào sống');
  }
}

// --- Multicall3: lấy số dư coin gốc của hàng trăm ví trong một lần gọi
const MC3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const w32 = n => BigInt(n).toString(16).padStart(64, '0');
export function encBalances(addrs, mc = MC3) {
  const n = addrs.length; let h = '0x252dba42' + w32(32) + w32(n);
  for (let i = 0; i < n; i++) h += w32(n * 32 + i * 160);
  for (const a of addrs) h += pad(mc).slice(2) + w32(64) + w32(36) + '4d2301cc' + pad(a).slice(2) + '0'.repeat(56);
  return h;
}
export function decBalances(ret, n) {
  const d = ret.slice(2), at = o => d.slice(o * 2, o * 2 + 64), N = o => Number(BigInt('0x' + at(o)));
  const arr = N(32), cnt = N(arr); if (cnt !== n) throw new Error('multicall lệch');
  return Array.from({ length: n }, (_, i) => BigInt('0x' + at(arr + 32 + N(arr + 32 + i * 32) + 32)));
}

// Cách gọn hơn Multicall3 khoảng 8 lần: gửi thẳng một đoạn mã nhỏ đọc số dư, mỗi ví chỉ tốn 20 byte gửi và 16 byte nhận.
// Mã chỉ ĐỌC (eth_call), không tạo giao dịch. Mạng/RPC nào không hỗ trợ thì tự quay về Multicall3
const BAL_CODE = '60343803806034604039604001600060405b82811015602f57805160601c3160801b82526014019060100190601156' + '5b506000f3';
export const encCompact = l => '0x' + BAL_CODE + l.map(a => lc(a).slice(2)).join('');
export function decCompact(ret, n) { if (typeof ret !== 'string' || ret.length !== 2 + n * 32) throw new Error('số dư gọn: sai độ dài'); return Array.from({ length: n }, (_, i) => BigInt('0x' + ret.slice(2 + i * 32, 34 + i * 32))); }

// ---------------------------------------------- nghe trực tiếp qua WebSocket ---
// Mạng chính: máy chủ đẩy log của ví về ngay khi có block mới. Vòng quét bên dưới vẫn chạy song song làm lưới an toàn
const LIVE = Object.fromEntries(['eth', 'bsc', 'base', 'arb', 'op', 'poly', 'avax'].map(k => [k, ['publicnode', 'drpc'].map(n => CHAINS[k].rpc.find(u => u.includes(n)).replace('https:', 'wss:'))]));
const RETRY = [1500, 4000, 8000, 15000, 30000, 60000], LIVE_MAX = 2000;
export class Live {
  constructor(sc, mineOnly = false) { this.sc = sc; this.mineOnly = mineOnly; this.urls = mineOnly ? [...LIVE[sc.ck]].reverse() : LIVE[sc.ck]; this.at = 0; sc.lives?.push(this); this.up = 0; this.part = 400; this.jobs = new Map(); this.id = 0; }
  want() { const l = [...walletsOn(this.sc.ck)], p = l.filter(picked); if (this.mineOnly) return p.slice(0, 1000); return p.concat(l.filter(a => !picked(a))).slice(0, LIVE_MAX); }
  async loop() { for (let f = 0; ; f++) { if (!this.want().length) { await sleep(3000); f = 0; continue; } const t = now(); await this.run(); if (now() - t > 120000) f = 0; else this.at++; await sleep(Math.min(300000, 2000 * 2 ** Math.min(f, 8))); } }
  run() {
    return new Promise(res => {
      const ws = new WebSocket(this.urls[this.at % this.urls.length]), pend = new Map(); let done = false, seen = now(), key = '', subs = [], busy = false, tick;
      const end = () => { if (done) return; done = true; clearInterval(tick); clearTimeout(open); this.up = 0; this.ask = null; for (const p of pend.values()) p(null); try { ws.close(); } catch {} res(); };
      const open = setTimeout(end, 15000);
      const ask = (method, params) => new Promise(ok => { const id = ++this.id, t = setTimeout(() => { pend.delete(id); ok(null); }, 15000); pend.set(id, r => { clearTimeout(t); pend.delete(id); ok(r); }); const m = JSON.stringify({ jsonrpc: '2.0', id, method, params }); net.out += m.length; try { ws.send(m); } catch { end(); } });
      const sync = async () => { // danh sách ví đổi (thêm, xoá, tắt mạng) -> đăng ký lại, đăng ký mới xong mới bỏ cái cũ
        if (busy || done) return; const l = this.want(), k = l.join(); if (k === key) return; busy = true; const mine = [];
        try {
          for (let i = 0; i < l.length;) {
            const t = l.slice(i, i + this.part).map(pad), rs = []; for (const topics of [[T_TRANSFER, t], [T_TRANSFER, null, t]]) rs.push(await ask('eth_subscribe', ['logs', { topics }]));
            for (const r of rs) if (typeof r?.result === 'string') mine.push(r.result);
            if (rs.every(r => typeof r?.result === 'string')) i += this.part; else if (done || !rs.every(Boolean) || this.part <= 25) return end(); else this.part = Math.floor(this.part / 2);
          }
          const old = subs; subs = mine; key = k; this.up = l.length; for (const s of old) await ask('eth_unsubscribe', [s]);
        } finally { busy = false; }
      };
      let beat = 0;
      ws.onopen = () => { clearTimeout(open); seen = now(); this.ask = ask; sync(); tick = setInterval(() => { if (now() - seen > 60000) return end(); sync(); if (++beat % 10 === 0) ask('eth_blockNumber', []); }, 2000); };
      ws.onmessage = m => {
        seen = now(); const s = String(m.data); net.in += s.length + 60; let j; try { j = JSON.parse(s); } catch { return; }
        if (j.id && pend.has(j.id)) return pend.get(j.id)(j);
        if (j.method === 'eth_subscription') this.log(j.params?.result);
      };
      ws.onerror = end; ws.onclose = end;
    });
  }
  log(l) {
    const sc = this.sc; if (!okLog(l) || l.removed || !l.transactionHash || l.topics.length !== 3 || !l.data || l.data === '0x' || skipLog(sc.c, lc(l.address))) return;
    const v = BigInt(l.data.slice(0, 66)), mine = walletsOn(sc.ck); if (!v) return;
    for (const a of new Set([unpad(l.topics[1]), unpad(l.topics[2])])) if (mine.has(a)) {
      const k = l.transactionHash + a; if (sc.seen.has(k)) continue; const j = this.jobs.get(k) || { h: l.transactionHash, a, l: [], b: Number(l.blockNumber) }; j.l.push([lc(l.address), v, unpad(l.topics[1]) === ZERO]); this.jobs.set(k, j);
    }
    if (this.jobs.size && !sc.born.has(l.transactionHash)) sc.born.set(l.transactionHash, { seen: now(), b: Number(l.blockNumber), at: Number(l.blockTimestamp || 0) * 1000 });
    if (this.jobs.size && !this.timer) this.timer = setTimeout(() => { this.timer = null; const js = [...this.jobs.values()]; this.jobs.clear(); sc.handle(js, sc.ep, 0, true).catch(e => log(sc.ck, 'nghe trực tiếp:', e.message)); }, 40); // gom các log của cùng một giao dịch
  }
}

// --------------------------------------------------------- quét một mạng EVM ---
const picked = a => (W.get(a) || []).some(u => rt(u).W.get(a)?.g.some(g => g === 'manual' || g === 'founder'));
export class Scanner {
  constructor(ck) { this.ck = ck; this.c = CHAINS[ck]; this.rpc = new Rpc(ck); this.last = 0; this.bal = new Map(); this.balBlock = 0; this.seen = new LRU(20000); this.okAt = 0; this.err = 'chưa quét'; this.skipped = 0; this.calls = 0; this.took = 0; this.lost = 0; this.wait = 0; this.live = null; this.lives = []; this.born = new LRU(500); this.lag = []; }
  every() { return (this.c.every || (this.live?.up >= walletsOn(this.ck).size ? 45 : 20)) * 1000; } // đang nghe trực tiếp đủ ví thì vòng quét chỉ còn là lưới an toàn
  async loop() {
    await sleep(Math.random() * 8000);
    for (;;) {
      const t = now(); this.calls = 0;
      if (walletsOn(this.ck).size) try { await this.cycle(); this.okAt = now(); this.err = ''; } catch (e) { this.err = e.message; }
      this.took = Math.max(this.every() * (this.c.every ? net.f : Math.sqrt(net.f)), this.calls * 700); // nhiều ví thì tự giãn nhịp để không bị RPC chặn
      await sleep(Math.max(1500, this.took - (now() - t)));
    }
  }
  async cycle() { // máy này hỏng thì đổi máy khác ngay trong vòng quét, không chờ vòng sau
    let last; for (let i = 0; i < 4; i++) try { return await this.once(); } catch (e) { last = e; }
    throw last;
  }
  // Nhiều mạng đã đổi tốc độ ra block (Base, BNB...) nên tự đo, không tin con số ghi sẵn
  async pace(ep, head) {
    if (now() - (this.paceAt || 0) < 6 * 36e5) return; this.paceAt = now() - 5.9 * 36e5;
    try { const t = async n => Number((await this.rpc.raw(ep, 'eth_getBlockByNumber', [hex(n), false])).timestamp), n = 500, d = (await t(head - 2) - await t(head - 2 - n)) / n; if (d >= 0.02 && d <= 60) { this.rpc.bt = d; this.paceAt = now(); } } catch {}
  }
  async once() {
    const p = await this.rpc.pick(); if (!p) throw new Error('mọi RPC đang lỗi: ' + (this.rpc.err || ''));
    const { ep, head } = p; await this.pace(ep, head); const bt = this.rpc.bt, to = head - Math.max(1, Math.min(20, Math.ceil(2 / bt)));
    this.ep = ep; if (!this.last) { this.last = this.start = to; await this.balances(ep, to, true); return; }
    if (to <= this.last) return;
    const maxBack = Math.ceil(600 / bt); // tối đa bù lại 10 phút
    if (to - this.last > maxBack) { this.skipped += to - this.last - maxBack; this.last = to - maxBack; this.balBlock = 0; }
    const mine = walletsOn(this.ck), jobs = new Map();
    // Mạng phụ: ví bot tự tìm mà không có đồng nào trên mạng đó thì bỏ qua cho nhẹ. Ví tự thêm và founder luôn được quét đủ
    const all = !this.c.every || this.c.noNat || this.natErr || !this.bal.size, addrs = all ? [...mine] : [...mine].filter(a => this.bal.get(a) !== 0n || picked(a));
    let from = Math.max(1, Math.min(this.last, this.start || 0), this.last - Math.max(2, Math.ceil(30 / bt))); // quét chồng 30 giây: RPC công cộng gồm nhiều máy, máy chậm trả về rỗng mà không báo lỗi
    while (addrs.length && from <= to) {
      const end = Math.min(to, from + ep.range - 1);
      try {
        const logs = await this.logs(ep, from, end, addrs); if (!ep.al && ep.range < 200 && ++ep.good >= 60) { ep.good = 0; ep.range = Math.min(200, ep.range * 2); }
        for (const l of logs) {
          if (l.topics?.length !== 3 || !l.data || l.data === '0x' || skipLog(this.c, lc(l.address))) continue;
          const v = BigInt(l.data.slice(0, 66)); if (!v) continue;
          for (const a of new Set([unpad(l.topics[1]), unpad(l.topics[2])])) if (mine.has(a)) {
            const k = l.transactionHash + a; if (this.seen.has(k)) continue;
            const j = jobs.get(k) || { h: l.transactionHash, a, l: [], b: Number(l.blockNumber) }; j.l.push([lc(l.address), v, unpad(l.topics[1]) === ZERO]); jobs.set(k, j);
          }
        }
        from = end + 1;
      } catch (e) {
        if (ep.tp > 100 && (e.status === 413 || (e.rpc && /topic|param|payload|body|request size|too many addr/i.test(e.message)))) { ep.tp = Math.floor(ep.tp / 2); ep.until = 0; ep.lu = 0; ep.lbad = 0; continue; }
        if (e.rpc && !/rate|per (second|minute)|capacity|throttl|too many requests/i.test(e.message) && /range|limit|too (many|large)|exceed|more than|block/i.test(e.message) && ep.range > 5 && end > from) { ep.good = 0; ep.range = Math.max(5, Math.floor(Math.min(ep.range, end - from + 1) / 2)); if (ep.range < 10 && !ep.al && this.rpc.list(true).length > 1) { ep.range = 40; this.rpc.noLogs(ep, 60000); throw e; } continue; } // máy chỉ cho tra vài block một lần thì để dành
        if (e.rpc) this.rpc.noLogs(ep); throw e;
      }
    }
    ep.lbad = 0;
    await this.balances(ep, to, false);
    this.last = to;
    await this.handle([...jobs.values()], ep);
  }
  async logs(ep, a, b, addrs) {
    const out = [];
    for (let i = 0; i < addrs.length; i += ep.tp) {
      const t = addrs.slice(i, i + ep.tp).map(pad), base = { fromBlock: hex(a), toBlock: hex(b) };
      for (const topics of [[T_TRANSFER, t], [T_TRANSFER, null, t]]) { this.calls++; for (const l of await this.rpc.raw(ep, 'eth_getLogs', [{ ...base, topics }], 25000) || []) out.push(l); }
    }
    return out;
  }
  async balAt(ep, addrs, block) {
    if (!this.c.mc && ep.compact !== false) {
      try { const v = decCompact(await this.rpc.raw(ep, 'eth_call', [{ data: encCompact(addrs) }, hex(block)]), addrs.length); ep.compact = true; return v; }
      catch (e) { if (e.status === 429 || ep.compact) throw e; }
      const v = await this.balOld(ep, addrs, block); ep.compact = false; ep.until = 0; return v; // cách cũ chạy được thì từ nay dùng cách cũ
    }
    return this.balOld(ep, addrs, block);
  }
  async balOld(ep, addrs, block) { if (addrs.length > 300) { const o = []; for (let i = 0; i < addrs.length; i += 300) o.push(...await this.balOld(ep, addrs.slice(i, i + 300), block)); return o; } return decBalances(await this.rpc.raw(ep, 'eth_call', [{ to: this.c.mc || MC3, data: encBalances(addrs, this.c.mc) }, hex(block)]), addrs.length); }
  // Chuyển ETH/BNB... không sinh log, nên so số dư hai lần quét rồi dò đúng block có thay đổi
  async balances(ep, block, first) {
    if (this.c.noNat) return; if (this.c.lite) { const p = await this.rpc.light(ep); if (p && p.head >= block) ep = p.ep; }
    const addrs = [...walletsOn(this.ck)], px = await nativePrice(this.ck); const cur = new Map();
    try { for (let i = 0; i < addrs.length; i += 1000) { this.calls++; const part = addrs.slice(i, i + 1000), v = await this.balAt(ep, part, block); part.forEach((a, k) => cur.set(a, v[k])); } }
    catch (e) { this.natErr = e.message; return; }
    this.natErr = '';
    const prevB = this.balBlock, prev = this.bal; this.bal = cur; this.balBlock = block;
    if (first || !prevB || !px) return;
    const ch = [];
    for (const [a, v] of cur) { const o = prev.get(a); if (o === undefined || o === v) continue; const u = Math.abs(Number(v - o)) / 1e18 * px; if (u >= Math.max(1, minAll(a, this.ck))) ch.push({ a, o, v, u }); }
    ch.sort((x, y) => y.u - x.u);
    for (const x of ch.slice(0, 40)) await this.find(ep, x, prevB, block);
  }
  async find(ep, x, lo, hi, n = 0) {
    try { await this.locate(ep, x, lo, hi, n); } catch (e) {
      if (n >= 3) { log(this.ck, 'không dò được giao dịch coin gốc, báo theo số dư:', e.message); return this.internal(x.a, hi, x.v - x.o, true).catch(() => { this.lost++; }); } // máy chủ đã xoá dữ liệu block cũ
      this.later(n, async () => this.find((await this.rpc.light())?.ep || ep, x, lo, hi, n + 1));
    }
  }
  later(n, fn) { this.wait++; setTimeout(() => { this.wait--; fn().catch(e => log(this.ck, 'thử lại:', e.message)); }, RETRY[n]).unref(); }
  // Ví tự thêm và founder: xem số dư coin gốc dày hơn hẳn các ví khác
  async fast() {
    const a = [...walletsOn(this.ck)].filter(picked); if (!a.length || !this.ep || this.c.noNat) return a.length;
    const px = await nativePrice(this.ck), p = await this.rpc.light(this.ep); if (!p || !px) return a.length; const ep = p.ep, block = p.head - 1; if (block <= (this.fb || 0)) return a.length;
    const cur = new Map(); for (let i = 0; i < a.length; i += 1000) { const l = a.slice(i, i + 1000), v = await this.balAt(ep, l, block); l.forEach((x, k) => cur.set(x, v[k])); }
    const prev = this.fbal || new Map(), lo = this.fb; this.fbal = cur; this.fb = block;
    for (const [x, v] of cur) { const o = prev.get(x); if (o === undefined || o === v) continue; const u = Math.abs(Number(v - o)) / 1e18 * px; if (u >= Math.max(1, minAll(x, this.ck))) await this.find(ep, { a: x, o, v, u }, lo, block); }
    return a.length;
  }
  async fastLoop() { for (;;) { let n = 0; try { n = await this.fast(); } catch {} await sleep(Math.max(3000, 24000 / this.rpc.eps.filter(e => !e.dead).length) * net.f * Math.max(1, n / 200)); } }
  async locate(ep, x, lo, hi, n = 0) {
    let base = x.o;
    for (let round = 0; round < 3 && lo < hi; round++) {
      let l = lo, h = hi;
      while (h - l > 1) { const m = (l + h) >> 1; ((await this.balAt(ep, [x.a], m))[0] === base ? l = m : h = m); }
      const at = (await this.balAt(ep, [x.a], h))[0];
      const big = (at > base ? at - base : base - at) * 2n >= (x.v > x.o ? x.v - x.o : x.o - x.v);
      if (big) {
        const blk = await this.rpc.call('eth_getBlockByNumber', [hex(h), true], ep);
        const t = (blk?.transactions || []).filter(t => lc(t.from) === x.a || (lc(t.to) === x.a && BigInt(t.value) > 0n));
        if (t.length) for (const q of t.slice(0, 5)) await this.tx(x.a, q.hash, ep, n);
        else await this.internal(x.a, h, at - base);
        return;
      }
      base = at; lo = h;
    }
  }
  async internal(a, block, delta, vague = false) { // hợp đồng (multisig, cầu nối...) chuyển coin gốc, không có giao dịch trực tiếp
    const k = 'int' + a + block; if (!W.has(a) || this.seen.has(k)) return; this.seen.set(k, 1);
    const amt = Number(delta) / 1e18, v = Math.abs(amt) * await nativePrice(this.ck);
    if (v < Math.max(1, minAll(a, this.ck))) return; // đứng yên hoặc phí gas lẻ, dù mức báo đặt 0$
    if (!vague && await this.nftIn(a, block)) return; // tiền từ mua bán NFT
    watchers(a, this.ck, w => v >= minFor(w, 'evm') && evOn(w, 'transfer') && (isMine(w) || !isOff(this.c.nat)) && this.send(w, `${amt > 0 ? '📥 NHẬN' : '📤 CHUYỂN ĐI'} ${vague ? '(theo số dư ví)' : 'qua hợp đồng'}`, [`💵 ${num(Math.abs(amt))} ${this.c.nat} ≈ <b>${usd(v)}</b>`], v, null, { sym: this.c.nat, p: v / Math.abs(amt), nat: true }, block, `${amt > 0 ? 'Đã nhận' : 'Đã gửi'}: ${full2(Math.abs(amt))} ${this.c.nat} (~${usd(v)}) ${vague ? '(theo số dư ví, chưa rõ giao dịch)' : 'qua hợp đồng'}`)?.catch(e => log('Gửi báo:', e.message)));
  }
  async nftIn(a, block) {
    const b = { fromBlock: hex(block), toBlock: hex(block) }, t = pad(a);
    const q = [[T_TRANSFER, t], [T_TRANSFER, null, t], [T_1155, null, t], [T_1155, null, null, t]];
    try { const r = await Promise.all(q.map(topics => this.rpc.call('eth_getLogs', [{ ...b, topics }]))); return r.some(l => (l || []).some(x => x.topics.length === 4)); } catch { return false; }
  }
  async handle(jobs, ep, n = 0, live = false) {
    if (!jobs.length) return;
    if (live && !n) { const own = jobs.filter(j => picked(j.a)); jobs = jobs.filter(j => !own.includes(j)); for (const j of own) this.tx(j.a, j.h, ep).catch(() => this.again(j, 0)); if (!jobs.length) return; }
    const px = await getPrices(this.ck, jobs.flatMap(j => j.l.map(x => x[0])), live);
    // Lọc rác trước: chỉ xét giao dịch có ít nhất một token có giá thật và đủ lớn
    const good = [];
    for (const j of jobs) {
      if (!W.has(j.a) || this.seen.has(j.h + j.a)) continue; let best = 0;
      let mm = 0; for (const [t, v] of j.l) { const p = px[t]; if (p?.p) { const u = await this.val(t, v, p); best = Math.max(best, u); if (!isBase(p.sym || '')) mm = Math.max(mm, u); } }
      if (!best && isMM(j.a)) for (const [t, , mint] of j.l) if (mint && !px[t]?.p && await this.optInfo(t)) best = Infinity; // MM được phát token quyền mua: token này không có giá
      if (best >= Math.min(minAll(j.a, this.ck), noteMin(j.a)) * 0.5 || (mm >= MM_SEEN && isMM(j.a))) good.push({ ...j, best }); else if (n < 3 && j.l.some(x => !px[x[0]])) this.again(j, n); else if (!live) this.seen.set(j.h + j.a, 1); // nguồn giá đang lỗi -> chưa được coi là rác
    }
    good.sort((a, b) => b.best - a.best);
    for (let i = 0; i < Math.min(good.length, 400); i += 4) await Promise.all(good.slice(i, i + 4).map(j => this.tx(j.a, j.h, ep, n).catch(() => this.again(j, n))));
  }
  // RPC chưa có biên nhận, nguồn giá lỗi...: thử lại 6 lần trong khoảng 2 phút chứ không bỏ luôn
  again(j, n) {
    const k = j.h + j.a; if (this.seen.has(k)) return; const q = this.redo ||= new Set(); if (n === 0 && q.has(k)) return;
    if (n >= RETRY.length || q.size > 500) { q.delete(k); this.lost++; log(this.ck, 'bỏ lỡ giao dịch', j.h.slice(0, 12)); return; }
    q.add(k); this.later(n, async () => { if (this.seen.has(k)) return q.delete(k); await this.handle([j], this.ep, n + 1); if (this.seen.has(k) || !W.has(j.a)) q.delete(k); });
  }
  async dec(t, p) {
    if (p.dec !== undefined && p.dec !== null) return p.dec;
    const k = 'd:' + this.ck + t; if (meta.has(k)) return p.dec = meta.get(k);
    const r = await this.rpc.call('eth_call', [{ to: t, data: '0x313ce567' }, 'latest']); const d = r && r !== '0x' ? Number(BigInt(r.slice(0, 66))) : 18;
    meta.set(k, d); return p.dec = d;
  }
  async val(t, v, p) {
    try {
      const u = Number(v) / 10 ** await this.dec(t, p) * p.p; if (!(u > p.liq * 3)) return u;
      // Số tiền lớn hơn hẳn thanh khoản: có thể là coin rác, cũng có thể là USDT... mà nguồn giá chỉ thấy một pool nhỏ -> hỏi nguồn thứ hai
      if (p.real === undefined) { await llamaLim(); const id = `${this.c.ll}:${t}`, x = (await http('https://coins.llama.fi/prices/current/' + id)).coins?.[id]; p.real = !!(x?.price > 0 && (x.confidence ?? 0) >= 0.9 && Math.abs(x.price / p.p - 1) < 0.2); }
      return p.real ? u : 0;
    } catch { return 0; }
  }
  // Đọc trọn một giao dịch: ví này mất gì, được gì -> xếp loại
  async tx(a, h, ep, n = 0) {
    const k = h + a; if (this.seen.has(k)) return; this.seen.set(k, 1);
    if (!W.has(a)) return;
    let d; try { d = await this.read(a, h, ep, n); } catch (e) { this.seen.delete(k); throw e; } // chưa đọc được thì chưa coi là đã xử lý
    if (d) await settle(this, a, h, d);
  }
  // Hỏi cùng lúc đường WebSocket (chính máy vừa báo log) và RPC thường, ai có trước dùng trước; chưa có thì hỏi lại dày
  async fetch1(method, h, ep, n) {
    for (const d of n ? [0] : [0, 150, 250, 400, 700, 1000]) {
      if (d) await sleep(d); const l = [this.rpc.call(method, [h], ep)]; for (const v of this.lives) if (v.ask) l.push(v.ask(method, [h]).then(j => checkRpc(method, j?.result)));
      const r = await new Promise((ok, no) => { let left = l.length, err = null; for (const p of l) p.then(x => { if (x) ok(x); else if (!--left) ok(null); }, e => { err = e; if (!--left) no(err); }); }).catch(e => { if (n || d === 1000) throw e; return null; });
      if (r) return r;
    }
    return null;
  }
  // Độ trễ thật: từ lúc block ra đời đến lúc Telegram nhận tin
  timing(h) {
    const t = this.born.get(h); if (!t) return; this.born.delete(h); const got = now();
    (t.at ? Promise.resolve(t.at) : this.rpc.light().then(p => this.rpc.raw(p.ep, 'eth_getBlockByNumber', [hex(t.b), false])).then(b => Number(b.timestamp) * 1000)).then(at => { const d = (got - at) / 1000; if (d >= 0 && d < 300) { this.lag.push([d, (got - t.seen) / 1000]); if (this.lag.length > 20) this.lag.shift(); } }).catch(() => {});
  }
  async read(a, h, ep, n, w = null) { // w: đang giải thích cho người dùng, ghi lý do bỏ qua vào w.r
    const lim = w ? 0 : Math.min(minAll(a, this.ck), noteMin(a), isMM(a) ? MM_SEEN : Infinity), no = x => { if (w) w.r = x; };
    const [tx, rc] = await Promise.all([this.fetch1('eth_getTransactionByHash', h, ep, n), this.fetch1('eth_getTransactionReceipt', h, ep, n)]);
    if (!tx || !rc) throw new Error('chưa có biên nhận');
    if (rc.status === '0x0') return no('Giao dịch này thất bại trên chuỗi, tiền không đi đâu cả.');
    const own = lc(tx.from) === a, flow = new Map(); let nft = false, nftMove = false;
    const lp = (rc.logs || []).some(l => T_LP.has(l.topics?.[0]) || T_LPX.has(l.topics?.[0]));
    for (const l of rc.logs || []) if (T_1155.includes(l.topics?.[0]) && l.topics.length === 4 && (unpad(l.topics[2]) === a || unpad(l.topics[3]) === a)) nftMove = true;
    for (const l of rc.logs || []) {
      if (l.topics?.[0] !== T_TRANSFER || skipLog(this.c, lc(l.address))) continue;
      if (l.topics.length === 4) { if (unpad(l.topics[1]) === a || unpad(l.topics[2]) === a) nftMove = true; if (unpad(l.topics[1]) === ZERO && unpad(l.topics[2]) === a) nft = true; continue; }
      if (l.topics.length !== 3 || !l.data || l.data === '0x') continue;
      const f = unpad(l.topics[1]), t = unpad(l.topics[2]); if (f === t || (f !== a && t !== a)) continue;
      const v = BigInt(l.data.slice(0, 66)), o = flow.get(lc(l.address)) || { d: 0n, peer: {} };
      o.d += t === a ? v : -v; const peer = t === a ? f : t; o.peer[peer] = (o.peer[peer] || 0n) + v; flow.set(lc(l.address), o);
    }
    // Đổi ETH <-> WETH chỉ sinh sự kiện Deposit/Withdrawal, không có Transfer
    for (const l of rc.logs || []) if ((l.topics?.[0] === T_WRAP || l.topics?.[0] === T_UNWRAP) && l.topics.length === 2 && unpad(l.topics[1]) === a) {
      const t = lc(l.address), o = flow.get(t) || { d: 0n, peer: {} }; if (o.peer[ZERO]) continue;
      const v = BigInt(l.data.slice(0, 66)); o.d += l.topics[0] === T_WRAP ? v : -v; o.peer[t] = v; flow.set(t, o);
    }
    const plain = own && /^0xa9059cbb/.test(tx.input || tx.data || '') && !BigInt(tx.value || 0); // lệnh chuyển token thường: không đụng tới coin gốc, khỏi hỏi số dư
    let [natPx, nd, px] = await Promise.all([nativePrice(this.ck), this.c.noNat || plain ? 0 : this.nativeDelta(a, tx, rc, own, ep), getPrices(this.ck, [...flow.keys()], true)]); const ins = [], outs = []; if (n < 3 && (!natPx && Math.abs(nd) > 1e-6 || [...flow.keys()].some(t => !px[t]))) throw new Error('nguồn giá đang lỗi');
    if (this.c.dual && nd) for (const [t, o] of flow) { // USDT0 vừa là coin gốc vừa là token -> chỉ tính một lần
      const q = px[t]; if (!q?.p || !/USD/i.test(q.sym)) continue; const amt = Number(o.d) / 10 ** await this.dec(t, q);
      if (Math.abs(amt - nd) <= Math.max(1, Math.abs(nd) * 0.01)) { nd = 0; break; }
    }
    if (Math.abs(nd) * natPx >= 1) (nd > 0 ? ins : outs).push({ sym: this.c.nat, amt: Math.abs(nd), usd: Math.abs(nd) * natPx, p: natPx, nat: true, peer: nd > 0 ? lc(tx.from) : lc(tx.to) });
    for (const [t, o] of flow) {
      if (!o.d) continue; const p = px[t]; const un = !p?.p && !own; if (un && !(o.peer[ZERO] && (o.d < 0n || isMM(a) || w?.opt))) continue; // token rác tự bay vào ví; token được phát hoặc bị đốt thì giữ lại xem có phải quyền mua không
      const abs = o.d > 0n ? o.d : -o.d, peer = Object.entries(o.peer).sort((x, y) => (y[1] > x[1] ? 1 : -1))[0][0];
      const q = p || { p: 0 }; let sym = q.sym || await this.symbol(t); let d = 18; try { d = await this.dec(t, q); } catch {}
      (o.d > 0n ? ins : outs).push({ t, sym, amt: Number(abs) / 10 ** d, usd: q.p ? await this.val(t, abs, q) : 0, p: q.p, mc: q.mc, liq: q.liq, cap: q.cap, peer, un });
    }
    const opt = await this.optOf(rc, ins, outs); if (!opt) for (const l of [ins, outs]) for (let i = l.length; i--;) if (l[i].un) l.splice(i, 1);
    // Có NFT ra/vào ví: chỉ giữ khi là vị thế LP, khoá token nhận NFT (veToken) hoặc cùng giao dịch có swap token thật
    if (nftMove && !lp) { const lock = nft && outs.some(x => !isBase(x.sym)), swap = ins.some(x => !isBase(x.sym)) && outs.length; if (!lock && !swap) return no('Đây là giao dịch NFT, bot không theo dõi NFT.'); }
    const sum = l => l.reduce((s, x) => s + x.usd, 0), so = sum(outs), si = sum(ins);
    if (!ins.length && !outs.length) return no('Không có coin nào có giá ra hoặc vào ví này. Thường là token rác, coin chưa có giá, hoặc số tiền dưới 1$.');
    let value = Math.max(so, si); if (so && si && Math.max(so, si) > 5 * Math.min(so, si)) value = Math.min(so, si); // giá lệch vô lý -> lấy bên nhỏ
    if (opt) value = opt.value; const lpm = opt ? null : lpOf(rc.logs || [], a, ins, outs, own);
    if (value < lim || (value < 0.01 && !own)) return no('Coin chưa có giá đáng tin, hoặc số tiền quá nhỏ, nên bot coi là token rác.'); // mức báo 0$: token rác, bụi người lạ gửi vào vẫn bỏ
    if (!w && this.ck === 'arb' && !(ins.length && outs.length)) { const l = outs.length ? outs : ins; if ([...l].sort((x, y) => y.usd - x.usd)[0].peer === HL_BRIDGE) { hlAct.set(a, { t: now(), on: true }); if (hlDup(a, !!outs.length, value)) return; } }
    return { tx, ins, outs, value, nft, own, opt, lpm };
  }
  async nativeDelta(a, tx, rc, own, ep) {
    const val = Number(BigInt(tx.value || 0)) / 1e18;
    try {
      const b = Number(rc.blockNumber), [x, y] = await Promise.all([this.balAt(ep, [a], b), this.balAt(ep, [a], b - 1)]);
      const fee = own ? BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice || tx.gasPrice || 0) + BigInt(rc.l1Fee || 0) : 0n;
      return Number(x[0] - y[0] + fee) / 1e18;
    } catch { return own ? -val : lc(tx.to) === a ? val : 0; }
  }
  // Token quyền mua kiểu MYSO: hợp đồng escrow giữ coin cũng chính là token quyền mua, hỏi thẳng được giá mua và hạn
  async optInfo(t) {
    const k = 'o:' + this.ck + t; if (meta.has(k)) return meta.get(k); let r = null;
    for (const ep of this.rpc.list().slice(0, 4)) try { r = await this.rpc.raw(ep, 'eth_call', [{ to: t, data: '0x2844e1e0' }, 'latest'], 8000); break; } catch (e) { if (e.rpc && /revert|invalid opcode|out of gas|execution/i.test(e.message)) { r = '0x'; break; } }
    if (r === null) return null; let f = null; const w = i => r.slice(2 + i * 64, 66 + i * 64);
    if (r.length >= 2 + 11 * 64) { const u = '0x' + w(0).slice(24), q = '0x' + w(2).slice(24), exp = Number(BigInt('0x' + w(1))); if (/^0{24}/.test(w(0)) && /^0{24}/.test(w(2)) && u !== ZERO && q !== ZERO && u !== q && exp > 16e8 && exp < 4e9 && BigInt('0x' + w(4))) f = { u, q, exp: exp * 1000, raw: BigInt('0x' + w(5)) }; }
    if (f) f.K = Number(f.raw) / 10 ** await this.dec(f.q, {}); if (f && !(f.K > 0)) return null; meta.set(k, f); return f; // giá mua ghi sau khi khớp nên chưa có thì chưa nhớ
  }
  async count(to, data, d) { try { const r = await this.rpc.call('eth_call', [{ to, data }, 'latest']); return r && r.length >= 66 ? Number(BigInt(r.slice(0, 66))) / 10 ** d : null; } catch { return null; } }
  // Giao dịch này có phải là nhận / thực hiện quyền mua, mượn coin từ escrow... không
  async optOf(rc, ins, outs) {
    for (const [x, s] of [...outs.map(x => [x, -1]), ...ins.map(x => [x, 1])]) {
      if (!x.t || x.p || x.peer !== ZERO) continue; const f = await this.optInfo(x.t).catch(() => null);
      if (!f) { // loại quyền khác: đốt đúng N token quyền, trả tiền, nhận đúng N coin
        if (s > 0) continue; const same = l => l.find(y => y !== x && y.t && y.p && !isBase(y.sym) && y.peer !== ZERO && Math.abs(y.amt / x.amt - 1) < 1e-4), cash = l => l.find(y => isBase(y.sym) && y.peer !== ZERO && y.usd >= 1);
        const c = same(ins), p = same(outs), k = c && cash(outs) ? 'ex' : p && cash(ins) ? 'put' : ''; if (!k) continue; const u = c || p, pay = cash(c ? outs : ins);
        return { k, guess: true, opt: x.t, osym: x.sym, od: x.amt, u, amt: x.amt, K: pay.usd / x.amt, pay, esc: u.peer, value: u.usd };
      }
      const mv = (t, dir) => (rc.logs || []).reduce((n, l) => (l.topics?.[0] === T_TRANSFER && l.topics.length === 3 && lc(l.address) === t && unpad(l.topics[dir]) === x.t && l.data?.length >= 66 ? n + BigInt(l.data.slice(0, 66)) : n), 0n);
      const uOut = mv(f.u, 1), uIn = mv(f.u, 2), px = (await getPrices(this.ck, [f.u, f.q], true)), q = px[f.u] || { p: 0 }, dec = await this.dec(f.u, q), pay = [...outs, ...ins].find(y => y.t === f.q);
      let k; if (s < 0) k = !uOut ? '' : mv(f.q, 2) ? 'bor' : pay ? 'ex' : ins.find(y => y.t === f.u && Math.abs(y.amt / x.amt - 1) < 1e-6) ? 'red' : 'cl'; else k = uIn && mv(f.q, 1) ? 'rep' : 'gr';
      if (!k || (k === 'gr' && !(await this.count(f.u, '0x70a08231' + pad(x.t).slice(2), dec) >= x.amt * 0.5))) continue; // escrow không giữ coin thật -> token giả gửi vào để đánh lừa
      const value = x.amt * (q.p || 0);
      return { k, opt: x.t, osym: x.sym, u: { t: f.u, sym: q.sym || await this.symbol(f.u), p: q.p, liq: q.liq, cap: q.cap }, amt: x.amt, K: f.K * (px[f.q]?.p || 1), exp: f.exp, pay, esc: x.t, value };
    }
    return null;
  }
  async symbol(t) {
    const k = 's:' + this.ck + t; if (meta.has(k)) return meta.get(k); let s = '?';
    try { const r = await this.rpc.call('eth_call', [{ to: t, data: '0x95d89b41' }, 'latest']), b = Buffer.from(r.slice(2), 'hex'); s = b.length > 64 ? b.subarray(64, 64 + Number(BigInt('0x' + b.subarray(32, 64).toString('hex')))).toString() : b.toString().replace(/\0/g, ''); } catch {}
    s = cleanSym(s); meta.set(k, s); return s;
  }
  async report(w, tx, ins, outs, value, nft, own, h, d = {}) {
    const top = l => [...l].sort((x, y) => y.usd - x.usd)[0], sel = (tx.input || tx.data || '0x').slice(0, 10), o = top(outs), i = top(ins);
    const leg = l => [...l].sort((x, y) => y.usd - x.usd).slice(0, 3).map(x => `${num(x.amt)} <b>${esc(x.sym)}</b>${x.usd ? ` (${usd(x.usd)})` : ''}`).join(' + ');
    let ev, title, lines = [], focus = null, mine = '', re = null, slow = null;
    const short1 = l => [...l].sort((x, y) => y.usd - x.usd).slice(0, 3).map(x => `${full2(x.amt)} ${x.t ? lnk(x.sym, `https://dexscreener.com/${this.c.ds}/${x.t}`) : esc(x.sym)}${x.usd ? ` (~${usd(x.usd)})` : ''}`).join(' + ');
    if (d.opt) { ev = 'opt'; focus = d.opt.u; ({ title, lines, mine } = await optText(this, d.opt, short1)); }
    else if (d.lpm) {
      ev = 'lp'; const l = d.lpm.k === 'add' ? outs : ins; focus = d.lpm.m; if (mmOnly(w) && !me().mmAll && isBase(focus.sym)) return; // MM thêm rút cặp ETH/USDC... cả ngày
      ({ title, lines, mine } = lpText(d.lpm, leg(l), short1(l), value));
    } else if (ins.length && outs.length) {
      const nm = s => s.sym.toUpperCase().replace(/^W/, '');
      if (outs.length === 1 && ins.length === 1 && nm(o) === nm(i) && NATIVE.has(o.sym.toUpperCase())) return; // ETH <-> WETH
      const mint = !i.nat && i.peer === ZERO, burn = !o.nat && o.peer === ZERO;
      if (mint && !burn) { ev = 'stake'; title = nft || !SEL_STAKE.has(sel) && !LST.test(i.sym) ? '🌾 GỬI VÀO GIAO THỨC / LP' : '🥩 STAKING / GỬI LÃI'; }
      else if (burn && !mint) { ev = 'stake'; title = '🔓 UNSTAKE / RÚT KHỎI GIAO THỨC'; }
      else if (isBase(o.sym) && !isBase(i.sym)) { ev = 'buy'; title = `🟢 MUA ${esc(i.sym)}`; focus = i; }
      else if (isBase(i.sym) && !isBase(o.sym)) { ev = 'sell'; title = `🔴 BÁN ${esc(o.sym)}`; focus = o; }
      else { ev = 'swap'; title = `🔄 SWAP ${esc(o.sym)} → ${esc(i.sym)}`; focus = i; }
      mine = ev === 'buy' ? `🟢 Đã mua: ${short1(ins)} bằng ${short1(outs)}` : ev === 'sell' ? `🔴 Đã bán: ${short1(outs)} lấy ${short1(ins)}` : ev === 'swap' ? `Đã swap: ${short1(outs)} → ${short1(ins)}`
        : mint ? `Đã gửi vào giao thức: ${short1(outs)} Nhận về: ${short1(ins)}` : `Đã rút khỏi giao thức: ${short1(ins)} Trả lại: ${short1(outs)}`;
      focus ||= [o, i].find(x => !isBase(x.sym)) || i;
      lines.push(`📤 ${leg(outs)}`, `📥 ${leg(ins)}`);
    } else {
      const out = outs.length > 0, m = out ? o : i, peer = m.peer;
      if (peer === HL_BRIDGE && this.ck === 'arb') {
        if (!isMine(w) && isOff(m.sym)) return d.dry ? { ev: 'ledger', ok: false, big: bigOf(m.sym) } : undefined; if (d.dry) return { ev: 'ledger', ok: evOn(w, 'ledger') }; if (!evOn(w, 'ledger')) return;
        return this.send(w, out ? '📥 NẠP TIỀN VÀO HYPERLIQUID' : '📤 RÚT TIỀN KHỎI HYPERLIQUID', [`💵 ${leg(out ? outs : ins)}`], value, h, out ? o : i, 0, `${out ? 'Đã nạp vào' : 'Đã rút khỏi'} Hyperliquid: ${short1(out ? outs : ins)}`);
      }
      const fake = fakePeer(me(), w.a, peer, out, d.dry), lbl = labelOf(this.ck, peer).catch(() => ''), first = await within(lbl, evOn(w, 'cex') === evOn(w, 'transfer') ? 250 : 5000, null);
      const say = lb => { let ev, title; const cex = lb && (CEX[peer] || CEX_RE.test(lb));
      if (cex) { ev = 'cex'; title = out ? `🏦 NẠP LÊN SÀN ${esc(m.sym)} (có thể sắp bán)` : `🏦 RÚT ${esc(m.sym)} TỪ SÀN`; }
      else if (out && (nft || SEL_STAKE.has(sel) && own)) { ev = 'stake'; title = nft ? '🌾 THÊM THANH KHOẢN / GỬI LP' : `🥩 STAKE / GỬI ${esc(m.sym)}`; }
      else if (!out && SEL_UNSTAKE.has(sel) && own) { ev = 'stake'; title = `🔓 UNSTAKE / RÚT ${esc(m.sym)}`; }
      else if (!out && peer === ZERO) { ev = 'transfer'; title = `🆕 NHẬN ${esc(m.sym)} MỚI PHÁT HÀNH (mint/cầu nối)`; }
      else if (out && peer === ZERO) { ev = 'transfer'; title = `🔥 ĐỐT ${esc(m.sym)} (burn/cầu nối)`; }
      else { ev = 'transfer'; title = out ? `📤 CHUYỂN ${esc(m.sym)}` : `📥 NHẬN ${esc(m.sym)}`; }
      const lines = [...(fake ? [fake] : []), `💵 ${leg(out ? outs : ins)}`, `${out ? '➡️ Đến' : '⬅️ Từ'}: ${this.who(peer, lb)}`];
      const mine = `${fake ? fake + '\n' : ''}${ev === 'stake' ? (out ? 'Đã stake/gửi' : 'Đã unstake/rút') : out ? 'Đã gửi' : 'Đã nhận'}: ${short1(out ? outs : ins)} ${out ? 'Đến' : 'Từ'}: ${peer === ZERO ? (out ? 'đốt/cầu nối' : 'phát hành mới/cầu nối') : this.who(peer, lb)}${cex ? ' 🏦' : ''}`;
      return { ev, title, lines, mine }; };
      const x = say(first || ''); ({ ev, title, lines, mine } = x); focus = m; if (first === null) re = lbl.then(l => (l ? say(l) : null));
      if (!first && out && !peer.startsWith('0x000000') && (evOn(w, 'cex') || d.mm?.hot)) slow = lbl.then(l => (l ? '' : trace(this, peer))).then(l => (l ? say(l) : null)); // địa chỉ nạp riêng của sàn: nhận ra muộn thì sửa vào tin
    }
    const t = focus.t, hot = !evOn(w, ev) && d.mm?.hot && mmOnly(w) && cfg(w.a).ev?.[ev] === undefined && mmQuota(this.ck + t); // coin vừa có quyền mua hoặc LP của MM: theo tiếp đường đi
    const ok = evOn(w, ev) && !(ev === 'cex' && !outs.length && quiet(w) && cfg(w.a).ev?.cex === undefined); // dự án rút coin từ sàn về: không phải tin bán
    if (!isMine(w) && me().noBig) { // ví tự thêm tay vẫn báo đủ
      const A = (d.opt || d.lpm ? [focus] : [...outs, ...ins]), B = A.filter(x => !STABLE.has(x.sym.toUpperCase())), L = B.length ? B : A;
      if (L.length && L.every(x => isOff(x.sym))) return d.dry ? { ev, ok: false, big: bigOf(L[0].sym) } : undefined;
    }
    if (d.dry) return { ev, ok: ok || !!hot };
    if (!ok && !hot) { if (slow && quiet(w)) slow.then(x => x && this.send(w, x.title, x.lines, value, h, focus, 0, x.mine)).catch(e => log('Soạn tin:', e.message)); return; } // chuyển đi chưa rõ đích, sau mới biết là lên sàn thì vẫn báo
    if (t && !isBase(focus.sym) && (d.mm || d.opt || d.lpm)) {
      const tail = d.mm?.lines || [], fut = futures(focus.sym, focus.p).then(f => futLines(f, focus.cap)).catch(() => []), deco = (x, f = []) => x && { title: x.title, lines: [...x.lines, ...f, ...tail], mine: [x.mine, ...f, ...tail].join('\n') };
      const base = { title, lines, mine }, re0 = re; ({ lines, mine } = deco(base)); re = Promise.all([re0, fut]).then(([x, f]) => (x || f.length ? deco(x || base, f) : null)); slow = slow && Promise.all([slow, fut]).then(([x, f]) => (x ? deco(x, [...f, ...(d.mm?.late?.() || [])]) : null));
    }
    if ((ev === 'buy' || ev === 'swap') && focus.t) focus = { ...focus, chk: true };
    await this.send(w, title, lines, value, h, focus, 0, mine, re, slow);
  }
  who(a, lb) { const w = ww().get(a); return `<a href="${addrUrl(this.ck, a)}">${esc(w?.label || lb || short(a))}</a>`; }
  async send(w, title, lines, value, h, m, block, mine, re = null, slow = null, sos = false) { // re, slow: khi tra xong nhãn địa chỉ thì trả { title, lines, mine } mới
    const u = me(), mark = () => { this.timing(h); if (h) logSent(u, h, w.a, 1); }, get = () => coinStats(this.ck, m); if (u.away && h) logSent(u, h, w.a, 0); // m: coin chính của giao dịch
    const tx = h ? lnk(short(h), `${this.c.ex}/tx/${h}`) : block ? lnk('block ' + block, `${this.c.ex}/block/${block}`) : '', chart = m.t && lnk('Chart', `https://dexscreener.com/${this.c.ds}/${m.t}`);
    if (mine && isMine(w)) return sendMine(w, TAG[this.ck], addrUrl(this.ck, w.a), [mine], value, get, buyLinks(this.ck, m.t), h ? lnk('Tx hash', `${this.c.ex}/tx/${h}`) : tx, chart, { p: m.p, re: re?.then(x => x && [x.mine]), slow: slow?.then(x => x && [x.mine]), mark, sos });
    const links = [lnk('Ví', this.ck === 'sol' ? addrUrl('sol', w.a) : `https://debank.com/profile/${w.a}`), chart].filter(Boolean).join(' · ');
    const at = clock(), make = (T, L, f) => `<b>${T}</b> · ${usd(value)}\n${head(w)}\n${L.join('\n')}\n⛓ ${this.c.name} · ${at} · ${links}\n${f}`;
    const [f, later] = await footer(get, m.p, buyLinks(this.ck, m.t), tx, x => x);
    let F = f, X = { title, lines }; const swap = x => (x ? make((X = x).title, x.lines, F) : null), out = []; if (later) out.push(later.then(g => make(X.title, X.lines, F = g))); if (re) out.push(re.then(swap));
    alert(make(title, lines, f), value, w.a, false, out, mark, { slow: slow?.then(swap), sos });
  }
}
const meta = new LRU(50000);
const GI = { hl: '🧠', dex: '🧠', proj: '🏗', founder: '👑', mm: '🐋', manual: '⭐' };
const head = w => `${GI[w.g[0]]} <b>${esc(w.label)}</b>${w.info ? ` · ${esc(w.info)}` : ''}\n<code>${w.a}</code>`;

// ------------------------------------------------- Blockscout: nhãn, holder ---
const bsLim = limiter(120), labels = new LRU(20000);
async function bs(ck, p, fast) {
  const c = CHAINS[ck]; if (!BSKEY && !c.bs) return null;
  if (!fast) await bsLim();
  if (BSKEY) try { return await http(`https://api.blockscout.com/${c.id}/api/v2/${p}?apikey=${BSKEY}`); } catch (e) { if (!c.bs || e.status === 404) throw e; }
  return http(`https://${c.bs}/api/v2/${p}`);
}
const tagText = x => [x?.name, x?.ens_domain_name, ...(x?.metadata?.tags || []).map(t => t.name), ...(x?.public_tags || []).map(t => t.display_name || t.label)].filter(Boolean).join(' | ');
export async function labelOf(ck, a) {
  if (!a || a === ZERO) return ''; if (CEX[a] || SCEX[a]) return CEX[a] || SCEX[a]; if (me() && ww().has(a)) return ww().get(a).label; if (S.lab[a]) return S.lab[a]; if (ck === 'sol') return '';
  const k = ck + a; if (labels.has(k)) return labels.get(k);
  return once('l' + k, async () => {
    const [m, b] = await Promise.allSettled([metaLabel(ck, a), bs(ck, 'addresses/' + a, true)]), x = b.value; // hai nguồn nhãn, hỏi cùng lúc
    const own = x ? tagName(x.metadata?.tags) || x.public_tags?.[0]?.display_name || x.ens_domain_name || x.name || '' : '', t = cleanLabel(m.value || own);
    if (t || (m.status === 'fulfilled' && (b.status === 'fulfilled' || b.reason?.status === 404))) labels.set(k, t); return t;
  });
}

// ------------------------------------------- danh sách 1: top Hyperliquid ---
export function pickHl(rows, win) {
  const r = [];
  for (const x of rows) {
    const p = Object.fromEntries(x.windowPerformances || []), av = +x.accountValue, m = p[win];
    if (!m || !isAddr(x.ethAddress) || !(av >= 50000) || !(+m.pnl > 0) || !(+(p.allTime?.pnl || 0) > 0)) continue;
    r.push({ a: lc(x.ethAddress), pnl: Math.round(+m.pnl), av: Math.round(av), name: cleanLabel(x.displayName).slice(0, 24), mm: +(p.month?.vlm || 0) / av > 300 ? 1 : 0 }); // quay vòng quá nhiều = bot tạo lập thị trường
  }
  return r.sort((a, b) => b.pnl - a.pnl).slice(0, 1500);
}
export function hlTop(l, win, n, hideMM) {
  const T = { day: '24h', week: '7 ngày', month: '30 ngày', allTime: 'tất cả' }[win];
  return l.filter(x => !hideMM || !x.mm).slice(0, n).map((x, i) => ({ a: x.a, label: `HL Top #${i + 1}${x.name ? ' ' + x.name : ''}`, info: `lãi ${T} ${usd(x.pnl)}, vốn ${usd(x.av)}` }));
}
// File bảng xếp hạng nặng khoảng 40 MB: đọc cuốn chiếu để không tốn RAM
async function* leaderboardRows() {
  const r = await fetch('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard', { signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const td = new TextDecoder(); let buf = '', depth = 0, start = -1, i = 0, str = false, begun = false;
  for await (const ch of r.body) {
    net.in += r.headers.get('content-encoding') ? ch.length / 3 : ch.length;
    buf += td.decode(ch, { stream: true });
    if (!begun) { const p = buf.indexOf('['); if (p < 0) continue; begun = true; i = p + 1; }
    for (; i < buf.length; i++) {
      const c = buf[i];
      if (str) { if (c === '\\') { if (i + 1 >= buf.length) break; i++; } else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') { if (!depth++) start = i; } else if (c === '}') { if (!--depth) { yield JSON.parse(buf.slice(start, i + 1)); start = -1; } }
      else if (c === ']' && !depth) return;
    }
    if (start > 0) { buf = buf.slice(start); i -= start; start = 0; } else if (start < 0) { buf = buf.slice(i); i = 0; }
  }
}
export async function refreshHl() {
  const rows = [];
  for await (const x of leaderboardRows()) if (+x.accountValue >= 50000) rows.push(x);
  const l = Object.fromEntries(['day', 'week', 'month', 'allTime'].map(w => [w, pickHl(rows, w)]));
  if (!l.month.length) throw new Error('bảng xếp hạng trống');
  S.lists.hl = l; S.ts.hl = now(); rebuild(); save(); log('Hyperliquid:', l.month.length, 'ví');
}

// ---------------------------------- danh sách 2: smart money DEX tự chấm điểm ---
const gtLim = limiter(20);
const GT = p => gtLim().then(() => http('https://api.geckoterminal.com/api/v2/' + p));
export function poolPnl(trades, px) {
  const m = {};
  for (const { attributes: t } of trades) {
    const a = lc(t.tx_from_address); if (!isWal(a)) continue;
    const o = m[a] ||= { bu: 0, bt: 0, su: 0, st: 0, n: 0 }; o.n++;
    if (t.kind === 'buy') { o.bu += +t.volume_in_usd; o.bt += +t.to_token_amount; } else { o.su += +t.volume_in_usd; o.st += +t.from_token_amount; }
  }
  const r = [];
  for (const a in m) {
    const o = m[a]; if (o.bu < 500 || o.n > 40 || !o.bt) continue; // chỉ tính người MUA thật, loại bot giao dịch liên tục
    const sold = Math.min(1, o.bt / Math.max(o.st, 1e-18)); // bán nhiều hơn số mua trong cửa sổ -> chỉ tính phần đã mua
    r.push({ a, buy: o.bu, pnl: o.su * sold + Math.max(0, o.bt - o.st) * px - o.bu });
  }
  return r;
}
export function rankDex() {
  const cut = now() - 21 * 864e5, r = [];
  for (const a in S.dexPnl) {
    const e = Object.entries(S.dexPnl[a]).filter(([, v]) => v[2] > cut); if (!e.length) { delete S.dexPnl[a]; continue; }
    S.dexPnl[a] = Object.fromEntries(e);
    const win = e.filter(([, v]) => v[0] > 0).length, pnl = e.reduce((s, [, v]) => s + v[0], 0);
    if (e.length >= 2 && win / e.length >= 0.6 && win >= 2 && pnl >= 1000 && !CEX[a] && !SCEX[a]) r.push({ a, pnl, win, n: e.length });
  }
  r.sort((x, y) => y.pnl - x.pnl);
  S.lists.dex = r.slice(0, 1000).map((x, i) => ({ a: x.a, label: `DEX Smart #${i + 1}`, info: `lãi ${usd(x.pnl)}, thắng ${x.win}/${x.n} kèo` }));
}
export async function refreshDex() {
  let pools = 0, asked = 0; if (!users().length) return;
  for (const ck in CHAINS) {
    const c = CHAINS[ck]; if (!c.gt || !chainUsed(ck)) continue; asked++;
    let d; try { d = (await GT(`networks/${c.gt}/trending_pools?page=1`)).data || []; } catch (e) { log('geckoterminal', ck, e.message); continue; }
    const pick = d.filter(p => +p.attributes.reserve_in_usd > 50000 && +p.attributes.volume_usd?.h24 > 100000 && +p.attributes.price_change_percentage?.h24 > 20).slice(0, 6);
    for (const p of pick) try {
      const t = (await GT(`networks/${c.gt}/pools/${p.attributes.address}/trades?trade_volume_in_usd_greater_than=300`)).data || [];
      const base = p.relationships?.base_token?.data?.id?.split('_').pop() || p.attributes.address; pools++;
      for (const x of poolPnl(t, +p.attributes.base_token_price_usd)) { const o = S.dexPnl[x.a] ||= {}, k = ck + base.slice(0, 12); if (!o[k] || Math.abs(x.pnl) > Math.abs(o[k][0])) o[k] = [Math.round(x.pnl), Math.round(x.buy), now()]; }
    } catch (e) { log('geckoterminal pool', ck, e.message); }
  }
  // Giữ file gọn: tối đa 20.000 ví ứng viên
  const ks = Object.keys(S.dexPnl);
  if (ks.length > 20000) { const best = a => Math.max(...Object.values(S.dexPnl[a]).map(v => v[0])); const keep = new Set(ks.map(a => [a, best(a)]).sort((x, y) => y[1] - x[1]).slice(0, 15000).map(x => x[0])); for (const a of ks) if (!keep.has(a)) delete S.dexPnl[a]; }
  if (!asked) return; rankDex(); S.ts.dex = now(); rebuild(); save(); log('DEX: xét', pools, 'pool, ứng viên', Object.keys(S.dexPnl).length, ', đạt chuẩn', S.lists.dex.length);
}

// ------------------------------------------ danh sách 3: ví dự án top CMC ---
const SKIP_HOLD = /^(W?ETH|W?BNB|W?BTC|WBTC|CBBTC|BTCB|.*USD.*|DAI|.*STETH|WEETH|RETH|CBETH|PAXG|XAUT)$/i;
export async function refreshCoins() {
  const coins = [], sup = {}, tops = []; let total = 0, src = 'CoinMarketCap'; // sup: tổng cung tối đa theo ký hiệu = FDV / giá
  const fd = (sym, f, p) => { const k = String(sym).toUpperCase(); if (f > 0 && p > 0) sup[k] ??= f / p; };
  const put = (rank, sym, name, ck, a) => { if (ck && isAddr(a)) coins.push({ rank, sym: cleanSym(sym), name, ck, a: lc(a), key: ck + ':' + lc(a) }); };
  try {
    for (let start = 1; start <= 1000; start += 100) {
      const j = await retry(() => http(`https://pro-api.coinmarketcap.com/public-api/v3/cryptocurrency/listings/latest?start=${start}&limit=100&convert=USD`), 5, 4000);
      const d = Array.isArray(j.data) ? j.data : []; if (!d.length) break;
      d.forEach((x, i) => { total++; if (total <= 100) tops.push([x.cmc_rank || total, cleanSym(x.symbol)]); const q = Array.isArray(x.quote) ? x.quote[0] : x.quote?.USD; fd(x.symbol, +q?.fully_diluted_market_cap || +q?.market_cap, +q?.price); put(x.cmc_rank || start + i, x.symbol, x.name, platformKey(x.platform), x.platform?.token_address); }); await sleep(2500);
    }
    if (total < 100) throw new Error('CMC trả về trống');
  } catch (e) {
    log('CMC lỗi, chuyển sang CoinGecko:', e.message); src = 'CoinGecko'; coins.length = 0; total = 0;
    const pl = Object.fromEntries((await retry(() => http('https://api.coingecko.com/api/v3/coins/list?include_platform=true', {}, 60000), 4, 15000)).map(x => [x.id, x.platforms || {}]));
    for (let p = 1; p <= 4; p++) {
      await sleep(12000);
      for (const x of await retry(() => http(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${p}`), 4, 20000)) {
        total++; fd(x.symbol, +x.fully_diluted_valuation || +x.market_cap, +x.current_price); for (const [k, a] of Object.entries(pl[x.id] || {})) { const ck = platformKey(k); if (ck && isAddr(a)) { put(x.market_cap_rank || total, x.symbol.toUpperCase(), x.name, ck, a); break; } }
      }
    }
  }
  if (!coins.length) throw new Error('không lấy được danh sách coin');
  if (tops.length) setTop(tops.sort((a, b) => a[0] - b[0]).map(x => x[1])); S.coins = coins; S.sup = sup; S.ts.coins = now(); S.coinSrc = src; known = new Set(coins.map(c => c.key)); rebuild(); save(); log(src, total, 'coin,', coins.length, 'có contract EVM');
}
export async function coinWallets(c) {
  const w = [], add = (a, role) => { a = lc(a); if (isAddr(a) && a !== ZERO && !/^0x0{30}/.test(a) && !a.endsWith('dead') && a !== c.a && !CEX[a] && !w.some(x => x.a === a)) w.push({ a, role }); };
  const rpc = (scanners[c.ck] ||= new Scanner(c.ck)).rpc; let fail = false;
  try { const r = await rpc.call('eth_call', [{ to: c.a, data: '0x8da5cb5b' }, 'latest']); if (r?.length === 66) add(unpad(r), 'Owner'); } catch (e) { if (!e.rpc) fail = true; }
  try { const x = await bs(c.ck, 'addresses/' + c.a); if (x?.creator_address_hash) add(x.creator_address_hash, 'Deployer'); } catch (e) { if (e.status !== 404) fail = true; }
  if (!SKIP_HOLD.test(c.sym)) try {
    const x = await bs(c.ck, `tokens/${c.a}/holders`), items = x?.items || [];
    const sup = +(items[0]?.token?.total_supply || (items.length ? (await bs(c.ck, 'tokens/' + c.a))?.total_supply : 0) || 0);
    items.slice(0, 25).forEach((it, i) => {
      const h = it.address || {}, t = tagText(h), pct = sup ? +it.value / sup * 100 : 0;
      if (CEX_RE.test(t) || /pool|pair|uniswap|pancake|curve|balancer|bridge|gateway|escrow|burn|null/i.test(t)) return;
      const team = /safe|multisig|gnosis|treasury|timelock|vesting|foundation|dao|team|lock|proxy/i.test(t);
      if (h.is_contract && !team) return; if (sup && pct < 0.5) return;
      add(h.hash, `${team ? 'Quỹ/Multisig' : 'Ví lớn'} #${i + 1}${pct ? ` (${pct.toFixed(1)}%)` : ''}`);
    });
  } catch (e) { if (e.status !== 404) fail = true; }
  return { w: w.slice(0, 10), t: fail && !w.length ? now() - 6.5 * 864e5 : now() }; // lỗi mạng thì nửa ngày sau thử lại
}
async function projectLoop() {
  for (;;) {
    try { if (!S.sup || now() - (S.ts.coins || 0) > 864e5) await refreshCoins(); } catch (e) { log('Danh sách coin:', e.message); await sleep(120000); continue; }
    const need = Math.max(0, ...users().filter(u => u.groups.proj && !u.paused).map(u => u.n.proj));
    const c = S.coins.slice(0, need).find(c => now() - (S.coinWallets[c.key]?.t || 0) > 7 * 864e5);
    if (!c) { await sleep(15000); continue; }
    try { S.coinWallets[c.key] = await coinWallets(c); } catch (e) { S.coinWallets[c.key] = { w: S.coinWallets[c.key]?.w || [], t: now() - 6.5 * 864e5 }; }
    rebuildSoon(); save(); await sleep(300);
  }
}

// ------------------------------------------------- Hyperliquid real-time ---
const hlLim = limiter(SHARED ? 600 : 1000); // giới hạn của HL là 1200 điểm/phút
const info = async (body, w) => { await hlLim(w); return post('https://api.hyperliquid.xyz/info', body); };
export const HL = { up: 0, subs: 0, lastMsg: 0, names: {}, mids: {}, agg: new Map(), cool: new Map(), startT: now() };
export async function hlCoins() {
  const l = [];
  const perp = async dex => { const [m, c] = await info({ type: 'metaAndAssetCtxs', ...(dex && { dex }) }, 20); m.universe.forEach((u, i) => { if (!u.isDelisted) l.push([u.name, +c[i]?.dayNtlVlm || 0]); }); };
  await perp('');
  try { const [m, c] = await info({ type: 'spotMetaAndAssetCtxs' }, 20), tk = Object.fromEntries(m.tokens.map(t => [t.index, t.name])); const v = Object.fromEntries(c.map(x => [x.coin, +x.dayNtlVlm || 0])); for (const u of m.universe) { HL.names[u.name] = u.tokens.map(t => tk[t]).join('/'); l.push([u.name, v[u.name] || 0]); } } catch (e) { log('HL spot:', e.message); }
  try { for (const d of await info({ type: 'perpDexs' }, 20)) if (d?.name) try { await perp(d.name); } catch {} } catch (e) { log('HL dex phụ:', e.message); }
  const core = l.filter(x => !x[0].includes(':') && !HL.names[x[0]]), rest = l.filter(x => !core.includes(x)).sort((a, b) => b[1] - a[1]); // tối đa 1000 kênh/IP
  return [...core, ...rest].slice(0, 950).map(x => x[0]);
}
const hlSeen = new LRU(20000);
const hlAct = new LRU(20000); // ví nào thực sự có dùng Hyperliquid
const hlRep = new LRU(5000);
function hlDup(a, dep, v) { // cùng một khoản nạp/rút có thể thấy ở cả Arbitrum lẫn Hyperliquid -> báo một lần
  const k = a + dep, h = hlRep.get(k); if (h && now() - h.t < 3 * 36e5 && Math.abs(h.v - v) <= Math.max(2, v * 0.02)) { hlRep.delete(k); return true; }
  hlRep.set(k, { t: now(), v }); return false;
}
async function usesHl(w) {
  if (W.get(w.a)?.some(u => rt(u).W.get(w.a)?.g.includes('hl'))) return true;
  const h = hlAct.get(w.a); if (h && now() - h.t < (h.on ? 7 * 864e5 : 12 * 36e5)) return h.on;
  const p = await info({ type: 'clearinghouseState', user: w.a }, 2), q = await info({ type: 'spotClearinghouseState', user: w.a }, 2);
  const on = +p?.marginSummary?.accountValue > 1 || (q?.balances || []).some(b => +b.total > 0); hlAct.set(w.a, { t: now(), on }); return on;
}
export function onTrade(t) {
  if (t.time < now() - 60000) return;
  for (const [i, u] of (t.users || []).entries()) {
    const a = lc(u); if (!W.has(a)) continue; hlAct.set(a, { t: now(), on: true });
    const id = `${t.time}${t.coin}${t.tid}${i}`; if (hlSeen.has(id)) continue; hlSeen.set(id, 1);
    watchers(a, 'hl', () => { // mỗi người có mức tiền riêng nên cộng dồn riêng
      const uid = me().id, side = i ? 'A' : 'B', k = `${uid}|${a}|${t.coin}|${side}`, o = HL.agg.get(k) || { uid, a, coin: t.coin, side, sz: 0, ntl: 0, first: t.time };
      o.sz += +t.sz; o.ntl += t.sz * t.px; o.last = now(); HL.agg.set(k, o);
    });
  }
}
export async function hlFlush() {
  for (const [k, o] of HL.agg) {
    const u = S.users[o.uid]; if (!u) { HL.agg.delete(k); continue; }
    as(u, () => {
      const w = ww().get(o.a), idle = now() - o.last; if (!active(w, 'hl')) { HL.agg.delete(k); return; }
      if (o.ntl < minFor(w, 'hl')) { if (idle > 600000) HL.agg.delete(k); return; } // lệnh chia nhỏ (TWAP) được cộng dồn
      if (idle < 12000 && now() - o.first < 45000) return;
      if (now() - (HL.cool.get(k) || 0) < 300000) return; // cùng ví cùng coin: tối đa 1 tin mỗi 5 phút, cộng dồn
      HL.agg.delete(k); HL.cool.set(k, now()); if (HL.cool.size > 5000) for (const [x, t] of HL.cool) if (now() - t > 600000) HL.cool.delete(x);
      if (evOn(w, 'perp')) hlReport(w, o).catch(e => log('HL báo lệnh:', e.message));
    });
  }
}
// Nhiều người cùng theo dõi một ví: chỉ hỏi Hyperliquid một lần
const hlMemo = new LRU(500);
const once = (k, fn) => { const h = hlMemo.get(k); if (h && now() - h.t < 20000) return h.p; const p = fn(); hlMemo.set(k, { t: now(), p }); return p; };
const DIR = { 'Open Long': '🟢 MỞ LONG', 'Close Long': '🔴 ĐÓNG LONG', 'Open Short': '🔻 MỞ SHORT', 'Close Short': '🟩 ĐÓNG SHORT', 'Long > Short': '🔄 ĐẢO LONG → SHORT', 'Short > Long': '🔄 ĐẢO SHORT → LONG', Buy: '🟢 MUA SPOT', Sell: '🔴 BÁN SPOT' };
const realHash = h => HASH.test(h || '') && !/^0x0+$/.test(h);
async function hlReport(w, o) {
  const nm = HL.names[o.coin] || o.coin, spot = !!HL.names[o.coin] || o.coin.includes('/'); let dir = spot ? (o.side === 'B' ? 'Buy' : 'Sell') : null, pnl = 0, pos = null, liq = false, hash = '';
  try {
    const f = (await once(`f${o.a}${o.coin}${o.side}${o.first}`, () => info({ type: 'userFillsByTime', user: o.a, startTime: o.first - 1000, aggregateByTime: true }, 40))).filter(x => x.coin === o.coin && x.side === o.side);
    hash = [...f].sort((x, y) => y.sz * y.px - x.sz * x.px).find(x => realHash(x.hash))?.hash || '';
    const c = {}; for (const x of f) { pnl += +x.closedPnl; c[x.dir] = (c[x.dir] || 0) + x.sz * x.px; if (x.liquidation && lc(x.liquidation.liquidatedUser || o.a) === o.a) liq = true; }
    dir = Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || dir;
  } catch (e) { log('HL fills:', e.message); }
  if (!spot) try { const dex = o.coin.includes(':') ? o.coin.split(':')[0] : undefined; pos = (await once(`p${o.a}${dex || ''}`, () => info({ type: 'clearinghouseState', user: o.a, ...(dex && { dex }) }, 2))).assetPositions.find(p => p.position.coin === o.coin)?.position || false; } catch {}
  if (o.ntl >= CL_USD) {
    note('hl', o.a, nm, nm, o.side === 'B' ? 1 : -1, o.ntl, o.sz, o.first); const open = spot ? (o.side === 'B' ? 'SPOT' : '') : dir === 'Open Long' || dir === 'Short > Long' ? 'LONG' : dir === 'Open Short' || dir === 'Long > Short' ? 'SHORT' : '';
    if (open) cluster(w, { key: 'hl' + open + o.coin, ck: 'hl', coin: o.coin, sym: nm, usd: o.ntl, h: realHash(hash) ? hash : '', hl: open });
  }
  if (!isMine(w) && isOff(nm)) return;
  const L = [`💵 ${num(o.sz)} ${esc(nm)} @ ${price(o.ntl / o.sz)} = <b>${usd(o.ntl)}</b>`];
  if (Math.abs(pnl) >= 1) L.push(`${pnl > 0 ? '✅ Chốt lãi' : '❌ Chốt lỗ'} ${usd(pnl)}`);
  if (pos) L.push(`📌 Đang giữ ${+pos.szi > 0 ? 'LONG' : 'SHORT'} ${usd(+pos.positionValue)} · x${pos.leverage?.value} · vào ${price(+pos.entryPx)} · ${+pos.unrealizedPnl >= 0 ? 'lãi' : 'lỗ'} tạm ${usd(+pos.unrealizedPnl)}${pos.liquidationPx ? ` · thanh lý ${price(+pos.liquidationPx)}` : ''}`);
  else if (pos === false && dir?.startsWith('Close')) L.push('📌 Đã đóng hết vị thế');
  const t = liq ? '💥 BỊ THANH LÝ' : DIR[dir] || (o.side === 'B' ? '🟢 MUA' : '🔴 BÁN');
  await hlSend(w, `${t} ${esc(nm)}`, L, o.ntl, () => hlCoinStats(o.coin), o.coin, hash, 'lệnh TWAP hoặc chưa có mã');
}
async function hlSend(w, title, L, v, get, coin, hash, none = '') {
  const name = HL.names[coin] || coin, buy = [['Hyperliquid', 'https://app.hyperliquid.xyz/trade/' + name.split('/').map(encodeURIComponent).join('/')]];
  if (isMine(w)) return sendMine(w, 'HYPERLIQUID', 'https://hypurrscan.io/address/' + w.a, [`<b>${title}</b>`, ...L], v, get, buy, realHash(hash) ? lnk('Tx hash', 'https://app.hyperliquid.xyz/explorer/tx/' + hash) : '', lnk('Chart', buy[0][1]));
  const [t, later] = await footer(get, 0, buy, realHash(hash) ? lnk(short(hash), 'https://app.hyperliquid.xyz/explorer/tx/' + hash) : none, f => `<b>${title}</b> · ${usd(v)}\n${head(w)}\n${L.join('\n')}\n⛓ Hyperliquid · ${clock()} · ${lnk('Ví', 'https://hypurrscan.io/address/' + w.a)} · ${lnk('DeBank', 'https://debank.com/profile/' + w.a)}\n${f}`);
  alert(t, v, w.a, false, later);
}
// Tin nạp/rút/staking trên Hyperliquid: tìm thị trường ứng với token được chuyển
function ledgerCoin(d) {
  const tk = d.type === 'cStakingTransfer' ? 'HYPE' : d.token || 'USDC'; if (/^USD(C|T0?|E|H)$/.test(tk)) return ['USDC/USD', async () => ({ p: 1, ...(await baseStats())[statSym(tk)] || {} })];
  const spot = Object.keys(HL.names).find(k => HL.names[k] === tk + '/USDC') || (tk === 'HYPE' ? 'HYPE' : null); return [spot || tk, () => hlCoinStats(spot || tk)];
}
export function ledgerText(a, d, hype) {
  const u = +d.usdc || +d.usdcValue || 0, me = lc(d.user) === a, tk = d.token ? `${num(+d.amount)} ${cleanSym(d.token)}` : `${num(u)} USDC`;
  switch (d.type) {
    case 'deposit': return ['ledger', '📥 NẠP TIỀN VÀO HYPERLIQUID', `💵 ${tk}`, u];
    case 'withdraw': return ['ledger', '📤 RÚT TIỀN KHỎI HYPERLIQUID', `💵 ${tk}`, u];
    case 'internalTransfer': case 'spotTransfer': case 'send': {
      const from = lc(d.user), to = lc(d.destination); if (!d.destination || from === to) return null;
      const peer = me ? to : from; return ['ledger', me ? '📤 CHUYỂN TIỀN (Hyperliquid)' : '📥 NHẬN TIỀN (Hyperliquid)', `💵 ${tk}${d.token ? ` ≈ ${usd(u)}` : ''}\n${me ? '➡️ Đến' : '⬅️ Từ'}: <a href="https://hypurrscan.io/address/${peer}">${esc(ww().get(peer)?.label || (peer.startsWith('0x20000000') || peer === '0x' + '2'.repeat(40) ? 'Cầu sang HyperEVM' : short(peer)))}</a>`, u];
    }
    case 'cStakingTransfer': { const v = +d.amount * hype; return ['stake', d.isDeposit ? '🥩 STAKE HYPE' : '🔓 UNSTAKE HYPE', `💵 ${num(+d.amount)} HYPE ≈ ${usd(v)}`, v]; }
    case 'vaultDeposit': case 'vaultCreate': return ['stake', '🏛 GỬI VÀO VAULT', `💵 ${num(u)} USDC`, u];
    case 'vaultWithdraw': return ['stake', '🏛 RÚT KHỎI VAULT', `💵 ${num(+d.netWithdrawnUsd || +d.requestedUsd)} USDC`, +d.netWithdrawnUsd || +d.requestedUsd];
    case 'liquidation': return ['ledger', '💥 BỊ THANH LÝ', `💵 Vị thế ${usd(+d.liquidatedNtlPos)}`, +d.liquidatedNtlPos];
  }
  return null;
}
async function ledgerLoop() {
  const last = new Map();
  for (;;) {
    let n = 0;
    try { HL.mids = await info({ type: 'allMids' }, 2); } catch {}
    const score = new Map(); // ví được ai đó đánh dấu ưa thích thì xem trước
    for (const u of users()) as(u, () => { for (const w of ww().values()) if (active(w, 'hl') && !w.g.every(g => g === 'proj')) score.set(w.a, Math.max(score.get(w.a) || 0, cfg(w.a).fav ? 1 : 0)); });
    const l = [...score].sort((x, y) => y[1] - x[1]).map(([a]) => ({ a }));
    for (const w of l) {
      try { if (!await usesHl(w)) continue; } catch { continue; } // ví không dùng Hyperliquid -> khỏi tốn lượt gọi
      n++; const s = last.get(w.a) || now(); if (!last.has(w.a)) { last.set(w.a, s); continue; }
      try {
        const r = await info({ type: 'userNonFundingLedgerUpdates', user: w.a, startTime: s + 1 }, 30); let mx = s;
        for (const x of r || []) {
          mx = Math.max(mx, x.time);
          if (/^(deposit|withdraw)$/.test(x.delta.type) && hlDup(w.a, x.delta.type === 'deposit', +x.delta.usdc)) continue;
          watchers(w.a, 'hl', v => {
            const m = ledgerText(v.a, x.delta, +HL.mids.HYPE || 0); if (!m || !evOn(v, m[0])) return;
            if (m[3] >= minFor(v, v.g.includes('hl') ? 'hl' : 'evm') || (m[0] === 'stake' && cfg(v.a).min === undefined && m[3] >= me().min.smart)) { const [coin, st] = ledgerCoin(x.delta); if (!isMine(v) && isOff(HL.names[coin] || coin)) return; hlSend(v, m[1], [m[2]], m[3], st, coin === 'USDC/USD' ? 'HYPE/USDC' : coin, x.hash).catch(e => log('HL báo:', e.message)); }
          });
        }
        last.set(w.a, mx);
      } catch (e) { await sleep(3000); }
    }
    await sleep(n ? 5000 : 20000);
  }
}
export function setHl(off) { // công tắc chung của chủ bot cho nhóm ví top; ví tự thêm, ví dự án không bị ảnh hưởng
  if (S.hlOff === off) return; S.hlOff = off; for (const u of users()) { const r = rt(u); for (const k of r.cl?.keys() || []) if (k.startsWith('hl')) r.cl.delete(k); } rebuildAll(); save(); flush();
}
async function hlLoop() {
  for (let fails = 0; ; fails++) {
    let coins; try { coins = await hlCoins(); } catch (e) { HL.err = e.message; await sleep(15000); continue; }
    await new Promise(res => {
      const ws = new WebSocket('wss://api.hyperliquid.xyz/ws'); let done = false, seen = now(), born = now(), ping;
      const end = () => { if (done) return; done = true; clearInterval(ping); HL.up = 0; try { ws.close(); } catch {} res(); };
      ws.onopen = async () => {
        HL.up = now(); HL.err = ''; HL.subs = coins.length;
        ping = setInterval(() => { try { ws.send('{"method":"ping"}'); } catch {} if (now() - seen > 60000 || now() - born > 6 * 36e5) end(); }, 20000); // 6 giờ nối lại một lần để nhận coin mới niêm yết
        for (let i = 0; i < coins.length && !done; i++) { ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin: coins[i] } })); if (i % 25 === 24) await sleep(1000); }
        fails = 0;
      };
      ws.onmessage = m => { seen = HL.lastMsg = now(); net.in += m.data.length + 60; try { const j = JSON.parse(m.data); if (j.channel === 'trades') j.data.forEach(onTrade); else if (j.channel === 'error') { HL.err = String(j.data).slice(0, 120); } } catch {} };
      ws.onerror = () => { HL.err = 'mất kết nối'; end(); }; ws.onclose = end;
    });
    await sleep(Math.min(60000, 3000 * 2 ** Math.min(fails, 5)));
  }
}

// --------------------------------------------------------- menu Telegram ---
export const scanners = {};
const on = b => b ? '✅' : '⬜';
const EVN = { perp: 'Lệnh Hyperliquid', buy: 'Mua DEX', sell: 'Bán DEX', swap: 'Swap khác', transfer: 'Chuyển/nhận tiền', cex: 'Nạp/rút sàn', lp: 'Thêm/rút thanh khoản', opt: 'Quyền mua/bán (option)', stake: 'Staking / vault', ledger: 'Nạp/rút Hyperliquid' };
const GRN = { hl: '🧠 Top Hyperliquid', dex: '🧠 Smart money DEX', proj: '🏗 Dự án top CMC', founder: '👑 Founder', mm: '🐋 Ví MM', manual: '⭐ Ví tự thêm' };
const MIN = { hl: 'Lệnh Hyperliquid', smart: 'Smart money trên DEX/EVM', proj: 'Dự án + founder', mm: 'Ví MM', manual: 'Ví tự thêm' };
const cnt = g => [...ww().values()].filter(w => w.g.includes(g)).length;
const NS = { hl: [20, 50, 100, 200, 300, 500], dex: [20, 50, 100, 200, 500], proj: [50, 100, 200, 500, 1000] };
export const setBotName = n => { botName = n; };
const mid = l => [...l].sort((a, b) => a - b)[l.length >> 1];
export function menu(p = 'main') {
  const b = (text, d) => ({ text, callback_data: d }), back = [b('⬅️ Quay lại', 'p:cd')];
  const chunk = (l, n) => l.reduce((r, x, i) => (i % n ? r[r.length - 1].push(x) : r.push([x]), r), []);
  if (p === 'main') return { t: `<b>🛰 BOT THEO DÕI VÍ</b> ${me().paused ? '⏸ ĐANG TẠM DỪNG' : me().away ? `🔕 ĐANG TẮT THÔNG BÁO\nTắt từ ${clock(me().away.t).slice(0, 5)}, đã giữ lại ${me().away.n} tin` : '🟢 đang chạy'}\n\nĐang theo dõi <b>${ww().size}</b> ví:\n${Object.keys(GRN).map(g => `${GRN[g]}: ${g === 'hl' && S.hlOff ? 'tắt cho cả bot' : me().groups[g] ? cnt(g) : 'tắt'}`).join('\n')}\n\nĐã báo ${me().sent} tin. Gửi tin về: ${me().chat ? esc(me().chat) : 'chat này'}`,
    k: [[me().away ? b('🔔 Tôi online rồi, bật lại thông báo', 'aw:0') : b('🔕 Tắt tất cả thông báo', 'aw:1')], ...(me().away ? [[b(sosOn() ? '🚨 Vẫn gọi dậy khi MM dồn sàn' : '🚨 Gọi dậy khi MM dồn sàn: đang tắt', 'p:so')]] : []), [b('👛 Ví của tôi', 'lv:my:0'), b('➕ Thêm ví', 'ad')], [b('🏆 Xếp hạng ví', 'sl'), b('🌙 Tổng kết', 'dy')], [b('⚙️ Cài đặt', 'p:cd')]] };
  if (p === 'cd') return { t: `<b>⚙️ CÀI ĐẶT</b>\n\n🎚 Số lượng ví: theo bao nhiêu ví mỗi nhóm\n💰 Mức tiền: chỉ báo từ bao nhiêu $\n🔔 Loại tin, ⛓ Mạng: bật tắt từng thứ\n❓ Vì sao không báo: dán link giao dịch để hỏi`,
    k: [[b('🎚 Số lượng ví', 'p:n'), b('💰 Mức tiền báo', 'p:min')], [b('🔔 Loại tin', 'p:ev'), b('⛓ Mạng', 'p:ch')], [b('🐋 Ví MM', 'p:mm'), b('🏦 Nạp rút sàn', 'p:cx')], [b('🕸 Mạng ví gom', 'p:gm'), b('🌋 MAGMA', 'mg:r')], [b('🎢 Radar làm giá', 'p:rd'), b('🎫 Quyền mua ký quỹ', 'p:op')], [b('⚖️ Mất peg', 'p:pg'), b('🙈 Top coin', 'p:bg')], [b('🛡 Canh hack', 'p:hw'), b('✨ Tính năng', 'p:fx')], [b(`${on(me().lean)} ✂️ Tin gọn`, 'le:t')], [b('🚨 Tin gấp', 'p:so'), b('🕸 Ví cùng chủ', 'lk')], [b('🩺 Tình trạng', 'p:st'), b('❓ Vì sao không báo', 'p:wy')], ...(isOwner() ? [[b('🛡 Bảo mật', 'p:bm')], [b(S.hlOff ? '▶️ Bật lại ví top Hyperliquid (cả bot)' : '⛔ Tắt ví top Hyperliquid (cả bot)', S.hlOff ? 'hx:1' : 'hx:0')], [b(`👥 Người dùng (${users().length})`, 'us'), b('💾 Sao lưu ngay', 'bk')]] : []), [b(me().paused ? '▶️ Theo dõi lại' : '⏸ Ngừng theo dõi hẳn', 'pause')], [b('⬅️ Quay lại', 'p:main')]] };
  if (p === 'bm') return secPage(); if (p === 'sg') return sigPage();
  if (p === 'wy') return { t: WHY_HELP, k: [back] };
  if (p === 'n') return { t: `<b>👛 SỐ LƯỢNG VÍ</b>\n\n${GRN.hl}: <b>${me().n.hl}</b> ví, xếp theo lãi ${{ day: '24h', week: '7 ngày', month: '30 ngày', allTime: 'tất cả' }[me().hlWin]}\n${GRN.dex}: tối đa <b>${me().n.dex}</b> ví (hiện có ${S.lists.dex.length} ví đạt chuẩn)\n${GRN.proj}: <b>${me().n.proj}</b> coin, mỗi coin ${me().perCoin} ví\n\nMuốn số lẻ thì nhắn, ví dụ:\n<code>/soluong hl 150</code>\n<code>/soluong dex 80</code>\n<code>/soluong duan 750</code>\n<code>/soluong moicoin 2</code>`,
    k: [...['hl', 'dex', 'proj'].flatMap(g => [[b(g === 'hl' && S.hlOff ? `⬜ ${GRN[g]}: chủ bot đang tắt` : `${on(me().groups[g])} ${GRN[g]}`, 'g:' + g)], NS[g].map(n => b((me().n[g] === n ? '• ' : '') + n, `n:${g}:${n}`))]), [b(`${on(me().groups.founder)} ${GRN.founder}`, 'g:founder'), b(`${on(me().hideMM)} Bỏ bot tạo lập`, 'mm')], [['day', '24h'], ['week', '7d'], ['month', '30d'], ['allTime', 'Tất cả']].map(([w, t]) => b((me().hlWin === w ? '• ' : '') + 'HL ' + t, 'hw:' + w)), back] };
  if (p === 'min') return { t: `<b>💰 CHỈ BÁO KHI GIAO DỊCH TỪ</b>\n\n${Object.keys(MIN).map(m => `${MIN[m]}: <b>${usd(me().min[m])}</b>`).join('\n')}\n\nMuốn số khác thì nhắn, ví dụ:\n<code>/min hl 250000</code>\n<code>/min smart 5000</code>\n<code>/min duan 100000</code>\n<code>/min vitoi 500</code>`,
    k: [...Object.keys(MIN).map(m => [b('➖ ' + { hl: 'Hyperliquid', smart: 'DEX', proj: 'Dự án', mm: 'Ví MM', manual: 'Ví của tôi' }[m], `mn:${m}:-`), b(usd(me().min[m]), 'p:min'), b('➕', `mn:${m}:+`)]), back] };
  if (p === 'ev') return { t: '<b>🔔 LOẠI TIN MUỐN NHẬN</b>\n\nVí dự án CMC chỉ báo khi nạp lên sàn hoặc bán ra. Muốn nhận cả chuyển nội bộ thì bật nút cuối.', k: [...chunk(Object.keys(EVN).map(e => b(`${on(me().events[e])} ${EVN[e]}`, 'e:' + e)), 2), [b(`${on(me().projAll)} 🏗 Ví dự án: báo cả chuyển nội bộ`, 'pa')], back] };
  if (p === 'ch') return { t: '<b>⛓ MẠNG ĐANG QUÉT</b>', k: [...chunk(Object.keys(CHAINS).map(c => b(`${on(!me().chainsOff.includes(c))} ${CHAINS[c].name}`, 'c:' + c)), 2), back] };
  if (p === 'so') return sosPage(); if (p === 'cx') return cxPage(); if (p === 'gm') return gomPage(); if (p === 'rd') return rdPage(); if (p === 'op') return opPage(); if (p === 'bg') return bigPage(); if (p === 'pg') return pegPage(); if (p === 'hw') return hwPage(); if (p === 'fx') return fxPage(); if (p === 'mm') return mmPage(); if (p === 'my') return listPage('my', 0);
  if (p === 'st') {
    const ago = t => t ? `${Math.round((now() - t) / 60000)} phút trước` : 'chưa có';
    const done = S.coins.slice(0, me().n.proj).filter(c => S.coinWallets[c.key]).length, tot = Math.min(me().n.proj, S.coins.length);
    return { t: `<b>🩺 TÌNH TRẠNG</b>\n\nHyperliquid: ${HL.up ? `🟢 nghe ${HL.subs} thị trường` : '🔴 đang nối lại'}${HL.err ? ` (${esc(HL.err)})` : ''}\nTop Hyperliquid: ${S.hlOff ? '⬜ tắt cho cả bot' : 'cập nhật ' + ago(S.ts.hl)}\nSmart money DEX: cập nhật ${ago(S.ts.dex)}, ${Object.keys(S.dexPnl).length} ví đang chấm điểm\nDự án: đã dò ${done}/${tot} coin có contract EVM (${esc(S.coinSrc || '...')})\nTin đang chờ gửi: ${rt().q.length}\nBăng thông: khoảng ${Math.round(netMonth())} GB/tháng (giữ dưới ${NET_GB})${net.f > 1.05 ? `, đang giãn nhịp ${net.f.toFixed(1)} lần` : ''}\nBản ${VERSION}. ⚡ = đang báo tức thì, kèm số giây từ lúc có giao dịch đến lúc gửi tin\n\n${Object.keys(CHAINS).map(k => { const s = scanners[k]; if (me().chainsOff.includes(k)) return `⬜ ${CHAINS[k].name}: tắt`; const ok = s?.okAt && now() - s.okAt < 180000; return `${ok ? s.natErr ? '🟡' : '🟢' : '🔴'} ${CHAINS[k].name}${ok ? (s.natErr ? ': chưa đọc được coin gốc' : s.took > 60000 ? `: ${Math.round(s.took / 1000)}s/vòng` : '') : ': ' + esc(redact(s?.err || '').slice(0, 90))}${s?.live?.up ? ' ⚡' + (s.lag.length ? mid(s.lag.map(x => x[0])).toFixed(1) + 's' : '') : ''}${s?.lost ? ` (bỏ lỡ ${s.lost} giao dịch)` : ''}${s?.skipped ? ` (bỏ lỡ ${s.skipped} block)` : ''}`; }).join('\n')}`, k: [[b('🔄 Xem lại', 'p:st'), ...(isOwner() ? [b('⬆️ Cập nhật', 'up')] : [])], back] };
  }
}
// ------------------------------------------- danh sách ví + chỉnh từng ví ---
const MAX_MANUAL = 5000, PER = 10;
const ADDR_RE = /(?<![0-9a-zA-Z])(?:0[xX][0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![0-9a-zA-Z])/g;
const ADD_HELP = () => '<b>➕ THÊM VÍ</b>\n\nDán thẳng vào đây, một hay nhiều ví đều được, mỗi dòng một ví, tên có hay không cũng được:\n\n<code>0x... Ví nhà cái AIOZ\n0x... Cá mập 2\n0x...</code>\n\nNhận cả ví Solana. Có hàng trăm ví thì gửi file .txt hoặc .csv. Tối đa ' + maxManual() + ' ví.';
const VIEWS = { my: '⭐ Tự thêm', fav: '💛 Ưa thích', hl: '🧠 Hyperliquid', dex: '🧠 DEX', proj: '🏗 Dự án', founder: '👑 Founder', mm: '🐋 MM', off: '🔇 Đang tắt', q: '🔎 Kết quả tìm' };
const btn = (text, d) => ({ text, callback_data: d });
export function parseWallets(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = (line.match(ADDR_RE) || []).filter(isWal); if (!m.length) continue;
    const name = m.length > 1 ? '' : line.replace(m[0], ' ').replace(/["'`\t,;|{}\[\]\ufeff]+/g, ' ').replace(/^[\s:=\-–•*.]+|[\s:=\-–•]+$/g, '').replace(/\s+/g, ' ').slice(0, 50);
    for (const a of m) if (!out.get(lc(a))) out.set(lc(a), name);
  }
  return out;
}
export function importText(text) {
  const l = parseWallets(text); if (!l.size) return 'Không thấy địa chỉ ví nào. Địa chỉ đúng có dạng 0x và 40 ký tự, hoặc địa chỉ Solana 32 đến 44 ký tự.\n\n' + ADD_HELP();
  let add = 0, old = 0, full = 0, n = Object.keys(me().manual).length;
  for (const [a, name] of l) {
    if (a === ZERO) continue;
    if (me().manual[a]) { old++; if (name) { me().manual[a] = name; if (cfg(a).name) setCfg(a, { name }); } continue; }
    if (n >= maxManual()) { full++; continue; }
    delete me().hidden[a]; me().manual[a] = name || cfg(a).name || 'Ví ' + short(a); if (name && cfg(a).name) setCfg(a, { name }); n++; add++;
  }
  rebuild(); save(); rt().nav = ['my', 0];
  if (l.size === 1 && !full) return walletPage([...l.keys()][0], add ? '✅ Đã thêm\n\n' : 'Ví này đã có sẵn\n\n');
  const p = listPage('my', 0); p.t = `✅ Thêm mới <b>${add}</b> ví${old ? `, ${old} ví đã có sẵn` : ''}${full ? `, bỏ qua ${full} ví vì đủ ${maxManual()}` : ''}.\n\n` + p.t; return p;
}
export const exportCsv = () => 'address,name\r\n' + Object.keys(me().manual).map(a => `${a},"${(cfg(a).name || me().manual[a]).replace(/"/g, "'")}"`).join('\r\n');
function dropWallet(a) { delete me().manual[a]; delete me().cfg[a]; delete me().muted[a]; rebuild(); if (ww().has(a)) me().hidden[a] = 1; }
export function listPage(v, pg) {
  if (!VIEWS[v]) v = 'my';
  let l = [...ww().values()].filter(w => v === 'my' ? w.g.includes('manual') : v === 'fav' ? cfg(w.a).fav : v === 'off' ? isMuted(w.a) : v === 'q' ? rt().find && (lc(w.label).includes(rt().find) || lc(w.a).toLowerCase().includes(rt().find.toLowerCase())) : w.g.includes(v));
  if (v === 'my' || v === 'q') l.sort((a, b) => !!cfg(b.a).fav - !!cfg(a.a).fav || a.label.localeCompare(b.label, 'vi', { numeric: true })); else l.sort((a, b) => !!cfg(b.a).fav - !!cfg(a.a).fav);
  const pages = Math.max(1, Math.ceil(l.length / PER)); pg = Math.max(0, Math.min(pages - 1, +pg || 0)); rt().nav = [v, pg];
  const k = l.slice(pg * PER, pg * PER + PER).map(w => [btn(`${cfg(w.a).fav ? '⭐ ' : ''}${isMuted(w.a) ? '🔇 ' : ''}${[...w.label].slice(0, 30).join('')} · ${short(w.a)}`, 'w:' + w.a)]);
  if (pages > 1) k.push([btn('⏮', `lv:${v}:0`), btn('◀️', `lv:${v}:${Math.max(0, pg - 1)}`), btn(`${pg + 1}/${pages}`, `lv:${v}:${pg}`), btn('▶️', `lv:${v}:${Math.min(pages - 1, pg + 1)}`), btn('⏭', `lv:${v}:${pages - 1}`)]);
  k.push(['my', 'fav', 'off'].map(x => btn((x === v ? '• ' : '') + VIEWS[x], `lv:${x}:0`)), ['hl', 'dex', 'proj'].map(x => btn((x === v ? '• ' : '') + VIEWS[x], `lv:${x}:0`)), ['founder', 'mm'].map(x => btn((x === v ? '• ' : '') + VIEWS[x], `lv:${x}:0`)));
  if (v === 'my' && l.length) k.push([btn('🔊 Bật hết', 'ma:1'), btn('🔇 Tắt hết', 'ma:0')]);
  k.push([btn('➕ Thêm ví', 'ad'), btn('🔎 Tìm', 'fi'), btn('↩️ Quay lại', 'p:main')]);
  return { t: `<b>👛 ${VIEWS[v]}</b>: ${l.length} ví\n\n${l.length ? 'Bấm vào một ví để chỉnh riêng.' : v === 'my' ? 'Chưa có ví nào. Dán địa chỉ ví vào đây để thêm.' : 'Trống.'}${v === 'my' ? '\nTải danh sách về: /xuat' : ''}`, k };
}
const custom = a => { const c = cfg(a), l = []; if (c.min !== undefined) l.push('từ ' + usd(c.min)); if (c.ev && Object.keys(c.ev).length) l.push('loại tin riêng'); return l.join(', ') || 'theo mức chung'; };
export function walletPage(a, pre = '') {
  const w = ww().get(a); if (!w) return listPage(...rt().nav); const c = cfg(a), mute = isMuted(a);
  const nets = Object.keys(CHAINS).filter(k => fits(a, k) && netOn(a, k) && !me().chainsOff.includes(k)).map(k => `<a href="${addrUrl(k, a)}">${TAG[k]}</a>`);
  if (!isSol(a) && netOn(a, 'hl')) nets.unshift(`<a href="https://hypurrscan.io/address/${a}">HYPERLIQUID</a>`);
  return { t: `${pre}👛 <b>${esc(w.label)}</b>${w.info ? `\n${esc(w.info)}` : ''}\n<code>${a}</code>\n\n${nets.join(' · ') || '⚠️ Đang tắt hết mạng'}\n\n⚙️ Bộ lọc: ${custom(a)}`,
    k: [[btn('📊 Chấm điểm ví này', 'sc:' + a)], [btn(`⭐ Ưa thích: ${c.fav ? 'Bật' : 'Tắt'}`, 'wf:' + a), btn(`${mute ? '🔇' : '🔊'} Thông báo: ${mute ? 'Tắt' : 'Bật'}`, 'wt:' + a)], [btn('📡 Mạng', 'wn:' + a), btn('⚙️ Bộ lọc', 'wF:' + a)], [btn('✏️ Đổi tên', 'wr:' + a), btn('🗑 Xóa', 'wd:' + a)], [btn('↩️ Quay lại', `lv:${rt().nav[0]}:${rt().nav[1]}`)]] };
}
const rows = (l, n) => l.reduce((r, x, i) => (i % n ? r[r.length - 1].push(x) : r.push([x]), r), []);
export function netPage(a) {
  const w = ww().get(a); if (!w) return listPage(...rt().nav);
  return { t: `📡 <b>Mạng của ${esc(w.label)}</b>\n\nChỉ báo giao dịch trên các mạng có ✅.\nMạng có ⛔ đang tắt chung cho cả bot, bật lại ở /menu → Mạng.`,
    k: [...(isSol(a) ? [] : [[btn(`${on(netOn(a, 'hl'))} HYPERLIQUID`, `wc:${a}:hl`)]]), ...rows(Object.keys(CHAINS).filter(k => fits(a, k)).map(k => btn(`${me().chainsOff.includes(k) ? '⛔' : on(netOn(a, k))} ${TAG[k]}`, `wc:${a}:${k}`)), 3), [btn('✅ Bật hết', `wa:${a}:1`), btn('⬜ Tắt hết', `wa:${a}:0`)], [btn('📋 Áp dụng cho mọi ví tự thêm', `wA:${a}:n`)], [btn('↩️ Quay lại', 'w:' + a)]] };
}
export function filterPage(a) {
  const w = ww().get(a); if (!w) return listPage(...rt().nav); const c = cfg(a), m = c.min ?? minFor(w, 'evm');
  return { t: `⚙️ <b>Bộ lọc của ${esc(w.label)}</b>\n\n💰 Chỉ báo từ: <b>${usd(m)}</b>${c.min === undefined ? ` (mức chung${w.g.includes('manual') ? '' : `, lệnh Hyperliquid từ ${usd(minFor(w, 'hl'))}`})` : ' (riêng ví này)'}\n🔔 Loại tin: bấm để bật tắt riêng cho ví này`,
    k: [[btn('➖', `wm:${a}:-`), btn(usd(m), 'wi:' + a), btn('➕', `wm:${a}:+`)], [btn('⌨️ Nhập số tiền', 'wi:' + a)], ...rows(Object.keys(EVN).map(e => btn(`${on(evOn(w, e))} ${EVN[e]}`, `we:${a}:${e}`)), 2), [btn('♻️ Về mức chung', `wm:${a}:d`)], [btn('📋 Áp dụng cho mọi ví tự thêm', `wA:${a}:f`)], [btn('↩️ Quay lại', 'w:' + a)]] };
}
const ask = (t, yes, no) => ({ t, k: [[btn('✅ Đồng ý', yes), btn('❌ Thôi', no)]] });
function pressWallet(c, x, y) {
  const done = (p, n = '', f) => { rebuild(); save(); return [typeof p === 'function' ? p() : p, n, f]; };
  if (c === 'lv') { rt().pending = null; return [listPage(x, y), '']; }
  if (c === 'ad') return [{ t: ADD_HELP(), k: [[btn('↩️ Quay lại', `lv:${rt().nav[0]}:${rt().nav[1]}`)]] }, ''];
  if (c === 'fi') { rt().pending = { k: 'find' }; return [{ t: '🔎 Nhắn tên ví hoặc một đoạn địa chỉ cần tìm.', k: [[btn('↩️ Quay lại', `lv:${rt().nav[0]}:${rt().nav[1]}`)]] }, '']; }
  if (c === 'ma') { for (const a in me().manual) { setCfg(a, { mute: x === '0' || undefined }); if (x === '1') delete me().muted[a]; } return done(() => listPage('my', 0), x === '1' ? 'Đã bật tất cả' : 'Đã tắt tất cả'); }
  if (!/^w/.test(c)) return null;
  if (!ww().has(x)) return [listPage(...rt().nav), 'Ví này không còn trong danh sách']; const g = cfg(x);
  if (c === 'w') { rt().pending = null; return [walletPage(x), '']; }
  if (c === 'wx') return [walletPage(x), '', true]; // mở từ tin báo -> gửi thành tin mới, giữ nguyên tin báo
  if (c === 'wf') { setCfg(x, { fav: g.fav ? undefined : true }); return done(() => walletPage(x), g.fav ? 'Đã bỏ ưa thích' : 'Ưa thích: lên đầu danh sách, không bao giờ bị lược tin'); }
  if (c === 'wt') { const m = isMuted(x); delete me().muted[x]; setCfg(x, { mute: m ? undefined : true }); return done(() => walletPage(x), m ? 'Đã bật thông báo' : 'Đã tắt thông báo'); }
  if (c === 'wn') return [netPage(x), ''];
  if (c === 'wc' && (y === 'hl' || CHAINS[y])) { const o = new Set(g.off || []); o.has(y) ? o.delete(y) : o.add(y); setCfg(x, { off: o.size ? [...o] : undefined }); return done(() => netPage(x)); }
  if (c === 'wa') { setCfg(x, { off: y === '1' ? undefined : ['hl', ...Object.keys(CHAINS)] }); return done(() => netPage(x)); }
  if (c === 'wF') { rt().pending = null; return [filterPage(x), '']; }
  if (c === 'we' && y in EVN) { const e = { ...(g.ev || {}), [y]: !evOn(ww().get(x), y) }; if (e[y] === evBase(ww().get(x), y)) delete e[y]; setCfg(x, { ev: Object.keys(e).length ? e : undefined }); return done(() => filterPage(x)); }
  if (c === 'wm') {
    if (y === 'd') { setCfg(x, { min: undefined, ev: undefined }); return done(() => filterPage(x), 'Đã về mức chung'); }
    const m = g.min ?? minFor(ww().get(x), 'evm'), n = y === '+' ? LAD.find(v => v > m) ?? m : [...LAD].reverse().find(v => v < m) ?? 0; setCfg(x, { min: n }); return done(() => filterPage(x));
  }
  if (c === 'wi') { rt().pending = { k: 'min', a: x }; return [{ t: `💰 Nhắn số tiền tối thiểu (USD) cho <b>${esc(ww().get(x).label)}</b>, ví dụ <code>5000</code> hoặc <code>5k</code>.`, k: [[btn('↩️ Quay lại', 'wF:' + x)]] }, '']; }
  if (c === 'wr') { rt().pending = { k: 'name', a: x }; return [{ t: `✏️ Nhắn tên mới cho <b>${esc(ww().get(x).label)}</b>.`, k: [[btn('↩️ Quay lại', 'w:' + x)]] }, '']; }
  if (c === 'wd') return [ask(`🗑 Xóa <b>${esc(ww().get(x).label)}</b> khỏi danh sách theo dõi?\n<code>${x}</code>`, 'wD:' + x, 'w:' + x), ''];
  if (c === 'wD') { dropWallet(x); return done(() => listPage(...rt().nav), 'Đã xóa'); }
  if (c === 'wA') return [ask(`📋 Lấy ${y === 'n' ? 'danh sách mạng' : 'bộ lọc'} của <b>${esc(ww().get(x).label)}</b> áp cho cả <b>${Object.keys(me().manual).length}</b> ví tự thêm? Cài đặt ${y === 'n' ? 'mạng' : 'bộ lọc'} riêng của từng ví sẽ bị thay.`, `wB:${x}:${y}`, (y === 'n' ? 'wn:' : 'wF:') + x), ''];
  if (c === 'wB') { for (const a in me().manual) setCfg(a, y === 'n' ? { off: g.off && [...g.off] } : { min: g.min, ev: g.ev && { ...g.ev } }); return done(() => (y === 'n' ? netPage(x) : filterPage(x)), 'Đã áp dụng cho mọi ví tự thêm'); }
  return null;
}

const KEY = { hl: 'hl', dex: 'dex', duan: 'proj', proj: 'proj', smart: 'smart', mm: 'mm', vitoi: 'manual', manual: 'manual' };
const parseN = s => { const m = /^([\d.,]+)\s*(k|m)?$/i.exec(s || ''); if (!m) return NaN; const v = m[2] ? parseFloat(m[1].replace(',', '.')) : Number(m[1].replace(/[.,]/g, '')); return v * ({ k: 1e3, m: 1e6 }[lc(m[2])] || 1); };
export async function command(text, msg) {
  const [c0, ...a] = text.trim().split(/\s+/), c = lc(c0).split('@')[0];
  const done = t => { rebuild(); save(); return t; };
  if (rt().pending && !c.startsWith('/')) {
    const { k, a: w } = rt().pending; rt().pending = null;
    if (k === 'find') { rt().find = lc(text.trim()); return listPage('q', 0); }
    if (!ww().has(w)) return 'Ví này không còn trong danh sách.';
    if (k === 'name') { const n = text.replace(/\s+/g, ' ').trim().slice(0, 50); if (me().manual[w]) me().manual[w] = n; setCfg(w, { name: n }); done(); return walletPage(w); }
    if (k === 'min') { const n = parseN(text.trim().replace('$', '')); if (!(n >= 0)) { rt().pending = { k, a: w }; return 'Chưa đọc được số. Nhắn ví dụ <code>5000</code> hoặc <code>5k</code>, hoặc /huy.'; } setCfg(w, { min: n }); done(); return filterPage(w); }
  }
  rt().pending = null;
  if (c === '/start' && /^w_/.test(a[0] || '') && isWal(a[0].slice(2))) { const k = lc(a[0].slice(2)); return ww().has(k) ? walletPage(k) : 'Ví này không có trong danh sách của bạn.'; }
  if (c === '/start' || c === '/menu') return menu();
  if (c === '/tat') { goAway(); return menu(); }
  if (c === '/bat') return comeBack() || menu();
  if (c === '/tinhtrang' || c === '/status') return menu('st');
  if (c === '/them') return a.length ? importText(text.replace(/^\S+\s*/, '')) : ADD_HELP();
  if (c === '/xoa') { const k = lc(a[0]); if (!isWal(k)) return 'Gõ như sau: <code>/xoa địa_chỉ_ví</code>'; dropWallet(k); return done('🗑 Đã bỏ ví ' + short(k)); }
  if (c === '/vi') return listPage('my', 0); if (c === '/tinhnang') return fxPage(); if (c === '/tongket') return { t: dailyText(), k: [[btn('📋 Menu', 'p:main')]] };
  if (c === '/tim') { rt().find = lc(a.join(' ')); return rt().find ? listPage('q', 0) : 'Gõ: <code>/tim tên hoặc địa chỉ</code>'; }
  if (c === '/nutmua' && isOwner()) {
    if (lc(a[0]) === 'xoa') { S.buyBots = []; return done('Đã bỏ các nút mua tự thêm.'); }
    const url = a[a.length - 1] || '', name = cleanLabel(a.slice(0, -1).join(' ')).slice(0, 20), t = url.replace(/0x[0-9a-f]{40}/i, '{ca}');
    if (!name || !safeRpcUrl(url) || !t.includes('{ca}')) return '<b>Thêm nút mua</b>\n\nTrong tin của bot khác, bấm giữ chữ Sigma hoặc Maestro, chọn sao chép liên kết, rồi nhắn:\n<code>/nutmua Maestro https://t.me/...</code>\n\nLink phải có địa chỉ token bên trong, bot tự thay bằng token của từng tin. Bỏ hết: <code>/nutmua xoa</code>';
    S.buyBots = [...(S.buyBots || []).filter(b => b.name !== name), { name, url: t }].slice(-4); return done(`✅ Đã thêm nút mua <b>${esc(name)}</b> cho mọi người dùng. Mở: ${esc(new URL(url).host + new URL(url).pathname)}. Nhớ chắc chắn đây là bot chính chủ.`);
  }
  if (c === '/nguoidung' && isOwner()) return usersPage();
  if (c === '/xoadulieu') return isOwner() ? 'Chủ bot không tự xoá được.' : ask('Xoá toàn bộ ví và cài đặt của bạn rồi rời bot? Muốn dùng lại phải có link mời mới.', 'qD', 'p:main');
  if (c === '/futures') return futAlias(text.replace(/^\S+\s*/, ''));
  if (c === '/mm') return mmCommand(text.replace(/^\S+\s*/, ''));
  if (c === '/visao') return { t: WHY_HELP, k: [[btn('📋 Menu', 'p:main')]] };
  if (c === '/caidat') return menu('cd'); if (c === '/baomat') return secPage(); if (c === '/chamdiem') return sigPage(); if (c === '/naprut') return cxPage(); if (c === '/gom') return gomPage(); if (c === '/top') return rdPage(); if (c === '/option') return opCommand(a.join(' ')); if (c === '/an') return bigCommand(a.join(' ')); if (c === '/peg') return pegCommand(a.join(' ')); if (c === '/hack' || c === '/quet') return hwPage(); if (c === '/magma') return magPage();
  if (c === '/huy') { rt().pending = null; return 'Đã huỷ.'; }
  if (c === '/khoiphuc') { me().hidden = {}; me().muted = {}; return done('Đã lấy lại tất cả ví từng bỏ hoặc tắt tiếng.'); }
  if (c === '/soluong') {
    const n = Math.round(parseN(a[1])); if (!(n >= 1)) return menu('n');
    if (lc(a[0]) === 'moicoin') { me().perCoin = Math.min(10, n); return done(`Mỗi coin theo dõi ${me().perCoin} ví.`); }
    const g = KEY[lc(a[0])]; if (!(g in me().n)) return menu('n'); me().n[g] = Math.min(1000, n); return done(`${GRN[g]}: ${me().n[g]}${g === 'proj' ? ' coin' : ' ví'}.`);
  }
  if (c === '/min') { const g = KEY[lc(a[0])], n = parseN(a[1]); if (!(g in me().min) || !(n >= 0)) return menu('min'); me().min[g] = n; return done(`${MIN[g]}: chỉ báo từ ${usd(n)}.`); }
  if (c === '/kenh') {
    if (!a[0]) return 'Thêm bot vào kênh/nhóm làm quản trị viên, rồi nhắn <code>/kenh @tenkenh</code> (kênh riêng tư: dùng số ID dạng -100...). Muốn gửi lại về đây: <code>/kenh tat</code>';
    if (lc(a[0]) === 'tat') { me().chat = null; return done('Tin sẽ gửi về chat này.'); }
    if (!/^(@[A-Za-z]\w{3,}|-\d{5,})$/.test(a[0])) return 'Tên kênh phải dạng <code>@tenkenh</code> hoặc số ID <code>-100...</code>';
    try { // phải là quản trị viên của nơi đó, để không ai bắn tin vào kênh của người khác
      const m = await tg('getChatMember', { chat_id: a[0], user_id: me().id }); if (!/^(creator|administrator)$/.test(m.status)) return 'Bạn phải là quản trị viên của kênh/nhóm đó.';
      await tg('sendMessage', { chat_id: a[0], text: '✅ Bot theo dõi ví sẽ gửi tin vào đây.' }); me().chat = a[0]; return done('✅ Đã chuyển, tin sẽ gửi vào ' + esc(a[0])); } catch (e) { return 'Không gửi được vào đó: ' + esc(e.message); }
  }
  if (c === '/rpc' && isOwner()) { if (!CHAINS[a[0]] || !safeRpcUrl(a[1])) return `Gõ: <code>/rpc mạng https://...</code>\nMạng: ${Object.keys(CHAINS).join(', ')}`; S.extraRpc[a[0]] = [a[1], ...(S.extraRpc[a[0]] || [])].slice(0, 3); if (scanners[a[0]]) scanners[a[0]].rpc = new Rpc(a[0]); return done('Đã thêm RPC cho ' + CHAINS[a[0]].name); }
  if (ADDR_RE.test(text)) return importText(text);
  return 'Mình chưa hiểu. Nhắn /menu để mở bảng điều khiển.';
}
const LAD = [0, 10, 50, 100, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1e6, 2.5e6, 5e6, 1e7];
export function press(d) { // trả về [trang cần vẽ lại, thông báo nhỏ]
  const [c, x, y] = d.split(':'); let r = [null, ''];
  if (c === 'p') { rt().pending = null; return [x, '']; }
  if (c === 'le') { const u = me(); u.lean = !u.lean; save(); return [menu('cd'), u.lean ? 'Tin sẽ ngắn gọn' : 'Tin sẽ đầy đủ']; } const wr = pressSos(c, x) || pressCx(c, x) || pressGom(c, x) || pressRd(c, x) || pressOp(c, x) || pressBig(c, x) || pressPeg(c, x) || pressHw(c, x) || pressFx(c, x) || pressMM(c, x) || pressWallet(c, x, y) || pressUsers(c, x); if (wr) return wr;
  if (c === 'lk') return [linkPage(), ''];
  if (c === 'pa') { me().projAll = !me().projAll; save(); return ['ev', 'Đã lưu']; }
  if (c === 'rs') { const f = rt().resend; rt().resend = null; if (!f) return [null, 'Nút này đã cũ, dán lại link']; f(); return [null, 'Đang gửi lại']; }
  if (c === 'bx') return restoreApply(x);
  if (c === 'sb') { if (!isOwner()) return [null, 'Chỉ chủ bot dùng được nút này']; S.invites = {}; save(); return [secPage('✅ Đã huỷ mọi link mời.\n\n'), 'Đã huỷ']; }
  if (c === 'hx') { if (!isOwner()) return ['cd', 'Chỉ chủ bot dùng được nút này']; setHl(x === '0'); return ['cd', S.hlOff ? 'Đã tắt ví top Hyperliquid cho tất cả mọi người' : 'Đã bật lại ví top Hyperliquid']; }
  if (c === 'aw') { if (x === '1') { goAway(); return ['main', 'Đã tắt mọi thông báo. Khi online lại thì bấm nút trên cùng.']; } const g = comeBack(); return g ? [g, 'Đã bật lại', true] : ['main', 'Thông báo đang bật']; }
  if (c === 'pause') { me().paused = !me().paused; r = ['cd', me().paused ? 'Đã tạm dừng' : 'Đã chạy lại']; }
  if (c === 'g' && x === 'hl' && S.hlOff) return ['n', isOwner() ? 'Bật lại bằng nút trong Cài đặt' : 'Chủ bot đang tắt nhóm này'];
  if (c === 'g' && x in me().groups) { me().groups[x] = !me().groups[x]; r = ['n', '']; }
  if (c === 'n' && x in me().n) { me().n[x] = +y; r = ['n', 'Đã lưu']; }
  if (c === 'mm') { me().hideMM = !me().hideMM; r = ['n', 'Đã lưu']; }
  if (c === 'hw') { if (['day', 'week', 'month', 'allTime'].includes(x)) me().hlWin = x; r = ['n', 'Đã lưu']; }
  if (c === 'mn' && x in me().min) { me().min[x] = y === '+' ? LAD.find(v => v > me().min[x]) || me().min[x] : [...LAD].reverse().find(v => v < me().min[x]) || me().min[x]; r = ['min', '']; }
  if (c === 'e' && x in me().events) { me().events[x] = !me().events[x]; r = ['ev', '']; }
  if (c === 'c' && x in CHAINS) { const i = me().chainsOff.indexOf(x), idle = !chainUsed(x); if (i < 0) me().chainsOff.push(x); else { me().chainsOff.splice(i, 1); if (idle && scanners[x]) { scanners[x].last = 0; scanners[x].balBlock = 0; } } r = ['ch', '']; }
  if ((c === 'mu' || c === 'hd') && !ww().has(x)) return [null, 'Ví này không có trong danh sách của bạn'];
  if (c === 'mu') { me().muted[x] = now() + 864e5; r = [null, 'Đã tắt tiếng ví này 24 giờ']; }
  if (c === 'hd') { dropWallet(x); r = [null, 'Đã bỏ ví này. Lấy lại: /khoiphuc']; }
  rebuild(); save(); return r;
}
// ------------------------------------------------- người dùng (chủ bot quản) ---
const INVITE_MS = 864e5, sha = x => crypto.createHash('sha256').update(x).digest('hex');
export function invite() { // link dùng một lần, hết hạn sau 24 giờ; chỉ lưu dấu vân tay của mã
  for (const k in S.invites) if (S.invites[k] < now()) delete S.invites[k];
  const code = crypto.randomBytes(18).toString('base64url'); S.invites[sha(code)] = now() + INVITE_MS; save(); return code;
}
const guests = () => users().filter(u => !isOwner(u));
export function redeem(id, name, code) {
  const k = sha(code || ''); if (!Object.hasOwn(S.invites, k) || S.invites[k] < now()) return 'bad';
  if (guests().length >= S.maxGuests) return 'full';
  delete S.invites[k]; newUser(id, name); return 'ok';
}
const ago = t => { const h = Math.floor((now() - (t || 0)) / 36e5); return h < 1 ? 'vừa xong' : h < 48 ? h + ' giờ trước' : Math.floor(h / 24) + ' ngày trước'; };
export function usersPage() {
  return { t: `<b>👥 NGƯỜI DÙNG</b>\n\nĐã mời: <b>${guests().length}/${S.maxGuests}</b> người\nMỗi khách tự thêm tối đa: <b>${S.guestMax}</b> ví\nTổng số ví đang quét: <b>${W.size}</b>\n\nMỗi người có danh sách ví và cài đặt riêng, không thấy của nhau.`,
    k: [[btn('➕ Tạo link mời', 'ui')], ...guests().slice(0, 30).map(u => [btn(`${u.paused ? '⏸ ' : ''}${u.name} · ${Object.keys(u.manual).length} ví`, 'uv:' + u.id)]),
      [btn('➖', 'um:-'), btn(`Tối đa ${S.maxGuests} khách`, 'us'), btn('➕', 'um:+')], [btn('➖', 'ug:-'), btn(`${S.guestMax} ví/khách`, 'us'), btn('➕', 'ug:+')], [btn('↩️ Quay lại', 'p:cd')]] };
}
function pressUsers(c, x) {
  if (c === 'qD' && !isOwner()) { const id = me().id; removeUser(id); return [{ t: 'Đã xoá toàn bộ dữ liệu của bạn.', k: [] }, '']; }
  if (!/^u/.test(c)) return null; if (!isOwner()) return [null, '']; const u = S.users[x];
  if (c === 'us') return [usersPage(), ''];
  if (c === 'ui') { if (guests().length >= S.maxGuests) return [usersPage(), 'Đã đủ người, tăng giới hạn trước']; const code = invite(); return [{ t: `🎟 <b>LINK MỜI</b>\n\nGửi riêng cho <b>một</b> người. Dùng được một lần, hết hạn sau 24 giờ:\n\nhttps://t.me/${botName}?start=${code}`, k: [[btn('➕ Link khác', 'ui'), btn('↩️ Quay lại', 'us')]] }, '']; }
  if (c === 'um') { S.maxGuests = Math.max(1, Math.min(30, S.maxGuests + (x === '+' ? 1 : -1))); save(); return [usersPage(), '']; }
  if (c === 'ug') { const L = [50, 100, 200, 300, 500, 1000, 2000]; S.guestMax = x === '+' ? L.find(v => v > S.guestMax) || S.guestMax : [...L].reverse().find(v => v < S.guestMax) || S.guestMax; save(); return [usersPage(), '']; }
  if (!u || isOwner(u)) return [usersPage(), 'Người này không còn'];
  if (c === 'uv') return [{ t: `👤 <b>${esc(u.name)}</b>\nID: <code>${u.id}</code>\nVào: ${ago(u.joined)}\nVí tự thêm: ${Object.keys(u.manual).length}\nĐã nhận: ${u.sent} tin${u.paused ? '\n⏸ Đang tạm dừng' : ''}`, k: [[btn('🚫 Cho rời bot', 'ud:' + u.id)], [btn('↩️ Quay lại', 'us')]] }, ''];
  if (c === 'ud') return [ask(`🚫 Cho <b>${esc(u.name)}</b> rời bot? Ví và cài đặt của người này sẽ bị xoá.`, 'uD:' + u.id, 'uv:' + u.id), ''];
  if (c === 'uD') { removeUser(u.id); return [usersPage(), 'Đã cho rời bot']; }
  return null;
}

// Nhận quyền chủ bot: phải đúng mã đã đặt lúc cài, sai nhiều thì khoá
const tries = new LRU(5000); let badAll = [];
export function claim(id, text) {
  const code = text.trim().split(/\s+/)[1] || '', t = now(); badAll = badAll.filter(x => t - x < 36e5);
  if (OWNER_CODE.length < 8) return 'nocode'; const h = (tries.get(id) || []).filter(x => t - x < 36e5);
  if (h.length >= 5 || badAll.length >= 50) return 'lock'; if (!code) return 'ask';
  const f = x => crypto.createHash('sha256').update(x).digest();
  if (crypto.timingSafeEqual(f(code), f(OWNER_CODE))) return 'ok';
  h.push(t); tries.set(id, h); badAll.push(t); return 'bad';
}
// Lỡ dán private key hoặc cụm từ khôi phục vào chat -> xoá ngay, không lưu
export const looksSecret = t => { const x = t.trim(); if (/^(0x)?[0-9a-f]{64}$/i.test(x) || /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(x) || /^\[(\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*\]$/.test(x)) return true; const w = x.split(/\s+/); return [12, 15, 18, 21, 24].includes(w.length) && w.every(k => /^[a-z]{3,8}$/.test(k)); };
const prep = m => ({ text: m.t, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: m.k } });
const say = (id, r) => tg('sendMessage', { chat_id: id, ...(typeof r === 'string' ? { text: r, parse_mode: 'HTML', link_preview_options: { is_disabled: true } } : prep(r)) });
const HELLO = 'Mỗi người có danh sách ví và cài đặt riêng. Nhắn /menu để mở bảng điều khiển, hoặc dán địa chỉ ví vào đây để thêm.\n\nBot chỉ cần địa chỉ ví công khai. <b>Đừng bao giờ</b> gửi private key hay cụm từ khôi phục cho bất kỳ ai.';
const hint = new Map();
async function stranger(m) { // người chưa có quyền: chỉ xử lý mã chủ bot hoặc link mời, còn lại im lặng
  if (!m?.text || m.chat.type !== 'private') return;
  if (!m.text.startsWith('/start')) { if (!S.admin && (hint.get(m.from.id) || 0) < 3 && hint.size < 50) { hint.set(m.from.id, (hint.get(m.from.id) || 0) + 1); await say(m.from.id, '🔒 Bot mới cài, chưa có chủ. Nếu là bạn cài: mở trang cài đặt, sao chép câu nhắn ở bước 3 rồi gửi vào đây.'); } return; }
  const id = m.from.id, code = m.text.trim().split(/\s+/)[1] || '', name = m.from.first_name || m.from.username;
  if (!S.admin) {
    const c = claim(id, m.text);
    if (c !== 'ok') { if (c !== 'lock') await say(id, c === 'nocode' ? 'Bot chưa đặt OWNER_CODE (ít nhất 8 ký tự) nên chưa ai nhận quyền chủ được.' : c === 'ask' ? 'Nhắn: /start rồi cách một dấu cách và mã chủ bot bạn đã đặt lúc cài.' : 'Sai mã.'); return; }
    S.admin = id; newUser(id, name); flush(); tg('deleteMessage', { chat_id: id, message_id: m.message_id }).catch(() => {});
    await say(id, '🔐 Đúng mã. Bạn là <b>chủ của bot này</b>. Muốn cho người khác dùng: /menu → 👥 Người dùng → Tạo link mời.\n\nTop Hyperliquid có sau khoảng 1 phút. Danh sách ví dự án được dò dần, 1000 coin mất khoảng nửa tiếng đến một tiếng. Smart money DEX cần vài giờ tới vài ngày để đủ dữ liệu chấm điểm.');
  } else {
    if (!code) return; const h = (tries.get(id) || []).filter(x => now() - x < 36e5); if (h.length >= 5) return;
    const c = redeem(id, name, code);
    if (c !== 'ok') { h.push(now()); tries.set(id, h); await say(id, c === 'full' ? 'Bot đã đủ người, nhờ chủ bot tăng giới hạn.' : 'Link mời sai, đã dùng hoặc đã hết hạn. Xin chủ bot link mới.'); return; }
    await say(id, `👋 Chào ${esc(S.users[id].name)}, bạn đã vào bot theo dõi ví.\n\n${HELLO}\n\nNgười dùng khác không thấy ví của bạn. Chủ bot thấy tên và số lượng ví, và vì giữ máy chủ nên về kỹ thuật có thể xem được dữ liệu bot lưu. Muốn xoá hết dữ liệu và rời bot: /xoadulieu`);
    say(S.admin, { t: `👥 <b>${esc(S.users[id].name)}</b> vừa vào bot bằng link mời.\nID: <code>${id}</code>\nKhông phải người bạn mời thì cho rời ngay.`, k: [[btn('👤 Xem người này', 'uv:' + id), btn('🚫 Cho rời bot', 'ud:' + id)]] }).catch(() => {});
  }
  await as(S.users[id], () => say(id, menu()));
}
// =========================================================== PHẦN 3.0 ===
// ------------------------------------------------- công tắc tính năng ---
const FX = { cluster: true, clusterN: 3, safe: true, follow: true, daily: true, kr: true };
const FXN = { cluster: '🔥 Nhiều ví cùng mua', safe: '🛡 Cảnh báo coin nguy hiểm', follow: '👣 Gợi ý ví phụ', daily: '🌙 Tổng kết 21:00', kr: '🇰🇷 Coin lạ vào ví Upbit/Bithumb' };
const fx = k => me().fx?.[k] ?? FX[k], setFx = (k, v) => { me().fx = { ...me().fx, [k]: v }; save(); };
const addrUrl = (ck, a) => ck === 'sol' ? `https://solscan.io/account/${a}` : `${CHAINS[ck].ex}/address/${a}`;

// ------------------------------- sổ giao dịch: nguồn cho điểm ví và tổng kết ---
// S.tr[ví] = [[lúc, mạng, token, tên, 1 mua | -1 bán, USD, số lượng], ...], giữ 31 ngày
let trN = -1; const trSeen = new LRU(20000), TR_MAX = 30000;
export function note(ck, a, t, sym, side, usdv, amt, id) {
  if (!(usdv >= 50) || trSeen.has(id + a + t + side)) return; trSeen.set(id + a + t + side, 1);
  if (trN < 0) trN = Object.values(S.tr).reduce((n, l) => n + l.length, 0);
  const l = S.tr[a] ||= []; l.push([now(), ck, t, String(sym).slice(0, 14), side, Math.round(usdv), +Number(amt).toPrecision(8)]); trN++; if (l.length > 400) { l.shift(); trN--; }
  if (trN > TR_MAX) prune(); save();
}
function prune() { // quá đầy: bỏ phần quá hạn, rồi bỏ dần từ cũ nhất
  const all = []; for (const a in S.tr) for (const x of S.tr[a]) all.push(x[0]); all.sort((x, y) => x - y);
  const cut = Math.max(now() - 31 * 864e5, all.length > TR_MAX * 0.9 ? all[Math.floor(all.length - TR_MAX * 0.9)] : 0);
  for (const a in S.tr) { S.tr[a] = S.tr[a].filter(x => x[0] > cut); if (!S.tr[a].length) delete S.tr[a]; } trN = -1;
}
function noteTrade(ck, a, d, h) { // ghi phần coin thật của một lần mua/bán, bỏ qua stablecoin và coin gốc
  if (!d.ins.length || !d.outs.length) return null; const big = l => [...l].sort((x, y) => y.usd - x.usd)[0], i = big(d.ins), o = big(d.outs), nm = s => String(s.sym).toUpperCase().replace(/^W/, '');
  if (i.peer === ZERO || o.peer === ZERO || nm(i) === nm(o) || LST.test(i.sym) && isBase(o.sym) || LST.test(o.sym) && isBase(i.sym)) return null; // gửi giao thức, bọc coin, staking
  if (o.t && !isBase(o.sym)) note(ck, a, o.t, o.sym, -1, d.value, o.amt, h);
  if (i.t && !isBase(i.sym)) { note(ck, a, i.t, i.sym, 1, d.value, i.amt, h); return i; }
  return null;
}

// ------------------------------------------ 1. nhiều ví cùng mua một coin ---
const CL_WIN = 30 * 60000, CL_USD = 1000, MAJOR = /^(BTC|ETH|SOL|HYPE|BNB|XRP)$/;
// Gọi trong ngữ cảnh từng người: mỗi người chỉ tính trên ví của mình
export function cluster(w, c) { // c: { key, ck, sym, usd, h, m (coin), hl: 'LONG' | 'SHORT' | 'SPOT' }
  if (isOff(c.sym) || !fx('cluster') || !(c.usd >= CL_USD) || w.g.every(g => g === 'proj' || g === 'mm')) return;
  const box = rt().cl ||= new Map(), x = box.get(c.key) || { w: new Map(), told: 0 }, t = now(); for (const [a, v] of x.w) if (t - v.t > CL_WIN) x.w.delete(a);
  if (!x.w.size) x.told = 0; const old = x.w.get(w.a); x.w.set(w.a, { label: w.label, usd: (old?.usd || 0) + c.usd, t, h: c.h }); box.set(c.key, x);
  if (box.size > 3000) for (const [k, v] of box) if (![...v.w.values()].some(y => t - y.t < CL_WIN)) box.delete(k);
  const n = fx('clusterN'), need = c.hl ? (MAJOR.test(c.sym) ? Math.max(8, n * 2) : n + 1) : n; // trên Hyperliquid ví top mở BTC, ETH liên tục nên đòi nhiều hơn
  if (x.w.size < need) return; const own = owners([...x.w.keys()]), ppl = own.length;
  if (x.told && x.w.size < x.told + 3) return; x.told = x.w.size;
  const l = [...x.w.values()].sort((p, q) => q.usd - p.usd), sum = l.reduce((s, v) => s + v.usd, 0), mins = Math.max(1, Math.round((t - Math.min(...l.map(v => v.t))) / 60000)), hl = !!c.hl;
  const act = c.hl === 'LONG' ? 'MỞ LONG' : c.hl === 'SHORT' ? 'MỞ SHORT' : 'MUA', coin = CHAINS[c.ck];
  const same = own.filter(g => g.l.length > 1).slice(0, 3).map(g => `${g.l.slice(0, 5).map(a => esc([...(x.w.get(a).label)].slice(0, 24).join(''))).join(', ')}${g.l.length > 5 ? '...' : ''} (${[...g.why].slice(0, 2).join(', ')})`);
  const head = `${ppl < need ? '⚠️' : '🔥'} <b>${x.w.size} VÍ CÙNG ${act} ${esc(c.sym)}${ppl < need ? `, CÓ THỂ CHỈ ${ppl} NGƯỜI` : ''}</b> · ${hl ? 'Hyperliquid' : coin.name}\nTrong ${mins} phút, tổng <b>${usd(sum)}</b>${same.length ? `\n🕸 Có vẻ cùng một chủ: ${same.join('; ')}${ppl < need ? '. Một người chia nhiều ví có thể để tạo sóng.' : `. Tính ra khoảng <b>${ppl}</b> người.`}` : ''}\n\n${l.slice(0, 8).map(v => `• ${esc([...v.label].slice(0, 40).join(''))}: ${usd(v.usd)} · ${clock(v.t).slice(0, 5)}`).join('\n')}${l.length > 8 ? `\n• và ${l.length - 8} ví nữa` : ''}`;
  const get = hl ? () => hlCoinStats(c.coin) : () => coinStats(c.ck, { ...c.m, chk: true }), buy = hl ? [['Hyperliquid', 'https://app.hyperliquid.xyz/trade/' + c.sym.split('/').map(encodeURIComponent).join('/')]] : buyLinks(c.ck, c.m.t);
  const ref = hl ? '' : `\n<code>${c.m.t}</code>\n${lnk('Chart', `https://dexscreener.com/${coin.ds}/${c.m.t}`)}`, tx = c.h ? lnk(short(c.h), hl ? 'https://app.hyperliquid.xyz/explorer/tx/' + c.h : `${coin.ex}/tx/${c.h}`) : '';
  footer(get, c.m?.p || 0, buy, tx, f => `${head}${ref}\n${f}`).then(([a, later]) => alert(a, 1e13, null, false, later)).catch(e => log('Báo cụm mua:', e.message));
}

// ---------------------------------------------- 3. coin có nguy hiểm không ---
const gpLim = limiter(25), GP_NO = new Set(['hyper', 'pls', 'arc', 'stable', 'mega']);
const pctOf = x => (x === '' || x === null || x === undefined || !Number.isFinite(+x) ? null : +x * 100), pc = n => (n >= 10 || Number.isInteger(n) ? Math.round(n) : n.toFixed(1)) + '%';
export function judge(r) { // chấm theo dữ liệu GoPlus (mạng EVM)
  const on = k => r[k] === '1', bad = [], warn = [], info = [], trust = on('trust_list'), bt = pctOf(r.buy_tax), st = pctOf(r.sell_tax);
  if (on('is_honeypot')) bad.push('KHÔNG BÁN RA ĐƯỢC'); if (on('cannot_sell_all')) bad.push('không cho bán hết'); if (on('cannot_buy')) bad.push('không cho mua'); if (on('honeypot_with_same_creator')) bad.push('người tạo từng làm coin lừa');
  if (bt !== null || st !== null) (Math.max(bt || 0, st || 0) > 10 ? bad : Math.max(bt || 0, st || 0) > 1 ? warn : info).push(`thuế mua ${bt === null ? '?' : pc(bt)}, bán ${st === null ? '?' : pc(st)}`);
  if (!trust) {
    if (on('hidden_owner') || on('can_take_back_ownership')) bad.push('chủ giấu quyền kiểm soát'); if (on('owner_change_balance')) bad.push('chủ sửa được số dư'); if (on('selfdestruct')) bad.push('chủ xoá được coin');
    if (on('slippage_modifiable')) warn.push('chủ đổi được thuế'); if (on('transfer_pausable')) warn.push('chủ khoá được giao dịch'); if (on('is_blacklisted')) warn.push('có danh sách đen'); if (r.is_open_source === '0') warn.push('mã nguồn đóng');
    if (on('is_mintable') && !/^(0x0+)?$/.test(r.owner_address || '')) warn.push('chủ in thêm được');
  }
  // Ví ôm hàng: bỏ hợp đồng (pool, khoá), ví đốt và ví sàn
  const hs = (r.holders || []).filter(h => !+h.is_contract && !+h.is_locked && !/^0x0{30}|dead$/i.test(h.address) && !CEX[lc(h.address)]).map(h => pctOf(h.percent) || 0), top = hs.slice(0, 10).reduce((s, x) => s + x, 0), one = Math.max(0, ...hs);
  if (one > 20) warn.push(`một ví giữ ${pc(one)}`); else if (top > 40) warn.push(`10 ví lớn giữ ${pc(top)}`); else if (hs.length) info.push(`10 ví lớn giữ ${pc(top)}`);
  const lp = (r.lp_holders || []).filter(h => !+h.is_locked && !+h.is_contract && !/^0x0{30}|dead$/i.test(h.address)).reduce((s, h) => s + (pctOf(h.percent) || 0), 0); if (lp > 50 && !trust) warn.push('thanh khoản chưa khoá');
  return verdict(bad, warn, info);
}
export function judgeSol(r) {
  const on = k => r[k]?.status === '1', bad = [], warn = [], info = [], trust = +r.trusted_token === 1; if (String(r.non_transferable) === '1') bad.push('KHÔNG CHUYỂN ĐI ĐƯỢC');
  if (!trust) { if (on('balance_mutable_authority')) bad.push('chủ sửa được số dư'); if (on('freezable')) bad.push('chủ đóng băng được ví'); if (on('mintable')) warn.push('chủ in thêm được'); if ((r.transfer_hook || []).length) warn.push('có luật chuyển riêng'); }
  const fee = +r.transfer_fee?.current_fee_rate?.fee_rate || 0; if (fee > 0) (fee > 0.1 ? bad : warn).push(`phí chuyển ${pc(fee * 100)}`);
  const hs = (r.holders || []).filter(h => !+h.is_locked && !SCEX[h.account] && !(r.dex || []).some(d => d.id === h.account)).map(h => pctOf(h.percent) || 0), top = hs.slice(0, 10).reduce((s, x) => s + x, 0);
  if (top > 60) warn.push(`10 ví lớn giữ ${pc(top)}`); else if (hs.length) info.push(`10 ví lớn giữ ${pc(top)}`); return verdict(bad, warn, info);
}
const verdict = (bad, warn, info) => bad.length ? `⛔ ${[...bad, ...warn].slice(0, 4).join(', ')}` : warn.length ? `⚠️ ${[...warn, ...info].slice(0, 4).join(', ')}` : `✅ chưa thấy dấu hiệu xấu${info.length ? ` (${info.join(', ')})` : ''}`;
export const safety = (ck, t) => (!t || GP_NO.has(ck) ? Promise.resolve('') : keep(`gp${ck}${t}`, 30 * 60000, async () => {
  await gpLim(); const u = ck === 'sol' ? 'solana/token_security' : `token_security/${CHAINS[ck].id}`, j = await http(`https://api.gopluslabs.io/api/v1/${u}?contract_addresses=${t}`, {}, 10000), r = j?.result && (j.result[t] || Object.values(j.result)[0]);
  if (!r) throw new Error('chưa có dữ liệu'); return ck === 'sol' ? judgeSol(r) : judge(r);
}));
// Số liệu + dòng an toàn (chỉ khi là lệnh mua coin lạ)
async function coinStats(ck, m) {
  const want = m.chk && m.t && !isBase(m.sym) && fx('safe'), [a, b] = await Promise.all([tokenStats(ck, m), want ? within(safety(ck, m.t).catch(e => (log('An toàn coin:', ck, e.message), 'chưa kiểm tra được')), 9000, 'chưa kiểm tra được') : '']);
  return b ? { ...a, safe: b } : a;
}

// ------------------------------------------------- 2. tên sàn của địa chỉ ---
const META = 'https://metadata.services.blockscout.com/api/v1/metadata', EXN = [[/binance/i, 'Binance'], [/coinbase/i, 'Coinbase'], [/kraken/i, 'Kraken'], [/ok(x|ex)/i, 'OKX'], [/bybit/i, 'Bybit'], [/kucoin/i, 'KuCoin'], [/gate/i, 'Gate'], [/bitget/i, 'Bitget'], [/upbit/i, 'Upbit'], [/bithumb/i, 'Bithumb'], [/crypto\.com/i, 'Crypto.com'], [/bitfinex/i, 'Bitfinex'], [/mexc/i, 'MEXC'], [/htx|huobi/i, 'HTX'], [/bitstamp/i, 'Bitstamp'], [/gemini/i, 'Gemini'], [/robinhood/i, 'Robinhood']];
export const exName = l => EXN.find(([re]) => re.test(l || ''))?.[1] || '';
export function tagName(tags) { // chọn tên dễ hiểu nhất trong các nhãn
  const l = Array.isArray(tags) ? tags : [], nm = l.filter(t => t.tagType === 'name' && t.name).sort((a, b) => (b.ordinal || 0) - (a.ordinal || 0))[0]?.name || '', all = l.map(t => `${t.name} ${typeof t.meta === 'string' ? t.meta.slice(0, 300) : ''}`).join(' ');
  const ex = exName(l.filter(t => t.tagType !== 'note').map(t => t.name).join(' ')) || exName(/"info":\["([^"]+)"/.exec(all)?.[1]);
  if (ex && l.some(t => /deposit/i.test(t.name)) && !l.some(t => /hot wallet|cold wallet/i.test(t.name))) return `${ex} Deposit`; return nm || (ex ? `Sàn ${ex}` : '');
}
async function metaLabel(ck, a) { // nhãn của địa chỉ ví thường giống nhau trên mọi mạng EVM nên hỏi thêm nhãn bên Ethereum
  const ids = [...new Set([CHAINS[ck].id, 1])], r = await Promise.all(ids.map(id => http(`${META}?addresses=${a}&chainId=${id}&tagsLimit=10`, {}, 6000).then(j => tagName(Object.entries(j?.addresses || {}).find(([k]) => lc(k) === a)?.[1]?.tags)).catch(() => null)));
  if (r.every(x => x === null)) throw new Error('nhãn: không hỏi được'); return cleanLabel(r.find(Boolean) || '');
}
const learnt = (a, l) => { S.lab[a] = l; const k = Object.keys(S.lab); if (k.length > 20000) for (const x of k.slice(0, 2000)) delete S.lab[x]; save(); };
// Địa chỉ nạp riêng của từng khách chưa có nhãn: xem tiền có chạy tiếp về ví nóng của sàn không
const tracing = new Map(), TRACE = [4000, 170000, 420000, 1200000, 2700000];
export function trace(sc, a) {
  if (S.lab[a]) return Promise.resolve(S.lab[a]); if (sc.ck === 'sol') return Promise.resolve(''); const h = tracing.get(a); if (h) return h; if (tracing.size >= 300) return Promise.resolve('');
  const p = (async () => { for (const d of TRACE) { await sleep(d); const l = await sendsTo(sc, a).catch(() => ''); if (l) { learnt(a, l); return l; } } return ''; })().finally(() => tracing.delete(a)); tracing.set(a, p); return p;
}
export async function sendsTo(sc, a) {
  let logs = null, n = 0; // hỏi thẳng, không tính là máy hỏng nếu bị từ chối vì khoảng rộng
  for (const ep of sc.rpc.list(true).slice(0, 4)) for (const back of [40000, 9000, 1500]) {
    if (logs || ++n > 8) break; const head = sc.last || sc.rpc.top; if (!head) return '';
    try { const j = await post(ep.u, { jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [{ fromBlock: hex(Math.max(1, head - back)), toBlock: hex(head), topics: [T_TRANSFER, pad(a)] }] }, 12000); if (Array.isArray(j.result)) logs = j.result.filter(okLog); } catch { break; }
  }
  const to = {}; for (const l of logs || []) if (l.topics.length === 3) { const t = unpad(l.topics[2]); to[t] = (to[t] || 0) + 1; }
  const s = Object.entries(to).sort((x, y) => y[1] - x[1]), sum = s.reduce((x, y) => x + y[1], 0); if (!s.length || s.length > 4 || s[0][1] / sum < 0.8) return ''; // gửi lung tung thì không phải địa chỉ nạp
  const l = await labelOf(sc.ck, s[0][0], true), ex = (CEX[s[0][0]] || CEX_RE.test(l)) && exName(l); return ex ? `${ex} Deposit` : '';
}

// ---------------------------------------------- 5. ví theo dõi mở ví phụ ---
const FOL = { own: 2000, other: 25000 };
export async function suggest(sc, a, peer, value, sym, wait = 720000) {
  const users = watchers(a, sc.ck, w => (fx('follow') && value >= (picked(a) ? FOL.own : FOL.other) && !w.g.every(g => g === 'proj' || g === 'mm') && !ww().has(peer) && !me().asked?.[peer] ? { u: me(), w } : null)).filter(Boolean);
  if (!users.length || sc.ck === 'sol' || peer === ZERO || CEX[peer]) return 0; for (const { u } of users) { u.asked = { ...u.asked, [peer]: now() }; const k = Object.keys(u.asked); if (k.length > 500) for (const x of k.slice(0, 100)) delete u.asked[x]; }
  if (await labelOf(sc.ck, peer, true)) return 0; const l = await Promise.race([trace(sc, peer), sleep(wait).then(() => '')]); if (l || CEX[peer]) return 0; // địa chỉ nạp sàn cũng là ví mới tinh -> đợi xem có về sàn không
  const [code, nonce] = await Promise.all([sc.rpc.call('eth_getCode', [peer, 'latest']), sc.rpc.call('eth_getTransactionCount', [peer, 'latest'])]); if (!/^0x$/i.test(code || '0x') || Number(nonce) > 10) return 0;
  let n = 0; for (const { u, w } of users) as(u, () => {
    const d = Math.floor(now() / 864e5), c = u.folDay?.[0] === d ? u.folDay[1] : 0; if (c >= 8 || ww().has(peer)) return; u.folDay = [d, c + 1]; n++; save();
    alert(`👣 <b>VÍ PHỤ MỚI?</b>\n${esc(w.label)} vừa gửi <b>${usd(value)}</b> ${esc(sym)} sang một ví gần như mới tinh (${Number(nonce)} giao dịch), không thấy tiền về sàn.\n\n${lnk(short(peer), addrUrl(sc.ck, peer))} · ${CHAINS[sc.ck].name}\n<code>${peer}</code>\n\nTheo dõi luôn ví này không?`, value, null, false, null, null, { kb: [[btn('⭐ Theo dõi ví này', 'nf:' + peer), btn('❌ Bỏ qua', 'nx:' + peer)]] });
    u.folFrom = { ...u.folFrom, [peer]: [...w.label].slice(0, 30).join('') }; const k = Object.keys(u.folFrom); if (k.length > 100) delete u.folFrom[k[0]];
  }); return n;
}

// --------------------------------------------------- 4. chấm điểm từng ví ---
export async function dexScore(a, days) { // tính trên những giao dịch bot đã thấy
  const cut = now() - days * 864e5, m = {}; for (const [t, ck, tk, sym, s, u, n] of S.tr[a] || []) if (t > cut && ck !== 'hl') { const o = m[ck + ':' + tk] ||= { ck, tk, sym, bu: 0, bn: 0, su: 0, sn: 0 }; if (s > 0) { o.bu += u; o.bn += n; } else { o.su += u; o.sn += n; } }
  const l = Object.values(m).filter(o => o.bu > 0), by = {}; for (const o of l) if (o.bn > o.sn) (by[o.ck] ||= []).push(o.tk); const px = {}; for (const ck in by) if (CHAINS[ck]) { const r = await getPrices(ck, by[ck]).catch(() => ({})); for (const t in r) px[ck + ':' + t] = r[t].p; }
  let pnl = 0, win = 0, n = 0, unk = 0; const top = [];
  for (const o of l) { const left = Math.max(0, o.bn - o.sn), p = px[o.ck + ':' + o.tk]; if (left > o.bn * 0.02 && !p) { unk++; continue; } const v = o.su * Math.min(1, o.bn / Math.max(o.sn, 1e-18)) + left * (p || 0) - o.bu; pnl += v; n++; if (v > 0) win++; top.push([o.sym, v]); }
  top.sort((x, y) => y[1] - x[1]); return { pnl, win, n, unk, best: top[0], worst: top.at(-1) };
}
async function hlScore(a) {
  const [pf, f] = await Promise.all([info({ type: 'portfolio', user: a }, 20), info({ type: 'userFillsByTime', user: a, startTime: now() - 30 * 864e5, aggregateByTime: true }, 40)]), get = k => { const h = (pf || []).find(x => x[0] === k)?.[1]?.pnlHistory; return h?.length ? +h.at(-1)[1] : 0; };
  const win = (from) => { const c = {}; for (const x of f || []) if (+x.closedPnl && x.time > from) { const k = x.coin + Math.floor(x.time / 36e5); c[k] = (c[k] || 0) + +x.closedPnl; } const v = Object.values(c); return { win: v.filter(x => x > 0).length, n: v.length }; }; // gộp các lần chốt cùng coin trong một giờ
  return { w7: { pnl: get('week'), ...win(now() - 7 * 864e5) }, m30: { pnl: get('month'), ...win(0) } };
}
const rate = x => (x.n ? `${Math.round(x.win / x.n * 100)}% (${x.win}/${x.n})` : 'chưa có'), money = v => `${v >= 0 ? '🟢 +' : '🔴 -'}${usd(Math.abs(v))}`;
export const grade = x => x.n < 5 ? ['⚪', 'Chưa đủ dữ liệu'] : x.pnl > 0 && x.win / x.n >= 0.5 ? ['🟢', 'Đang làm tốt'] : x.pnl < 0 && x.win / x.n < 0.45 ? ['🔴', 'Đang thua, cân nhắc bỏ'] : ['🟡', 'Bình thường'];
export async function scorePage(a) {
  const w = ww().get(a); if (!w) return listPage(...rt().nav); const seenAt = (S.tr[a] || []).filter(x => x[1] !== 'hl').map(x => x[0]), since = seenAt.length ? Math.min(...seenAt) : 0, [d7, d30, hl] = await Promise.all([dexScore(a, 7), dexScore(a, 30), isAddr(a) && hlAct.get(a)?.on !== false ? hlScore(a).catch(() => null) : null]);
  const block = (n, x7, x30) => `${n}\n7 ngày: ${money(x7.pnl)} · thắng ${rate(x7)}\n30 ngày: ${money(x30.pnl)} · thắng ${rate(x30)}`, L = [`📊 <b>ĐIỂM CỦA ${esc(w.label)}</b>\n<code>${a}</code>`], used = hl && (hl.m30.n || hl.m30.pnl);
  if (used) { const g = grade(hl.m30); L.push(`${g[0]} <b>Hyperliquid: ${g[1]}</b>\n${block('Lãi/lỗ và tỉ lệ chốt lời:', hl.w7, hl.m30)}`); }
  if (d30.n || d30.unk || !used) { const g = grade(d30); L.push(`${g[0]} <b>Mua bán coin trên DEX: ${g[1]}</b>\n${d30.n ? block('Tính cả coin đang giữ theo giá hiện tại:', d7, d30) : 'Bot chưa thấy ví này mua coin nào.'}${d30.best && d30.n > 1 ? `\nKèo tốt nhất: ${esc(d30.best[0])} ${money(d30.best[1])}\nKèo tệ nhất: ${esc(d30.worst[0])} ${money(d30.worst[1])}` : ''}${d30.unk ? `\n${d30.unk} coin không còn giá nên chưa tính` : ''}${since ? `\n<i>Chỉ tính giao dịch bot thấy từ ${new Date(since).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</i>` : ''}`); }
  const same = kin(a); if (same) L.push(same); L.push('<i>Kết quả cũ không bảo đảm kết quả sau này.</i>'); return { t: L.join('\n\n'), k: [[btn('🔄 Tính lại', 'sc:' + a), btn('🏆 Xếp hạng', 'sl')], [btn('↩️ Quay lại', 'w:' + a)]] };
}
export async function rankPage() {
  const l = [...ww().values()].filter(w => S.tr[w.a]?.some(x => x[1] !== 'hl') && (w.g.includes('manual') || w.g.includes('dex') || cfg(w.a).fav)).sort((x, y) => S.tr[y.a].length - S.tr[x.a].length).slice(0, 60), r = [];
  for (let i = 0; i < l.length; i += 6) r.push(...await Promise.all(l.slice(i, i + 6).map(async w => ({ w, s: await dexScore(w.a, 30) })))); r.sort((x, y) => y.s.pnl - x.s.pnl); const o = r.filter(x => x.s.n);
  return { t: `<b>🏆 XẾP HẠNG VÍ</b> (30 ngày, mua bán coin trên DEX)\n\n${o.length ? o.slice(0, 15).map((x, i) => `${i + 1}. ${grade(x.s)[0]} ${esc([...x.w.label].slice(0, 28).join(''))}: ${money(x.s.pnl)} · ${rate(x.s)}`).join('\n') : 'Chưa có ví nào mua coin từ lúc bot bắt đầu ghi. Quay lại sau vài ngày.'}\n\n<i>⚪ là chưa đủ 5 coin để đánh giá. Ví chỉ chơi Hyperliquid thì mở từng ví, bấm 📊.</i>`, k: [...o.slice(0, 5).map(x => [btn(`📊 ${[...x.w.label].slice(0, 30).join('')}`, 'sc:' + x.w.a)]), [btn('↩️ Quay lại', 'p:main')]] };
}

// ---------------------------------------------------- 6. tổng kết mỗi tối ---
const vnDay = (t = now()) => new Date(t + 7 * 36e5).toISOString().slice(0, 10), vnHour = (t = now()) => new Date(t + 7 * 36e5).getUTCHours();
export function dailyText(from = now() - 864e5) {
  const T = {}, A = []; let n = 0;
  for (const w of ww().values()) { let c = 0, u = 0; for (const [t, ck, tk, sym, s, v] of S.tr[w.a] || []) if (t > from && (isMine(w) || !isOff(sym))) { const o = T[(ck === 'hl' ? 'hl' : 'dex') + ck + tk] ||= { ck, sym, b: new Map(), s: new Map() }; const m = s > 0 ? o.b : o.s; m.set(w.a, (m.get(w.a) || 0) + v); c++; u += v; n++; } if (c) A.push([w.label, c, u]); }
  if (!n) return '🌙 <b>TỔNG KẾT HÔM NAY</b>\n\nCác ví bạn theo dõi không mua bán coin nào đáng kể.';
  const sum = m => [...m.values()].reduce((x, y) => x + y, 0), all = Object.values(T), row = (o, m, hl) => `• <b>${esc(o.sym)}</b>${hl ? '' : ` (${TAG[o.ck] || o.ck})`}: ${m.size} ví, ${usd(sum(m))}`, pick = (hl, k) => all.filter(o => (o.ck === 'hl') === hl && o[k].size).sort((x, y) => y[k].size - x[k].size || sum(y[k]) - sum(x[k])).slice(0, 5).map(o => row(o, o[k], hl)).join('\n');
  const part = (t, x) => (x ? `\n\n${t}\n${x}` : ''); A.sort((x, y) => y[2] - x[2]);
  return `🌙 <b>TỔNG KẾT HÔM NAY</b>${part('🟢 <b>Mua nhiều nhất trên DEX</b>', pick(false, 'b'))}${part('🔴 <b>Bán nhiều nhất trên DEX</b>', pick(false, 's'))}${part('📈 <b>Hyperliquid: Mua/Long nhiều nhất</b>', pick(true, 'b'))}${part('📉 <b>Hyperliquid: Bán/Short nhiều nhất</b>', pick(true, 's'))}${part('🏃 <b>Ví hoạt động mạnh nhất</b>', A.slice(0, 3).map(x => `• ${esc([...x[0]].slice(0, 34).join(''))}: ${x[1]} lệnh, ${usd(x[2])}`).join('\n'))}`;
}
export function dailyTick(t = now()) { if (vnHour(t) < 21) return 0; let n = 0; for (const u of users()) as(u, () => { const d = vnDay(t); if (u.dayDone === d) return; u.dayDone = d; save(); if (fx('daily') && !u.paused && ww().size) { alert(dailyText(t - 864e5), 1e12); n++; } }); return n; }

// ------------------------------------- 7. coin lạ chuyển vào ví Upbit/Bithumb ---
const KR = { Upbit: ['0x390de26d772d2e2005c6d1d24afc902bae37a4bb', '0x0e58e8993100f1cbe45376c410f97f4893d9bfcd', '0x5e032243d507c743b061ef021e2ec7fcc6d3ab89', '0xba826fec90cefdf6706858e5fbafcb27a290fbe0'],
  Bithumb: ['0x17e5545b11b468072283cee1f066a059fb0dbf24', '0x88d34944cf554e9cccf4a24292d891f620e9c94f', '0x3052cd6bf951449a984fe4b5a38b46aef9455c8e', '0x2140efd7ba31169c69dfff6cdc66c542f0211825', '0xa0ff1e0f30b5dda2dc01e7e828290bc72b71e57d', '0xc1da8f69e4881efe341600620268934ef01a3e63', '0xb4460b75254ce0563bb68ec219208344c7ea838c', '0x15878e87c685f866edfaf454be6dc06fa517b35b', '0x558553d54183a8542f7832742e7b4ba9c33aa1e6'] };
const KR_OF = Object.fromEntries(Object.entries(KR).flatMap(([n, l]) => l.map(a => [a, n]))), KR_API = { Upbit: 'https://api.upbit.com/v1/market/all', Bithumb: 'https://api.bithumb.com/v1/market/all' }, KR_ON = ['eth', 'bsc', 'base', 'arb'], KR_MIN = 500;
const krList = ex => keep('kr' + ex, 600000, async () => { const l = await http(KR_API[ex]), s = new Set((Array.isArray(l) ? l : []).map(x => String(x.market || '').split('-')[1]?.toUpperCase()).filter(Boolean)); if (s.size < 50) throw new Error('danh sách ' + ex + ' lạ'); return s; });
export async function krCheck(sc, logs) { // logs: các lần token chuyển vào ví nóng của hai sàn
  const jobs = {}; for (const l of logs) { if (l.topics?.length !== 3 || !l.data || l.data === '0x') continue; const ex = KR_OF[unpad(l.topics[2])], from = unpad(l.topics[1]), t = lc(l.address); if (!ex || KR_OF[from] || skipLog(sc.c, t)) continue; const k = ex + sc.ck + t, v = BigInt(l.data.slice(0, 66)); if (v && !(now() - (S.krSeen[k] || 0) < 7 * 864e5) && (!jobs[k] || v > jobs[k].v)) jobs[k] = { k, ex, t, v, from, h: l.transactionHash }; }
  const js = Object.values(jobs); if (!js.length) return 0; const px = await getPrices(sc.ck, js.map(j => j.t)); let n = 0;
  for (const j of js) {
    const p = px[j.t]; if (!p) continue; if (!p.p || isBase(p.sym) || LST.test(p.sym) || !(p.liq >= 100000)) { if (p.p === 0 || p.p) S.krSeen[j.k] = now(); continue; }
    const v = await sc.val(j.t, j.v, p); if (v < KR_MIN) continue; const has = await krList(j.ex).catch(() => null); if (!has) continue; S.krSeen[j.k] = now(); save(); if (has.has(p.sym.toUpperCase())) continue;
    const other = j.ex === 'Upbit' ? 'Bithumb' : 'Upbit', oh = await krList(other).catch(() => null), fl = await labelOf(sc.ck, j.from, true).catch(() => ''), m = { t: j.t, sym: p.sym, p: p.p, chk: true }, amt = v / p.p; n++;
    for (const u of users()) as(u, async () => { if (u.paused || !fx('kr')) return;
      const [a, later] = await footer(() => coinStats(sc.ck, m), p.p, buyLinks(sc.ck, j.t), lnk(short(j.h), `${sc.c.ex}/tx/${j.h}`), f => `🇰🇷 <b>COIN LẠ VÀO VÍ ${j.ex.toUpperCase()}: ${esc(p.sym)}</b> · ${sc.c.name}\n💵 ${num(amt)} ${esc(p.sym)} (${usd(v)})\n⬅️ Từ: ${lnk(fl || short(j.from), addrUrl(sc.ck, j.from))}\n${j.ex} chưa có ${esc(p.sym)}${oh?.has(p.sym.toUpperCase()) ? `, nhưng ${other} đã có` : ''}.\n⚠️ Chỉ là dấu hiệu: có thể sàn đang thử ví, cũng có thể ai đó gửi nhầm.\n<code>${j.t}</code>\n${lnk('Chart', `https://dexscreener.com/${sc.c.ds}/${j.t}`)}\n${f}`); alert(a, 1e13, null, false, later);
    })?.catch(e => log('Báo KR:', e.message));
  } save(); return n;
}
async function krLoop() {
  const last = {}, to = Object.keys(KR_OF).map(pad); await sleep(30000);
  for (;;) {
    if (users().some(u => !u.paused && (u.fx?.kr ?? FX.kr))) for (const ck of KR_ON) try {
      const sc = scanners[ck], p = await sc.rpc.pick(); if (!p) continue; const head = p.head - 2; if (!last[ck]) { last[ck] = head; continue; } let from = Math.max(last[ck] + 1, head - Math.ceil(Math.max(600, 150 * net.f) / sc.rpc.bt)); const logs = [];
      while (from <= head) { const end = Math.min(head, from + p.ep.range - 1); logs.push(...await sc.rpc.raw(p.ep, 'eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(end), topics: [T_TRANSFER, null, to] }], 20000) || []); from = end + 1; } last[ck] = head; await krCheck(sc, logs);
    } catch (e) { log('KR', ck, e.message); }
    for (const k in S.krSeen) if (now() - S.krSeen[k] > 14 * 864e5) delete S.krSeen[k]; await sleep(60000 * net.f);
  }
}

// ------------------------------------------------------------ 8. Solana ---
const SOL_CEX = {"Binance": "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", "Bitget": "A77HErqtfN1hLLpvZ9pCtu66FEtM8BveoaKbbMoZ4RiR 3bLkLrRvkwHMrqyoCaDSCn6bZnpfJCVsHxcmznUwB1p5 42zAGwv37eZFwwcExfCAV9oSw2kNQX3aBxsbM6zvQECM YiZeibU6zzEHyKiSTjygXUPkMktKj9a3DCAcWmZ4XjF AvLGED7RBzYv4AuvkgFSCFMqyB2WjUff7TVKVEv5MjMs 48Zo7g9SReCWmNtCvr2es4H9CLCRQHrSND2Wzi61sCsQ 57WSBnNTC2MaqpY6NWLdNjhrELced4jSGV2hLSpjzct9 DP1FqoBnE23QNNz4LpT9FCQvETdJN4nph5c11NiinrGg AyhsmFptkM251V1AoH2gf8d4QUnxUkkmaDqFfFwBwGni 4S8C1yrRZmJYPzCqzEVjZYf6qCYWFoF7hWLRzssTCotX 7TWnq4WeYcwQWBCwKeEX2Q9xqVtthPGkB7adNvueuVuh EPxGiguU5j5tKFnMQpzMrzczEQ5NRtLWrpG9fADvtadX 8ZPaybdHeNwpoxmU1ALcbLoE3eK443Jq4emk82VCscag 3RtJvxpkok13LGQsQ3Ye4QvCkbP3ioMpra7ccuf9XqsF Bk57qr4wSvzCqGKHD2vAc6n88oHyDoD8b3HnvGEF5iQN 3NCT4RE6ix2Qfdw1c5kfNYBfJmVHPcJd9cABQ6aP6Zzg 7ScZfANFtjzDZWk94DLb2eZUs8zBgYmnotYrsDd1MfYv HnxVDcZamsojYy3AFZndHEtQ9y5sf1H1V1pyLYyWk3BN H4QWaqSy5TDXvy5hCRWRvQ2LfwF24r8q8aSCpHqBxEU4 2B6LPPUeuuEHWJw4GRcYABA9sBeqNdBpTEj1EVQaha6U", "Gate": "u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w HiRpdAZifEsZGdzQ5Xo5wcnaH3D2Jj9SoNsUzcYNK78J CLNEVwuSAiGsvPtE74yLhda4beNfd8qfZXVKkUcAJZDL CVMV7614DjSjY114GwHhG1HNFXofceziDpuGz7VjDD5K G9XFfWz6adb9wFDKN2v7HfmJDgAc2hirrTwBmca4w26C E2tbmDk29G6jHdrgwHC6kXGFfDsyrXUyWjD3e3ZB4oNp EnYo9PZuYwhJNi2hnk5AgsJaoNegscFF5CJkSPx1f7td HMbkbJVNitT3t4EtaDJeUtwfTFGYcjU6vhE7h7dqxDzJ Egf5D8NKBivJavLKmCssE93J7X6fKvEPQwFTWLZUnaSN AGrghB4tNEJhWsPoQ73We5KAvgp6q512BkBx6fqY4i4b DevD35PrcsJfg9CwpypmrD7GsYMRQpZQx6rfeSbkVtFp 5zzEaL86dT4cTz6reodbz6Rg9Wvet18216DTiWGEVLFG J2f6waBNipqqn2k6d9uw3bwpbapGr2pLKZd9mDczCgfz 82KzHDyeqYckpoppcby7ZyWvWUyEwHLxDWfCTSMG6dn9 BmDYcavQw3hKZAvXQt5QMkj5dBtpmhCCGJkH26SRkPxA", "KuCoin": "BmFdpraQhkiDQE6SnfG5omcA1VwzqfXrwtNYBwWTymy6 EkUy8BB574iEVAQE9dywEiMhp9f2mFBuFu6TBKAkQxFY HVh6wHNBAsG3pq1Bj5oCzRjoWKVogEDHwUHkRz3ekFgt 3VRJ7acLUS9RYLLgRMenM6BqBVVQpY7xFXa7jKDdYw6M EEnu7YoRDnZ1EHHggnnQoFk7fUjNQrXQw33vgFWwMJn 57vSaRTqN9iXaemgh4AoDsZ63mcaoshfMK8NP3Z5QNbs EfwJn8cXCYhcGrsavxWSDbUFHPrCK9gvdCr6AVywFBPg DBmae92YTQKLsNzXcPscxiwPqMcz9stQr2prB5ZCAHPd FZ1t8TZtx7VSCQdBsxvFJiezj9paUBF6Ub7RKA2eTGyE GL8T72PKygWaYrLKtSteN9UUvYYnuC8azNDunk4eaqqQ 6BhBoBB47wSGjK5uzcGWNcTf2oNRPQNuv6GVdkNyj9PB 7gQ1CfjdysJkSEVSDXNjJHnzrqvP2zQYQDJHJP67o1bb AGVhmrhDi3RKLu9nxnRqp3CUpaG3SVeYXWkWcygHAk8N CAxKWUpSbsNsWu2gEFjed64jrNxiNYfRMVEMahshHotb FPRFLszBJFHCThF2yWvkGkfvtwyFPRGX9MFHnDGP6UYp", "OKX": "CeGyfZdtbjzC5FeVXCBdYE1v397yxxqYgmMcUwtouJUu 6Attw9NcFspCAreufvQ3mW8aqXEk6MDceeoC8obw45cJ CE8joA143dBjsCFTeBxBs3kNGNU87WH6Q7GMMfxPzSr2 FefAbVt2EgXMGxeJb6sB1k5pQJhiGPxw4mB1zeUohZLk BEaiMhcc4Kao7B4hoq6r9m8neUpfimUMwhzugKxtkZw6 5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD APJmXrtC9TUAg5gcjbcsVUiVzeDv85xLZRLad1GiQTNE 5kiqH41rz2wPoNH5FuDJ3x8dB3EEe3XGoSWy2485tAp9 8dUc88Nss8uhqzzFvUQhepkwZaVrfzpoCfKjCXGkdzAG 44DwSkZbY2PVo9wfFP21D7HG7xf5rw8QaF6xSLGSfm7P 945SJTwsBSqwEEgtKMnhcLDnJowP6YpJUTEykMVK5k6q 9un5wqE3q4oCjyrDkwsdD48KteCJitQX5978Vh7KKxHo FJS2rTjAQmFFRmVqtnkceGvLJrMwUPgCUfLjciuMYkSC 7fGw3UURsxk1szQ4buxQyEkiF4P6z7vx7sN1MHEguTJg BhJrLQEyFyrcf1746pHATzAZQpC1uk3SJf2AHHK7LW3K 5URmUviWsAtcciFXqgM7f1jmhvBULdQDT47dqDkrJUi 6NnzUC7mrM7ZgKdcMq1jPAdqh9TMgdsaVR1DNq6kce3A 7o9ukGhWvc71yYcjinKnrxMn2kFMyQD1iCG3romrzg7r 7CtzEcGeYpMfR1aEi1Gbt8GRHDPH9uDB6GNTsBABqSmo GcFZHQVJ2icPGLrA9qPLq88b7eqBXSUcdL1utUtUfcSD BWZqi67kXsvf5crjd19Fb3gmf3DCipGE8eWWJT2YHDXQ CGZAHxBannZzYK3rzVdG1e3uNjMxrmaXDhLEZxQBbueq EBVigEhxvkWUwreG98kTh5FbZEjnXTXC5ANZtLz4YpHQ HnLezgQkNVWMp2AV6mcHM1Ljst32kfsoVnYUkvXuQpjg is6MTRHEgyFLNTfYcuV4QBWLjrZBfmhVNYR6ccgr8KV FmpbkPgxjoYBJ6ac6YMhZ1FycCwuG8Zs2epxgsGFYvf6 C68a6RCGLiPskbPYtAcsCjhG8tfTWYcoB4JjCrXFdqyo AEZoku1fLfUz5JYJ3kJ5YVdf3QT1T4RwdggGbuR8Eakd CBEADkb8TZAXHjVE3zwad4L995GZE7rJcacJ7asebkVG 3WjxkXbu9JBosUWUnJpjzec7Wa4rSkWo9khUbbLDCssk 3LzmBquLMap6ak2ofyeDbH99VhJ84k336RJzkLBwq3b1 9bAV2yg9oTWMc3sTdXhSeyDhuxs3iYfqvBzq1boYTLJT 8wM44Ryv9DFCSfkgUnPEPgnsc53arT4cnmXL6LnnC4UW 9cFGNecbnLNiyYNZYKjN8egmMVrvn7HBQUCN9y6uXeYk Da8RuzF4whvWoQP8DD1rZMTi2i1u2VHFcU8zFrwfdBzA 9aiqyEUmwb63yUjwPHwY4jR68Pj5QsCQBGhYWRJEwXZA 3bwCjRXv4LASkv7DbLRJi7fDXgRRfEZhEstDVoZsjEHR C1Fr2dLHvNMWKFuiM5nK5StfgWjbM6QcZcC5nkcYghkJ 8PFD2CYF275p8YdRmhk4C1wcNoKeRVrouYdMbZV6HwHH 3n7E2gZmCaDGpmvmHVHhHg13x7y1zG37tnEXvizxnKY1", "HTX": "88xTWZMeKfiTgbfEmPLdsUCQcZinwUfk25EBQZ21XMAZ BY4StcU9Y2BpgH8quZzorg31EGE4L1rjomN8FNsCBEcx 8NBEbxLknGv5aRYefFrW2qFXoDZyi9fSHJNiJRvEcMBE 5bJcc9eb2XE7mqcET2xDuAdMGuXWybb4YPmAHLjKLhQG", "Bitfinex": "FxteHmLwG9nk1eL4pjNve3Eub2goGkkz6g6TbvdmW46a FyJBKcfcEBzGN74uNxZ95GxnCxeuJJujQCELpPv14ZfN GnCRxKqUEPouYMvTb5nJMGrDB3VkTXZnDTaDuVZdnWA3 J4rzLDLhLWFpjSgCMCcxTU84bQ8AH5vhgjwq7SjYVk8Q"};
const SCEX = Object.fromEntries(Object.entries(SOL_CEX).flatMap(([n, l]) => l.split(' ').map(a => [a, 'Sàn ' + n]))), WSOL = 'So11111111111111111111111111111111111111112', SOL_STABLE = ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'];
export class SolScanner {
  constructor() { Object.assign(this, { ck: 'sol', c: CHAINS.sol, last: 0, seen: new LRU(20000), born: new LRU(500), lag: [], lives: [], okAt: 0, err: 'chưa quét', skipped: 0, lost: 0, took: 0, live: { up: 0 }, sig: new Map(), ata: new Map(), rush: new Map(), noisy: new Map(), eps: [...(S.extraRpc.sol || []), ...CHAINS.sol.rpc].map((u, i) => ({ u, until: 0, bad: 0, pri: i })), lim: limiter(150), at: 0 }); }
  async rpc1(method, params, tries = 3, fast = false) {
    let last = new Error('mọi RPC đang lỗi'); const l = [...this.eps].sort((a, b) => Math.max(a.until, now()) - Math.max(b.until, now()) || a.bad - b.bad || a.pri - b.pri);
    for (const ep of l.slice(0, tries)) try { if (!fast) await this.lim(); const j = await post(ep.u, { jsonrpc: '2.0', id: 1, method, params }, 15000); if (j.error) { const e = new Error(String(j.error.message || '').slice(0, 120)); e.rpc = true; throw e; } ep.bad = 0; return j.result; }
    catch (e) { last = e; ep.bad++; if (!e.rpc || /limit|many/i.test(e.message)) ep.until = now() + Math.min(120000, (e.status === 429 ? 8000 : 3000) * 2 ** Math.min(ep.bad, 4)); } throw last;
  }
  want() { const l = [...walletsOn('sol')].filter(a => !(this.noisy.get(a) > now())), p = l.filter(picked); return p.concat(l.filter(a => !picked(a))); }
  async loop() { // hỏi từng ví xem có giao dịch mới: lưới an toàn cho đường nghe trực tiếp
    for (;;) {
      const l = this.want(), t = now(); if (!l.length) { this.okAt = now(); this.err = ''; await sleep(5000); continue; } let ok = 0;
      for (const a of l) try { await this.poll(a); ok++; } catch (e) { this.err = e.message; }
      if (ok) { this.okAt = now(); this.err = ''; } this.took = now() - t; for (const a of this.sig.keys()) if (!l.includes(a)) this.sig.delete(a); await sleep(Math.max(5000, (this.live.up >= l.length ? 60000 : 20000) * net.f - this.took));
    }
  }
  async poll(a) {
    const old = this.sig.get(a), r = await this.rpc1('getSignaturesForAddress', [a, { limit: 25, commitment: 'confirmed', ...(old && { until: old }) }]); if (!Array.isArray(r)) throw new Error('RPC trả dữ liệu sai khuôn dạng');
    const l = r.filter(x => SIG.test(x?.signature)); if (l[0]) this.sig.set(a, l[0].signature); else if (!old) this.sig.set(a, ''); if (old === undefined) return 0; if (l.length >= 25) this.skipped++;
    for (const x of l.reverse()) if (!x.err && !(x.blockTime && now() / 1000 - x.blockTime > 900)) await this.tx(a, x.signature).catch(() => {}); return l.length;
  }
  async listen() { // logsSubscribe chỉ nhận một địa chỉ mỗi lần đăng ký
    for (let f = 0; ; f++) { if (!this.want().length) { await sleep(3000); f = 0; continue; } const t = now(); await this.run(); if (now() - t > 120000) f = 0; else this.at++; await sleep(Math.min(300000, 2000 * 2 ** Math.min(f, 8))); }
  }
  run() {
    return new Promise(res => {
      const ws = new WebSocket(this.c.wss[this.at % this.c.wss.length]), pend = new Map(), sub = new Map(), who = new Map(), LIMIT = 150; let done = false, seen = now(), id = 0, tick, busy = false;
      const end = () => { if (done) return; done = true; clearInterval(tick); clearTimeout(open); this.live.up = 0; for (const p of pend.values()) p(null); try { ws.close(); } catch {} res(); }, open = setTimeout(end, 15000);
      const ask = (method, params) => new Promise(ok => { const i = ++id, t = setTimeout(() => { pend.delete(i); ok(null); }, 15000); pend.set(i, r => { clearTimeout(t); pend.delete(i); ok(r); }); const m = JSON.stringify({ jsonrpc: '2.0', id: i, method, params }); net.out += m.length; try { ws.send(m); } catch { end(); } });
      const add = async (key, a) => { const r = await ask('logsSubscribe', [{ mentions: [key] }, { commitment: 'confirmed' }]); if (typeof r?.result !== 'number') return false; sub.set(key, r.result); who.set(r.result, a); return true; };
      const sync = async () => {
        if (busy || done) return; busy = true;
        try {
          const l = this.want().slice(0, LIMIT), keys = new Map(l.map(a => [a, a])); for (const a of l.filter(picked).slice(0, 40)) for (const k of this.ata.get(a)?.l || []) keys.set(k, a);
          const put = async (k, a) => { if (!sub.has(k) && !done && !await add(k, a)) { if (!sub.size) end(); return false; } return true; }; // nghe ví trước, tiền USDC/USDT gửi vào không nhắc tên ví, phải nghe cả tài khoản token
          for (const [k, n] of [...sub]) if (!keys.has(k)) { sub.delete(k); who.delete(n); await ask('logsUnsubscribe', [n]); } for (const [k, a] of keys) if (!await put(k, a)) break;
          this.live.up = done ? 0 : l.filter(a => sub.has(a)).length; for (const a of l.filter(picked).slice(0, 40)) for (const k of await this.atas(a)) if (!await put(k, a)) return;
        } catch (e) { log('sol đăng ký:', e.message); } finally { busy = false; }
      };
      let beat = 0; ws.onopen = () => { clearTimeout(open); seen = now(); sync(); tick = setInterval(() => { if (now() - seen > 60000) return end(); sync(); if (++beat % 8 === 0) ask('getHealth', []); }, 2500); };
      ws.onmessage = m => {
        seen = now(); const s = String(m.data); net.in += s.length + 60; let j; try { j = JSON.parse(s); } catch { return; } if (j.id && pend.has(j.id)) return pend.get(j.id)(j);
        const v = j.params?.result?.value, a = who.get(j.params?.subscription); if (j.method !== 'logsNotification' || !a || !v || v.err || !SIG.test(v.signature) || this.seen.has(v.signature + a)) return; this.born.set(v.signature, { seen: now() }); this.tx(a, v.signature).catch(() => {});
      }; ws.onerror = end; ws.onclose = end;
    });
  }
  async atas(a) { const h = this.ata.get(a); if (h && now() - h.t < (h.l.length ? 36e5 : 600000)) return h.l; const l = []; this.ata.set(a, { t: now(), l: h?.l || [] }); for (const mint of SOL_STABLE) { const r = await this.rpc1('getTokenAccountsByOwner', [a, { mint }, { encoding: 'jsonParsed' }]).catch(() => null); for (const x of r?.value || []) if (isSol(x.pubkey)) l.push(x.pubkey); } this.ata.set(a, { t: now(), l }); return l; }
  async tx(a, h, n = 0) {
    const k = h + a; if (this.seen.has(k) || !W.has(a)) return; this.seen.set(k, 1); let d = null;
    // Ví chạy bot giao dịch liên tục sẽ ăn hết lượt gọi: ví bot tự tìm thì nghỉ 6 giờ, ví tự thêm thì nghỉ 10 phút
    const q = (this.rush.get(a) || []).filter(t => now() - t < 600000); q.push(now()); this.rush.set(a, q); if (q.length > (picked(a) ? 150 : 25)) { this.noisy.set(a, now() + (picked(a) ? 600000 : 6 * 36e5)); this.rush.delete(a); this.sig.delete(a); log('sol: ví giao dịch quá dày, tạm nghỉ', a.slice(0, 6)); return; }
    for (let i = 0; i < 6; i++) try { const r = await this.rpc1('getTransaction', [h, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: i % 2 ? 0 : 1 }], 3, i < 2); if (!r) throw new Error('chưa có'); d = await this.read(a, r); break; } catch (e) { if (i === 5) { this.lost++; this.seen.delete(k); log('sol tx', h.slice(0, 10), e.message); return; } await sleep([250, 600, 1500, 4000, 10000][i]); }
    if (!d) return; const b = this.born.get(h); if (b && d.at) b.at = d.at * 1000; await settle(this, a, h, d);
  }
  async read(a, r, w = null) {
    const m = r.meta, keys = (r.transaction?.message?.accountKeys || []).map(x => (typeof x === 'string' ? { pubkey: x } : x)); if (!m || m.err) return null; const idx = keys.findIndex(x => x.pubkey === a), own = keys[0]?.pubkey === a || !!keys[idx]?.signer, flow = new Map(), all = new Map();
    const each = (l, s) => { for (const x of l || []) { if (!x.owner || !isSol(x.mint)) continue; const o = all.get(x.mint) || { dec: x.uiTokenAmount.decimals, by: {} }; o.by[x.owner] = (o.by[x.owner] || 0n) + s * BigInt(x.uiTokenAmount.amount); all.set(x.mint, o); } }; each(m.preTokenBalances, -1n); each(m.postTokenBalances, 1n);
    let nd = idx >= 0 ? (m.postBalances[idx] - m.preBalances[idx] + (idx === 0 ? m.fee : 0)) / 1e9 : 0; for (const [mint, o] of all) { const v = o.by[a]; if (!v) continue; if (mint === WSOL) { nd += Number(v) / 1e9; continue; } if (o.dec === 0) continue; flow.set(mint, { v, dec: o.dec, by: o.by }); } // số thập phân 0 là NFT
    const [natPx, px] = await Promise.all([nativePrice('sol'), flow.size ? getPrices('sol', [...flow.keys()], true) : {}]), ins = [], outs = []; if ([...flow.keys()].some(t => !px[t]) || (!natPx && Math.abs(nd) > 0.001)) throw new Error('nguồn giá đang lỗi');
    const far = (by, s) => Object.entries(by).filter(([k, v]) => k !== a && (s > 0 ? v < 0n : v > 0n)).sort((x, y) => (y[1] * BigInt(-s) > x[1] * BigInt(-s) ? 1 : -1))[0]?.[0] || '';
    if (Math.abs(nd) * natPx >= 1 && !(flow.size && Math.abs(nd) < 0.02)) { // tiền thuê tài khoản token khoảng 0,002 SOL: bỏ qua
      let peer = '', best = 0; keys.forEach((x, i) => { const v = (m.postBalances[i] - m.preBalances[i]) * (nd > 0 ? -1 : 1); if (i !== idx && v > best) { best = v; peer = x.pubkey; } }); (nd > 0 ? ins : outs).push({ sym: 'SOL', amt: Math.abs(nd), usd: Math.abs(nd) * natPx, p: natPx, nat: true, peer });
    }
    for (const [t, o] of flow) { const p = px[t]; if (!p.p && !own) continue; const amt = Math.abs(Number(o.v)) / 10 ** o.dec, u0 = amt * (p.p || 0), u = u0 > p.liq * 3 ? 0 : u0; (o.v > 0n ? ins : outs).push({ t, sym: p.sym || short(t), amt, usd: u, p: p.p, mc: p.mc, peer: far(o.by, o.v > 0n ? 1 : -1) }); }
    if (!ins.length && !outs.length) return null; const value = worth(ins, outs), lim = w ? 0 : Math.min(minAll(a, 'sol'), noteMin(a)); if (value < lim || (value < 0.01 && !own)) return null; return { tx: { input: '' }, ins, outs, value, nft: false, own, at: r.blockTime };
  }
  timing(h) { const t = this.born.get(h); if (!t?.at) return; this.born.delete(h); const d = (now() - t.at) / 1000; if (d >= 0 && d < 300) { this.lag.push([d, 0]); if (this.lag.length > 20) this.lag.shift(); } }
  async internal() {} async val(t, v, p) { return Number(v) * p.p; }
}
for (const k of ['report', 'who', 'send']) SolScanner.prototype[k] = Scanner.prototype[k];

// ---------------------------------- chỗ chung cho mọi mạng sau khi đọc xong ---
const worth = (ins, outs) => { const sum = l => l.reduce((s, x) => s + x.usd, 0), so = sum(outs), si = sum(ins), v = Math.max(so, si); return so && si && v > 5 * Math.min(so, si) ? Math.min(so, si) : v; }; // giá lệch vô lý -> lấy bên nhỏ
// Mức thấp nhất đáng đọc: ví smart money mua từ 1000$ vẫn cần cho tin gộp và chấm điểm, dù chưa tới mức báo riêng
const noteMin = a => ((W.get(a) || []).some(u => rt(u).W.get(a)?.g.some(g => g !== 'proj' && g !== 'mm')) ? CL_USD : Infinity);
async function settle(sc, a, h, d) {
  if (d.opt || d.lpm) await capFill(sc.ck, (d.opt || d.lpm).u || d.lpm.m); if (isMM(a)) d.mm = await mmTrack(sc, a, d, h);
  const got = noteMin(a) === Infinity && isMM(a) ? null : noteTrade(sc.ck, a, d, h); tie(sc, a, d);
  await Promise.all(watchers(a, sc.ck, w => {
    if (got) cluster(w, { key: sc.ck + got.t, ck: sc.ck, sym: got.sym, usd: d.value, h, m: { t: got.t, sym: got.sym, p: got.p } });
    return d.value >= minFor(w, 'evm') && Promise.resolve(sc.report(w, d.tx, d.ins, d.outs, d.value, d.nft, d.own, h, d)).catch(e => log('Soạn tin:', e.message));
  }));
  d.mm?.flow?.(); if (isMM(a) && d.value >= SIG_MIN) sigAdd(d.opt ? d.opt.k : d.lpm?.k, sc.ck, d.opt ? d.opt.u : d.lpm?.m);
  if (d.own && d.outs.length && !d.ins.length && !d.nft && !SEL_STAKE.has(String(d.tx.input || d.tx.data || '').slice(0, 10))) { const o = [...d.outs].sort((x, y) => y.usd - x.usd)[0]; if (o.peer && o.peer !== ZERO && o.peer !== HL_BRIDGE) suggest(sc, a, o.peer, d.value, o.sym).catch(e => log('Gợi ý ví:', e.message)); }
}

// =========================================================== PHẦN 3.2 ===
// ----------- ví MM: thêm/rút thanh khoản, quyền mua, và đường đi của coin ---
const T_V2 = { add: '0x4c209b5fc8ad50758f13e2e1088ba56a560dff690a1c6fef26394f4c03821c4f', rem: ['0xdccd412f0b1252819cb1fd330b93224ca42612892bb3f4f789976e6d81936496', '0x5d624aa9c148153ab3446c1b154f660ee7701e549fe9b62dab7171b1c80e6fa2'] };
const T_V3 = { add: ['0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f', '0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde'], rem: ['0x0c396cd989a39f4459b5fa1aed6a9a8dcdbc45908acfd67e028cd568da98982c', '0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4'], got: '0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01', mod: '0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec' };
var T_LPX = new Set([...T_V3.rem, T_V3.got]);
const ORGS = [[/dwf/i, 'DWF Labs'], [/winter/i, 'Wintermute'], [/jump/i, 'Jump Trading'], [/\bgsr\b/i, 'GSR'], [/cumberland/i, 'Cumberland'], [/amber/i, 'Amber Group'], [/b2c2/i, 'B2C2'], [/galaxy/i, 'Galaxy Digital'], [/falconx/i, 'FalconX'], [/flow ?traders/i, 'Flow Traders'], [/flowdesk/i, 'Flowdesk'], [/keyrock/i, 'Keyrock'], [/\bauros\b/i, 'Auros'], [/selini/i, 'Selini Capital'], [/kronos/i, 'Kronos Research'], [/caladan|alphalab/i, 'Caladan'], [/gravity ?team/i, 'Gravity Team'], [/\bqcp\b/i, 'QCP Capital'], [/portofino/i, 'Portofino']];
const mmList = () => [...MMS, ...Object.keys(S.mmW).map(a => ({ a, label: S.mmW[a] }))], isMM = a => a in S.mmW || MMS.some(x => x.a === a);
const mmOrg = a => { const l = S.mmW[a] || MMS.find(x => x.a === a)?.label || ''; return ORGS.find(([re]) => re.test(l))?.[1] || l.split(' ')[0]; };
const word = (l, i) => { const x = (l.data || '').slice(2 + i * 64, 66 + i * 64); return x.length === 64 ? BigInt('0x' + x) : 0n; };
// Thêm hay rút thanh khoản: dựa vào sự kiện của pool, không đoán theo dòng tiền. Phải là LP của chính ví này, vì nhiều coin có thuế tự thêm LP khi người khác giao dịch
export function lpOf(logs, a, ins, outs, own) {
  let add = 0, rem = 0, fee = 0; const mv = (t, f, to) => logs.some(l => l.topics?.[0] === T_TRANSFER && l.topics.length === 3 && (!t || lc(l.address) === t) && (!f || unpad(l.topics[1]) === f) && (!to || unpad(l.topics[2]) === to));
  for (const l of logs) {
    const t = l.topics?.[0], p = lc(l.address);
    if (t === T_V2.add) { if (mv(p, null, a)) add++; } else if (T_V2.rem.includes(t)) { if (mv(p, a, null)) rem++; }
    else if (T_V3.add.includes(t)) { if (own || mv(null, a, p)) add++; } else if (T_V3.rem.includes(t)) { if (own || mv(null, p, a)) word(l, 0) ? rem++ : fee++; }
    else if (t === T_V3.mod) { const v = BigInt.asIntN(256, word(l, 2)); if (own || mv(null, v > 0n ? a : p, v > 0n ? p : a)) v > 0n ? add++ : v < 0n ? rem++ : fee++; } else if (t === T_V3.got && own) fee++;
  }
  const sum = l => l.reduce((s, x) => s + x.usd, 0), so = sum(outs), si = sum(ins), k = add && so > 5 * si ? 'add' : rem && si > 5 * so ? 'rem' : fee && !add && !rem && si > 5 * so ? 'fee' : ''; if (!k) return null;
  const l = [...(k === 'add' ? outs : ins)].filter(x => x.usd).sort((x, y) => y.usd - x.usd); return l.length ? { k, m: l.find(x => !isBase(x.sym)) || l[0] } : null;
}
const share = (m, v) => (m.liq > 0 && m.liq < 1e12 && !isBase(m.sym) ? v / m.liq : 0);
function lpText(x, big, small, v) {
  const s = share(x.m, v), sym = esc(x.m.sym), T = { add: ['💧 THÊM THANH KHOẢN', 'Đã thêm thanh khoản'], rem: ['🚱 RÚT THANH KHOẢN', 'Đã rút thanh khoản'], fee: ['💰 LẤY PHÍ / TIỀN TỪ LP', 'Đã lấy phí/tiền từ LP'] }[x.k];
  const L = s && x.k !== 'fee' ? [`🏊 Bằng khoảng <b>${s >= 1 ? 'hơn 100%' : pc(s * 100)}</b> pool lớn nhất (${usd(x.m.liq)})`] : [];
  return { title: `${T[0]} ${sym}`, lines: [`${x.k === 'add' ? '📤' : '📥'} ${big}`, ...L], mine: [`${T[1]}: ${small}`, ...L].join('\n') };
}
const vnDate = t => new Date(t).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' });
const OPT = { ex: '🎯 THỰC HIỆN QUYỀN MUA', cl: '🎯 THỰC HIỆN QUYỀN MUA (trừ thẳng bằng coin)', put: '🎯 THỰC HIỆN QUYỀN BÁN', bor: '🤝 MƯỢN COIN TỪ ESCROW:', rep: '↩️ TRẢ COIN ĐÃ MƯỢN CHO ESCROW:', gr: '📝 ĐƯỢC CẤP QUYỀN MUA', red: '🔓 LẤY LẠI COIN TỪ ESCROW:' };
async function optText(sc, o, one) {
  const sym = esc(o.u.sym), P = o.u.p, up = P / o.K - 1, left = await within(sc.dec(o.opt, {}).then(d => sc.count(o.opt, '0x18160ddd', d)).catch(() => null), 4000, null), n = `${full2(o.amt)} ${o.u.t ? lnk(o.u.sym, `https://dexscreener.com/${sc.c.ds}/${o.u.t}`) : sym}`;
  const L = [o.k === 'gr' ? `📥 Quyền mua ${n} (${usd(o.value)})${o.pay ? `, phí quyền ${one([o.pay])}` : ''}` : o.k === 'put' ? `📤 Bán ${n} lấy ${one([o.pay])}` : o.k === 'bor' ? `📥 Mượn ${n}${o.pay ? `, thế chấp ${one([o.pay])}` : ''}` : o.k === 'rep' ? `📤 Trả ${n}${o.pay ? `, lấy về ${one([o.pay])}` : ''}` : `📥 Nhận ${n}${o.pay ? `, trả ${one([o.pay])}` : ''}`];
  if (P > 0 && o.K > 0 && o.k !== 'red') L.push(`🎯 Giá ${o.k === 'put' ? 'bán' : 'mua'} theo quyền: <b>${price(o.K)}</b>, thị trường ${price(P)}${o.k === 'ex' || o.k === 'cl' ? up > 0 ? `\n💵 Rẻ hơn ${pc((1 - o.K / P) * 100)}, lời khoảng ${usd((P - o.K) * o.amt)} (chưa trừ phí mua quyền)` : '\n💵 Giá mua đang cao hơn thị trường' : o.k === 'gr' ? up > 0 ? ' (đang có lời)' : `, giá phải tăng ${pc((o.K / P - 1) * 100)} mới có lời` : ''}`);
  if (o.k === 'bor') L.push('Mượn coin thường để bán ra hoặc phòng hộ, trả lại được trước hạn.');
  const e = [o.exp ? `⏳ Hạn quyền: ${vnDate(o.exp)}` : '', left ? `còn ${num(left)} quyền chưa dùng` : left === 0 && o.k !== 'gr' ? 'đã dùng hết quyền' : ''].filter(Boolean).join(' · '); if (e) L.push(o.exp ? e : '⏳ ' + e);
  L.push(`🔒 Escrow: ${sc.who(o.esc, '')}${o.k === 'ex' && o.pay?.peer && o.pay.peer !== o.esc ? ` · tiền trả cho ${sc.who(o.pay.peer, '')}` : ''}`); if (o.guess) L.push('<i>Nhận ra theo dòng tiền, hợp đồng không cho đọc điều khoản.</i>');
  return { title: `${OPT[o.k]} ${sym}`, lines: L, mine: `<b>${OPT[o.k]} ${sym}</b>\n${L.join('\n')}` };
}

// Futures của coin: hỏi Binance trước, không có thì Bybit. Giá phải khớp giá DEX, tránh nhầm coin trùng tên
const gapH = l => { const x = [...new Set((l || []).map(Number))].sort((a, b) => a - b), g = x.length > 1 ? Math.round((x.at(-1) - x.at(-2)) / 36e5) : 0; return g > 0 && g <= 24 ? g : null; }; // chu kỳ funding thật, tính từ hai lần thu gần nhất
const FUT = {
  Binance: async s => { const F = 'https://fapi.binance.com/', [x, l, g] = await Promise.all([http(F + 'fapi/v1/premiumIndex?symbol=' + s, {}, 6000), http(`${F}futures/data/openInterestHist?symbol=${s}&period=1h&limit=25`, {}, 6000), http(`${F}fapi/v1/fundingRate?symbol=${s}&limit=2`, {}, 6000).catch(() => [])]), z = l.at(-1); return { p: +x.markPrice, f: +x.lastFundingRate, oi: +z.sumOpenInterestValue, ch: l.length >= 24 ? z.sumOpenInterest / l[0].sumOpenInterest - 1 : null, h: gapH(g.map(y => y.fundingTime)) }; },
  Bybit: async s => { const F = 'https://api.bybit.com/v5/market/', [y, g] = await Promise.all([http(`${F}tickers?category=linear&symbol=${s}`, {}, 6000), http(`${F}funding/history?category=linear&symbol=${s}&limit=2`, {}, 6000).catch(() => null)]), x = y.result.list[0]; return { p: +x.lastPrice, f: +x.fundingRate, oi: +x.openInterestValue, ch: null, h: gapH(g?.result?.list?.map(z => z.fundingRateTimestamp)) }; },
};
export const futures = (sym, p) => { const s0 = String(sym).toUpperCase(), s = S.futAs[s0] || s0; return !/^[A-Z0-9]{1,14}$/.test(s) || !(p > 0) ? Promise.resolve(null) : keep('fu' + s, 60000, async () => {
  for (const ex in FUT) for (const m of [1, 1000]) try { const r = await FUT[ex]((m > 1 ? m : '') + s + 'USDT'); if (r.oi > 0 && Math.abs(r.p / m / p - 1) < 0.3) return { ...r, ex }; } catch {}
  return null;
}); };
const sign = (x, d) => (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
export const futText = (f, cap) => `📈 Futures ${f.ex}: OI <b>${usd(f.oi)}</b>${f.ch === null ? '' : ` (24h ${sign(f.ch, 0)})`}${cap > 0 ? `, bằng ${pc(f.oi / cap * 100)} vốn hoá` : ''} · funding ${sign(f.f, 3)}${f.h ? ` mỗi ${f.h} giờ${f.h === 8 ? '' : ` (quy ra 8 giờ: ${sign(f.f * 8 / f.h, 3)})`}` : ' mỗi kỳ'}`;
// Dễ bị ép giá: futures to so với coin, phe short quá đông, vị thế phình nhanh. So funding theo cùng 8 giờ; không biết chu kỳ thì lấy nguyên số
export function futRisk(f, cap) {
  const k = cap > 0 ? f.oi / cap : 0, f8 = f.f * 8 / (f.h || 8), W = []; let lv = 0;
  if (k >= 0.5) { lv += k >= 1 ? 2 : 1; W.push(k >= 1 ? 'futures lớn hơn cả vốn hoá' : `OI bằng ${pc(k * 100)} vốn hoá`); }
  if (f8 <= -0.001) { lv += f8 <= -0.003 ? 2 : 1; W.push('funding âm sâu, phe short đang quá đông'); }
  if (f.ch >= 0.5) { lv++; W.push(`OI tăng ${pc(f.ch * 100)} trong 24 giờ`); }
  return { lv, W, go: f8 <= -0.001 || k >= 1 || (k >= 0.5 && f.ch >= 0.3) };
}
const futLines = (f, cap) => { if (!f) return []; const { W } = futRisk(f, cap); return [futText(f, cap), ...(W.length ? [`🧨 <b>Dễ bị ép giá:</b> ${W.join('; ')}.`] : [])]; };
function futAlias(text) {
  if (!isOwner()) return 'Chỉ chủ bot dùng được lệnh này.'; const [a, b] = text.toUpperCase().split(/\s+/).filter(Boolean), ok = x => /^[A-Z0-9]{1,14}$/.test(x || '');
  if (!ok(a) || (b && !ok(b))) return 'Coin đổi mã trên sàn futures thì gõ mã cũ rồi mã mới:\n<code>/futures AIN MÃMỚI</code>\nBỏ đi: <code>/futures AIN</code>' + (Object.keys(S.futAs).length ? '\n\nĐang có: ' + Object.entries(S.futAs).map(x => esc(x.join(' → '))).join(', ') : '');
  if (b && b !== a) { if (Object.keys(S.futAs).length >= 200 && !S.futAs[a]) return 'Đã đủ 200 mã.'; S.futAs[a] = b; } else delete S.futAs[a]; save(); return b && b !== a ? `✅ Từ giờ coin ${a} sẽ xem futures theo mã <b>${b}</b>.` : `✅ Coin ${a} xem futures theo đúng tên của nó.`;
}

// Nhật ký 72 giờ của từng coin mà MM đụng tới: S.mmT['mạng:token'] = [[lúc, hãng, việc, USD], ...]
const MM_KEEP = 72 * 36e5, MM_SEEN = 1000, MM_W = { ex: 'thực hiện quyền mua', cl: 'thực hiện quyền mua', put: 'thực hiện quyền bán', bor: 'mượn coin', rep: 'trả coin mượn', gr: 'được cấp quyền mua', red: 'lấy coin khỏi escrow', add: 'thêm LP', rem: 'rút LP', fee: 'lấy phí LP', buy: 'mua DEX', sell: 'bán DEX', cex: 'nạp lên sàn', out: 'chuyển đi', in: 'nhận về', fcex: 'rút từ sàn', br: 'chuyển qua cầu nối', brin: 'nhận từ cầu nối' };
const MM_HOT = new Set(['ex', 'cl', 'put', 'bor', 'gr', 'red', 'add', 'rem']);
const passed = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} phút` : `${Math.round(m / 60)} giờ`; };
export function mmWarn(hist, e, s = 0) { // vài chuỗi việc đáng để ý; chỉ là dấu hiệu, không phải bằng chứng
  const t = now(), last = (...k) => hist.filter(x => k.includes(x[2])).at(-1), sum = (k, ms) => hist.filter(x => x[2] === k && t - x[0] < ms).reduce((n, x) => n + x[3], 0), W = [], got = last('ex', 'cl', 'bor'), pull = last('rem'), buy = sum('buy', 864e5);
  if ((e.k === 'ex' || e.k === 'cl') && buy >= 1000) W.push(`đã mua ${usd(buy)} trên DEX trong 24 giờ trước khi thực hiện quyền`);
  if ((e.k === 'cex' || e.k === 'sell') && got) W.push(`${e.k === 'cex' ? 'nạp coin lên sàn' : 'bán ra'} ${passed(t - got[0])} sau khi ${got[2] === 'bor' ? 'mượn coin' : 'thực hiện quyền mua'}`);
  if ((e.k === 'cex' || e.k === 'sell') && pull) W.push(`${e.k === 'cex' ? 'nạp coin lên sàn' : 'bán ra'} ${passed(t - pull[0])} sau khi rút thanh khoản`);
  const bri = last('br', 'brin'); if ((e.k === 'cex' || e.k === 'sell') && bri) W.push(`${e.k === 'cex' ? 'nạp coin lên sàn' : 'bán ra'} ${passed(t - bri[0])} sau khi chuyển coin qua mạng khác`);
  if (e.k === 'rem' && s >= 0.2) W.push('rút phần lớn thanh khoản, giá DEX dễ bị kéo mạnh cả hai chiều'); if (e.k === 'rem' && got) W.push(`rút thanh khoản ${passed(t - got[0])} sau khi lấy coin từ escrow`);
  return W;
}
// Vốn hoá và thanh khoản từ DexScreener: coin trong danh sách CMC lấy giá ở nguồn khác nên chưa có hai số này
async function capFill(ck, m) {
  if (!m?.t || ck === 'sol' || isBase(m.sym) || (m.cap > 0 && m.liq > 0 && m.liq < 1e12)) return m; const x = await within(keep(`cap${ck}${m.t}`, 600000, () => tokenStats(ck, m)).catch(() => ({})), 4000, {});
  if (!(m.cap > 0)) m.cap = x.cap || 0; if (!(m.liq > 0 && m.liq < 1e12)) m.liq = x.liq || 0; return m;
}
// Cùng một coin trên nhiều mạng dùng chung một nhật ký: khớp tên và giá, mỗi mạng chỉ nhận một hợp đồng
export function mmGid(ck, m) {
  const k = ck + ':' + m.t, sym = String(m.sym).toUpperCase(); let g = S.mmG[k];
  if (!g) { g = Object.keys(S.mmI).find(x => { const i = S.mmI[x]; return i.sym === sym && !i.m[ck] && now() - i.t < MM_KEEP && m.p > 0 && i.p > 0 && Math.abs(m.p / i.p - 1) < 0.25; }) || k; S.mmG[k] = g; }
  const i = S.mmI[g] ||= { sym, m: {} }; i.m[ck] = m.t; i.p = m.p || i.p || 0; i.t = now(); return g;
}
function mmPrune() {
  const ks = Object.keys(S.mmT); if (ks.length <= 600) return;
  for (const k of ks.sort((x, y) => (S.mmT[x].at(-1)?.[0] || 0) - (S.mmT[y].at(-1)?.[0] || 0)).slice(0, 100)) { delete S.mmT[k]; delete S.mmI[k]; } for (const k in S.mmG) if (!S.mmI[S.mmG[k]]) delete S.mmG[k];
}
const mmDay = t => (vnDay(t) === vnDay() ? '' : vnDate(t).slice(0, 5) + ' ') + clock(t).slice(0, 5);
function mmStory(org, sym, hist) { // các lệnh liền nhau cùng loại gộp thành một dòng
  const L = [], many = new Set(hist.map(x => x[4]).filter(Boolean)).size > 1; for (const x of hist) { const p = L.at(-1); if (p && p.k === x[2] && p.c === x[4]) { p.n += x[7] || 1; p.v += x[3]; } else L.push({ t: x[0], k: x[2], c: x[4], n: x[7] || 1, v: x[3] }); }
  return hist.length ? [`📜 ${esc(org)} với ${esc(sym)}, 72 giờ qua:\n${L.slice(-5).map(x => `  ${mmDay(x.t)} ${MM_W[x.k]}${x.n > 1 ? ` ${x.n} lần` : ''} ${usd(x.v)}${many && x.c ? ` (${CHAINS[x.c].name})` : ''}`).join('\n')}`] : [];
}
const mmNote = W => (W.length ? [`⚠️ <b>Cần để ý:</b> ${W.join('; ')}.\n<i>Đây là dấu hiệu, chưa phải bằng chứng thao túng.</i>`] : []);
const BRIDGE_RE = /bridge|stargate|wormhole|layerzero|axelar|celer|hyperlane|debridge|across|\bccip\b|\boft\b/i;
export async function mmTrack(sc, a, d, h = '') { // một dòng nhật ký: [lúc, hãng, việc, USD, mạng, giá, ví, số lần]
  const big = l => [...l].sort((x, y) => y.usd - x.usd)[0], o = big(d.outs), i = big(d.ins); let e, peer = '';
  if (d.opt) e = { m: d.opt.u, k: d.opt.k }; else if (d.lpm) e = { m: d.lpm.m, k: d.lpm.k };
  else if (o && i) { if (o.peer === ZERO || i.peer === ZERO || (isBase(o.sym) && isBase(i.sym))) return null; e = !isBase(i.sym) ? { m: i, k: 'buy' } : { m: o, k: 'sell' }; }
  else {
    const m = o || i, lb = await within(labelOf(sc.ck, m.peer).catch(() => ''), 5000, '') || '', ex = CEX[m.peer] || CEX_RE.test(lb); mmOffer(sc, a, m.peer, o ? d.value : 0, lb).catch(e => log('Gợi ý ví MM:', e.message)); if (isMM(m.peer)) return null;
    const br = !ex && (m.peer === ZERO || BRIDGE_RE.test(lb)); e = { m, k: o ? (ex ? 'cex' : br ? 'br' : 'out') : ex ? 'fcex' : br ? 'brin' : 'in' }; if (e.k === 'out' && !lb) peer = m.peer;
  }
  if (!e.m.t || isBase(e.m.sym) || sc.ck === 'sol') return null; await capFill(sc.ck, e.m);
  const key = mmGid(sc.ck, e.m), org = mmOrg(a), all = (S.mmT[key] || []).filter(x => now() - x[0] < MM_KEEP), hist = all.filter(x => x[1] === org).map(x => [...x]), hot = hist.some(x => MM_HOT.has(x[2])), usdv = Math.round(d.value);
  const same = MM_FLOW[e.k] && all.findLast(x => x[1] === org && x[2] === e.k && x[4] === sc.ck && x[6] === a && now() - x[0] < 18e5); let row = same; // mua bán lắt nhắt của một ví trong 30 phút: cộng vào một dòng
  if (same) { same[3] += usdv; same[7]++; } else all.push(row = [now(), org, e.k, usdv, sc.ck, e.m.p || 0, a, 1]);
  while (all.length > 80) { const k = all.findIndex(x => !MM_HOT.has(x[2])); all.splice(Math.max(0, k), 1); } S.mmT[key] = all; mmPrune(); save();
  const flow = k => mmFlow(sc, a, { org, key, k, m: e.m, h, done: hot && k === e.k ? d.value : 0 }), late = e.k === 'out' ? () => { if (row[2] === 'out') { row[2] = 'cex'; save(); } return mmNote(mmWarn(hist, { ...e, k: 'cex' })); } : null; // late: về sau mới nhận ra địa chỉ nhận là của sàn
  if (peer && tracing.size < 200) trace(sc, peer).then(l => { if (l && (CEX_RE.test(l) || /deposit/i.test(l))) { late(); flow('cex'); } }).catch(() => {});
  return { hot, lines: [...mmStory(org, e.m.sym, hist), ...mmNote(mmWarn(hist, e, e.k === 'rem' ? share(e.m, d.value) : 0))], late, flow: MM_FLOW[e.k] ? () => flow(e.k) : null };
}
// Dòng tiền lớn so với vốn hoá: cộng mọi ví cùng hãng trên mọi mạng trong 24 giờ, trừ chiều ngược lại để bỏ qua việc mua bán qua lại hằng ngày
const MM_FLOW = { cex: 'fcex', fcex: 'cex', buy: 'sell', sell: 'buy' }, MM_PART = 0.005;
const FLOW_T = { cex: ['🏦', 'DỒN', 'LÊN SÀN', 'Coin lên sàn để bán hoặc làm thanh khoản, có khi ngay trước một cú bơm.'], fcex: ['🏦', 'RÚT', 'KHỎI SÀN', 'Coin rời sàn thì hàng để bán trên sàn ít đi, giá dễ bị kéo hơn.'], buy: ['🟢', 'GOM', 'TRÊN DEX', ''], sell: ['🔴', 'XẢ', 'TRÊN DEX', ''] };
export function mmFlow(sc, a, x) {
  const rows = (S.mmT[x.key] || []).filter(r => r[1] === x.org && now() - r[0] < 864e5), pick = k => rows.filter(r => r[2] === k), sum = l => l.reduce((n, r) => n + r[3], 0), l = pick(x.k), back = sum(pick(MM_FLOW[x.k])), all = sum(l), net = all - back, cap = x.m.cap || 0, need = cap > 0 ? cap * MM_PART : 250000;
  if (!(net >= need)) return; if (net >= SIG_MIN) sigAdd(x.k, sc.ck, x.m); S.mmI[x.key].big = now(); save(); const n = l.reduce((c, r) => c + (r[7] || 1), 0), ws = new Set(l.map(r => r[6]).filter(Boolean)).size || 1, nets = [...new Set(l.map(r => r[4]).filter(Boolean))].map(c => CHAINS[c].name), [ic, v, w2, why] = FLOW_T[x.k], sym = esc(x.m.sym);
  const hist = (S.mmT[x.key] || []).filter(r => r[1] === x.org), warn = mmWarn(hist.filter(r => r[2] !== x.k), { k: x.k });
  watchers(a, sc.ck, w => {
    const u = me(), id = `${x.org}|${x.key}|${x.k}`, old = u.mmBig?.[id], sos = x.k === 'cex' && !!u.away && sosOn(u); if (!w.g.includes('mm') || isOff(x.m.sym) || (!sos && (!u.mmFlow || u.mmAll)) || net < u.min.mm || (old && now() - old[0] < 864e5 && net < 2 * old[1])) return;
    u.mmBig = { ...u.mmBig, [id]: [now(), net] }; const ks = Object.keys(u.mmBig); if (ks.length > 300) for (const k of ks.sort((p, q) => u.mmBig[p][0] - u.mmBig[q][0]).slice(0, 100)) delete u.mmBig[k]; save(); if (x.done >= u.min.mm && !sos) return; // lệnh này vừa được báo riêng (đang tắt thông báo thì tin riêng không tới, nên vẫn phải gọi)
    const title = `${ic} ${esc(x.org.toUpperCase())} ${v} ${sym} ${w2}`, L = [`🧮 24 giờ qua: <b>${n}</b> lệnh, <b>${ws}</b> ví, tổng ${usd(all)}${back ? `, trừ chiều ngược lại còn <b>${usd(net)}</b>` : ''}${nets.length > 1 ? ` (${nets.join(', ')})` : ''}`, ...(cap > 0 ? [`📊 Bằng <b>${pc(net / cap * 100)}</b> vốn hoá (${usd(cap)})`] : []), ...(why ? [why] : [])], tail = [...mmStory(x.org, x.m.sym, hist), ...mmNote(warn)];
    return Promise.resolve(sc.send(w, title, [...L, ...tail], net, x.h, x.m, 0, '', futures(x.m.sym, x.m.p).then(f => (f ? { title, lines: [...L, ...futLines(f, cap), ...tail] } : null)).catch(() => null), null, sos)).catch(e => log('Soạn tin MM:', e.message));
  });
}
// Cứ 10 phút xem futures của những coin mà MM vừa đụng tới; mỗi coin báo một lần trong 72 giờ, nặng thêm mới báo lại
export async function mmFutTick() {
  S.ts.mmf = now(); save(); const act = k => { const l = (S.mmT[k] || []).filter(x => now() - x[0] < MM_KEEP && MM_HOT.has(x[2])); return Math.max(l.at(-1)?.[0] || 0, S.mmI[k].big || 0); };
  const want = users().filter(u => !u.paused && u.groups.mm && u.mmFut); if (!want.length) return 0; let sent = 0;
  for (const [k] of Object.keys(S.mmI).map(k => [k, act(k)]).filter(x => now() - x[1] < MM_KEEP).sort((x, y) => y[1] - x[1]).slice(0, 40)) try {
    const i = S.mmI[k], [ck, t] = Object.entries(i.m)[0], q = (await getPrices(ck, [t]))[t]; if (!q?.p) continue; const m = await capFill(ck, { ...q, t, sym: q.sym || i.sym }), f = await futures(m.sym, m.p); if (!f) continue;
    const z = futRisk(f, m.cap); if (!z.go) continue; if (!i.fs || now() - i.fs > MM_KEEP) { i.fs = now(); sigAdd('fut', ck, m); } i.p = m.p; const L = [...new Set((S.mmT[k] || []).map(x => x[1]))].flatMap(o => mmStory(o, m.sym, (S.mmT[k] || []).filter(x => x[1] === o && now() - x[0] < MM_KEEP)));
    for (const u of want) as(u, () => { const o = u.mmF?.[k]; if (isOff(m.sym)) return; if (o && now() - o[0] < MM_KEEP && z.lv <= o[1]) return; u.mmF = { ...u.mmF, [k]: [now(), z.lv] }; const ks = Object.keys(u.mmF); if (ks.length > 300) for (const x of ks.slice(0, 100)) delete u.mmF[x]; save(); sent++;
      alert(`🧨 <b>${esc(m.sym)}: FUTURES DỄ BỊ ÉP GIÁ</b>\n💲 Giá ${price(m.p)}${m.cap ? ` · vốn hoá ${usd(m.cap)}` : ''}\n${futLines(f, m.cap).join('\n')}\n${L.join('\n')}\n<i>Đây là dấu hiệu, không cho biết giá sẽ đi hướng nào.</i>\n${lnk('Chart', `https://dexscreener.com/${CHAINS[ck].ds}/${t}`)} · ${lnk('Futures', f.ex === 'Bybit' ? `https://www.bybitglobal.com/trade/usdt/${S.futAs[m.sym.toUpperCase()] || m.sym.toUpperCase()}USDT` : `https://www.binance.com/en/futures/${S.futAs[m.sym.toUpperCase()] || m.sym.toUpperCase()}USDT`)}`, 1e6, null, true); });
  } catch (e) { log('Futures MM:', k, e.message); }
  return sent;
}
// Ví MM mới: địa chỉ có nhãn công khai của MM, hoặc ví gần như mới tinh được MM rót tiền lớn. Chỉ hỏi chủ bot, không tự thêm
const MM_NAME = /wintermute|dwf ?labs|jump (trading|crypto)|\bgsr\b|cumberland|amber group|\bb2c2\b|galaxy digital|falconx|flow ?traders|flowdesk|keyrock|\bauros\b|selini|kronos research|caladan|gravity ?team|\bqcp\b|portofino/i, MM_SKIP = new Set(['0x51c72848c68a965f66fa7a88855f9f7784502a7f']); // hợp đồng giao dịch của Wintermute: hàng chục nghìn lệnh mỗi ngày, bỏ qua
export async function mmOffer(sc, a, peer, v, lb, wait = 720000) {
  const o = S.users[S.admin]; if (!o || o.paused || !o.groups.mm || !isAddr(peer) || peer === ZERO || CEX[peer] || isMM(peer) || MM_SKIP.has(peer) || o.mmAsked?.[peer]) return 0;
  const named = MM_NAME.test(lb) && !/deposit|exploit|hack|phish|fake|scam|token|vault|governance/i.test(lb); if (!named && (lb || !(v >= 50000))) return 0;
  o.mmAsked = { ...o.mmAsked, [peer]: 1 }; const k = Object.keys(o.mmAsked); if (k.length > 2000) for (const x of k.slice(0, 500)) delete o.mmAsked[x]; save(); let nonce = 0;
  if (!named) {
    if (await labelOf(sc.ck, peer) || await Promise.race([trace(sc, peer), sleep(wait).then(() => '')])) return 0;
    const [code, n] = await Promise.all([sc.rpc.call('eth_getCode', [peer, 'latest']), sc.rpc.call('eth_getTransactionCount', [peer, 'latest'])]); nonce = Number(n); if (!/^0x$/i.test(code || '0x') || nonce > 10) return 0;
    const d = vnDay(), c = o.mmDay?.[0] === d ? o.mmDay[1] : 0; if (c >= 5) return 0; o.mmDay = [d, c + 1];
  }
  const org = mmOrg(a), name = named ? cleanLabel(lb).slice(0, 40) : `${org} (ví phụ ?) ${short(peer)}`; o.mmName = { ...o.mmName, [peer]: name }; const q = Object.keys(o.mmName); if (q.length > 200) delete o.mmName[q[0]]; save();
  as(o, () => alert(`🐋 <b>VÍ MM MỚI?</b>\n${named ? `Địa chỉ này có nhãn công khai: <b>${esc(name)}</b>` : `${esc(org)} vừa gửi <b>${usd(v)}</b> sang một ví gần như mới tinh (${nonce} giao dịch), không thấy tiền về sàn.\nCó thể là ví phụ, cũng có thể là khách hoặc dự án của họ.`}\n\n${lnk(short(peer), addrUrl(sc.ck, peer))} · ${sc.c.name}\n<code>${peer}</code>\n\nThêm vào danh sách ví MM của cả bot?`, 1e6, null, false, null, null, { kb: [[btn('🐋 Thêm vào ví MM', 'ml:' + peer), btn('❌ Bỏ qua', 'mx:' + peer)]] })); return 1;
}
const mmQuota = k => { const q = rt().mmQ ||= new Map(), d = vnDay(), x = q.get(k), n = x?.[0] === d ? x[1] : 0; if (n >= 12) return false; q.set(k, [d, n + 1]); if (q.size > 500) q.delete(q.keys().next().value); return true; }; // tin theo dõi tiếp: tối đa 12 tin mỗi coin mỗi ngày
export function mmPage(pre = '') {
  const by = {}; for (const x of mmList()) (by[mmOrg(x.a)] ||= []).push(x);
  return { t: `${pre}<b>🐋 VÍ MM</b>\n\n${Object.entries(by).map(([o, l]) => `${esc(o)}: <b>${l.length}</b> ví`).join('\n')}\n\nBáo khi MM:\n💧 thêm hoặc rút thanh khoản\n🎯 được cấp, thực hiện quyền mua, mượn coin từ escrow\n📜 rồi nạp lên sàn, mua, bán, chuyển chính coin đó trong 72 giờ sau\n🧮 dồn coin lên sàn, rút khỏi sàn, gom hoặc xả trên DEX từ 0,5% vốn hoá trong 24 giờ (cộng cả lệnh nhỏ của mọi ví cùng hãng)\n🧨 futures của coin họ đang đụng tới có dấu hiệu dễ bị ép giá\n🔎 ví lạ được cấp hoặc thực hiện quyền mua (hợp đồng kiểu MYSO)\n\nCó kèm OI và funding futures. Ví ghi (?) là theo bên thứ ba, chưa chắc của MM. Chỉ báo từ <b>${usd(me().min.mm)}</b>.${me().mmAll ? '\n\n⚠️ Đang báo mọi giao dịch của ví MM, sẽ rất nhiều tin.' : ''}${isOwner() ? '\n\nThêm ví MM cho cả bot, mỗi dòng một ví:\n<code>/mm 0x... DWF Labs 5</code>\nBỏ ví đã thêm: <code>/mm xoa 0x...</code>\nThấy ví MM mới, bot sẽ nhắn hỏi bạn trước khi thêm.\nCoin đổi mã trên sàn futures: <code>/futures AIN MÃMỚI</code>' : ''}`,
    k: [[btn(`${on(me().groups.mm)} Theo dõi ví MM`, 'mk:g')], [btn(`${on(me().mmFlow)} 🧮 Dồn sàn, gom, xả`, 'mk:f'), btn(`${on(me().mmFut)} 🧨 Futures`, 'mk:u')], [btn(`${on(me().mmOpt)} 🔎 Quyền mua của ví lạ`, 'mk:o'), btn('📊 Chấm điểm tin', 'p:sg')], [btn('🎫 Sổ quyền mua ký quỹ', 'p:op')], [btn('🏦 Nạp rút lớn trên sàn (mọi ví)', 'p:cx')], [btn('🕸 Mạng ví gom (BSC và mạng khác)', 'p:gm')], [btn(`${on(me().mmAll)} Báo mọi giao dịch (rất nhiều tin)`, 'mk:a')], [btn('➖', 'mk:-'), btn('Từ ' + usd(me().min.mm), 'p:mm'), btn('➕', 'mk:+')], [btn('👛 Xem từng ví', 'lv:mm:0')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressMM(c, x) {
  if (c === 'mx') return [{ t: `🐋 Đã bỏ qua <code>${esc(x)}</code>. Bot sẽ không hỏi lại ví này.`, k: [] }, 'Đã bỏ qua'];
  if (c === 'ml') { x = lc(x); if (!isOwner() || !isAddr(x)) return [null, 'Chỉ chủ bot dùng được nút này']; if (!isMM(x)) S.mmW[x] = me().mmName?.[x] || 'MM ' + short(x); rebuildAll(); save(); return [walletPage(x, '✅ Đã thêm vào ví MM của cả bot\n\n'), 'Đã thêm']; }
  if (c !== 'mk') return null; const u = me();
  if (x === 'g') u.groups.mm = !u.groups.mm; else if (x === 'a') u.mmAll = !u.mmAll; else if (x === 'f') u.mmFlow = !u.mmFlow; else if (x === 'u') u.mmFut = !u.mmFut; else if (x === 'o') u.mmOpt = !u.mmOpt; else u.min.mm = x === '+' ? LAD.find(v => v > u.min.mm) || u.min.mm : [...LAD].reverse().find(v => v < u.min.mm) || u.min.mm;
  rebuild(); save(); return [mmPage(), 'Đã lưu'];
}
export function mmCommand(text) {
  if (!text.trim() || !isOwner()) return mmPage(); const del = /^xoa\s/i.test(text), l = [...parseWallets(text.replace(/^xoa\s+/i, ''))].filter(([a]) => isAddr(a) && a !== ZERO); if (!l.length) return 'Không thấy địa chỉ ví 0x nào. Gõ ví dụ:\n<code>/mm 0x... DWF Labs 5</code>';
  let n = 0; for (const [a, name] of l) { if (del) { if (S.mmW[a]) { delete S.mmW[a]; n++; } } else if (!MMS.some(x => x.a === a) && Object.keys(S.mmW).length < 300) { S.mmW[a] = cleanLabel(name) || 'MM ' + short(a); n++; } }
  rebuildAll(); save(); return mmPage(del ? `🗑 Đã bỏ <b>${n}</b> ví MM${n < l.length ? ' (ví có sẵn thì bấm Xem từng ví để xoá riêng cho bạn)' : ''}.\n\n` : `✅ Đã thêm <b>${n}</b> ví MM cho cả bot${n < l.length ? `, ${l.length - n} ví đã có sẵn` : ''}.\n\n`);
}


// ------------------------------------------------------- trang và nút bấm ---
export function fxPage() {
  return { t: `<b>✨ TÍNH NĂNG</b>\n\n${FXN.cluster}: báo khi từ <b>${fx('clusterN')}</b> ví cùng mua một coin trong 30 phút\n${FXN.safe}: ghi thêm trong tin mua coin lạ\n${FXN.follow}: khi ví bạn theo dõi rót tiền sang ví mới tinh\n${FXN.daily}: mỗi tối một tin\n${FXN.kr}: dấu hiệu có thể sắp niêm yết, tín hiệu giả nhiều\n\nBấm để bật hoặc tắt.`,
    k: [...Object.keys(FXN).map(k => [btn(`${on(fx(k))} ${FXN[k]}`, 'fx:' + k)]), [btn('➖', 'fn:-'), btn(`Từ ${fx('clusterN')} ví`, 'p:fx'), btn('➕', 'fn:+')], [btn('🌙 Xem tổng kết ngay', 'dy')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressFx(c, x) {
  if (c === 'fx' && x in FXN) { setFx(x, !fx(x)); return [fxPage(), 'Đã lưu']; }
  if (c === 'fn') { setFx('clusterN', Math.max(2, Math.min(10, fx('clusterN') + (x === '+' ? 1 : -1)))); return [fxPage(), '']; }
  if (c === 'dy') return [{ t: dailyText(), k: [[btn('📋 Menu', 'p:main')]] }, '', true];
  if (c === 'nf' && isWal(x)) { x = lc(x); if (ww().has(x) && me().manual[x]) return [walletPage(x), 'Đã có trong danh sách']; if (Object.keys(me().manual).length >= maxManual()) return [null, `Đã đủ ${maxManual()} ví`]; delete me().hidden[x]; me().manual[x] = 'Ví phụ của ' + (me().folFrom?.[x] || short(x)); rebuild(); save(); return [walletPage(x, '✅ Đã theo dõi ví phụ\n\n'), 'Đã thêm']; }
  if (c === 'nx') return [{ t: `👣 Đã bỏ qua ví <code>${esc(x)}</code>. Bot sẽ không hỏi lại ví này.`, k: [] }, 'Đã bỏ qua'];
  return null;
}


// =========================================================== PHẦN 3.7 ===
// ------------------------- nạp rút lớn trên sàn: nghe thẳng ví nóng, không cần biết trước ai gửi ---
// Địa chỉ nạp riêng của khách -> ví nóng tính là NẠP; ví nóng -> ví ngoài là RÚT; ví sàn chuyển cho nhau thì bỏ. Chỉ thấy token, không thấy ETH/BNB gốc
const CX_ON = ['eth', 'bsc', 'base', 'arb'], CX_BASE = 50, CX_DAY = 864e5, CX_ROW = 5000; export const CX_ALL = Object.keys(CEX);
const cxWant = u => !u.paused && u.cx, cxLab = a => CEX[a] || S.lab[a] || '', cxIn = a => !!CEX[a] || (S.lab[a] && exName(S.lab[a]) && !/deposit/i.test(S.lab[a]));
export async function cxFrom(sc, t, dep, h) { // ai gửi vào địa chỉ nạp này ngay trước đó
  const p = await sc.rpc.pick(); if (!p) return ''; const n = Math.min(p.ep.range || 1000, Math.ceil(7200 / sc.rpc.bt)), l = (await sc.rpc.raw(p.ep, 'eth_getLogs', [{ address: t, fromBlock: hex(Math.max(1, p.head - n + 1)), toBlock: hex(p.head), topics: [T_TRANSFER, null, pad(dep)] }], 12000) || []).filter(x => okLog(x) && x.topics.length === 3 && x.transactionHash !== h && HEX.test(x.data) && x.data.length >= 66);
  return unpad(l.sort((x, y) => (BigInt(y.data.slice(0, 66)) > BigInt(x.data.slice(0, 66)) ? 1 : -1))[0]?.topics[1] || '') || '';
}
export const cxNet = (k, t = now()) => { const e = {}; let i = 0, o = 0; for (const [at, ex, a, b] of S.cx[k]?.r || []) if (t - at < CX_DAY) { i += a; o += b; const z = e[ex] ||= [0, 0]; z[0] += a; z[1] += b; } return { i, o, net: i - o, e }; };
function cxRow(k, m, ex, i, o) {
  const x = S.cx[k] ||= { r: [] }, t = now(), at = t - t % 36e5; x.s = m.sym; x.c = m.cap || x.c || 0; let r = x.r.find(y => y[0] === at && y[1] === ex); if (!r) x.r.push(r = [at, ex, 0, 0]); r[2] += Math.round(i); r[3] += Math.round(o); x.r = x.r.filter(y => t - y[0] < CX_DAY);
  const ks = Object.keys(S.cx); if (ks.length > 500) { const big = y => S.cx[y].r.reduce((s, z) => s + z[2] + z[3], 0); for (const y of ks.filter(y => y !== k).sort((p, q) => big(p) - big(q)).slice(0, 100)) delete S.cx[y]; }
}
export async function cxCheck(sc, logs) {
  const T = {}; for (const l of logs) {
    if (!okLog(l) || l.topics.length !== 3 || (l.data || '').length < 66) continue; const f = unpad(l.topics[1]), to = unpad(l.topics[2]), t = lc(l.address), a = CEX[f], b = CEX[to]; if (a) S.cxHot[f] = now(); if (b) S.cxHot[to] = now();
    if (!a === !b || f === ZERO || to === ZERO || skipLog(sc.c, t)) continue; const v = BigInt(l.data.slice(0, 66)); if (!v) continue; const peer = b ? f : to, ex = exName(a || b); if (cxIn(peer) && exName(cxLab(peer)) === ex) continue;
    (T[t] ||= []).push({ d: b ? 'in' : 'out', ex, peer, v, h: l.transactionHash });
  }
  return cxJobs(sc, T);
}
export async function cxJobs(sc, T) { // T: { token: [{ d: in/out, ex, peer, v, h }] }, dùng chung cho EVM, Sui, Tron
  const ts = Object.keys(T); if (!ts.length) return 0; const px = sc.px ? await sc.px(ts) : await getPrices(sc.ck, ts); let n = 0;
  for (const t of ts) try {
    const p = px[t]; if (!p?.p) continue; const base = isBase(p.sym) || LST.test(p.sym), m = { ...p, t, chk: true }, js = T[t]; for (const j of js) j.usd = await sc.val(t, j.v, p);
    if (!sc.alt) for (const j of js) if (j.usd >= 250000) { j.lb = await within(labelOf(sc.ck, j.peer).catch(() => ''), 5000, '') || ''; if (exName(j.lb) === j.ex && !/deposit/i.test(j.lb)) { learnt(j.peer, j.lb); j.usd = 0; } } // ví kho của chính sàn đó
    const ok = js.filter(j => j.usd > 0), top = d => ok.filter(j => j.d === d).sort((x, y) => y.usd - x.usd)[0], sum = ok.reduce((s, j) => s + j.usd, 0); if (!ok.length) continue; const k = sc.ck + ':' + t;
    if (!base) for (const j of ok) n += await mfNote(sc, j, m).catch(e => (log('Tìm MM:', e.message), 0));
    if (!base && sum >= CX_ROW) { if (sum >= 50000 && !sc.alt) await capFill(sc.ck, m); const by = {}; for (const j of ok) { const z = by[j.ex] ||= [0, 0]; z[j.d === 'in' ? 0 : 1] += j.usd; } for (const ex in by) cxRow(k, m, ex, ...by[ex]); save(); }
    for (const d of ['in', 'out']) { const j = top(d); if (j && j.usd >= 50000 && (base || (m.cap > 0 && j.usd <= m.cap))) n += await cxTell(sc, m, k, { ...j, kind: 'one', base }); }
    if (!base && m.cap > 0) { const z = cxNet(k), v = Math.abs(z.net); if (v >= 50000 && v >= m.cap * 0.01 && v <= m.cap) n += await cxTell(sc, m, k, { ...(top(z.net > 0 ? 'in' : 'out') || ok[0]), d: z.net > 0 ? 'in' : 'out', usd: v, kind: 'net' }); }
  } catch (e) { log('Nạp rút sàn', sc.ck, e.message); }
  save(); return n;
}
// Một lệnh đáng báo: từ 0,3% vốn hoá, hoặc gấp 10 mức đã chọn. USDT, USDC, ETH, BTC chảy liên tục nên đòi gấp 50
export const cxHit = (u, x, cap) => x.kind === 'net' ? x.usd >= u.min.cx : x.base ? x.usd >= u.min.cx * CX_BASE : x.usd >= u.min.cx && (x.usd >= cap * 0.003 || x.usd >= u.min.cx * 10);
async function cxTell(sc, m, k, x) {
  const id = `${k}|${x.d}|${x.kind}`, old = (u, i) => { const o = u.cxSeen?.[i]; return o && now() - o[0] < 216e5 && x.usd < 2 * o[1]; }, due = u => cxWant(u) && !isOff(m.sym, u) && !u.chainsOff.includes(sc.ck) && cxHit(u, x, m.cap) && !old(u, id) && !(x.kind === 'net' && old(u, `${k}|${x.d}|one`));
  const us = users().filter(due); if (!us.length) return 0;
  const inn = x.d === 'in', sym = esc(m.sym), one = x.kind === 'one'; let who = x.peer, lb = x.lb || '';
  if (one && inn) { const s = await within((sc.from ? sc.from(m.t, x.peer, x.h) : cxFrom(sc, m.t, x.peer, x.h)).catch(() => ''), 13000, ''); if (s && s !== ZERO) { if (cxOf(sc, s) && exName(cxOf(sc, s)) === x.ex) return 0; who = s; lb = ''; } }
  if (one && sc.alt) lb = cxOf(sc, who) ? 'Sàn ' + cxOf(sc, who) : ''; else if (one && (!lb || /deposit/i.test(lb))) lb = isMM(who) ? mmList().find(y => y.a === who).label : await within(labelOf(sc.ck, who).catch(() => ''), 5000, '') || '';
  if (!x.base && !sc.alt) sigAdd(inn ? 'cxin' : 'cxout', sc.ck, m);
  const z = cxNet(k), age = (now() - (S.cxAt || now())) / 36e5, cap = m.cap || 0, [fu] = await Promise.all([x.base ? null : within(futures(m.sym, m.p).catch(() => null), 6000, null)]), part = v => (cap > 0 && !x.base ? `, bằng <b>${pc(v / cap * 100)}</b> vốn hoá` : '');
  const exs = Object.entries(z.e).map(([ex, [i, o]]) => [ex, i - o]).filter(y => (y[1] > 0) === inn && Math.abs(y[1]) >= 1000).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1])).slice(0, 4).map(([ex, v]) => `${ex} ${usd(Math.abs(v))}`).join(', ');
  const day = `${inn ? 'nạp lên' : 'rút khỏi'} các sàn ròng <b>${usd(Math.abs(z.net))}</b>`, since = age < 24 ? `${Math.max(1, Math.floor(age))} giờ gần đây (bot mới bắt đầu ghi)` : '24 giờ qua';
  const title = one ? `${inn ? '🏦⬆️' : '🏦⬇️'} <b>${inn ? 'NẠP LỚN LÊN' : 'RÚT LỚN KHỎI'} ${x.ex.toUpperCase()}: ${sym}</b> · ${usd(x.usd)}` : `${inn ? '🏦⬆️' : '🏦⬇️'} <b>${sym}: ĐANG ${inn ? 'DỒN LÊN' : 'RÚT KHỎI'} CÁC SÀN</b> · ${usd(x.usd)}`;
  const L = one ? [`💵 ${num(x.usd / m.p)} ${sym}${part(x.usd)}`, `${inn ? '⬅️ Từ' : '➡️ Tới'}: ${isMM(who) ? '🐋 <b>Ví MM</b> ' : mfIs(sc.ck, who) ? '🕵️ <b>Nghi MM</b> ' : ''}${lnk(lb || short(who), adUrl(sc.ck, who))}${lb || mfIs(sc.ck, who) ? '' : ' (ví lạ)'}`, ...(x.base || (z.net > 0) !== inn || Math.abs(z.net) < 1000 ? [] : [`🧮 ${since}: ${day}`])] : [`🧮 ${since}: ${day}${part(x.usd)}`, `   Nạp ${usd(z.i)} · rút ${usd(z.o)}`, ...(exs ? [`🏦 Nhiều nhất: ${exs}`] : [])];
  L.push(`<i>${x.base ? (STABLE.has(m.sym.toUpperCase()) ? (inn ? 'Stablecoin lên sàn có thể là tiền chờ mua.' : 'Stablecoin rời sàn: bớt tiền chờ mua, hoặc chỉ là chuyển kho.') : 'Lượng lớn nhưng với coin lớn thì thường chưa đủ làm giá chạy.') : inn ? 'Coin lên sàn: có thể để bán hoặc làm thanh khoản.' : 'Coin rời sàn: hàng để bán ít đi, giá dễ bị kéo hơn.'} Chỉ là dấu hiệu${inn ? '' : ', có khi sàn đổi ví kho'}.</i>`, ...futLines(fu, cap)); let n = 0;
  for (const u of us) as(u, async () => {
    if (!due(u)) return; if (one && isMM(who) && u.groups.mm && Object.entries(u.mmBig || {}).some(([y, v]) => y.includes(m.t) && y.endsWith(inn ? '|cex' : '|fcex') && now() - v[0] < 36e5)) return; // tin MM vừa nói đúng chuyện này
    const q = rt().cxQ = (rt().cxQ || []).filter(t => now() - t < 36e5); if (q.length >= 15) return; q.push(now()); u.cxSeen = { ...u.cxSeen, [id]: [now(), x.usd] }; const ks = Object.keys(u.cxSeen); if (ks.length > 300) for (const y of ks.sort((a, b) => u.cxSeen[a][0] - u.cxSeen[b][0]).slice(0, 100)) delete u.cxSeen[y]; save(); n++;
    const [txt, later] = await footer(() => (sc.alt ? altStats(sc.ck, m.t) : coinStats(sc.ck, m)), m.p, sc.alt ? altBuy(sc.ck, m.t) : buyLinks(sc.ck, m.t), one ? lnk(short(x.h), txUrl(sc.ck, x.h)) : 'nhiều lệnh, mới nhất ' + lnk(short(x.h), txUrl(sc.ck, x.h)), f => `${title}\n${L.join('\n')}\n⛓ ${sc.c.name} · ${lnk('Chart', `https://dexscreener.com/${sc.c.ds}/${m.t}`)}\n<code>${m.t}</code>\n${f}`); alert(txt, x.usd, null, false, later);
  })?.catch(e => log('Báo nạp rút:', e.message)); return n;
}
export async function cxRound(last, l) {
  for (const ck of CX_ON) try {
    const sc = scanners[ck], p = await sc?.rpc.pick(); if (!p) continue; const head = p.head - 2; if (!last[ck]) { last[ck] = head; continue; } let from = Math.max(last[ck] + 1, head - Math.ceil(Math.max(600, 150 * net.f) / sc.rpc.bt)); const logs = [];
    while (from <= head) { const end = Math.min(head, from + p.ep.range - 1); for (let i = 0; i < l.length; i += 120) { const w = l.slice(i, i + 120).map(pad); for (const topics of [[T_TRANSFER, null, w], [T_TRANSFER, w]]) for (const x of await sc.rpc.raw(p.ep, 'eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(end), topics }], 25000) || []) logs.push(x); } from = end + 1; }
    last[ck] = head; cxHealth[ck] = now(); await cxCheck(sc, logs);
  } catch (e) { log('Nạp rút sàn', ck, e.message); }
}
async function cxLoop() {
  const last = {}; let round = 0; await sleep(60000);
  for (;;) {
    if (users().some(cxWant)) { S.cxAt ||= now(); await cxRound(last, round++ % 10 === 1 ? CX_ALL : CX_ALL.filter((a, i) => i < 29 || now() - (S.cxHot[a] || 0) < 3 * CX_DAY)); } // phần lớn ví sàn nằm im: 10 vòng mới hỏi hết một lần
    else S.cxAt = 0; await sleep(90000 * net.f);
  }
}
const cxHealth = {};
export function cxPage(pre = '') {
  const u = me(), l = Object.keys(S.cx).map(k => ({ k, s: S.cx[k].s, c: S.cx[k].c, ...cxNet(k) })).filter(x => x.c > 0 && Math.abs(x.net) >= 10000).map(x => ({ ...x, r: x.net / x.c })), line = x => `• ${esc(x.s)} (${chainOf(x.k.split(':')[0]).name}): ${usd(Math.abs(x.net))}, ${pc(Math.abs(x.r) * 100)} vốn hoá`, top = s => l.filter(x => x.r * s > 0).sort((a, b) => s * (b.r - a.r)).slice(0, 5).map(line).join('\n') || '• chưa có';
  const live = [...CX_ON, 'sui', 'tron'].filter(c => now() - (cxHealth[c] || 0) < 9e5).map(c => chainOf(c).name);
  return { t: `${pre}<b>🏦 NẠP RÚT LỚN TRÊN SÀN</b>\n\nCanh ví nóng của ${Object.keys(CXH).length} sàn lớn (${Object.keys(CXH).join(', ')}), <b>bất kể ai gửi</b>.\n\nBáo khi:\n⬆️⬇️ một lệnh từ <b>${usd(u.min.cx)}</b> và từ 0,3% vốn hoá coin (coin rất lớn: từ ${usd(u.min.cx * 10)}; USDT, USDC, ETH, BTC nếu không ẩn: từ ${usd(u.min.cx * CX_BASE)})${u.noBig ? '\n🙈 đang bỏ qua USDT, USDC và coin lớn như BTC, ETH, SOL' : ''}\n🧮 cộng dồn 24 giờ, nạp trừ rút, từ <b>${usd(u.min.cx)}</b> và từ 1% vốn hoá\n\n<b>Dồn lên sàn nhiều nhất 24 giờ</b>\n${top(1)}\n\n<b>Rút khỏi sàn nhiều nhất 24 giờ</b>\n${top(-1)}\n\n${!u.cx ? '⏸ Đang tắt' : live.length ? '🟢 Đang canh: ' + live.join(', ') : '⏳ Đang khởi động'}\n🕵️ Ví nạp rút từ 3 coin khác nhau trở lên sẽ được nhắn hỏi chủ bot vì có thể là MM.\n<i>Chưa thấy được ETH, BNB, SUI, TRX gốc và mạng Solana. Trên Sui mới biết ví của Binance, OKX, KuCoin, Bitget, Gate. Sàn tự đổi ví kho đôi khi cũng bị báo.</i>`,
    k: [[btn(`${on(u.cx)} Báo nạp rút lớn`, 'cx:t')], [btn('➖', 'cx:-'), btn('Từ ' + usd(u.min.cx), 'p:cx'), btn('➕', 'cx:+')], [btn('🔄 Xem lại', 'p:cx'), btn('🐋 Ví MM', 'p:mm')], [btn('🌋 Theo dõi riêng MAGMA', 'mg:r')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressCx(c, x) {
  if (c !== 'cx') return null; const u = me(), M = LAD.filter(v => v >= 50000); if (x === 't') u.cx = !u.cx; else u.min.cx = (x === '+' ? M.find(v => v > u.min.cx) : [...M].reverse().find(v => v < u.min.cx)) || u.min.cx;
  save(); return [cxPage(), 'Đã lưu'];
}

// =========================================================== PHẦN 3.8 ===
// --------------------------------- Sui và Tron: nạp rút sàn, cùng khuôn với EVM ---
// Ví sàn: danh sách công khai của Dune (spellbook) và DefiLlama; Sui bỏ 0x ở đầu
const ALT_CX = {"sui": {"Binance": "5be98f6812b102e8677cb9afa5644b35c4e6198be7330121dbda04ac2aedba44 5fdfcc18e0791862c107c49ea13a5bcf4965f00ac057f56ea04034ebb5ea45ad 7ab9a6a7109dcb9cb357a109f32dfcc78a7aa2d6029084eb924d95133fc71cec 8d4e8e88447f95a8509de759bf649a51876581f6a6338a9b3c68f82cfb6edd9b 935029ca5219502a47ac9b69f556ccf6e2198b5e7815cf50f68846f723739cbd 96ed379243830efc1adfe2c1359670f8289561c7f0d1b8810b3db28a827fbe51 ac3034b15f40ea238c0f9f19f87b1692308219081e72d2798c65167693388082 ac5bceec1b789ff840d7d4e6ce4ce61c90d190a7f8c4f4ddf0bff6ee2413c33c", "KuCoin": "13c075644dad21bf10cb12447b825b535c24ddae428e27abc5858d1511e24c6d 2de3bc906d1fa9c85e44cf9b0642447126879cb776f5ee3749bd2e32247ba52e 69c6fe69c6a68a8c001157b9ef807dc0ef9f929e1214928390d78df06f46628e b18af8bf1b54e5b283ed5a35eb105699fe4d25c1f69c9de1dc8a832676b412bc d5ccdf77cab59778ad6c6d599af3819b0281c3fe434f7df4b82290620331bb01 dc46d78750022e3b9b6c3a9e96c4ce046344eb8761929cd005e86415de46a5b4 dc46d78750022e3b9b6c3a9e96c4ce046344eb876192f5c6bca2ca68bca261a9 e53c0bb62fd140bb87055c6c838089badaf217f812d9515b8d8e2f7efb77a932 e53c0bb62fd140bb87055c6c838089badaf217f812d989f9c105f16e177c7505 f3bfda04092a842d4c57c61f9d8fb99058792ab2622b2a0c0d83a6ea41de325f ff93d227e7a8022201889c8e8528ca27d4eeb841f557efe708b7e2422ea4ffd0", "Bitget": "344d78ea46fb432ec42e29dbfc29bbad017b3400d9b4d55711d62448f996c9b5 3a1520d6be3a16f89655f542f6e5b050d3065ff67d7287ed8005259c4a0b36b7 9529d8d9621874f60e342e3f0f049157eda68b2d5085f6526b9fced8913b97a8 98252cfb5f8481cc4e395deb88000ffff5ab8fdd870be91fc48abfa83ec21a10 b7b7a848fdc47e22e5a04816bd8d37143a164617d3fd16944f586efd1edfc4bb ce7e1e38f996cdb2c4b78c1d187d23c1001d7b266f181498677672f9b1e24ea0", "Gate": "019b848f4511b354c314a4e5c1a40dbc247fe5d29c6bcb3495badb01751d549a 62f36b79d7ea8ae189491854edd9318b29c75346792177b230a95f333ffa53ad 6edd3be944aeaa90f86f95008b852308e5ab48dc6d2df756e92e11c1ec73b8c0 7ce04f66dca33c786c7375f73c4f7459e16b8a80cbbdd055e3782b3e176fa3d3", "OKX": "0e8f66873614d84814c4011ecaeec00aa1772f3a9cf2f674e3d0c1feae33a3f1 1387737053849ae34a7b56e17a31f27f9c7b0d390e7204be465b76bede439c86 1505ca4eb0724dfc57d07dee007725baae85f00b8558aaa6c6f9c2e84e7eb7f8 204034556683bfd223c62edd67fec690b1fdf385ae00cad12aed50b4663614c2 33fbf89217a07be0b7d5525a3bc17119a8d7bd70aa3b16eb77d836a4e6c8a026 47c879ab819dcf3e29210c718cb76e41e274adf92648b5ce29b7448c8c00d25f 4dfc8248418969b3f0f4051e114b537ad360c8ab502cbca073ce8d39db3698ec 4e875d9578e388736bba18e43e6fb9f67dd5cdf4b3b51511b8ff3e9a77f4a6dc 50178da2437bfe3925cbff55a8ee977cde62321ad3a3ade286596c88a0671bf3 51a9adc5bb60bdeb95426ac1438cbdc0fa8255504a69bab525a55e95bcfefa88 51c7d354fa0001091433f3d1696460be5971b9929a06b10fd4cc620dc48f0c50 5cee0d361527f8286362b4f2d50c8ada16bb50d483563c0628b39171c1a30d73 5e7d6fe0c2862fde8237f3f0671d649a2dd401ee5ebbe0b522ffb44fc947e531 68837eb88cbeca32dea2e6791c45cb74eedd11042986eb3b2ff335da0c671b1e 68e060da8271071e81eaaef375c9df43dd29510278cf1e3b9e49ed4021fd7b87 777e20f29a3c51520ac9da1a46cd1b5eb687328b675debdd9ecbb5d256568e7d 7dce1b53c23f36dfbac31a50f31f802f918cd1791e041c17cf249996c97aa0cc 94f73634725e799eb0de94eeb942a8d1f0a0638ed304600cf8e53b2f9ad1062c 95476a5a19ebed27397c75fa349052d98929524f2c2638ffebef6054658324e3 9dd9f1c801bec8d8d5bf0bdb08f60bf3447330c6e4fdec40263d0ff42b3ef751 a232ee105fbb7e568cc4ef12908a883107d70ea39751bf6baa72300b6c011f68 a8e693e9bf8ac63bfa10273f3a70b71a9c56cb5ec886c83461c570b983b8e99e afa803ea530ca7b517f0532438fe5aec5debc94c6118a89ee4e85314202a9f62 b7c63eb66b87c6ca7bb955b890717a9b6b6ebf0351a58d96daa1119d3c89d010 c58c0318ec75d2c9ff6a9b2f6ca51f83cb9f5d7235c8c00fab40d42dc08e03d9 c83e077565bffafd625b9e4ea05f22289656ded3533f87b4f9b3e15f859193b3 cc42b111927f950c6de134845cf0c3f23e454f3055ccc150e4125ef83bcf48ff d17c1a0f914ce20358e2d37fabbbbf4fc44b6df9124033d51cabd686cd1064b5 df7c04c9bebf4b35bd8c66a92469f0b66cf77ce8586b6262709a897659f4e772 f41ec57bdddbcedb45f6ab09c7e856ba6906372b07f8a0107c5d2da1ff4a5d85 fa982d9c0e8b8d6e9f532f30a6ea84a5ad1ee4bb30a8af63c6a766210673785a fce6072fdae0539f7b67dbb167182b9508db41c28f96d223df8a6dfe003acdf9"}, "tron": {"Binance": "TAzsQ9Gx8eqFNFSKbeXrbi45CuVPHzA8wr TDqSquXBgUCLYvYC4XZgrprLK589dkhSCf TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo TJDENsfBJs4RFETt1X1W8wMDc8M5XnJhCe TKoMMAMrDCUY212N6M4pzmYABtgkgo7XZn TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9 TMwf7KT8CCdUKuZfKNPTTjbYkFb3eGRbzY TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G TQrY8tryqsYVCYS3MFbtffiPp2ccyn4STm TRGCqsUXeynKTgynp2j9g3sg7Nux2KtB3u TV6MuMXfmLbBqPZvBHdwFsDnQeVfnmiuSi TVGDpgtCs45PJE7ZMHhiC76L3v77qAwJW9 TWd4WrZ9wn84f5x1hZhL4DHvk738ns5jwb TYASr5UV6HEcXatwdFQfmLVUqQQQMUxHLS", "OKX": "TAYmju2ZADQQxnnoJ7n5hGTgUBr896tDY7 TAqkpXjGwu2s6o6hjxj4advFnUcCJCmLuZ TB8h4xAuzeb6SRqwjZbW5jkS9Yyi4oHkJA TBNHZP2iAVyDhpTSZ8ee2Xjci1JExZTPE5 TBREsCfBdPyD612xZnwvGPux7osbXvtzLh TBZijVV1NXgQ5Nwbnbq9qYuZvmpwDm4Abn TBwBJwj81yXc4DNKS19GJcpUUzfSWRbBzS TCw6YaWm3y6DvxY7M8hrCDnrJGeGMumzGJ TCz47XgC9TjCeF4UzfB6qZbM9LTF9s1tG7 TD9GNrgmrg46yistfTMJpRQZcDmDRx1Bmq TDq3zUoRN2z4UktF7yKaQqejfwa9qjnYdM TDte9ahHNpH4gixrzDFKNfWo4ezmNTHAbs TEHPn1jYEePZz7v3Fp3VT9N5xDSKS8xTym TEQJh9RtTryMZsWY2vFAWMiRbk6w64vt1w TFAXd82DvBpykbt9JyTpevDZWfkmqy2CnZ THdXEcBCZ7nagnmfRrfSHoiLRTbSRueoVW THwyeoCMSXQq2aGDpXpSqo89VnTtFktGGp THxEcFnr2fNXefzERQTVzU983dnUpLjCBn TJVeQfDKsV2ZqrDzZKabgoE6De1vJhnP7h TJbHp48Shg4tTD5x6fKkU7PodggL5mjcJP TLEXqT4qYJeKr83baQmPgPtvkMrsFp3wvs TLNrPon76MdjfvreKXd2nmqod7AdyG9To1 TLaGjwhvA8XQYSxFAcAXy7Dvuue9eGYitv TLtEhFAkdE2mmcPWxuQGyjm2dikT5NrJgz TM1zzNDZD2DPASbKcgdVoTYhfmYgtfwx9R TNYowvaHncRBWAKDzAySA3uVHLkB9qs62p TNkUL9Za9uBnSJ5MQMDaf2aSSFpuuoKw3k TQ7wK19fhZZqLdj2Xcw2e6Ejs3cTZbfBbF TQQBRmmgRXJChVC66Vp5T5vpcnAq7ZXVL3 TRvDdpXnjWutnyhC6sUVuU8CbdHs9VEk94 TSAvg79MmExMFiwV5pkaXhKWvEuFdxZ1C6 TSaRZDiBPD8Rd5vrvX8a4zgunHczM9mj8S TTFm9VabNHtUrfks9esDPNKgLCRxJsMZqX TUAVzJ916T7z6oqpdCCaTv6ipC2mmBMJev TUZKXuaksVcDrfQfFcWrfkn3Jvqdp4H1Wx TVvyKT63p66nqhQiNHX25izSUAvjcdER9X TWAY47W8ci9XtfMgvs4r2A7Z2NFGUDJqpp TWGZbjofbTLY3UCjCV4yiLkRg89zLqwRgi TXkCx2gaEWrtU3g88aYxrqHxeWYXX5UUtL TYE5mNXSQHuPAdCa1etk76BKybD4FKJto6 TYah6kK3TKwTdTVt4XWpwpFCayLmnbURRM TZ7wp7mcM2Qq4kmDNW3pS7ZZ8Y8ztXUVji", "Bitget": "TAa8e7U7seCy7NcZ52xYVQXXybFfwvsUxz TBM2FK4KBEEsMVYjm4WAW2Q8Es2NKdmUB8 TBXEdr2pD1tszUNAkVX18K7nie1MptkZ1y TBf14pAU2aZ2kYjnfwDgcVDF2nH6kVHhkZ TBpo1Sh7vKCLrfxocZHd8CA5wc2R75kSJM TBytnmJqL47n8bAP2NgPWfboXCwEUfEayv TCvfZC9h6fFXnF7KbHPgY4jgfen93VkfVW TEk5sAuuk6URqvT5tL7hrUB65NGEgq895X TFfNrnZzHVMQ7DsHLvcTyvZheqabG4KW4W TFrRVZFoHty7scd2a1q6BDxPU5fyqiB4iR TGJagVsVg9QSePG5GreotgdefgaXPRo8SH TGZ959FTLRk8droUqDNgLxML1X9mEVej8q TGp7SNzjrctsWNwaFFN2PNTh3b1Kgxdtib THxgDFGkDejK452u9uumRY3W1KCjj6dk2Y TJ7hhYhVhaxNx6BPyq7yFpqZrQULL3JSdb TJ8kFqncqv3GP15DTcbzufX5HFgFMCK3kC TJxe1MWrb5ppk3beWArqU2Dwg3jvhGUGx5 TKCFasXqJw3ezQiF1qYWYd78Edfb2NvpBV TKPqvBMU2v23RyjjViKvp16kiHPx7FnrHQ TKfMrRSwhuLoTHcziSeNEAdSjaTe2677md TKurFA1LqaLU6cYa7QKbYqFceT3Xf22pNT TMauqkA78pfysSTn8jD1dvEUkjme2gEEdn TN9DMsWq8CwE9GZV4akjxUzwG93PPceuiV TQQ29P8gw2Tp8XeYKC8vasQmJ7rvHGFhiG TTky11V7Q3ng6hkYjLs3R3YkeDB8suQ7dC TUktrKwLLGGjks6DoN1zGta8muskbd9tnk TVSdtELybCCa9DPDH15CMAPjeRcENAmDJZ TWpNmnuq6EFMRnxWQTGGf47gjkkbtYJdbm TYAdiDkvjsSPMQt8AvA8jWJrXKcjyKb5rs TYPUgo9ZtYk34XgBHbCHJCaoYZ5RejhhVD TYiQTHtgLo6KX6hYgbKLJsTbWK5hu9X5MG TZHW3PJe6VoyV8NWAaeukqWNRe3bVU7u8n", "Bybit": "TB1WQmj63bHV9Qmuhp39WABzutphMAetSc TBpr1tQ5kvoKMv85XsCESVavYo4oZZdWpY TKFvdC4UC1vtCoHZgn8eviK34kormXaqJ7 TQVxjVy2sYt4at45ezD7VG4H6nQZtsua5C TS9PDCB6vzLYDCPr5Nas2yzekdr7ot6dxn TU4vEruvZwLLkSfV9bNw12EJTPvNr7Pvaa TXRRpT4BZ3dB5ShUQew2HXv1iK3Gg4MM9j TYgFxMvvu2VHFJnxQf8fh1qVAeMfXZJZ3K", "Gate": "TBA6CypYJizwA9XdC7Ubgc5F1bxrQ7SqPt TCYpJ6MMzd9ytoUvD82HnS58iV75QimPh6 TCr9697xxWMbZznvpJh8uVQzAQR9cLXZm9 TDHkXgDHEiK5WhaKTccJenZKRyUMTxoREx TDyR4wBeodpigiKmnwyBQC8UfsCH1T25XF THhVZfr2Q4J3spWK84Je4ALiFyrnnSq6nN TLsUUQZCkcrBRxEKqZbpekdq9LWfmnndPg TN1K2zNVA399AHbp51yyPPfjaD9JNLfQpo TUt2HuZFZvXAMmF9uh7BqujvMXsZ4F1pif TYAavN2xCDro5Gdip8UU6W9oQmM43rNxzQ TZJNuEg5VaYLR9kdQfjj7WE6jh4vt9JMp2", "HTX": "TAuUCiH4JVNBZmDnEDZkXEUXDARdGpXTmX TCQQjfccKdMi4CnPAzmZW5TALH4HbwceVb TCiRCBNFrL6bFKWL94yWQi5hNMGNp1Nu27 TDToUxX8sH4z6moQpK3ZLAN24eupu2ivA4 TDvf1dSBhR7dEskJs17HxGHheJrjXhiFyM TF2fmSbg5HAD34KPUH7WtWCxxvgXHohzYM TFTWNgDBkQ5wQoP8RXpRznnHvAVV8x5jLu TGn1uvntAVntT1pG8o7qoKkbViiYfeg6Gj THZovMcKoZaV9zzFTWteQYd2f3NEvnzxAM TK86Qm97uM848dMk8G7xNbJB7zG1uW3h1n TKgD8Qnx9Zw3DNvG6o83PkufnMbtEXis4T TNaRAoLUyYEV2uF7GUrzSjRQTU8v5ZJ5VR TRSXRWudzfzY4jH7AaMowdMNUXDkHisbcd TT5iK8oqGEyRKJAnRwrLSZ4fM5y77F2LNT TU1ZA8T2g8PvLK8BfM7N94xpmSSpyfxZoK TUJGLHo3rq4EAUY1LHRhNkHPX8qmrv9WFs TYh6mgoMNZTCsgpYHBz7gttEfrQmDMABub TZ1SsapyhKNWaVLca6P2qgVzkHTdk6nkXa", "KuCoin": "TBov1DfeF1r29p7P2LWQMrP6D9j5ej8wPs TCSN2TXGLi3KnLTtMY2ch3Hh8jwUtotkYF TDgzEwCrQr2dNtd16nbbeM3rv1X9mf5aRe TEHcECc7JU4hudBDoWASXKpGkwQxVe5qUH TEWzF5ZsaWMh6sTNDPrYaPJrK8TTMGfwCC TFnRGp3qXe8UARoWxFeWNE9BtdfED5H9hh TGeCMTmmQKBrs8Vmx7YNGbPa2d3ZspDLNN TGi6HhFtjvwUE2funC8DRvPxdunWSueoS6 TGqfrS2feBuYhhAWKbE9wvhcfm39vy1e84 THyqxuWrRPLZDdvSLVEWLofJ3qYvBhyc4R TJGv1jeHA8QxZ5jjwY8wc4PQ2GHg4772L8 TJRu7dW92bmq8kDQyPZUDRTKmALTcJNXdD TK1U4Hym23Jz9fP3p8oker4A8VQdoq88Ms TKpn4QSQ6Q1fKkF67Ljz2qmnskrLXGi9tP TL17qUCWc9ZRjYvxyihC3uteUCYBn48S3S TNYEPjMiVJiggES7AYL7mtmuen2oXicbXk TQeNNo5zVarhdKm5EiJSekfNXg6H1tRN4n TR9QLsnupdJZ3rnR4wtLJ5TGjGgYcsauPv TRYL7PKCG4b4xRCM554Q5J6o8f1UjUmfnY TSGEXDSRMtzt9swPSgzr8MKefcgEawEdmb TUFhdQLH8MLCN9fVpiJ5pHVPbED3x8ZF5V TUpHuDkiCCmwaTZBHZvQdwWzGNm5t8J2b9 TXvsE5rsLcY6WcGHSBpw9TPjSN3wgQN3wY TYX2XkYRwFhGX7yFj5vBTYL64LJKmrEyNU", "MEXC": "TEPSrSYPDSQ7yXpMFPq91Fb1QEWpMkRGfn"}};
const sh2 = b => crypto.createHash('sha256').update(b).digest();
export const tronHex = s => { let n = 0n; for (const c of String(s)) { const i = B58.indexOf(c); if (i < 0) return ''; n = n * 58n + BigInt(i); } const x = n.toString(16).padStart(50, '0'); if (x.length !== 50 || !x.startsWith('41')) return ''; const b = Buffer.from(x, 'hex'); return sh2(sh2(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21)) ? '0x' + x.slice(2, 42) : ''; };
export const tronB58 = a => { const b = Buffer.from('41' + a.slice(2), 'hex'), f = Buffer.concat([b, sh2(sh2(b)).subarray(0, 4)]); let n = BigInt('0x' + f.toString('hex')), s = ''; while (n) { s = B58[Number(n % 58n)] + s; n /= 58n; } return s; };
export const suiT = s => { const m = /^0x([0-9a-f]{1,64})(::.+)$/i.exec(String(s || '')); return m ? '0x' + m[1].toLowerCase().padStart(64, '0') + m[2] : ''; };
const altMap = (o, f) => Object.fromEntries(Object.entries(o).flatMap(([n, l]) => l.split(' ').map(a => [f(a), n]))); export const SUI_CX = altMap(ALT_CX.sui, a => '0x' + a), TRON_CX = altMap(ALT_CX.tron, a => a);
const ALT = { sui: { name: 'Sui', ds: 'sui', tx: h => 'https://suiscan.xyz/mainnet/tx/' + h, ad: a => 'https://suiscan.xyz/mainnet/account/' + a }, tron: { name: 'Tron', ds: 'tron', tx: h => 'https://tronscan.org/#/transaction/' + h.replace(/^0x/, ''), ad: a => 'https://tronscan.org/#/address/' + a } };
const chainOf = ck => CHAINS[ck] || ALT[ck], adUrl = (ck, a) => (ALT[ck] ? ALT[ck].ad(a) : addrUrl(ck, a)), txUrl = (ck, h) => (ALT[ck] ? ALT[ck].tx(h) : `${CHAINS[ck].ex}/tx/${h}`);
const SUI0 = suiT('0x2::sui::SUI'), SUIUSD = suiT('0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'), TUSDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', altC = new LRU(8000);
export async function altPx(ck, ts) { // giá từ DexScreener; địa chỉ của Sui và Tron phân biệt hoa thường
  const out = {}, need = []; for (const t of new Set(ts)) { if (t === SUIUSD || t === TUSDT) { out[t] = { p: 1, sym: t === TUSDT ? 'USDT' : 'USDC', dec: 6, liq: Infinity, cap: 0 }; continue; } const h = altC.get(ck + t); if (h && now() - h.t < (h.p ? 180000 : 36e5)) out[t] = h; else need.push(t); }
  for (let i = 0; i < need.length; i += 30) {
    const part = need.slice(i, i + 30); let l; try { await dsLim(); l = await http(`https://api.dexscreener.com/tokens/v1/${ALT[ck].ds}/${part.join(',')}`); } catch (e) { log('dexscreener', ck, e.message); continue; }
    for (const t of part) { const own = (Array.isArray(l) ? l : []).filter(x => x.baseToken && (ck === 'sui' ? suiT(x.baseToken.address) : x.baseToken.address) === t && +x.priceUsd > 0), b = own.sort((x, y) => (y.liquidity?.usd || 0) - (x.liquidity?.usd || 0))[0], v = b && b.liquidity?.usd >= 50000 ? { t: now(), p: +b.priceUsd, sym: cleanSym(b.baseToken.symbol), liq: b.liquidity.usd, cap: +b.marketCap || 0, fdv: +b.fdv || 0, vol: own.reduce((s, x) => s + (+x.volume?.h24 || 0), 0), pools: own.slice(0, 5).map(x => x.pairAddress) } : { t: now(), p: 0 }; altC.set(ck + t, v); out[t] = v; }
  } return out;
}
const altStats = (ck, t) => altPx(ck, [t]).then(r => ({ p: r[t]?.p || 0, fdv: r[t]?.fdv || 0, vol: r[t]?.vol || 0 }));
const altBuy = (ck, t) => [ck === 'sui' ? ['Cetus', 'https://app.cetus.zone/'] : ['SunSwap', 'https://sunswap.com/']].concat([['DexScreener', `https://dexscreener.com/${ALT[ck].ds}/${t}`]]);
const SUI_RPC = 'https://graphql.mainnet.sui.io/graphql', suiLim = limiter(120);
export async function gql(query, variables = {}) { await suiLim(); const j = await post(SUI_RPC, { query, variables }, 20000); if (!j?.data) throw new Error('Sui: ' + String(j?.errors?.[0]?.message || 'không có dữ liệu').slice(0, 120)); return j.data; }
export const suiHead = async () => { const n = Number((await gql('{checkpoint{sequenceNumber}}')).checkpoint?.sequenceNumber); if (!(n > 0)) throw new Error('Sui: không rõ khối mới nhất'); return n; };
// Giao dịch chạm tới các địa chỉ này trong khoảng khối (from, to]; hỏi 10 địa chỉ một lần, tự lật trang
export async function suiTxs(addrs, from, to, key = 'affectedAddress', pages = 6) {
  const T = new Map(), one = (a, i, c) => `a${i}:transactions(first:50${c ? `,after:${JSON.stringify(c)}` : ''},filter:{${key}:"${a}",afterCheckpoint:${from},beforeCheckpoint:${to + 1}}){pageInfo{hasNextPage endCursor} nodes{digest sender{address} effects{timestamp status balanceChangesJson}}}`; let more = [];
  const eat = (d, l) => { l.forEach(([a], i) => { const x = d['a' + i]; for (const n of x?.nodes || []) if (n?.digest && n.effects?.status !== 'FAILURE') T.set(n.digest, { h: n.digest, s: lc(n.sender?.address), t: Date.parse(n.effects?.timestamp) || now(), c: (n.effects?.balanceChangesJson || []).map(y => ({ a: lc(y.address || y.owner), t: suiT(y.coinType), v: BigInt(y.amount || 0) })).filter(y => y.a && y.t && y.v) }); if (x?.pageInfo?.hasNextPage && x.pageInfo.endCursor) more.push([a, x.pageInfo.endCursor]); }); };
  let todo = addrs.map(a => [a]); for (let p = 0; p < pages && todo.length; p++) { more = []; for (let i = 0; i < todo.length; i += 10) { const l = todo.slice(i, i + 10); eat(await gql(`{${l.map(([a, c], k) => one(a, k, c)).join(' ')}}`), l); } todo = more; } return [...T.values()];
}
const suiDec = t => (S.altDec[t] !== undefined ? Promise.resolve(S.altDec[t]) : keep('sd' + t, 36e5, async () => { const d = (await gql('query($t:String!){coinMetadata(coinType:$t){decimals}}', { t })).coinMetadata?.decimals; if (!(d >= 0)) throw new Error('không rõ số lẻ'); S.altDec[t] = d; return d; }));
// Một giao dịch -> nạp hay rút, của sàn nào. Hai sàn khác nhau hoặc ví cùng sàn chuyển cho nhau thì bỏ
export function suiJobs(x, T = {}, only = null) {
  const by = {}; for (const c of x.c) if (c.t !== SUI0 && (!only || c.t === only)) (by[c.t] ||= []).push(c);
  for (const t in by) { const e = {}, o = []; for (const c of by[t]) { const n = SUI_CX[c.a]; if (n) e[n] = (e[n] || 0n) + c.v; else o.push(c); } const l = Object.entries(e).filter(([, v]) => v); if (l.length !== 1) continue; const [ex, v] = l[0], big = o.filter(c => c.v > 0n !== v > 0n).sort((p, q) => { const a = p.v < 0n ? -p.v : p.v, b = q.v < 0n ? -q.v : q.v; return a > b ? -1 : 1; })[0]; (T[t] ||= []).push({ d: v > 0n ? 'in' : 'out', ex, peer: big?.a || x.s, v: v < 0n ? -v : v, h: x.h }); } return T;
}
async function suiFrom(t, dep, h) { const n = await suiHead(), l = await suiTxs([dep], Math.max(0, n - 30000), n, 'affectedAddress', 1); let best = ['', 0n]; for (const x of l) if (x.h !== h && x.c.some(c => c.a === dep && c.t === t && c.v > 0n)) for (const c of x.c) if (c.t === t && c.a !== dep && -c.v > best[1]) best = [c.a, -c.v]; return best[0]; }
export const suiSc = { ck: 'sui', c: ALT.sui, alt: true, px: ts => altPx('sui', ts), val: async (t, v, p) => { try { const u = Number(v) / 10 ** (p.dec ?? await suiDec(t)) * p.p; return u > p.liq * 20 ? 0 : u; } catch { return 0; } }, from: suiFrom };
const TRON_RPC = ['https://api.trongrid.io/jsonrpc', 'https://tron-evm-rpc.publicnode.com', 'https://tron.api.pocket.network']; let tronAt = 0;
export async function trx(method, params, ms = 25000) { let last; for (let i = 0; i < TRON_RPC.length; i++) { const k = (tronAt + i) % TRON_RPC.length; try { const j = await post(TRON_RPC[k], { jsonrpc: '2.0', id: 1, method, params }, ms); if (j?.error || j?.result === undefined) throw new Error('Tron: ' + String(j?.error?.message || 'không có dữ liệu').slice(0, 120)); tronAt = k; return j.result; } catch (e) { last = e; } } throw last; }
const tronDec = t => (S.altDec[t] !== undefined ? Promise.resolve(S.altDec[t]) : keep('td' + t, 36e5, async () => { const d = Number(await trx('eth_call', [{ to: tronHex(t), data: '0x313ce567' }, 'latest'])); if (!(d >= 0 && d <= 30)) throw new Error('không rõ số lẻ'); S.altDec[t] = d; return d; }));
const tronOk = l => l && Array.isArray(l.topics) && l.topics.length === 3 && HEX.test(l.data || '') && l.data.length >= 66 && /^(0x)?(41)?[0-9a-f]{40}$/i.test(l.address || ''), tAddr = a => tronB58('0x' + a.replace(/^0x/, '').slice(-40).toLowerCase()), tTop = t => tronB58(unpad(t));
export const tronSc = { ck: 'tron', c: ALT.tron, alt: true, px: ts => altPx('tron', ts), val: async (t, v, p) => { try { const u = Number(v) / 10 ** (p.dec ?? await tronDec(t)) * p.p; return u > p.liq * 20 ? 0 : u; } catch { return 0; } },
  from: async (t, dep, h) => { const n = Number(await trx('eth_blockNumber', [])), l = (await trx('eth_getLogs', [{ address: tronHex(t), fromBlock: hex(n - 2400), toBlock: hex(n), topics: [T_TRANSFER, null, pad(tronHex(dep))] }]) || []).filter(x => tronOk(x) && x.transactionHash !== h); const b = l.sort((x, y) => (BigInt(y.data.slice(0, 66)) > BigInt(x.data.slice(0, 66)) ? 1 : -1))[0]; return b ? tTop(b.topics[1]) : ''; } };
export function tronJobs(logs) { const T = {}; for (const l of logs) { if (!tronOk(l)) continue; const f = tTop(l.topics[1]), to = tTop(l.topics[2]), a = TRON_CX[f], b = TRON_CX[to]; if (!a === !b) continue; const v = BigInt(l.data.slice(0, 66)); if (v) (T[tAddr(l.address)] ||= []).push({ d: b ? 'in' : 'out', ex: a || b, peer: b ? f : to, v, h: l.transactionHash }); } return T; }
export async function altRound(last) { // Sui và Tron, mỗi 90 giây; MAGMA có luật riêng nên tách ra
  try { const n = await suiHead(); if (last.sui && n > last.sui) { const txs = await suiTxs(Object.keys(SUI_CX), Math.max(last.sui, n - 4000), n), T = {}; for (const x of txs) { await magTx(x); suiJobs(x, T); } last.sui = n; cxHealth.sui = now(); delete T[MAG]; await cxJobs(suiSc, T); } else last.sui ||= n; } catch (e) { log('Nạp rút sàn sui', e.message); }
  try { const n = Number(await trx('eth_blockNumber', [])) - 1; if (!(n > 0)) return; if (last.tron && n > last.tron) { const w = Object.keys(TRON_CX).map(a => pad(tronHex(a))), logs = [], from = Math.max(last.tron + 1, n - 200); for (let i = 0; i < w.length; i += 60) for (const topics of [[T_TRANSFER, null, w.slice(i, i + 60)], [T_TRANSFER, w.slice(i, i + 60)]]) { logs.push(...await trx('eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(n), topics }]) || []); await sleep(400); } last.tron = n; cxHealth.tron = now(); await cxJobs(tronSc, tronJobs(logs)); } else last.tron ||= n; } catch (e) { log('Nạp rút sàn tron', e.message); }
}

// ------------------------------- tìm MM mới từ dòng nạp rút, trên cả 6 mạng ---
// MM làm nhiều coin cùng lúc: một ví nạp rút từ 3 coin khác nhau, tổng từ $300K trong 7 ngày là đáng ngờ
const MF = { min: 10000, coins: 3, sum: 300000, n: 4, day: 6 };
export async function mfNote(sc, j, m) {
  if (!(j.usd >= MF.min) || !j.peer || (j.lb && !/deposit/i.test(j.lb)) || (!sc.alt && isMM(j.peer))) return 0; const k = sc.ck + ':' + j.peer, t = now(), x = S.mf[k] ||= { c: {}, e: [], n: 0 }; x.n++; x.t = t; if (!x.e.includes(j.ex)) x.e.push(j.ex); const c = x.c[m.sym] ||= [0, 0, t]; c[j.d === 'in' ? 0 : 1] += Math.round(j.usd); c[2] = t; for (const s in x.c) if (t - x.c[s][2] > 7 * CX_DAY) delete x.c[s];
  const ks = Object.keys(S.mf); if (ks.length > 2500) for (const y of ks.sort((a, b) => S.mf[a].t - S.mf[b].t).slice(0, 500)) delete S.mf[y];
  const l = Object.entries(x.c).map(([s, v]) => [s, v[0], v[1]]), i = l.reduce((a, v) => a + v[1], 0), o = l.reduce((a, v) => a + v[2], 0); if (x.d || l.length < MF.coins || x.n < MF.n || i + o < MF.sum) return 0; x.d = t; const u = S.users[S.admin], d = vnDay(); if (!u || u.paused || !u.cx) return 0; if ((S.mfDay?.[0] === d ? S.mfDay[1] : 0) >= MF.day) { delete x.d; return 0; }
  let who = j.peer, dep = ''; if (i >= o) { const s = await within((sc.from ? sc.from(m.t, who, '') : cxFrom(sc, m.t, who, '')).catch(() => ''), 13000, ''); if (s && s !== ZERO && !cxOf(sc, s)) { dep = who; who = s; } }
  let lb = ''; if (!sc.alt) { if (isMM(who)) return 0; lb = await within(labelOf(sc.ck, who).catch(() => ''), 5000, '') || ''; if (lb && !MM_NAME.test(lb)) return 0; const code = await sc.rpc.call('eth_getCode', [who, 'latest']).catch(() => '0x'); if (!/^0x$/i.test(code || '0x')) return 0; } // có tên khác hoặc là hợp đồng (cầu, bộ gom lệnh): không phải
  S.mfDay = [d, (S.mfDay?.[0] === d ? S.mfDay[1] : 0) + 1]; S.mfW[sc.ck + ':' + who] = t; if (dep) S.mfW[sc.ck + ':' + dep] = t; save(); if (!sc.alt) u.mmName = { ...u.mmName, [who]: cleanLabel(lb || `Nghi MM ${short(who)}`) };
  as(u, () => alert(`🕵️ <b>VÍ NÀY CÓ THỂ LÀ MM</b> · ${sc.c.name}\n${lb ? `Nhãn công khai: <b>${esc(lb)}</b>\n` : ''}Trong 7 ngày nạp rút <b>${l.length}</b> coin khác nhau với ${x.e.join(', ')}:\n${l.sort((a, b) => b[1] + b[2] - a[1] - a[2]).slice(0, 8).map(v => `• ${esc(v[0])}: ${[v[1] ? 'nạp ' + usd(v[1]) : '', v[2] ? 'rút ' + usd(v[2]) : ''].filter(Boolean).join(', ')}`).join('\n')}\n\n${lnk('Xem ví', adUrl(sc.ck, who))}\n<code>${who}</code>\n<i>Cũng có thể là quỹ, sàn nhỏ hoặc cá voi.${sc.alt ? ' Từ giờ tin nạp rút của ví này sẽ ghi "nghi MM".' : ' Thêm vào danh sách ví MM của cả bot?'}</i>`, 1e6, null, true, null, null, sc.alt ? {} : { kb: [[btn('🐋 Thêm vào ví MM', 'ml:' + who), btn('❌ Bỏ qua', 'mx:' + who)]] })); return 1;
}
const cxOf = (sc, a) => (sc.ck === 'sui' ? SUI_CX[a] : sc.ck === 'tron' ? TRON_CX[a] : CEX[a]) || '', mfIs = (ck, a) => !!S.mfW[ck + ':' + a];

// ------------------------------------------------------ theo dõi riêng MAGMA ---
// Chỉ nhận đúng mã này: trên Sui có coin MAGMA giả đang được rải vào các ví lớn
export const MAG = '0x9f854b3ad20f8161ec0886f15f4a1752bf75d22261556f14cc8d3a1c5d50e529::magma::MAGMA', MAG_SUP = 1e9;
// k: kho đang khoá, b: ví lớn, i: ví liên quan dự án. Xem số dư và lịch sử trên Sui ngày 02/01/2027; vai trò là suy từ số lượng, chưa ai xác nhận
export const MAG_W = { '0x8e01c52eebbab7a438a9e34887100ca2fa38e6ce9c342b0a18c8a60d8a828f2a': ['k', 'Kho dự trữ 393M (?)'], '0xa65a31e1e8fca54f2eb4346ecd0715ccde512eaa04450fb87e6a1f728fc714db': ['k', 'Kho 150M số 1 (đội ngũ/nhà đầu tư ?)'], '0x0025fb52faf6f9961b9f3ebe0058a59f5abb47c44e658793f50a0fb82bb43922': ['k', 'Kho 150M số 2 (đội ngũ/nhà đầu tư ?)'], '0x24506c0d7430a7cd078a7590db46f6edc7d275af323c499e4db0555ede72d3c5': ['k', 'Kho đã mở khoá 117M (?)'],
  '0xa2a8727459905a42698d0160ea6b1e7afaba44afa44beed4dadd898ab3885953': ['b', 'Ví lớn A (51M)'], '0xdf4186d0537d86dc078a96dbd816eb406cf84171678dd75d1081ab37845373e1': ['b', 'Ví lớn B (29M)'], '0xff0ada717f750b5a2dd4567fc1941c2abf8543ff81feebce60044776930d6235': ['b', 'Ví lớn C (13M)'], '0x8f429159cce6beab949586ab3e426869db8ae803132146069f7fcbe2a27c1136': ['b', 'Ví lớn D (10M)'], '0x521d2f55eb127bc2443a2a46c30c17044ea90a3f57c460858d03fc9b3d898927': ['b', 'Ví lớn E (10M)'], '0xc02423bfa94f2c117e77b73a82e207b239e981e1055c62d470284c87e656ed9c': ['b', 'Ví lớn F (10M)'],
  '0x0a3242bc2a6eb85764055b512ce2d9415abb64ed895f80be0007054903c371d6': ['i', 'Ví nhận 1 tỷ coin lúc tạo'], '0xccefb425fb3a567a1ca28ac35312397d556775e9dddbc6fa0ba56967d16c787b': ['i', 'Ví tạo coin'], '0xdf5495e8703db8fd6628a2d92b5de8888c8363b7e6f9c2c21a7065522ab930f6': ['i', 'Ví gom trước Upbit (?)'] };
const MAG_STEP = 10625000, magOn = u => !u.paused && (u.mag ?? u.id === S.admin), magRole = a => MAG_W[a] || (S.mag.w[a] && ['l', S.mag.w[a][0]]) || null, magName = a => MAG_W[a]?.[1] || (S.mag.w[a] ? `${short(a)} (${S.mag.w[a][0]})` : '') || (SUI_CX[a] ? 'Sàn ' + SUI_CX[a] : '') || (mfIs('sui', a) ? 'Nghi MM ' + short(a) : short(a)), magLk = a => lnk(magName(a), ALT.sui.ad(a));
export const magPx = () => keep('magpx', 45000, async () => { const d = (await altPx('sui', [MAG]).catch(() => ({})))[MAG] || {}; let p = 0; for (const ex in FUT) if (!p) try { p = (await FUT[ex]('MAGMAUSDT')).p || 0; } catch {} p ||= d.p || 0; const v = await http('https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=MAGMAUSDT', {}, 6000).then(x => +x.quoteVolume || 0).catch(() => 0); if (!p) throw new Error('MAGMA: chưa có giá'); return { p, sym: 'MAGMA', t: MAG, liq: d.liq || 0, vol: v || d.vol || 0, fdv: p * MAG_SUP, cap: d.cap && d.p ? d.cap / d.p * p : p * 19e7, pools: d.pools || [] }; }); // bể trên Sui gần cạn nên ưu tiên giá futures
const magFut = m => within(futures('MAGMA', m.p).catch(() => null), 7000, null), tok = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : num(n));
const magLearn = (a, why) => { if (!a || MAG_W[a] || SUI_CX[a]) return; S.mag.w[a] = [S.mag.w[a]?.[0] || why, now()]; const k = Object.keys(S.mag.w); if (k.length > 120) delete S.mag.w[k.sort((x, y) => S.mag.w[x][1] - S.mag.w[y][1])[0]]; };
function magRow(a, kind, v) { const t = now(); S.mag.r.push([t, a, kind, Math.round(v)]); S.mag.r = S.mag.r.filter(x => t - x[0] < CX_DAY).slice(-3000); }
export const magSum = (f, ms = CX_DAY) => S.mag.r.reduce((s, x) => (now() - x[0] < ms && f(x) ? s + x[3] : s), 0); // kind: in, out (sàn), buy, sell (DEX), got (nhận), gone (chuyển đi)
async function magSay(id, usdv, head, lines, h, o = {}) { // id: cùng chuyện trong 6 giờ thì chỉ báo lại khi gấp đôi
  const m = await magPx(), us = users().filter(u => { const old = u.magS?.[id]; return magOn(u) && (o.always ? usdv >= 10000 : usdv >= u.min.mag * (o.x || 1)) && !(old && now() - old[0] < 216e5 && usdv < 2 * old[1]); }); if (!us.length) return 0; const f = await magFut(m), i = magSum(x => x[2] === 'in'), x = magSum(x => x[2] === 'out');
  const L = [...lines, ...(i + x ? [`🏦 24 giờ qua 5 sàn theo dõi được: nạp ${tok(i)}, rút ${tok(x)}, ròng <b>${i >= x ? 'nạp' : 'rút'} ${tok(Math.abs(i - x))}</b>`] : []), ...futLines(f, m.cap)];
  for (const u of us) as(u, async () => { u.magS = { ...u.magS, [id]: [now(), usdv] }; const k = Object.keys(u.magS); if (k.length > 200) for (const y of k.slice(0, 60)) delete u.magS[y]; save(); const t = await footer(async () => m, m.p, altBuy('sui', MAG), h ? lnk(short(h), ALT.sui.tx(h)) : 'nhiều lệnh', z => `🌋 <b>MAGMA: ${head}</b> · ${usd(usdv)}\n${L.join('\n')}\n⛓ Sui · ${lnk('Chart', 'https://dexscreener.com/sui/' + MAG)}\n${z}`); alert(t[0], 1e13, null, false, t[1], null, { sos: !!o.sos && sosOn(u) }); })?.catch(e => log('Báo MAGMA:', e.message)); return us.length;
}
export async function magTx(x) { // một giao dịch có MAGMA thật: kho xuất, nạp rút sàn, mua bán trên DEX, nhận từ hợp đồng
  const ch = {}; for (const c of x.c) if (c.t === MAG) ch[c.a] = (ch[c.a] || 0) + Number(c.v) / 1e9; const l = Object.entries(ch).filter(([, v]) => Math.abs(v) >= 1); if (!l.length || S.mag.s.includes(x.h)) return 0; S.mag.s.push(x.h); if (S.mag.s.length > 3000) S.mag.s.splice(0, 1000);
  const { p, cap } = await magPx(), part = v => `<b>${tok(v)} MAGMA</b> (${pc(v * p / cap * 100)} vốn hoá)`, ex = {}; for (const [a, v] of l) if (SUI_CX[a]) ex[SUI_CX[a]] = (ex[SUI_CX[a]] || 0) + v; const out = l.filter(([a, v]) => v < 0 && !SUI_CX[a]).sort((a, b) => a[1] - b[1]), inn = l.filter(([a, v]) => v > 0 && !SUI_CX[a]).sort((a, b) => b[1] - a[1]), es = Object.entries(ex).filter(([, v]) => Math.abs(v) >= 1); let n = 0;
  const kho = out.find(([a]) => MAG_W[a]?.[0] === 'k'), paid = a => x.c.some(c => c.a === a && c.t !== MAG && c.v < 0n && (c.t !== SUI0 || c.v < -500000000n)), earn = a => x.c.some(c => c.a === a && c.t !== MAG && c.v > 0n && (c.t !== SUI0 || c.v > 500000000n));
  if (kho) { // ví kho động đậy: báo mọi lần
    const [a, v] = kho, q = -v, to = [...inn.map(([y]) => y), ...l.filter(([y, z]) => z > 0 && SUI_CX[y]).map(([y]) => y)], beat = a.startsWith('0x8e01') && to.length === 1 && to[0].startsWith('0x24506') && Math.abs(q / MAG_STEP - Math.round(q / MAG_STEP)) < 0.001 && q <= MAG_STEP * 2.01; for (const y of to) magLearn(y, 'nhận từ ' + MAG_W[a][1].replace(' (?)', ''));
    const sx = to.find(y => SUI_CX[y]); n += await magSay('k' + x.h, q * p, beat ? '🔓 MỞ KHOÁ THEO NHỊP' : sx ? '🚨 KHO CHUYỂN THẲNG LÊN SÀN' : '🚨 KHO XUẤT COIN BẤT THƯỜNG', [`💵 ${part(q)}, bằng ${pc(q / MAG_SUP * 100)} tổng cung`, `⬅️ Từ: ${magLk(a)}`, `➡️ Tới: ${to.slice(0, 4).map(magLk).join(', ') || 'hợp đồng'}`, beat ? '<i>Trước giờ kho này vẫn chuyển mỗi lần khoảng 10,6M sang ví đã mở khoá.</i>' : '⚠️ <i>Không giống nhịp mở khoá thường lệ (10,6M mỗi lần sang ví 0x2450). Coin từ kho ra có thể sắp được bán.</i>'], x.h, { always: true, sos: !beat });
  }
  if (es.length === 1) { // một sàn nhận hoặc nhả
    const [e, v] = es[0], q = Math.abs(v), d = v > 0 ? 'in' : 'out', side = d === 'in' ? out : inn, who = side[0]?.[0] || ''; magRow(e, d, q); if (who) magRow(who, d === 'in' ? 'gone' : 'got', q); if (who && q * p >= 50000) magLearn(who, d === 'in' ? 'từng nạp lên ' + e : 'từng rút từ ' + e); const r = magRole(who);
    if (!kho) n += await magSay(`x${d}${e}${who}`, q * p, d === 'in' ? `🏦⬆️ NẠP LÊN ${e.toUpperCase()}` : `🏦⬇️ RÚT KHỎI ${e.toUpperCase()}`, [`💵 ${part(q)}`, who ? `${d === 'in' ? '⬅️ Từ' : '➡️ Tới'}: ${magLk(who)}${r ? ' 👀 ví đang canh' : ''}` : '', `<i>${d === 'in' ? 'Coin lên sàn: có thể để bán.' : 'Coin rời sàn: có thể đang gom, hàng để bán ít đi.'} Chỉ là dấu hiệu.</i>`].filter(Boolean), x.h, { sos: d === 'in' && !!r && r[0] !== 'l' });
  } else if (!es.length && !kho) {
    for (const [a, v] of inn) if (paid(a)) magRow(a, 'buy', v); for (const [a, v] of out) if (earn(a)) magRow(a, 'sell', -v); const b = inn.find(([a]) => paid(a)), s = out.find(([a]) => earn(a)), w = out.find(([a]) => magRole(a)), g = inn[0];
    if (b) n += await magSay('b' + b[0], b[1] * p, '🟢 MUA LỚN TRÊN DEX', [`💵 ${part(b[1])}`, `👛 ${magLk(b[0])}`], x.h);
    else if (s) n += await magSay('s' + s[0], -s[1] * p, '🔴 BÁN LỚN TRÊN DEX', [`💵 ${part(-s[1])}`, `👛 ${magLk(s[0])}`], x.h);
    else if (w && g) { magRow(w[0], 'gone', -w[1]); for (const [a, v] of inn) { magRow(a, 'got', v); if (v * p >= 50000) magLearn(a, 'nhận từ ' + (MAG_W[w[0]]?.[1] || short(w[0]))); } n += await magSay('m' + w[0], -w[1] * p, '🔁 VÍ ĐANG CANH CHUYỂN COIN', [`💵 ${part(-w[1])}`, `⬅️ Từ: ${magLk(w[0])}`, `➡️ Tới: ${inn.slice(0, 4).map(([a]) => magLk(a)).join(', ')}`, '<i>Bot sẽ canh tiếp ví nhận.</i>'], x.h); }
    else if (g && !out.length) { const q = inn.reduce((z, [, v]) => z + v, 0), lp = earn(g[0]); if (!lp) { magRow(g[0], 'got', g[1]); if (q * p >= 50000) magLearn(g[0], 'nhận từ hợp đồng'); } n += await magSay('c' + g[0], q * p, lp ? '🚱 RÚT THANH KHOẢN' : '🔓 NHẬN COIN TỪ HỢP ĐỒNG', [`💵 ${part(q)}`, `👛 ${magLk(g[0])}`, lp ? '' : '<i>Có thể là mở khoá, trả thưởng hoặc rút coin đang gửi.</i>'].filter(Boolean), x.h); }
  }
  save(); return n;
}
export async function magGom() { // cộng dồn: ví gom dần, và sàn bị rút hoặc bị dồn đột biến trong một giờ
  const { p } = await magPx(); let n = 0; const by = {}; for (const [t, a, k, v] of S.mag.r) if (now() - t < CX_DAY && a.startsWith('0x')) { const z = by[a] ||= { v: 0, n: 0 }; z.v += k === 'buy' || k === 'got' ? v : k === 'sell' || k === 'gone' ? -v : 0; if (k === 'buy' || k === 'got') z.n++; }
  for (const a in by) if (by[a].n >= 2 && by[a].v * p >= 50000 && MAG_W[a]?.[0] !== 'k') { magLearn(a, 'đang gom'); n += await magSay('g' + a, by[a].v * p, '🐋 CÓ VÍ ĐANG GOM', [`🧮 24 giờ qua gom ròng <b>${tok(by[a].v)} MAGMA</b> qua ${by[a].n} lần`, `👛 ${magLk(a)}`, '<i>Tính cả mua trên DEX và rút từ sàn. Ví rút từ sàn cũng có thể là ví kho của bên khác.</i>'], '', { x: 2 }); }
  const H = 36e5, i = magSum(x => x[2] === 'in', H), o = magSum(x => x[2] === 'out', H), d = i - o, top = Math.max(0, ...S.mag.r.filter(x => x[2] === (d > 0 ? 'in' : 'out') && now() - x[0] < H).map(x => x[3])); if (Math.abs(d) * p >= 50000 && top < Math.abs(d) * 0.7) n += /* một lệnh lớn đã có tin riêng */ await magSay(d > 0 ? 'hin' : 'hout', Math.abs(d) * p, d > 0 ? '🚨 ĐỘT BIẾN: DỒN LÊN SÀN' : '🚨 ĐỘT BIẾN: RÚT KHỎI SÀN', [`🧮 Trong 1 giờ: nạp ${tok(i)}, rút ${tok(o)}, ròng <b>${tok(Math.abs(d))} MAGMA</b>`], '', { x: 4, sos: d > 0 }); return n;
}
export async function magTick() {
  if (!users().some(magOn)) return 0; const g = S.mag, n = await suiHead(), w = [...Object.keys(MAG_W), ...Object.keys(g.w)].slice(0, 190), d = await gql('query($k:[BalanceKey!]!){multiGetBalances(keys:$k){totalBalance}}', { k: w.map(address => ({ address, coinType: MAG })) }), b = {}; w.forEach((a, i) => { const v = Number(d.multiGetBalances?.[i]?.totalBalance) / 1e9; if (v >= 0) b[a] = v; });
  const from = Math.max(g.cp || 0, n - 15000), first = !g.cp, ch = w.filter(a => b[a] !== undefined && g.b[a] !== undefined && Math.abs(b[a] - g.b[a]) >= 1), m = await magPx().catch(() => null); let c = 0; if (!first && m) { const txs = [...(ch.length ? await suiTxs(ch, from, n) : []), ...(m.pools.length ? await suiTxs(m.pools, from, n, 'affectedObject') : [])]; for (const x of txs) c += await magTx(x); c += await magGom(); }
  if (first || m) { g.b = b; g.cp = n; } g.at = now(); save(); return c;
}
async function altLoop() { const last = {}; await sleep(75000); for (;;) { const a = users().some(cxWant), b = users().some(magOn); if (a) await altRound(last); else if (b) try { const n = await suiHead(); if (last.sui && n > last.sui) for (const x of await suiTxs(Object.keys(SUI_CX), Math.max(last.sui, n - 4000), n)) await magTx(x); last.sui = n; } catch (e) { log('MAGMA sàn:', e.message); } if (b) await magTick().catch(e => log('MAGMA:', e.message)); await sleep(75000 * net.f); } }
export async function magPage(pre = '') {
  const u = me(), g = S.mag, m = await within(magPx().catch(() => null), 9000, null), f = m && await magFut(m), s = (k, ms) => magSum(x => x[2] === k, ms), kho = Object.keys(MAG_W).filter(a => MAG_W[a][0] === 'k'), sum = l => l.reduce((z, a) => z + (g.b[a] || 0), 0), by = {}; for (const [, a, k, v] of g.r) if (a.startsWith('0x') && MAG_W[a]?.[0] !== 'k') by[a] = (by[a] || 0) + (k === 'buy' || k === 'got' ? v : -v); const top = Object.entries(by).filter(([, v]) => v >= 1000).sort((a, b) => b[1] - a[1]).slice(0, 4), live = now() - (g.at || 0) < 6e5;
  return { t: `${pre}<b>🌋 THEO DÕI RIÊNG MAGMA</b> (Sui)\n\n${m ? `💲 Giá ${price(m.p)} · vốn hoá ${usd(m.cap)} · tổng cung tính theo giá ${usd(m.fdv)}\n💧 Thanh khoản trên Sui: ${usd(m.liq)}\n${futLines(f, m.cap).join('\n')}` : '⏳ Chưa lấy được giá'}\n\n<b>Kho coin</b>${live ? `: ${tok(sum(kho))} (${pc(sum(kho) / MAG_SUP * 100)} tổng cung)\n${kho.map(a => `• ${magLk(a)}: ${tok(g.b[a] || 0)}`).join('\n')}` : ': đang đọc số dư'}\n\n<b>24 giờ qua</b>\n🏦 Nạp sàn ${tok(s('in'))} · rút sàn ${tok(s('out'))}\n🔄 Mua DEX ${tok(s('buy'))} · bán DEX ${tok(s('sell'))}${top.length ? `\n🐋 Gom nhiều nhất:\n${top.map(([a, v]) => `• ${magLk(a)}: +${tok(v)}`).join('\n')}` : ''}\n\n<b>Báo khi</b>\n🔓 ví kho xuất coin, dù theo nhịp hay bất thường (báo mọi lần)\n🏦 nạp, rút sàn từ <b>${usd(u.min.mag)}</b>, và đột biến trong 1 giờ\n🐋 một ví gom dần trong 24 giờ từ ${usd(u.min.mag * 2)}\n🔁 ví lớn, ví dự án chuyển coin đi\n\n${magOn(u) ? (live ? `🟢 Đang canh ${Object.keys(MAG_W).length + Object.keys(g.w).length} ví và ${Object.keys(SUI_CX).length} ví sàn (Binance, OKX, KuCoin, Bitget, Gate)` : '⏳ Đang khởi động') : '⏸ Đang tắt'}\n<i>Chưa biết ví của Upbit, Bybit trên Sui nên nạp vào đó chỉ hiện là "chuyển coin". Tên ví có dấu (?) là suy đoán.</i>`,
    k: [[btn(`${on(magOn(u))} Canh MAGMA`, 'mg:t')], [btn('➖', 'mg:-'), btn('Từ ' + usd(u.min.mag), 'mg:r'), btn('➕', 'mg:+')], [btn('🔄 Xem lại', 'mg:r'), btn('🏦 Nạp rút sàn', 'p:cx')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
export function pressMag(c, x) { if (c !== 'mg') return null; const u = me(), M = LAD.filter(v => v >= 10000); if (x === 't') u.mag = !magOn(u); else if (x === '+' || x === '-') u.min.mag = (x === '+' ? M.find(v => v > u.min.mag) : [...M].reverse().find(v => v < u.min.mag)) || u.min.mag; save(); return x === 'r' ? '' : 'Đã lưu'; }

// =========================================================== PHẦN 3.9 ===
// ---------------- mạng ví gom: coin có futures, soi mọi ví trên chuỗi, không cần biết tên ---
// Chọn coin đang nóng ở futures, đọc mọi lần chuyển của coin đó, tính mỗi ví giữ thêm bao nhiêu; ví chuyển coin cho nhau thì gộp thành một mạng
const GOM_ON = { bsc: [24, 500000], eth: [10, 250000], base: [12, 250000], arb: [8, 250000], op: [5, 150000], poly: [5, 150000], avax: [5, 150000] }; // [số coin tối đa, số giao dịch một ngày tối đa]
const ALPHA_ID = { 56: 'bsc', 1: 'eth', 8453: 'base', 42161: 'arb', 10: 'op', 137: 'poly', 43114: 'avax' };
const GOM_POOL = new Set(['0x000000000004444c5dc75cb358380d2e3de08a90', '0x498581ff718922c3f8e6a244956af099b2652b2b', '0x360e68faccca8ca495c1b759fd9eee466db9fb32', '0x28e2ea090877bf75740558f6bfb36a5ffee9e9df', '0x9a13f98cb987694c9f086b1f5eb990eea8264ec3', '0x67366782805870060151383f4bbff9dab53e5cd6', '0x06380c0e0912312b5150364b9dc4542ba0dbbc85', '0x238a358808379702088667322f80ac48bad5e6c4']); // két chung của Uniswap v4 và PancakeSwap Infinity
const gomWant = u => !u.paused && u.gom, GOM_H = 36e5, gomHealth = {}; let gomL = {};
const dsPairs = (ck, t) => keep(`ds${ck}${t}`, 60000, async () => { await dsLim(); return http(`https://api.dexscreener.com/tokens/v1/${CHAINS[ck].ds}/${t}`); });
export async function futAll() { // một lượt hỏi được mọi coin: { BTC: { p, f8, ch } }
  const F = 'https://fapi.binance.com/fapi/v1/', [a, b, c] = await Promise.all([http(F + 'premiumIndex', {}, 20000), http(F + 'ticker/24hr', {}, 20000).catch(() => []), http(F + 'fundingInfo', {}, 20000).catch(() => [])]), h = Object.fromEntries((Array.isArray(c) ? c : []).map(x => [x.symbol, +x.fundingIntervalHours || 8])), d = Object.fromEntries((Array.isArray(b) ? b : []).map(x => [x.symbol, [+x.priceChangePercent || 0, +x.quoteVolume || 0]])), out = {};
  for (const x of Array.isArray(a) ? a : []) { const m = /^(1000)?([A-Z0-9]{1,14})USDT$/.exec(x.symbol || ''); if (!m || !(+x.markPrice > 0)) continue; out[m[2]] ||= { p: +x.markPrice / (m[1] ? 1000 : 1), f8: (+x.lastFundingRate || 0) * 8 / (h[x.symbol] || 8), ch: d[x.symbol]?.[0] || 0, vol: d[x.symbol]?.[1] || 0 }; }
  if (Object.keys(out).length < 20) throw new Error('danh sách futures trống'); return out;
}
async function gomInfo(ck, t, fp) { // giá, vốn hoá, bể và số giao dịch một ngày; giá lệch futures quá 30% là coin khác trùng tên
  const l = await dsPairs(ck, t); if (!Array.isArray(l)) return null; const own = l.filter(y => lc(y.baseToken?.address) === t), b = [...own].sort((p, q) => (q.liquidity?.usd || 0) - (p.liquidity?.usd || 0))[0], p = +b?.priceUsd || 0, cap = +b?.marketCap || 0, liq = own.reduce((s, y) => s + (+y.liquidity?.usd || 0), 0), q = own.reduce((s, y) => s + (+y.txns?.h24?.buys || 0) + (+y.txns?.h24?.sells || 0), 0);
  return !(liq >= 30000) || !(cap > 0) || Math.abs(p / fp - 1) > 0.3 ? null : { t, sym: cleanSym(b.baseToken.symbol), p, cap, liq, q, pools: [...new Set([...own, ...l].map(y => lc(y.pairAddress)).filter(isAddr))] };
}
export async function gomPick() {
  const fu = await futAll(), C = {}, add = (ck, t, sym, p) => { const s = String(sym || '').toUpperCase(), f = fu[s]; t = lc(t); if (!f || !GOM_ON[ck] || !isAddr(t) || isBase(s) || LST.test(s) || skipLog(CHAINS[ck], t) || (p > 0 && Math.abs(p / f.p - 1) > 0.3)) return; (C[ck] ||= {})[t] ||= { sym: s, p: f.p, sure: p > 0, sc: Math.min(5, f.f8 < 0 ? -f.f8 * 1000 : f.f8 * 500) + Math.min(5, Math.abs(f.ch) / 8) + (S.gom[ck + ':' + t] ? 2 : 0) + (S.mmI[S.mmG[ck + ':' + t]] ? 2 : 0) + (opOf(s).length ? 3 : 0) }; };
  const al = await keep('alpha', 36e5, async () => { const j = await http('https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list', {}, 30000), l = Array.isArray(j?.data) ? j.data : []; if (!l.length) throw new Error('trống'); return l; }).catch(e => (log('Binance Alpha:', e.message), [])); for (const x of al) add(ALPHA_ID[x.chainId], x.contractAddress, x.symbol, +x.price);
  for (const c of S.coins) add(c.ck, c.a, c.sym, 0); const L = {};
  const M = {}; for (const ck in C) for (const t in C[ck]) (M[C[ck][t].sym] ||= []).push({ ck, t, sure: C[ck][t].sure }); for (const k in M) M[k].sort((a, b) => b.sure - a.sure || (b.ck === 'bsc') - (a.ck === 'bsc')); gomC = M;
  for (const ck in C) { let n = 0, tx = 0; L[ck] = []; for (const [t, x] of Object.entries(C[ck]).sort((a, b) => b[1].sc - a[1].sc).slice(0, GOM_ON[ck][0] * 2)) { if (n >= GOM_ON[ck][0]) break; const c = await gomInfo(ck, t, x.p).catch(() => null); if (!c || tx + c.q > GOM_ON[ck][1]) continue; tx += c.q; n++; L[ck].push(c); } }
  for (const { ck, c } of rdKeep.values()) if (!L[ck]?.some(y => y.t === c.t)) (L[ck] ||= []).push(c); // coin đang ở radar thì soi tiếp
  gomL = L; const live = new Set(Object.entries(L).flatMap(([ck, l]) => l.map(x => ck + ':' + x.t))); for (const k in S.gom) if (!live.has(k) && now() - (S.gom[k].t || 0) > 2 * CX_DAY) delete S.gom[k]; save(); return L;
}
const gomHub = (ck, a) => a === ZERO || a.endsWith('dead') || GOM_POOL.has(a), gomRow = (g, a, t = now()) => { const h = t - t % GOM_H, l = g.w[a] ||= []; let r = l.find(x => x[0] === h); if (!r) l.push(r = [h, 0, 0, 0, 0, 0]); return r; }; // [giờ, mua DEX, bán DEX, rút từ sàn, nạp lên sàn, nhận trừ gửi]
export function gomLogs(ck, c, logs, per, when = null) { // per: một đơn vị nhỏ nhất bằng bao nhiêu coin
  const g = S.gom[ck + ':' + c.t] ||= { at: now(), w: {}, u: {}, d: {} }; Object.assign(g, { s: c.sym, c: c.cap, p: c.p, t: now() }); const P = new Set(c.pools), by = {}, tm = {}; for (const l of logs) { if (!okLog(l) || l.topics.length !== 3 || (l.data || '').length < 66) continue; const v = BigInt(l.data.slice(0, 66)); if (when) tm[l.transactionHash] = when(l); if (v) (by[l.transactionHash] ||= []).push([unpad(l.topics[1]), unpad(l.topics[2]), v]); }
  for (const h in by) {
    const e = by[h], net = {}; for (const [f, t, v] of e) { net[f] = (net[f] || 0n) - v; net[t] = (net[t] || 0n) + v; } const pool = a => P.has(a) || gomHub(ck, a), sum = f => Object.entries(net).reduce((s, [a, v]) => (f(a) ? s + v : s), 0n), pn = sum(pool), cn = sum(a => !!CEX[a]);
    for (const [a, v] of Object.entries(net)) { if (!v || pool(a) || CEX[a] || a === c.t) continue; const q = Number(v) * per, r = gomRow(g, a, tm[h]); if (q > 0) r[pn < 0n ? 1 : cn < 0n ? 3 : 5] += q; else if (pn > 0n) r[2] -= q; else if (cn > 0n) r[4] -= q; else r[5] += q; }
    if (e.length === 1 && !pn && !cn) { const [f, t] = e[0]; if (!gomHub(ck, f) && !gomHub(ck, t) && f !== t) { for (const [a, b] of [[f, t], [t, f]]) { const d = g.d[a] ||= []; if (d.length < 26 && !d.includes(b.slice(2, 10))) d.push(b.slice(2, 10)); } (g.u[f] ||= []).includes(t) || g.u[f].push(t); } } // chuyển thẳng cho nhau: cùng mạng
  } gomTrim(g); return g;
}
function gomTrim(g) {
  const old = now() - 3 * CX_DAY; for (const a in g.w) { g.w[a] = g.w[a].filter(r => r[0] >= old); if (!g.w[a].length) delete g.w[a]; } const ks = Object.keys(g.w); if (ks.length > 400) { const big = a => Math.abs(g.w[a].reduce((s, r) => s + r[1] - r[2] + r[3] - r[4] + r[5], 0)); for (const a of ks.sort((x, y) => big(y) - big(x)).slice(200)) delete g.w[a]; }
  for (const f in g.u) { g.u[f] = g.u[f].filter(t => g.w[t]); if (!g.w[f] || !g.u[f].length) delete g.u[f]; } for (const a in g.d) if (!g.w[a]) delete g.d[a];
}
function gomAll(k, ms = CX_DAY) { // gộp ví thành mạng và cộng vào ra
  const g = S.gom[k]; if (!g) return []; const from = now() - ms, R = {}, root = a => { while (R[a] && R[a] !== a) a = R[a]; return a; }, hub = a => (g.d[a]?.length || 0) > 25; for (const a in g.w) R[a] = a; for (const f in g.u) for (const t of g.u[f]) if (R[f] && R[t] && !hub(f) && !hub(t)) R[root(f)] = root(t); const N = {};
  for (const a in g.w) { const n = N[root(a)] ||= { l: [], net: 0, buy: 0, sell: 0, out: 0, in: 0, n: 0, r: [] }; let v = 0; for (const r of g.w[a]) if (r[0] >= from) { v += r[1] - r[2] + r[3] - r[4] + r[5]; n.buy += r[1]; n.sell += r[2]; n.out += r[3]; n.in += r[4]; if (r[1] + r[3] > 0) n.n++; n.r.push(r); } n.net += v; n.l.push([a, v]); }
  return Object.values(N).map(n => ({ ...n, got: n.buy + n.out - n.sell - n.in, l: n.l.sort((x, y) => y[1] - x[1]) }));
}
export const gomDump = k => gomAll(k).filter(n => n.net < 0 && n.got < 0).map(n => ({ ...n, l: n.l.reverse(), v: Math.min(-n.net, -n.got) })).sort((x, y) => y.v - x.v); // mạng ví đang xả: bán trên DEX hoặc đẩy lên sàn
export const gomNets = (k, ms) => gomAll(k, ms).filter(n => n.net > 0 && n.got > 0).map(n => ({ ...n, v: Math.min(n.net, n.got) })).sort((x, y) => y.v - x.v); // phải vừa mua thêm, vừa còn giữ
const gomHist = (r, p) => { const B = {}; for (const x of r) { const t = x[0] - x[0] % (4 * GOM_H); const b = B[t] ||= [0, 0, 0, 0]; for (let i = 0; i < 4; i++) b[i] += x[i + 1] * p; } return Object.entries(B).sort((a, b) => a[0] - b[0]).flatMap(([t, b]) => [['mua trên DEX', b[0]], ['bán trên DEX', b[1]], ['rút từ sàn', b[2]], ['nạp lên sàn', b[3]]].filter(x => x[1] >= 1000).map(x => `  ${mmDay(+t)} ${x[0]} ${usd(x[1])}`)).slice(-6); };
const gomOk = (sc, a) => keep('gc' + sc.ck + a, 6 * 36e5, async () => { const c = await sc.rpc.call('eth_getCode', [a, 'latest']); return !c || /^0x$/i.test(c) || /^0xef0100/i.test(c); }); // ví thường hoặc ví thường có gắn mã (EIP-7702); còn lại là hợp đồng
export async function gomTell(sc, c) {
  const k = sc.ck + ':' + c.t, us0 = users().filter(u => gomWant(u) && !isOff(c.sym, u) && !u.chainsOff.includes(sc.ck)); if (!us0.length) return 0; const min = Math.min(...us0.map(u => u.min.gom)), all = gomNets(k).filter(n => n.v * c.p >= Math.max(5000, c.cap * 0.0003)).slice(0, 12); if (!all.length || all.reduce((s, n) => s + n.v, 0) * c.p < Math.max(min, c.cap * 0.0015)) return 0;
  const N = []; for (const n of all) { const a = n.l[0][0]; if (!await gomOk(sc, a).catch(() => false)) continue; const lb = isMM(a) ? mmList().find(y => y.a === a).label : await within(labelOf(sc.ck, a).catch(() => ''), 4000, '') || ''; if (CEX_RE.test(lb) || BRIDGE_RE.test(lb) || /pool|router|vault|staking|locker|vesting|burn/i.test(lb)) continue; N.push({ ...n, lb }); if (N.length >= 6) break; }
  const tot = N.reduce((s, n) => s + n.v, 0) * c.p, part = tot / c.cap, top = N[0]; if (!top || tot > c.cap * 0.5) return 0; const f = await within(futures(c.sym, c.p).catch(() => null), 7000, null); if (!f) return 0; const z = futRisk(f, c.cap); if (part < (z.go ? 0.0015 : 0.003)) return 0;
  const due = u => { const o = u.gomS?.[k]; return gomWant(u) && tot >= u.min.gom && !(o && now() - o[0] < CX_DAY / 2 && tot < 2 * o[1] && z.lv <= o[2]); }, us = us0.filter(due); if (!us.length) return 0; sigAdd('gom', sc.ck, { t: c.t, sym: c.sym, p: c.p });
  const age = (now() - S.gom[k].at) / 36e5, n = N.reduce((s, x) => s + x.l.filter(y => y[1] > 0).length, 0), L = N.slice(0, 4).map(x => { const w = x.l.filter(y => y[1] > 0).length, a = x.l[0][0]; return `• ${isMM(a) || mfIs(sc.ck, a) ? '🐋 ' : ''}${lnk(x.lb || short(a), addrUrl(sc.ck, a))}${w > 1 ? ` và ${w - 1} ví cùng mạng` : ''}: <b>+${usd(x.v * c.p)}</b>${actText(a, String(c.sym).toUpperCase())}`; }), h = gomHist(top.r, c.p); let sent = 0; for (const x of N.slice(0, 4)) actNote(x.l[0][0], String(c.sym).toUpperCase());
  const t = `🕸 <b>${esc(c.sym)}: ${z.go ? 'FUTURES DỄ BỊ ÉP GIÁ, CÓ VÍ ĐANG GOM' : 'CÓ MẠNG VÍ ĐANG GOM'}</b> · ${sc.c.name}\n💲 Giá ${price(c.p)} · vốn hoá ${usd(c.cap)}\n${futLines(f, c.cap).join('\n')}\n🧮 ${age < 24 ? `${Math.max(1, Math.round(age))} giờ gần đây (bot mới bắt đầu ghi)` : '24 giờ qua'}: <b>${n}</b> ví gom ròng <b>${usd(tot)}</b>, bằng <b>${pc(part * 100)}</b> vốn hoá\n${L.join('\n')}${h.length ? `\n📜 Mạng lớn nhất, từng chặng 4 giờ:\n${h.join('\n')}` : ''}${opRow(c.sym).map(x => '\n' + x).join('')}\n<i>Ví rút từ sàn cũng có thể là kho của bên khác. Đây là dấu hiệu, không cho biết giá sẽ đi hướng nào.</i>\n<code>${c.t}</code>\n${lnk('Chart', `https://dexscreener.com/${sc.c.ds}/${c.t}`)} · ${lnk('Futures', f.ex === 'Bybit' ? `https://www.bybitglobal.com/trade/usdt/${S.futAs[c.sym.toUpperCase()] || c.sym.toUpperCase()}USDT` : `https://www.binance.com/en/futures/${S.futAs[c.sym.toUpperCase()] || c.sym.toUpperCase()}USDT`)}`;
  const own = users().find(u => u.id === S.admin), a = top.l[0][0], kb = !isMM(a) && !top.lb ? [[btn('🐋 Canh ví gom lớn nhất', 'ml:' + a)]] : null; if (own && kb) own.mmName = { ...own.mmName, [a]: cleanLabel(`Gom ${c.sym} ${short(a)}`) };
  for (const u of us) as(u, () => { const q = rt().gomQ = (rt().gomQ || []).filter(x => now() - x < 36e5); if (q.length >= 10) return; q.push(now()); u.gomS = { ...u.gomS, [k]: [now(), tot, z.lv] }; const ks = Object.keys(u.gomS); if (ks.length > 200) for (const y of ks.slice(0, 50)) delete u.gomS[y]; save(); sent++; alert(t, tot, null, true, null, null, kb && isOwner() ? { kb } : {}); }); return sent;
}
export async function gomRound(last) {
  for (const ck in gomL) { const L = gomL[ck]; if (!L.length) continue; try {
    const sc = scanners[ck] ||= new Scanner(ck), p = await sc.rpc.pick(); if (!p) continue; const head = p.head - 2; if (!last[ck]) { last[ck] = head; continue; } const logs = [], get = async (l, a, b, d = 0) => { try { return await sc.rpc.raw(p.ep, 'eth_getLogs', [{ address: l, fromBlock: hex(a), toBlock: hex(b), topics: [T_TRANSFER] }], 25000) || []; } catch (e) { if (d > 2 || l.length < 2) throw e; const m = l.length >> 1; return [...await get(l.slice(0, m), a, b, d + 1), ...await get(l.slice(m), a, b, d + 1)]; } }; // trả quá nhiều thì chia đôi danh sách
    for (let from = Math.max(last[ck] + 1, head - Math.ceil(Math.max(900, 200 * net.f) / sc.rpc.bt)); from <= head;) { const end = Math.min(head, from + p.ep.range - 1); for (const x of await get(L.map(c => c.t), from, end)) logs.push(x); from = end + 1; } last[ck] = head; gomHealth[ck] = now();
    const by = {}; for (const l of logs) (by[lc(l.address)] ||= []).push(l); for (const c of L) if (by[c.t]) { const one = await sc.val(c.t, 10n ** 18n, { p: 1, liq: Infinity, real: true }); if (!(one > 0)) continue; gomLogs(ck, c, by[c.t], one / 1e18); await gomTell(sc, c).catch(e => log('Mạng gom', ck, c.sym, e.message)); } save();
  } catch (e) { log('Mạng gom', ck, e.message); } }
}
async function gomLoop() {
  let at = 0, ra = 0; await sleep(90000);
  for (;;) { const a = users().some(gomWant), b = users().some(rdWant); if (a || b) { if (now() - at > 9e5) try { await gomPick(); at = now(); } catch (e) { log('Chọn coin gom:', e.message); at = now() - 7.8e5; } await gomRound(gomLast); if (b && now() - ra > 285000) { ra = now(); await rdTick().catch(e => log('Radar:', e.message)); } } await sleep(120000 * net.f); }
}
export function gomPage(pre = '') {
  const u = me(), l = Object.keys(S.gom).map(k => { const g = S.gom[k], n = gomNets(k).slice(0, 6), v = n.reduce((s, x) => s + x.v, 0) * g.p; return { k, g, v, r: g.c > 0 ? v / g.c : 0, w: n.reduce((s, x) => s + x.l.filter(y => y[1] > 0).length, 0) }; }).filter(x => x.v >= 5000 && x.r < 0.5 && !isOff(x.g.s)).sort((a, b) => b.r - a.r), line = x => `• ${esc(x.g.s)}${x.k.startsWith('bsc:') ? '' : ` (${chainOf(x.k.split(':')[0]).name})`}: ${x.w} ví, +${usd(x.v)}, ${pc(x.r * 100)} vốn hoá`, bsc = l.filter(x => x.k.startsWith('bsc:')).slice(0, 7), ot = l.filter(x => !x.k.startsWith('bsc:')).slice(0, 6), live = Object.keys(GOM_ON).filter(c => now() - (gomHealth[c] || 0) < 9e5);
  return { t: `${pre}<b>🕸 MẠNG VÍ GOM</b>\n\nBot tự chọn coin đang nóng ở futures Binance, rồi soi <b>mọi ví</b> mua trên DEX hoặc rút coin từ sàn, kể cả ví chưa có tên. Ví chuyển coin cho nhau được gộp thành một mạng.\n\nBáo khi gom ròng 24 giờ từ <b>${usd(u.min.gom)}</b> và từ 0,3% vốn hoá (0,15% nếu futures đang dễ bị ép giá).\n\n<b>BNB Chain, gom nhiều nhất</b>\n${bsc.map(line).join('\n') || '• chưa có'}\n\n<b>Mạng khác</b>\n${ot.map(line).join('\n') || '• chưa có'}\n\n${!u.gom ? '⏸ Đang tắt' : live.length ? '🟢 Đang soi: ' + live.map(c => `${CHAINS[c].name} ${gomL[c]?.length || 0} coin`).join(', ') : '⏳ Đang khởi động, chờ khoảng 5 phút'}\n<i>Danh sách coin đổi mỗi 15 phút. Số gom tính từ lúc bot bắt đầu soi coin đó, chưa lọc hết hợp đồng.</i>`,
    k: [[btn(`${on(u.gom)} Báo mạng ví gom`, 'gm:t')], [btn('➖', 'gm:-'), btn('Từ ' + usd(u.min.gom), 'p:gm'), btn('➕', 'gm:+')], [btn('🔄 Xem lại', 'p:gm'), btn('🎢 Radar làm giá', 'p:rd')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressGom(c, x) { if (c !== 'gm') return null; const u = me(), M = LAD.filter(v => v >= 10000); if (x === 't') u.gom = !u.gom; else u.min.gom = (x === '+' ? M.find(v => v > u.min.gom) : [...M].reverse().find(v => v < u.min.gom)) || u.min.gom; save(); return [gomPage(), 'Đã lưu']; }

// =========================================================== PHẦN 4.0 ===
// ------ radar làm giá: coin tăng, giảm mạnh nhất và funding bất thường ở futures, kèm ai gom ai xả ---
const RD = { vol: 5e6, top: 10, fund: 0.001, back: 6 * 36e5, calls: 60, per: 4, hour: 6 }, RD_P = [15, 20, 30, 50, 80], rdWant = u => !u.paused && (u.rdU || u.rdD || u.rdF); let rdAll = null, rdAt = 0, rdKeep = new Map(), gomLast = {}, gomC = {};
const rdPc = x => (x > 0 ? '+' : '') + x.toFixed(Math.abs(x) >= 10 ? 0 : 1) + '%', rdF = x => (x > 0 ? '+' : '') + (x * 100).toFixed(3) + '%';
export function rdList(fu, skip = () => false) { // ba bảng: tăng, giảm, funding (tính theo cùng 8 giờ)
  const l = Object.entries(fu).map(([s, x]) => ({ s, ...x })).filter(x => x.vol >= RD.vol && !isBase(x.s) && !skip(x.s)), by = (f, k) => l.filter(f).sort(k).slice(0, RD.top); return { u: by(x => x.ch >= 10, (a, b) => b.ch - a.ch), d: by(x => x.ch <= -8, (a, b) => a.ch - b.ch), f: by(x => Math.abs(x.f8) >= RD.fund, (a, b) => Math.abs(b.f8) - Math.abs(a.f8)) };
}
// Nhiều người biết tới một ví khi nó lặp lại: ghi lại mỗi ví gom lớn đã gom những coin nào
function actNote(a, sym) { const x = S.act[a] ||= { s: [], t: 0 }; if (!x.s.includes(sym)) x.s.push(sym); if (x.s.length > 12) x.s.shift(); x.t = now(); const k = Object.keys(S.act); if (k.length > 1500) for (const y of k.sort((p, q) => S.act[p].t - S.act[q].t).slice(0, 200)) delete S.act[y]; }
export const actText = (a, sym) => { const l = (S.act[a]?.s || []).filter(s => s !== sym); return l.length ? ` 👀 từng gom ${l.slice(-4).map(esc).join(', ')}` : ''; };
async function gomBack(ck, c) { // coin vừa vào radar: đọc ngược tối đa 6 giờ, để biết ai gom TRƯỚC khi giá chạy
  const k = ck + ':' + c.t, sc = scanners[ck] ||= new Scanner(ck); if (S.gom[k]) return 0; const p = await sc.rpc.pick(); if (!p) return 0; const end = gomLast[ck] ||= p.head - 2; const logs = [], bt = sc.rpc.bt * 1000, stop = Math.max(1, end - Math.floor(RD.back / bt)); let to = end, n = 0;
  while (to >= stop && n++ < RD.calls && logs.length < 40000) { const from = Math.max(stop, to - p.ep.range + 1); try { for (const x of await sc.rpc.raw(p.ep, 'eth_getLogs', [{ address: [c.t], fromBlock: hex(from), toBlock: hex(to), topics: [T_TRANSFER] }], 25000) || []) logs.push(x); } catch (e) { if (!logs.length) throw e; break; } to = from - 1; }
  const one = await sc.val(c.t, 10n ** 18n, { p: 1, liq: Infinity, real: true }); if (!(one > 0)) return 0; const t0 = now(), g = gomLogs(ck, c, logs, one / 1e18, l => t0 - (end - Number(l.blockNumber)) * bt); g.at = t0 - (end - to) * bt; save(); return logs.length;
}
export const futWho = sym => keep('fw' + sym, 120000, async () => { // tài khoản lớn và đám đông đang nghiêng về đâu; OI một giờ qua
  const s0 = S.futAs[sym] || sym, F = 'https://fapi.binance.com/futures/data/', get = async (q, s) => { const l = await http(`${F}${q}?symbol=${s}&period=1h&limit=2`, {}, 6000); if (!Array.isArray(l) || !l.length) throw new Error('trống'); return l; };
  for (const s of [s0 + 'USDT', '1000' + s0 + 'USDT']) try { const [a, b, o] = await Promise.all([get('topLongShortPositionRatio', s), get('globalLongShortAccountRatio', s), get('openInterestHist', s).catch(() => [])]); return { big: +a.at(-1).longAccount, all: +b.at(-1).longAccount, oi1: o.length > 1 ? o.at(-1).sumOpenInterest / o[0].sumOpenInterest - 1 : null }; } catch {} return null;
});
const rdMM = sym => { const L = []; for (const k in S.mmI) if (S.mmI[k].sym === sym) { const h = (S.mmT[k] || []).filter(x => now() - x[0] < MM_KEEP); for (const o of new Set(h.map(x => x[1]))) L.push(...mmStory(o, sym, h.filter(x => x[1] === o))); } return L.slice(0, 2); };
const rdCx = sym => { let i = 0, o = 0; for (const k in S.cx) if (String(S.cx[k].s).toUpperCase() === sym) { const z = cxNet(k); i += z.i; o += z.o; } return [i, o]; };
async function rdSide(c, l, v0) { // tối đa 3 mạng ví, đã bỏ hợp đồng và ví có nhãn sàn, cầu
  const sc = scanners[c.ck], R = []; for (const n of l.slice(0, 8)) { if (n.v * c.p < Math.max(5000, c.cap * v0)) break; const a = (n.l.find(x => x[1] > 0 === n.net > 0) || n.l[0])[0]; if (!await gomOk(sc, a).catch(() => false)) continue; const lb = isMM(a) ? mmList().find(y => y.a === a).label : await within(labelOf(c.ck, a).catch(() => ''), 4000, '') || ''; if (CEX_RE.test(lb) || BRIDGE_RE.test(lb)) continue; R.push({ ...n, a, lb }); if (R.length >= 3) break; } return R;
}
export async function rdText(x, kind) { // -> { t, a, sg } : nội dung, ví đáng canh nhất, số dấu hiệu
  const sym = x.s, cs = (gomC[sym] || []).map(y => ({ ...(gomL[y.ck] || []).find(z => z.t === y.t), ck: y.ck })).filter(y => y.p), f = await within(futures(sym, x.p).catch(() => null), 7000, null), w = await within(futWho(sym).catch(() => null), 9000, null), cap = Math.max(0, ...cs.map(c => c.cap)), G = [], X = []; let gv = 0, xv = 0, liq = cs.reduce((s, c) => s + c.liq, 0), age = 0;
  for (const c of cs) { const k = c.ck + ':' + c.t, g = S.gom[k]; if (!g) continue; age = Math.max(age, Math.min(24, (now() - g.at) / 36e5)); const A = await rdSide(c, gomNets(k), 0.0003), B = await rdSide(c, gomDump(k), 0.0003), row = (n, s) => { const m = n.l.filter(y => y[1] > 0 === n.net > 0).length, how = s > 0 ? [n.buy * c.p >= 1000 ? 'mua DEX ' + usd(n.buy * c.p) : '', n.out * c.p >= 1000 ? 'rút sàn ' + usd(n.out * c.p) : ''] : [n.sell * c.p >= 1000 ? 'bán DEX ' + usd(n.sell * c.p) : '', n.in * c.p >= 1000 ? 'nạp sàn ' + usd(n.in * c.p) : '']; return `• ${isMM(n.a) || mfIs(c.ck, n.a) ? '🐋 ' : ''}${lnk(n.lb || short(n.a), addrUrl(c.ck, n.a))}${m > 1 ? ` và ${m - 1} ví cùng mạng` : ''} (${c.ck === 'bsc' ? 'BNB' : CHAINS[c.ck].name}): <b>${s > 0 ? '+' : '-'}${usd(n.v * c.p)}</b>${how.filter(Boolean).length ? ', ' + how.filter(Boolean).join(', ') : ''}${actText(n.a, sym)}`; }; for (const n of A) { gv += n.v * c.p; G.push([n.v * c.p, row(n, 1), n]); actNote(n.a, sym); } for (const n of B) { xv += n.v * c.p; X.push([n.v * c.p, row(n, -1), n]); } }
  const top = l => l.sort((a, b) => b[0] - a[0]).slice(0, 3).map(y => y[1]), [ci, co] = sym === 'MAGMA' ? [magSum(y => y[2] === 'in') * x.p, magSum(y => y[2] === 'out') * x.p] : rdCx(sym), mm = rdMM(sym), sg = [], k = f && cap > 0 ? f.oi / cap : 0;
  if (k >= 0.3) sg.push(`OI bằng ${pc(k * 100)} vốn hoá`); if (Math.abs(x.f8) >= RD.fund) sg.push(x.f8 < 0 ? 'funding âm sâu, phe short đông' : 'funding dương cao, phe long đông'); if (w && Math.abs(w.big - w.all) >= 0.15) sg.push(`tài khoản lớn nghiêng ${w.big > w.all ? 'long' : 'short'}, ngược đám đông`);
  if (cap > 0 && gv >= cap * 0.003) sg.push('có mạng ví gom'); if (cap > 0 && xv >= cap * 0.003) sg.push('có ví lớn xả'); if (cap > 0 && liq > 0 && liq < cap * 0.02) sg.push(`thanh khoản DEX mỏng (${pc(liq / cap * 100)} vốn hoá)`); if (cap > 0 && x.vol >= cap * 3) sg.push(`khối lượng futures gấp ${Math.round(x.vol / cap)} lần vốn hoá`); if (mm.length) sg.push('MM có tên vừa đụng tới'); if (opOf(sym).length) sg.push('có quyền mua ký quỹ đang mở');
  const oi = w?.oi1 ?? null, why = f?.ch === null || f?.ch === undefined ? '' : x.ch >= 5 ? (f.ch >= 0.1 ? 'Giá lên, OI lên: có người mở vị thế mới.' : f.ch <= -0.1 ? 'Giá lên, OI giảm: phe short đang bị đóng lệnh.' : '') : x.ch <= -5 ? (f.ch >= 0.1 ? 'Giá xuống, OI lên: có người mở short mới.' : f.ch <= -0.1 ? 'Giá xuống, OI giảm: phe long đang tháo chạy.' : '') : '';
  const head = kind === 'u' ? `🚀 <b>${esc(sym)} TĂNG ${rdPc(x.ch)} TRONG 24 GIỜ</b>` : kind === 'd' ? `🩸 <b>${esc(sym)} GIẢM ${rdPc(x.ch)} TRONG 24 GIỜ</b>` : `💸 <b>${esc(sym)}: FUNDING ${x.f8 < 0 ? 'ÂM SÂU' : 'DƯƠNG CAO'}</b>, giá 24h ${rdPc(x.ch)}`, lag = age ? `${Math.max(1, Math.round(age))} giờ qua` : '', bot = G.sort((a, b) => b[0] - a[0])[0]?.[2];
  const L = [head, `💲 Giá ${price(x.p)}${cap ? ` · vốn hoá ${usd(cap)}` : ''} · khối lượng futures ${usd(x.vol)}`, f ? futText(f, cap) + (oi !== null ? ` · 1 giờ qua OI ${rdPc(oi * 100)}` : '') : `📈 Funding quy ra 8 giờ: ${rdF(x.f8)}`, ...(why ? ['↕️ ' + why] : []), ...(w ? [`👥 Tài khoản lớn: <b>${Math.round(w.big * 100)}%</b> long · đám đông: <b>${Math.round(w.all * 100)}%</b> long`] : []), ...(G.length ? [`🕸 <b>Đang gom</b> (${lag}):`, ...top(G)] : []), ...(X.length ? [`🔻 <b>Đang xả</b> (${lag}):`, ...top(X)] : []), ...(!G.length && !X.length ? [cs.length ? `🔎 ${lag ? `Soi ${lag}: chưa thấy ví gom hay xả đủ lớn` : 'Chưa kịp đọc ví của coin này'}.` : '🔎 Chưa soi được ví: coin không có trên 7 mạng bot đọc, hoặc có quá nhiều giao dịch.'] : []), ...(ci + co >= 10000 ? [`🏦 Các sàn 24 giờ qua: nạp ${usd(ci)}, rút ${usd(co)}`] : []), ...opRow(sym), ...mm, ...(sg.length ? [`🎯 <b>${sg.length} dấu hiệu dễ bị làm giá:</b> ${sg.join('; ')}.`] : []), '<i>Dấu hiệu để tự xem thêm, không phải lời khuyên mua bán.</i>', `${cs[0] ? lnk('Chart', `https://dexscreener.com/${CHAINS[cs[0].ck].ds}/${cs[0].t}`) + ' · ' : ''}${lnk('Futures', `https://www.binance.com/en/futures/${sym}USDT`)}`];
  return { t: L.join('\n'), a: bot && !isMM(bot.a) && !bot.lb ? bot.a : '', sg: sg.length };
}
export async function rdPrep(x) { // đưa coin vào danh sách soi và đọc ngược lịch sử
  for (const y of (gomC[x.s] || []).slice(0, 3)) { const k = y.ck + ':' + y.t; let c = (gomL[y.ck] || []).find(z => z.t === y.t); if (!c) { c = await gomInfo(y.ck, y.t, x.p).catch(() => null); if (!c || c.q > GOM_ON[y.ck][1]) continue; (gomL[y.ck] ||= []).push(c); } rdKeep.set(k, { ck: y.ck, c, t: now() }); try { await gomBack(y.ck, c); } catch (e) { log('Đọc ngược', x.s, e.message); } }
}
export async function rdTick() {
  const us = users().filter(rdWant); if (!us.length) return 0; rdAll = await futAll(); rdAt = now(); const off = s => us.every(u => isOff(s, u)); for (const [k, v] of rdKeep) if (now() - v.t > CX_DAY / 2) rdKeep.delete(k); const R = rdList(rdAll, off), Q = []; let sent = 0;
  const hit = (u, kind, x) => !isOff(x.s, u) && (kind === 'u' ? u.rdU && x.ch >= u.rdP : kind === 'd' ? u.rdD && x.ch <= -u.rdP * 0.7 : u.rdF), size = (kind, x) => (kind === 'f' ? Math.abs(x.f8) * 1000 : Math.abs(x.ch)), fresh = (u, kind, x) => { const o = u.rdS?.[x.s + kind]; return !(o && now() - o[0] < CX_DAY / 2 && size(kind, x) < (kind === 'f' ? 2 * o[1] : o[1] + 25)); };
  for (const u of us) if (!u.rdS) { u.rdS = {}; for (const kind of ['u', 'd', 'f']) for (const x of R[kind]) u.rdS[x.s + kind] = [now(), size(kind, x)]; save(); as(u, () => alert(rdPage('👋 <b>Radar làm giá đã chạy.</b> Đây là tình hình lúc này, từ giờ có coin mới lọt vào thì bot báo riêng.\n\n').t, 1e12, null, true)); sent++; } // lần đầu gửi một bảng, không bắn hàng loạt
  const due = (kind, x) => us.filter(u => hit(u, kind, x) && fresh(u, kind, x)); for (const kind of ['u', 'd', 'f']) for (const x of R[kind]) if (!Q.some(q => q.x.s === x.s) && due(kind, x).length) Q.push({ kind, x }); Q.sort((a, b) => size(b.kind, b.x) - size(a.kind, a.x));
  for (const { kind, x } of Q.slice(0, RD.per)) try {
    await rdPrep(x); const r = await rdText(x, kind), c = gomC[x.s]?.[0]; if (c && kind !== 'f') sigAdd(kind === 'u' ? 'rdu' : 'rdd', c.ck, { t: c.t, sym: x.s, p: x.p });
    for (const u of due(kind, x)) as(u, () => { const q = rt().rdQ = (rt().rdQ || []).filter(t => now() - t < 36e5); if (q.length >= RD.hour) return; q.push(now()); for (const k2 of ['u', 'd', 'f']) if (R[k2].some(y => y.s === x.s)) u.rdS[x.s + k2] = [now(), size(k2, x)]; const ks = Object.keys(u.rdS); if (ks.length > 300) for (const y of ks.sort((a, b) => u.rdS[a][0] - u.rdS[b][0]).slice(0, 100)) delete u.rdS[y]; save(); sent++; const own = isOwner() && r.a; if (own) u.mmName = { ...u.mmName, [r.a]: cleanLabel(`Gom ${x.s} ${short(r.a)}`) }; alert(r.t, 1e7 + r.sg, null, true, null, null, { kb: own ? [[btn('🐋 Canh ví gom lớn nhất', 'ml:' + r.a)]] : undefined }); });
  } catch (e) { log('Radar', x.s, e.message); } save(); return sent;
}
export function rdPage(pre = '') {
  const u = me(), R = rdAll ? rdList(rdAll, s => isOff(s)) : { u: [], d: [], f: [] }, tag = s => { let g = 0, d = 0; for (const y of gomC[s] || []) { const k = y.ck + ':' + y.t, c = S.gom[k]; if (!c) continue; g = Math.max(g, (gomNets(k)[0]?.v || 0) * c.p / c.c); d = Math.max(d, (gomDump(k)[0]?.v || 0) * c.p / c.c); } return (g >= 0.002 ? ' 🕸' : '') + (d >= 0.002 ? ' 🔻' : ''); }, L = (l, f) => l.slice(0, 7).map(x => `• <b>${esc(x.s)}</b> ${f(x)}${tag(x.s)}`).join('\n') || '• không có';
  return { t: `${pre}<b>🎢 RADAR LÀM GIÁ</b> · futures Binance\n\n🚀 <b>Tăng mạnh nhất 24 giờ</b>\n${L(R.u, x => `${rdPc(x.ch)} · funding ${rdF(x.f8)}`)}\n\n🩸 <b>Giảm mạnh nhất 24 giờ</b>\n${L(R.d, x => `${rdPc(x.ch)} · funding ${rdF(x.f8)}`)}\n\n💸 <b>Funding bất thường</b> (quy ra 8 giờ)\n${L(R.f, x => `${rdF(x.f8)} · giá ${rdPc(x.ch)}`)}\n\n🕸 có ví gom · 🔻 có ví xả\nFunding âm: phe short trả tiền cho phe long. Dương thì ngược lại.\n\nBáo khi coin lọt top 10 và tăng từ <b>${u.rdP}%</b>, hoặc giảm từ <b>${Math.round(u.rdP * 0.7)}%</b>, hoặc funding từ 0,1% mỗi 8 giờ. Mỗi coin báo lại sau 12 giờ hoặc khi mạnh thêm nhiều.\n${!rdWant(u) ? '⏸ Đang tắt' : rdAt ? `🟢 Cập nhật lúc ${clock(rdAt).slice(0, 5)}` : '⏳ Đang khởi động, chờ khoảng 3 phút'}`,
    k: [[btn(`${on(u.rdU)} 🚀 Tăng`, 'rd:u'), btn(`${on(u.rdD)} 🩸 Giảm`, 'rd:d'), btn(`${on(u.rdF)} 💸 Funding`, 'rd:f')], [btn('➖', 'rd:-'), btn(`Từ ${u.rdP}%`, 'p:rd'), btn('➕', 'rd:+')], [btn('🔄 Xem lại', 'p:rd'), btn('🕸 Mạng ví gom', 'p:gm')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressRd(c, x) { if (c !== 'rd') return null; const u = me(); if (x === 'u') u.rdU = !u.rdU; else if (x === 'd') u.rdD = !u.rdD; else if (x === 'f') u.rdF = !u.rdF; else u.rdP = (x === '+' ? RD_P.find(v => v > u.rdP) : [...RD_P].reverse().find(v => v < u.rdP)) || u.rdP; save(); return [rdPage(), 'Đã lưu']; }

// =========================================================== PHẦN 4.2 ===
// ------ bỏ qua coin lớn: không báo BTC, ETH, SOL... trừ ví tự thêm tay ---
const BIG_OK = /^[A-Z0-9]{1,15}$/;
export function bigPage(pre = '') {
  const u = me(), top = (S.top?.length ? S.top : TOP0).slice(0, u.topN), rest = top.filter(s => !u.big.includes(s) && !u.bigOn.includes(s)); return { t: `${pre}<b>🙈 BỎ QUA TOP COIN</b>\n\n${u.noBig ? '✅ Đang bỏ qua' : '⬜ Đang tắt, coin nào cũng báo'}\n${u.big.length ? `<b>${u.big.map(esc).join(', ')}</b>` : '(danh sách riêng đang trống)'}${u.topN ? `\nvà <b>top ${u.topN}</b> CoinMarketCap${rest.length ? `: ${rest.slice(0, 60).map(esc).join(', ')}` : ''}` : ''}${u.bigOn.length ? `\n🔔 Trong top nhưng vẫn báo: ${u.bigOn.map(esc).join(', ')}` : ''}\n\nKhông báo lệnh mua bán, chuyển, nạp rút sàn, Hyperliquid, ví MM, mạng gom, radar của các coin này.\n\n<b>Các coin này chỉ báo khi</b>\n⚡ giá tăng hoặc giảm từ <b>${u.topP}%</b> trong 1 giờ${u.topM ? '' : ' (đang tắt)'}\n🛡 bị hack hoặc rơi bất thường\n⚖️ mất peg\n\n<b>Vẫn báo đủ:</b> altcoin khác, và ví bạn tự thêm tay.\n\nBấm vào một coin để báo lại. Ẩn hoặc mở coin bất kỳ: gõ <code>/an PEPE</code>`,
    k: [[btn(`${on(u.noBig)} Bỏ qua top coin`, 'bg:t')], [btn('➖', 'bt:-'), btn(u.topN ? `Top ${u.topN}` : 'Top: tắt', 'p:bg'), btn('➕', 'bt:+')], [btn(`${on(u.topM)} ⚡ Giật mạnh`, 'bt:m'), btn('➖', 'bt:d'), btn(`${u.topP}%/giờ`, 'p:bg'), btn('➕', 'bt:u')], ...Array.from({ length: Math.ceil(Math.min(u.big.length, 40) / 4) }, (_, i) => u.big.slice(0, 40).slice(i * 4, i * 4 + 4).map(s => btn('❌ ' + s, 'bg:' + s))), [btn('↩️ Về danh sách gốc', 'bg:-')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function bigFlip(s) { // đang ẩn thì mở, đang mở thì ẩn
  const u = me(), b = bigOf(s); if (!BIG_OK.test(b)) return ''; const top = inTop(b, u.topN), off = u.big.includes(b) || (top && !u.bigOn.includes(b));
  if (off) { u.big = u.big.filter(x => x !== b); if (top) u.bigOn = [...new Set([...u.bigOn, b])].slice(-100); save(); return `🔔 Sẽ báo lại <b>${b}</b>.`; } u.bigOn = u.bigOn.filter(x => x !== b); if (!top) { if (u.big.length >= 100) return ''; u.big = [...u.big, b]; } u.noBig = true; save(); return `🙈 Đã bỏ qua <b>${b}</b>.`;
}
export function bigCommand(text) { const l = text.trim().split(/[\s,]+/).filter(Boolean).slice(0, 20); if (!l.length) return bigPage(); return bigPage(l.map(s => bigFlip(s) || `⚠️ Không nhận được "${esc(s.slice(0, 20))}".`).join('\n') + '\n\n'); }
function pressBig(c, x) {
  const u = me(); if (c === 'bt') { const mv = (L, v, up) => (up ? L.find(y => y > v) : [...L].reverse().find(y => y < v)) ?? v; if (x === 'm') u.topM = !u.topM; else if (x === 'u' || x === 'd') u.topP = mv(TOP_P, u.topP, x === 'u'); else u.topN = mv(TOP_N, u.topN, x === '+'); save(); return [bigPage(), 'Đã lưu']; }
  if (c !== 'bg') return null; if (x === 't') u.noBig = !u.noBig; else if (x === '-') { u.big = [...USER.big]; u.bigOn = []; u.topN = USER.topN; } else if (u.big.includes(x)) bigFlip(x); save(); return [bigPage(), 'Đã lưu'];
}
const TOP_P = [5, 7, 10, 15, 20, 30], WRAP = /^(W|ST|WB|WE|WST)(BTC|ETH|SOL|BNB|HYPE|TRX|AVAX|POL|XRP|DOGE|TON|SUI|ADA|NEAR|ATOM)$/; // chạy theo coin gốc nên khỏi báo hai lần; WLFI, WBT, WAL, STABLE... là coin thật
// Coin đang ẩn mà giá giật cực mạnh thì vẫn báo: gộp một tin, mỗi coin 6 giờ một lần trừ khi mạnh thêm hẳn. Phải thấy hai lượt liền
export function topMove(l, skip = []) {
  const us = users().filter(u => !u.paused && u.noBig && u.topM); if (!us.length) return 0; const lo = Math.min(...us.map(u => u.topP)), t = now(), old = HW.mv || {}, cur = HW.mv = {}, best = {}; let n = 0;
  for (const x of l) { const b = bigOf(x.s); if (!best[b] && x.mc > 0) best[b] = x; } // trùng ký hiệu thì lấy coin hạng cao nhất
  for (const b in best) { const x = best[b]; if (!(Math.abs(x.h1) >= lo) || STABLE.has(b) || skip.includes(x.id) || !(x.v >= 1e6)) continue; cur[b] = { x, t, two: !!(old[b] && t - old[b].t < beat(2e5) && old[b].x.h1 * x.h1 > 0) }; }
  for (const u of us) as(u, () => { const L = Object.entries(cur).filter(([b, y]) => { const o = u.topS?.[b], h = y.x.h1; return y.two && isOff(b, u) && !WRAP.test(b) && Math.abs(h) >= u.topP && !(o && t - o[0] < 216e5 && o[1] * h > 0 && Math.abs(h) < Math.abs(o[1]) * 1.5); }).sort((a, b) => a[1].x.r - b[1].x.r); if (!L.length) return;
    u.topS = Object.fromEntries([...Object.entries(u.topS || {}).filter(([, o]) => t - o[0] < 864e5), ...L.map(([b, y]) => [b, [t, y.x.h1]])]); save(); n++;
    alert(`⚡ <b>TOP COIN GIẬT CỰC MẠNH</b>\n${L.slice(0, 15).map(([b, { x }]) => `${x.h1 > 0 ? '🚀' : '🩸'} <b>${esc(b)}</b>: <b>${x.h1 > 0 ? '+' : ''}${x.h1.toFixed(1)}%</b> trong 1 giờ · giá ${price(x.p)} · 24 giờ ${x.h24 > 0 ? '+' : ''}${x.h24.toFixed(1)}%`).join('\n')}${L.length > 15 ? `\nvà ${L.length - 15} coin khác` : ''}\n<i>${clock()} · Ngày thường bot không báo các coin này.</i>`, 1e12, null, true); }); return n;
}

// =========================================================== PHẦN 4.3 ===
// ------ mất peg: stablecoin lệch $1; coin bọc, coin stake lệch so với coin gốc ---
// 1: phải ngang giá gốc. r: tăng dần theo lãi nên so với tỉ lệ bình thường mấy ngày qua. Địa chỉ đã đối chiếu với DefiLlama ngày 02/01/2027
const PEG_L = {
  'eth USD 1': 'USDT:dac17f958d2ee523a2206206994597c13d831ec7 USDC:a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48 DAI:6b175474e89094c44da98b954eedeac495271d0f USDS:dc035d45d973e3ec169d2276ddab16f1e407384f USDe:4c9edd5852cd905f086c759e8383e09bff1e68b3 PYUSD:6c3ea9036406852006290770bedfcaba0e23a0e8 FDUSD:c5f0f7b66764f6ec8c8dff7ba683102295e16409 GHO:40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f crvUSD:f939e0a03fb07f59a73314e73794be0e57ac1b4e USD1:8d0d000ee44948fc98c9b98a4fa4921476f08b0d RLUSD:8292bb45bf1ee4d140127049757c2e0ff06317ed TUSD:0000000000085d4780b73119b644ae5ecd22b376 frxUSD:cacd6fd266af91b8aed52accc382b4e165586e29 USD0:73a15fed60bf67631dc6cd7bc5b6e8da8190acf5 USDG:e343167631d89b6ffc58b88d6b7fb0228795491d USDtb:c139190f447e929f090edeb554d95abb8b18ac1c USDf:fa2b947eec368f42195f24f36d2af29f7c24cec2 BOLD:6440f144b7e50d6a8439336510312d2f54beb01d LUSD:5f98805a4e8be255a32880fdec7f6728c6568ba0 USDD:4f8e5de400de08b164e7421b3ee387f461becd1a',
  'eth USD r': 'sUSDe:9d39a5de30e57443bff2a8307a4256c8797a3497 sUSDS:a3931d71877c0e7a3148cb7eb4463524fec27fbd',
  'eth BTC 1': 'WBTC:2260fac5e5542a773aa44fbcfedf7c193bc2c599 cbBTC:cbb7c0000ab88b473b1f5afd9ef808440eed33bf tBTC:18084fba666a33d37592fa2633fd49a74dd93a88 FBTC:c96de26018a54d51c097160568752c4e3bd6c364',
  'eth BTC r': 'LBTC:8236a87084f8b84306f72007f36f2618a5634494 SolvBTC:7a56e1c57c7475ccf742a1832b028f0456652f97 eBTC:657e8c867d8b37dcc18fa4caead9c45eb088c642',
  'eth ETH 1': 'stETH:ae7ab96520de3a18e5e111b5eaab095312d7fe84',
  'eth ETH r': 'wstETH:7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0 weETH:cd5fe23c85820f7b72d0926fc9b05b43e359b7ee rETH:ae78736cd615f374d3085123a210448e74fc6393 cbETH:be9895146f7af43049ca1c1ae358b0541ea49704 mETH:d5f7838f5c461feff7fe49ea5ebaf7728bb0adfa ezETH:bf5495efe5db9ce00f80364c8b423567e58d2110 rsETH:a1290d69c65a6fe4df752f95823fae25cb99e5a7 osETH:f1c9acdc66974dfb6decb12aa385b9cd01190e38 wBETH:a2e3356610840701bdf5611a53974510ae27e2e1 swETH:f951e335afb289353dc249e82926178eac7ded78 ETHx:a35b1b31ce002fbf2058d22f30f95d405200a15b pufETH:d9a442856c234a39a81a089c06451ebaa4306a72 sfrxETH:ac3e018457b222d93114458476f3e3416abbe38f',
  'bsc USD 1': 'USDT:55d398326f99059ff775485246999027b3197955 USDC:8ac76a51cc950d9822d68b83fe1ad97b32cd580d FDUSD:c5f0f7b66764f6ec8c8dff7ba683102295e16409 USD1:8d0d000ee44948fc98c9b98a4fa4921476f08b0d lisUSD:0782b6d8c4551b9760e74c0545a9bcd90bdc41e5 USDe:5d3a1ff2b6bab83b63cd9ad0787074081a52ef34',
  'bsc BTC 1': 'BTCB:7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', 'bsc BTC r': 'SolvBTC:4aae823a6a0b376de6a78e74ecc5b079d38cbcf7',
  'bsc ETH 1': 'ETH-BSC:2170ed0880ac9a755fd29b2688956bd959f933f8', 'bsc ETH r': 'wBETH:a2e3356610840701bdf5611a53974510ae27e2e1',
  'bsc BNB r': 'slisBNB:b0b84d294e0c75a6abe60171b70edeb2efd14a1b BNBx:1bdd3cf7f79cfb8edbb955f20ad99211551ba275 asBNB:77734e70b6e88b4d82fe632a168edf6e700912b6 ankrBNB:52f24a5e03aee338da5fd9df68d2b6fae1178827',
  'bsc SOL 1': 'SOL-BSC:570a5d26f7765ecb712c0924e4de545b89fd43df', 'bsc XRP 1': 'XRP-BSC:1d2f0da169ceb9fc7b3144628db156f3f6c60dbe', 'bsc DOGE 1': 'DOGE-BSC:ba2ae424d960c26247dd6c32edc70b295c744c43', 'bsc ADA 1': 'ADA-BSC:3ee2200efb3400fabb9aacf31297cbdd1d435d47',
  'base USD 1': 'USDC:833589fcd6edb6e08f4c7c32d4f71b54bda02913 USDS:820c137fa70c8691f0e44dc420a5e53c168921dc USDbC:d9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', 'base BTC 1': 'cbBTC:cbb7c0000ab88b473b1f5afd9ef808440eed33bf', 'base ETH r': 'cbETH:2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22 wstETH:c1cba3fcea344f92d9239c08c0568f6f2f0ee452 weETH:04c0599ae5a44757c0af6f9ec3b93da8976c150a',
  'arb USD 1': 'USDT:fd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9 USDC:af88d065e77c8cc2239327c5edb3a432268e5831 USDC.e:ff970a61a04b1ca14834a43f5de4533ebddb5cc8', 'arb BTC 1': 'WBTC:2f2a2543b76a4166549f7aab2e75bef0aefc5b0f', 'arb ETH r': 'wstETH:5979d7b546e38e414f7e9822514be443a4800529 weETH:35751007a407ca6feffe80b3cb397736d2cf4dbe',
  'op USD 1': 'USDT:01bff41798a0bcf287b996046ca68b395dbc1071 USDC:0b2c639c533813f4aa9d7837caf62653d097ff85', 'op ETH r': 'wstETH:1f32b1c2345538c0c6f582fcb022739c4a194ebb',
  'poly USD 1': 'USDT:c2132d05d31c914a87c6611c10748aeb04b58e8f USDC:3c499c542cef5e3811e1192ce70d8cc03d5c3359',
  'avax USD 1': 'USDT:9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7 USDC:b97ef9ef8734c71904d8002f8b6bc66dd9c48a6e', 'avax BTC 1': 'BTC.b:152b9d0fdc40c096757f570a51e494bd4b943e50', 'avax AVAX r': 'sAVAX:2b2c81e08f1af8835a78bb2a90ae924ace0ea4be',
  'hyper USD 1': 'USDT:b8ce59fc3717ada4c02eadf9682a9e934f625ebb USDe:5d3a1ff2b6bab83b63cd9ad0787074081a52ef34', 'hyper BTC 1': 'UBTC:9fdbda0a5e284c32744d2f17ee5c74b284993463', 'hyper ETH 1': 'UETH:be6727b535545c67d5caa73dea54865b92cf7907', 'hyper SOL 1': 'USOL:068f321fa8fb9f0d135f290ef6a3e2813e1c8a29', 'hyper HYPE r': 'kHYPE:fd739d4e423301ce9385c1fb8850539d657c296d wstHYPE:94e8396e0869c9f2200760af0621afd240e1cf38',
  'sol USD 1': 'USDC:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v USDT:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB PYUSD:2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo USDS:USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA USDG:2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH USDe:DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT',
  'sol BTC 1': 'cbBTC:cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij WBTC:3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', 'sol ETH 1': 'WETH:7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
  'sol SOL r': 'JitoSOL:J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn mSOL:mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So bSOL:bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1 JupSOL:jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v BNSOL:BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85 INF:5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
};
const PEG_CG = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', BNB: 'binancecoin', HYPE: 'hyperliquid', AVAX: 'avalanche-2', XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano' };
const PEG_N = { eth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', base: '0x4200000000000000000000000000000000000006', op: '0x4200000000000000000000000000000000000006', arb: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', bsc: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', avax: '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', hyper: '0x' + '5'.repeat(40), sol: 'So11111111111111111111111111111111111111112' };
const pegN = (ck, a) => (ck === 'sol' ? String(a || '') : lc(a || '')), PEG0 = {}; for (const g in PEG_L) { const [ck, base, kind] = g.split(' '); for (const x of PEG_L[g].split(' ')) { const [sym, a] = x.split(':'), t = ck === 'sol' ? a : '0x' + a; PEG0[ck + ':' + t] = { k: ck + ':' + t, ck, t, sym, base, kind }; } }
export const pegAll = () => ({ ...PEG0, ...Object.fromEntries(Object.entries(S.pegX).filter(([k, x]) => CHAINS[k.split(':')[0]] && x?.sym).map(([k, x]) => [k, { k, ck: k.split(':')[0], t: k.slice(k.indexOf(':') + 1), ...x }])) });
const PEG_LIQ = 50000, PEG_SUM = 150000, PEG_P = [0.5, 1, 2, 3, 5, 10], pegWant = u => !u.paused && (u.pegU || u.pegW), pegThr = (u, x) => (x.base === 'USD' ? u.pegUp : u.pegWp) / 100, pegOn = (u, x) => (x.base === 'USD' ? u.pegU : u.pegW);
export const PG = { st: {}, ll: {}, base: { USD: 1 }, baseT: 0, pools: {}, at: 0, llAt: 0 }; // trạng thái chạy tạm
const pegLl = k => { const l = PG.ll[k]; return l && now() - l.t < 9e5 && l.c >= 0.9 ? l.p : 0; }; // giá chung, chỉ dùng khi còn mới dưới 15 phút
const pegCnt = x => (x?.buys || 0) + (x?.sells || 0);
function pegQ(ck, a, base) { // coin đối ứng trong pool bằng bao nhiêu coin gốc; true: cùng gốc nên tỉ lệ không phụ thuộc giá thị trường
  const B = PG.base, nat = CHAINS[ck].nat; if (a === PEG_N[ck] || /^0x(e{40}|0{40})$/.test(a)) return nat === base ? [1, true] : B[nat] && B[base] ? [B[nat] / B[base], false] : null;
  const x = PG.all?.[ck + ':' + a]; if (!x || x.kind !== '1') return null; const off = Math.abs(PG.st[x.k]?.dev || 0) >= 0.01;
  if (x.base === 'USD') { const p = pegLl(x.k) || (off ? 0 : 1); return p && B[base] ? [p / B[base], base === 'USD'] : null; } return off ? null : x.base === base ? [1, true] : B[x.base] && B[base] ? [B[x.base] / B[base], false] : null;
}
// Giá USD của pool ít lệnh thường cũ hàng giờ nên dễ ra lệch giả. Vì vậy lấy tỉ lệ ngay trong pool, và bỏ pool nhỏ, pool không ai giao dịch
export function pegPool(x, p) {
  const a = pegN(x.ck, p.baseToken?.address), q = pegN(x.ck, p.quoteToken?.address), pn = +p.priceNative, liq = +p.liquidity?.usd || 0, me1 = a === x.t; if ((!me1 && q !== x.t) || !(pn > 0) || !(liq >= PEG_LIQ) || !(+p.volume?.h24 >= 10000) || pegCnt(p.txns?.h24) < 10) return null;
  const Q = pegQ(x.ck, me1 ? q : a, x.base); if (!Q || (!Q[1] && pegCnt(p.txns?.h1) < 5)) return null; const h = p.txns?.h1 || {};
  return { id: pegN(x.ck, p.pairAddress), r: me1 ? pn * Q[0] : Q[0] / pn, liq, v1: +p.volume?.h1 || 0, b: (me1 ? h.buys : h.sells) || 0, s: (me1 ? h.sells : h.buys) || 0, url: /^https:\/\/dexscreener\.com\//.test(p.url || '') ? p.url : '' };
}
export function pegMed(l) { const x = [...l].sort((a, b) => a.r - b.r), w = y => Math.min(y.liq, 3e6), h = x.reduce((s, y) => s + w(y), 0) / 2; let c = 0; for (const y of x) { c += w(y); if (c >= h) return y.r; } return 0; }
async function pegFind(x) { // tìm các pool tốt nhất của coin, nhớ 6 giờ
  await dsLim(); const l = await http(`https://api.dexscreener.com/token-pairs/v1/${CHAINS[x.ck].ds}/${x.t}`), g = (Array.isArray(l) ? l : []).map(p => pegPool(x, p)).filter(Boolean).sort((a, b) => b.liq - a.liq).slice(0, 4); PG.pools[x.k] = { at: now(), ids: g.map(y => y.id) }; return g;
}
export async function pegSeed(L) { // tỉ lệ bình thường của coin stake: trung vị 7 ngày qua
  const need = L.filter(x => x.kind === 'r' && !S.pegB[x.k]?.seed && now() - (S.pegB[x.k]?.try || 0) > 216e5); for (let i = 0; i < need.length; i += 8) {
    const part = need.slice(i, i + 8), bs = [...new Set(part.map(x => x.base))].filter(b => b !== 'USD'), ids = [...bs.map(b => 'coingecko:' + PEG_CG[b]), ...part.map(x => `${CHAINS[x.ck].ll}:${x.t}`)]; let c = null; try { await llamaLim(); c = (await http(`https://coins.llama.fi/chart/${ids.join(',')}?period=1d&span=8&searchWidth=600`, {}, 30000)).coins; } catch (e) { log('Tỉ lệ gốc:', e.message); }
    for (const x of part) { const b = S.pegB[x.k] ||= { s: [] }; b.try = now(); const B = x.base === 'USD' ? null : c?.['coingecko:' + PEG_CG[x.base]]?.prices || [], l = (c?.[`${CHAINS[x.ck].ll}:${x.t}`]?.prices || []).map(p => { if (!B) return p.price; const y = B.find(z => Math.abs(z.timestamp - p.timestamp) < 1800); return y ? p.price / y.price : 0; }).filter(v => v > 0); if (l.length >= 4) b.seed = median(l); }
  } save();
}
export const pegPar = x => (x.kind === '1' ? 1 : S.pegB[x.k]?.s.length >= 24 ? median(S.pegB[x.k].s.map(y => y[1])) : S.pegB[x.k]?.seed || 0);
async function pegPrices(L) {
  const ids = [...Object.values(PEG_CG).map(x => 'coingecko:' + x), ...L.map(x => `${CHAINS[x.ck].ll}:${x.t}`)], back = Object.fromEntries(L.map(x => [`${CHAINS[x.ck].ll}:${x.t}`, x.k])), cg = Object.fromEntries(Object.entries(PEG_CG).map(([b, i]) => ['coingecko:' + i, b])); let ok = 0;
  for (let i = 0; i < ids.length; i += 50) { await llamaLim(); const c = (await http('https://coins.llama.fi/prices/current/' + ids.slice(i, i + 50).join(','), {}, 20000)).coins || {}; for (const id in c) { const v = c[id]; if (!(v.price > 0)) continue; if (cg[id]) { if (now() / 1000 - v.timestamp < 900) { PG.base[cg[id]] = v.price; ok = 1; } } else if (back[id]) PG.ll[back[id]] = { p: v.price, t: v.timestamp * 1000, c: v.confidence ?? 0 }; } }
  if (ok) PG.baseT = now(); PG.llAt = now();
}
export async function pegRound() {
  const all = PG.all = pegAll(), L = Object.values(all), got = {}; if (now() - PG.llAt > 110000) await pegPrices(L).catch(e => log('Giá chung:', e.message)); if (now() - PG.baseT > 9e5) for (const b in PG.base) if (b !== 'USD') delete PG.base[b]; await pegSeed(L);
  let bad = 0; for (const x of L) if (bad < 4 && now() - (PG.pools[x.k]?.at || 0) > (PG.pools[x.k]?.ids.length ? 216e5 : 18e5)) try { got[x.k] = await pegFind(x); bad = 0; } catch (e) { if (++bad === 4) log('Tìm pool, nguồn đang lỗi:', e.message); } // nguồn chết thì thôi, lượt sau hỏi tiếp
  const by = {}; for (const x of L) if (!got[x.k]) for (const id of PG.pools[x.k]?.ids || []) (by[x.ck] ||= new Map()).set(id, [...(by[x.ck].get(id) || []), x]);
  for (const ck in by) { const ids = [...by[ck].keys()]; for (let i = 0; i < ids.length; i += 30) try { await dsLim(); const j = await http(`https://api.dexscreener.com/latest/dex/pairs/${CHAINS[ck].ds}/${ids.slice(i, i + 30).join(',')}`); for (const p of j?.pairs || []) for (const x of by[ck].get(pegN(ck, p.pairAddress)) || []) { const y = pegPool(x, p); if (y) (got[x.k] ||= []).push(y); } } catch (e) { log('Giá pool', ck, e.message); } }
  for (const x of L) {
    const par = pegPar(x), B = x.base === 'USD' ? 1 : PG.base[x.base], read = l => { const q = l?.reduce((s, y) => s + y.liq, 0) || 0; return q >= PEG_SUM || (q && !pegLl(x.k)) ? { r: pegMed(l), liq: q, pools: l, src: 'dex' } : null; }; let v = read(got[x.k]);
    if (v && par && Math.abs(v.r / par - 1) >= 0.005 && now() - (PG.pools[x.k]?.at || 0) > 3e5) v = read(await pegFind(x).catch(() => null)) || v; // thấy lệch: đọc lại đủ mọi pool rồi mới tin
    const g = pegLl(x.k) && B ? pegLl(x.k) / B : 0; if (!v && g) v = { r: g, liq: 0, pools: [], src: 'll' }; if (!v) { delete PG.st[x.k]; continue; }
    if (x.kind === 'r') { const b = S.pegB[x.k] ||= { s: [] }; if (!par) { b.seed = v.r; b.own = 1; } if (now() - (b.s.at(-1)?.[0] || 0) > 36e5 && v.src === 'dex' && Math.abs(v.r / (par || v.r) - 1) < 0.005) { b.s.push([now(), +v.r.toPrecision(8)]); b.s = b.s.slice(-96); } }
    const P = par || v.r, dev = v.r / P - 1, o = PG.st[x.k], pv = o && now() - o.ts < beat(6e5) ? o.dev : 0; PG.st[x.k] = { ...v, par: P, dev, eff: pv * dev > 0 ? Math.sign(dev) * Math.min(Math.abs(pv), Math.abs(dev)) : 0, g: g ? g / P - 1 : null, ts: now() }; // phải lệch hai lượt liền, lấy số nhỏ hơn
  }
  for (const k in S.pegB) if (!all[k]) delete S.pegB[k]; PG.n = (PG.n || 0) + 1; PG.at = now(); save();
}
const pegPc = d => (d > 0 ? '+' : '-') + (Math.abs(d * 100) >= 9.995 ? Math.abs(d * 100).toFixed(1) : Math.abs(d * 100).toFixed(2)) + '%';
export function pegGroups() { // cùng một coin trên nhiều mạng gộp thành một
  const G = {}; for (const x of Object.values(PG.all || {})) { const s = PG.st[x.k]; if (s && now() - s.ts < 9e5) (G[x.sym] ||= []).push({ ...x, ...s }); } return Object.values(G).map(l => { l.sort((a, b) => Math.abs(b.eff) - Math.abs(a.eff)); return { sym: l[0].sym, x: l[0], l, e: l[0].eff }; });
}
export const pegNum = v => v.toLocaleString('en-US', { maximumFractionDigits: 4, minimumFractionDigits: 3 });
export function pegText(G, back = false) {
  const x = G.x, e = G.e, usdB = x.base === 'USD' && x.kind === '1', d = back ? [...G.l].sort((a, b) => Math.abs(b.dev) - Math.abs(a.dev))[0].dev : e, dx = G.l.filter(y => y.src === 'dex'), oth = dx.filter(y => y !== x), lg = G.l.find(y => y.g !== null)?.g ?? null, same = y => y * e > 0 && Math.abs(y) >= Math.abs(e) / 2, calm = y => Math.abs(y) < Math.abs(e) / 3;
  const agree = dx.filter(y => same(y.dev)).length + (lg !== null && same(lg) ? 1 : 0) >= 2, local = !agree && x.src === 'dex' && ((lg !== null && calm(lg)) || (oth.length && oth.every(y => calm(y.dev)))), ic = Math.abs(e) >= 0.05 ? '🚨' : e > 0 ? '🔺' : '⚠️', nm = x.base === 'USD' ? 'stablecoin' : x.kind === '1' ? 'coin bọc' : 'coin stake';
  const now1 = usdB ? `💲 Giá <b>$${pegNum(x.r)}</b> (chuẩn $1)` : x.base === 'USD' ? `💲 Giá <b>$${pegNum(x.r)}</b> (bình thường $${pegNum(x.par)})` : `💲 1 ${esc(x.sym)} = <b>${pegNum(x.r)} ${x.base}</b> (bình thường ${pegNum(x.par)})`;
  const row = y => { const n = y.pools.reduce((s, z) => ({ b: s.b + z.b, s: s.s + z.s }), { b: 0, s: 0 }), nm1 = CHAINS[y.ck].name; return `• ${y.pools[0]?.url ? lnk(nm1, y.pools[0].url) : nm1}: <b>${pegPc(y.dev)}</b> · ${y.pools.length} pool, thanh khoản ${usd(y.liq)}${n.b + n.s ? ` · 1 giờ qua ${n.b} mua, ${n.s} bán` : ''}`; };
  const t = back ? `✅ <b>${esc(x.sym)} ĐÃ VỀ LẠI PEG</b> · ${nm}` : `${ic} <b>${esc(x.sym)} ${local ? `LỆCH PEG TRÊN ${CHAINS[x.ck].name.toUpperCase()}` : 'MẤT PEG'}: ${pegPc(e)}</b> · ${nm}`;
  const why = back ? '' : local ? 'Chỗ khác vẫn quanh mức bình thường, nên đây có thể chỉ là lệch giá ở pool mạng này, hoặc cầu nối của mạng này có chuyện.' : agree ? 'Nhiều nguồn cùng thấy lệch.' : 'Mới có một nguồn thấy lệch, cần kiểm tra thêm.';
  return `${t}\n${now1}\n${[...dx.slice(0, 6).map(row), ...(lg !== null ? [`• Giá chung DefiLlama: <b>${pegPc(lg)}</b>`] : []), ...(dx.length ? [] : ['• Chưa thấy pool DEX đủ lớn để đối chiếu'])].join('\n')}${why ? `\n🔎 ${why}` : ''}${back ? '' : `\n<i>${e < 0 ? 'Giá thấp hơn chuẩn có thể hồi, cũng có thể rơi tiếp về 0. Xem thông báo chính thức của dự án trước khi mua.' : 'Giá cao hơn chuẩn thường do thiếu hàng ở pool, hay tụt lại nhanh.'}</i>`}\n<code>${x.t}</code> · ${clock()}`;
}
export function pegTell() {
  let n = 0; const gs = pegGroups(); if (!(PG.n >= 2) || !gs.length) return 0;
  for (const u of users().filter(pegWant)) as(u, () => {
    if (!u.pegS) { u.pegS = {}; for (const G of gs) if (Math.abs(G.e) >= pegThr(u, G.x)) u.pegS[G.sym] = [now(), G.e, 1]; save(); alert(pegPage('👋 <b>Canh mất peg đã chạy.</b> Đây là tình hình lúc này. Coin nào đang lệch sẵn thì bot chỉ báo khi lệch thêm.\n\n').t, 1e12, null, true); n++; return; }
    for (const G of gs) {
      const o = u.pegS[G.sym], T = pegThr(u, G.x), e = G.e, big = Math.abs(e); if (!pegOn(u, G.x)) continue;
      if (o && G.l.every(y => Math.abs(y.dev) < T * 0.4 && Math.abs(y.eff) < T * 0.4)) { if (now() - o[0] < 6e5) continue; delete u.pegS[G.sym]; save(); if (!o[2]) { alert(pegText(G, true), 1e7, null, true); n++; } continue; }
      if (big < T || (o && o[1] * e > 0 && big < Math.abs(o[1]) + Math.max(T, Math.abs(o[1]) / 2))) continue;
      const q = rt().pegQ = (rt().pegQ || []).filter(t => now() - t < 36e5); if (q.length >= 15) continue; q.push(now()); u.pegS[G.sym] = [now(), e, 0]; save(); alert(pegText(G), 1e13 * Math.min(1, big * 10), null, true); n++;
    }
  }); return n;
}
async function pegLoop() { await sleep(75000); for (;;) { if (users().some(pegWant)) try { await pegRound(); pegTell(); } catch (e) { log('Canh peg:', e.message); } await sleep(60000 * net.f); } }
export function pegPage(pre = '') {
  const u = me(), gs = pegGroups().sort((a, b) => Math.abs(b.e || b.x.dev) - Math.abs(a.e || a.x.dev)), d = G => G.e || G.x.dev, line = G => `• <b>${esc(G.sym)}</b>${G.l.length > 1 && Math.abs(G.e) >= 0.003 ? ` (${CHAINS[G.x.ck].name})` : ''}: ${G.x.base === 'USD' ? '$' + pegNum(G.x.r) : `${pegNum(G.x.r)} ${G.x.base}`}, ${pegPc(d(G))}${Math.abs(G.e) >= pegThr(u, G.x) ? ' ⚠️' : ''}`, part = f => gs.filter(f).slice(0, 8).map(line).join('\n') || '• chưa có số liệu';
  const N = Object.values(pegAll()), c = f => new Set(N.filter(f).map(x => x.sym)).size;
  return { t: `${pre}<b>⚖️ CANH MẤT PEG</b>\n\n💵 <b>Stablecoin lệch nhiều nhất</b>\n${part(G => G.x.base === 'USD')}\n\n🔁 <b>Coin bọc, coin stake lệch nhiều nhất</b>\n${part(G => G.x.base !== 'USD')}\n\nBáo khi stablecoin lệch từ <b>${u.pegUp}%</b>, coin bọc và coin stake lệch từ <b>${u.pegWp}%</b>, kéo dài ít nhất hai lượt đo (khoảng 1 đến 2 phút). Báo lại khi lệch thêm nhiều, và khi đã về lại peg.\nCoin stake như wstETH, JitoSOL vốn đắt hơn coin gốc, nên bot so với tỉ lệ bình thường mấy ngày qua.\n\n${!pegWant(u) ? '⏸ Đang tắt' : PG.at ? `🟢 Đang canh ${c(x => x.base === 'USD')} stablecoin, ${c(x => x.base !== 'USD')} coin bọc và stake · ${clock(PG.at).slice(0, 5)}` : '⏳ Đang khởi động, chờ khoảng 4 phút'}\n🙈 Danh sách ẩn top coin không ảnh hưởng tới tin này.${isOwner() ? '\nThêm coin: gõ <code>/peg 0x...</code>' : ''}`,
    k: [[btn(`${on(u.pegU)} 💵 Stablecoin`, 'pg:u'), btn(`${on(u.pegW)} 🔁 Coin bọc, stake`, 'pg:w')], [btn('➖', 'pg:u-'), btn(`💵 Từ ${u.pegUp}%`, 'p:pg'), btn('➕', 'pg:u+')], [btn('➖', 'pg:w-'), btn(`🔁 Từ ${u.pegWp}%`, 'p:pg'), btn('➕', 'pg:w+')], [btn('🔄 Xem lại', 'p:pg')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressPeg(c, x) { if (c !== 'pg') return null; const u = me(), k = x?.[0] === 'w' ? 'pegW' : 'pegU', f = k + 'p'; if (x?.length === 1) u[k] = !u[k]; else if (x) u[f] = (x[1] === '+' ? PEG_P.find(v => v > u[f]) : [...PEG_P].reverse().find(v => v < u[f])) || u[f]; save(); return [pegPage(), 'Đã lưu']; }
export async function pegCommand(text) { // /peg 0x... [USD|ETH|BTC|...]; /peg xoa 0x...
  const w = text.trim().split(/\s+/).filter(Boolean); if (!w.length || !isOwner()) return pegPage(); const del = /^xoa$/i.test(w[0]), a0 = w[del ? 1 : 0] || '', sol = isSol(a0), a = sol ? a0 : lc(a0); if (!sol && !isAddr(a)) return 'Không phải địa chỉ coin. Gõ ví dụ:\n<code>/peg 0x...</code>\nhoặc nói rõ coin gốc: <code>/peg 0x... ETH</code>';
  if (del) { const ks = Object.keys(S.pegX).filter(k => k.endsWith(':' + a)); for (const k of ks) { delete S.pegX[k]; delete PG.st[k]; } save(); return pegPage(ks.length ? '🗑 Đã bỏ coin này.\n\n' : 'Coin này không nằm trong danh sách bạn tự thêm.\n\n'); }
  const want = (w[1] || '').toUpperCase(); if (want && want !== 'USD' && !PEG_CG[want]) return `Coin gốc phải là một trong: USD, ${Object.keys(PEG_CG).join(', ')}.`; const cks = sol ? ['sol'] : ['eth', 'bsc', 'base', 'arb', 'op', 'poly', 'avax', 'hyper']; if (cks.some(ck => PEG0[ck + ':' + a])) return pegPage('Coin này đã có trong danh sách canh.\n\n'); if (Object.keys(S.pegX).length >= 40) return 'Đã đủ 40 coin tự thêm. Bỏ bớt bằng <code>/peg xoa 0x...</code>';
  let c; try { await llamaLim(); c = (await http('https://coins.llama.fi/prices/current/' + [...Object.values(PEG_CG).map(x => 'coingecko:' + x), ...cks.map(ck => `${CHAINS[ck].ll}:${a}`)].join(','))).coins || {}; } catch { return 'Nguồn giá đang lỗi, thử lại sau ít phút.'; }
  const ok = []; for (const ck of cks) { const v = c[`${CHAINS[ck].ll}:${a}`]; if (!(v?.price > 0)) continue; const R = { USD: v.price, ...Object.fromEntries(Object.entries(PEG_CG).filter(([, i]) => c['coingecko:' + i]?.price > 0).map(([b, i]) => [b, v.price / c['coingecko:' + i].price])) }, sym = cleanSym(v.symbol || '?'), nm = Object.keys(PEG_CG).filter(b => sym.toUpperCase().includes(b) && R[b] > 0.5 && R[b] < 2.5), base = want || (/USD|DAI/i.test(sym) && R.USD > 0.5 && R.USD < 2 ? 'USD' : nm.length === 1 ? nm[0] : ''); if (!base || !R[base]) return `Thấy <b>${esc(sym)}</b> giá ${price(v.price)} nhưng chưa rõ nó neo theo gì. Gõ rõ coin gốc, ví dụ:\n<code>/peg ${esc(a)} ETH</code>`; const kind = Math.abs(R[base] - 1) < 0.01 ? '1' : 'r'; S.pegX[ck + ':' + a] = { sym, base, kind }; ok.push(`${esc(sym)} trên ${CHAINS[ck].name}, neo theo ${base}${kind === 'r' ? ` (tỉ lệ hiện tại ${pegNum(R[base])})` : ''}`); }
  save(); return ok.length ? pegPage(`✅ Đã thêm: ${ok.join('; ')}.\n\n`) : 'Không tìm thấy giá của coin này trên các mạng bot đang canh.';
}

// =========================================================== PHẦN 4.4 ===
// ------ canh hack: kênh an ninh trên Telegram, danh sách DefiLlama, coin rơi bất thường trên CoinMarketCap ---
// Chỉ dùng kênh đã xem tận nơi ngày 02/01/2027. @PeckShieldAlert trên Telegram là kênh mạo danh (55 người, trống) nên không dùng
const HW_TG = { defimon_alerts: 'Defimon', investigations: 'ZachXBT' }, HW_BAD = /\b(exploit(s|ed|er)?|hack(s|ed|er)?|drain(s|ed|er)?|stolen|theft|stole|compromis\w*|rug ?pull\w*|hot wallet)\b/i;
const HW_P = [15, 20, 30, 40, 50, 70], HW_R = [0, 30, 60, 180, 360], HW_VOL = 50000, HW_CAP = 300000, HW_KEEP = 6.5 * 60000, HW_F = 3, hwWant = u => !u.paused && u.hw, topWant = u => !u.paused && u.noBig && u.topM;
export const HW = { px: new Map(), n: 0, ok: {}, ev: [], txt: [], wait: new Map(), llAt: 0, crash: 0 }; // trạng thái chạy tạm
const hwVi = [[/private key|key compromise|key leak/i, 'lộ khoá riêng'], [/infinite mint|unauthori[sz]ed mint|mint/i, 'in thêm coin trái phép'], [/price|oracle|manipulat/i, 'thao túng giá'], [/reentran/i, 'lỗi gọi lặp hợp đồng'], [/rug|admin drain|insider/i, 'người trong dự án rút tiền'], [/access control|authori[sz]/i, 'lỗi phân quyền'], [/bridge|cross-chain|forged/i, 'lỗi cầu nối'], [/phish|social/i, 'lừa đảo, giả mạo'], [/front-?end|dns|supply chain/i, 'trang web bị chiếm'], [/logic|accounting|overflow|rounding/i, 'lỗi tính toán trong hợp đồng']];
const hwType = s => { const h = hwVi.find(([re]) => re.test(s || '')); return h ? `${h[1]} (${esc(String(s).slice(0, 60))})` : esc(String(s || '').slice(0, 80)); };
const hwKey = s => String(s || '').toLowerCase().replace(/\.(io|fi|xyz|com|finance|money|org|net)\b/g, '').replace(/[^a-z0-9]/g, '').replace(/(?<=.{3})(finance|protocol|network|labs?|exchange|money|dao)$/, '');
const unHtml = s => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&#(\d{1,7});/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ''; } }).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
export function hwPosts(html, ch) { // đọc trang xem trước công khai t.me/s/<kênh>
  const out = []; for (const b of String(html).split('tgme_widget_message_wrap').slice(1)) { const id = new RegExp(`data-post="${ch}/(\\d+)"`, 'i').exec(b), at = [...b.matchAll(/<time[^>]*datetime="([^"]+)"/g)].at(-1), x = /<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/.exec(b); if (id && x) out.push({ id: +id[1], t: Date.parse(at?.[1]) || now(), text: unHtml(x[1]) }); } return out;
}
export function hwRead(ch, x) { // bài này có phải tin hack không; trả về các mục đã tách
  const s = x.text, g = k => new RegExp(`^${k}:\\s*(.+)$`, 'mi').exec(s)?.[1].trim(), m = /^[^\p{L}\p{N}]*(.{2,80}?)\s*[-–]\s*Loss\s*~?\s*(\$[\d.,]+\s?[KMB]?)/iu.exec(s); if (m) return { name: m[1].trim(), loss: m[2].replace(/\s/g, ''), token: g('Token'), net: g('Network'), type: g('Type') };
  if (/^.{0,8}On-?chain message/i.test(s) || !HW_BAD.test(s)) return null; return ch === 'investigations' || /\bloss(es)?\b|\$\s?[\d.,]+\s?[KMB]\b|\b\d[\d.,]*\s?(ETH|BNB|BTC|USDT|USDC)\b/i.test(s) ? { name: '', raw: s.replace(/\s+/g, ' ').slice(0, 320) } : null;
}
const hwDup = name => { const k = hwKey(name); if (k.length < 3) return false; S.hw.seen = (S.hw.seen || []).filter(y => now() - y[1] < 10 * 864e5).slice(-200); if (S.hw.seen.some(y => y[0] === k)) return true; S.hw.seen.push([k, now()]); return false; };
function hwSend(text, v = 1e13) { let n = 0; for (const u of users().filter(hwWant)) as(u, () => { const q = rt().hwQ = (rt().hwQ || []).filter(t => now() - t < 36e5); if (q.length >= 12) return; q.push(now()); alert(text, v, null, true); n++; }); return n; }
const hwEv = (k, n) => { HW.ev.push({ t: now(), k, n }); HW.ev = HW.ev.filter(x => now() - x.t < 864e5).slice(-300); };
export async function hwTg() {
  let n = 0; for (const ch in HW_TG) try {
    const l = hwPosts(await http('https://t.me/s/' + ch, { raw: 1, headers: { accept: 'text/html' } }), ch); if (!l.length) throw new Error('trang trống'); HW.ok.tg = now(); const last = S.hw.tg[ch], top = Math.max(...l.map(x => x.id)); for (const x of l) if (now() - x.t < 864e5 && !HW.txt.some(y => y.k === ch + x.id)) HW.txt.push({ k: ch + x.id, ch, id: x.id, t: x.t, s: x.text }); HW.txt = HW.txt.filter(x => now() - x.t < 864e5).slice(-100);
    S.hw.tg[ch] = Math.max(last || 0, top); save(); if (!last) continue; // lần đầu: chỉ ghi mốc, không bắn tin cũ
    for (const x of l.filter(x => x.id > last && now() - x.t < 864e5)) { const h = hwRead(ch, x); if (!h || (h.name && hwDup(h.name))) continue; const src = `📣 ${lnk(HW_TG[ch] + ' trên Telegram', `https://t.me/${ch}/${x.id}`)} · ${when(x.t)}`; hwEv('tg', h.name || HW_TG[ch]);
      n += hwSend(h.name ? `🚨 <b>VỤ HACK MỚI: ${esc(h.name)}</b>\n💸 Mất khoảng <b>${esc(h.loss)}</b>${h.token ? `\n🪙 Coin: ${esc(h.token.slice(0, 80))}` : ''}${h.net ? `\n⛓ Mạng: ${esc(h.net.slice(0, 60))}` : ''}${h.type ? `\n🔧 Kiểu: ${hwType(h.type)}` : ''}\n${src}\n<i>Nếu từng dùng dự án này, nên gỡ quyền đã cấp cho nó và đừng bấm link "hoàn tiền" ai gửi.</i>` : `🕵️ <b>CẢNH BÁO TỪ ${HW_TG[ch].toUpperCase()}</b>\n<i>${esc(h.raw)}${h.raw.length >= 320 ? '...' : ''}</i>\n${src}`); }
  } catch (e) { log('Kênh', ch, e.message); } return n;
}
export async function hwLlama() {
  const l = await http('https://api.llama.fi/hacks', {}, 30000); if (!Array.isArray(l) || l.length < 100) throw new Error('danh sách lạ'); HW.ok.ll = now(); const key = x => `${x.date}|${x.name}`, rec = l.filter(x => now() / 1000 - x.date < 30 * 86400), old = S.hw.ll; S.hw.ll = rec.map(key); save(); if (!old) { for (const x of rec) if (now() / 1000 - x.date < 10 * 86400) hwDup(x.name); return 0; } let n = 0;
  for (const x of rec) { if (old.includes(key(x)) || now() / 1000 - x.date > 10 * 86400 || hwDup(x.name)) continue; hwEv('ll', String(x.name)); n += hwSend(`🚨 <b>VỤ HACK MỚI: ${esc(String(x.name).slice(0, 80))}</b>\n💸 Mất khoảng <b>${x.amount > 0 ? usd(+x.amount) : 'chưa rõ'}</b>\n⛓ Mạng: ${esc((Array.isArray(x.chain) ? x.chain : []).slice(0, 5).join(', ') || 'chưa rõ')}\n🔧 Kiểu: ${hwType([x.technique, x.classification].filter(Boolean).join(', '))}${x.bridgeHack ? '\n🌉 Đây là vụ hack cầu nối' : ''}\n📣 ${lnk('DefiLlama', 'https://defillama.com/hacks')} · ngày xảy ra ${new Date(x.date * 1000).toLocaleDateString('vi-VN', { timeZone: 'UTC' })}`); } return n;
}
export async function hwCmc() { // mọi coin đang được CoinMarketCap xếp hạng, 5.000 coin mỗi lần gọi
  const out = []; let total = 1; for (let i = 0; i < 4 && out.length < Math.min(total, 10000); i++) { const j = await http(`https://api.coinmarketcap.com/data-api/v3/cryptocurrency/listing?start=${out.length + 1}&limit=5000&sortBy=market_cap&sortType=desc&convert=USD&cryptoType=all&tagType=all&audited=false`, {}, 45000), l = j?.data?.cryptoCurrencyList; if (!Array.isArray(l) || !l.length) break; total = +j.data.totalCount || 0;
    for (const x of l) { const q = x.quotes?.[0] || {}, a = String(x.platform?.token_address || ''), sol = isSol(a), ck = sol ? 'sol' : x.platform ? platformKey(x.platform) : null; out.push({ id: x.id, s: cleanSym(x.symbol || '?'), n: String(x.name || ''), g: x.slug, r: x.cmcRank, p: +q.price || 0, v: +q.volume24h || 0, mc: +q.marketCap || +q.fullyDilluttedMarketCap || 0, h1: +q.percentChange1h || 0, h24: +q.percentChange24h || 0, ck: ck && CHAINS[ck] && (sol || isAddr(lc(a))) ? ck : null, a: sol ? a : lc(a) }); } }
  if (out.length < 1000) throw new Error('CoinMarketCap trả thiếu: ' + out.length); HW.ok.cmc = now(); HW.n = out.length; setTop([...out].filter(x => x.r > 0).sort((a, b) => a.r - b.r).slice(0, 100).map(x => x.s)); return out;
}
export function hwScan(l, thr) { // so với mức giá đã giữ ít nhất hai lượt trong 6 phút qua, nên một lượt giá nhảy bậy lên không tính
  const C = [], t = now(); for (const x of l) { if (!(x.p > 0)) continue; const h = (HW.px.get(x.id) || []).filter(y => t - y[0] < beat(HW_KEEP, 4.5)); let pk = 0; for (let i = 0; i < h.length; i++) if (h[i][1] > pk && h.some((y, j) => j !== i && Math.abs(y[1] / h[i][1] - 1) < 0.1)) pk = h[i][1]; const d = pk ? x.p / pk - 1 : 0; if (d <= -thr && x.v >= HW_VOL && x.mc / (1 + d) >= HW_CAP) C.push({ ...x, pk, d, min: Math.max(1, Math.round((t - Math.max(...h.filter(y => y[1] >= pk * 0.9).map(y => y[0]))) / 60000)) }); h.push([t, x.p]); HW.px.set(x.id, h.slice(-8)); }
  return C.sort((a, b) => b.mc - a.mc);
}
async function hwOn(c, pairs) { // xem trên mạng 10 phút qua: có in thêm coin không, ví nào xả nhiều nhất
  const sc = scanners[c.ck]; if (!sc?.rpc || c.ck === 'sol') return null; const p = await sc.rpc.pick(); if (!p) return null; const logs = [], stop = Math.max(1, p.head - Math.ceil(600 / sc.rpc.bt)); let to = p.head; for (let i = 0; i < 8 && to >= stop; i++) { const from = Math.max(stop, to - p.ep.range + 1); logs.push(...(await sc.rpc.raw(p.ep, 'eth_getLogs', [{ address: c.a, fromBlock: hex(from), toBlock: hex(to), topics: [T_TRANSFER] }], 15000) || [])); to = from - 1; }
  const dec = await sc.dec(c.a, {}), S0 = await sc.rpc.call('eth_call', [{ to: c.a, data: '0x18160ddd' }, 'latest']), sup = S0 && S0 !== '0x' ? Number(BigInt(S0.slice(0, 66))) / 10 ** dec : 0, pool = new Set(pairs.map(y => lc(y.pairAddress)).filter(isAddr)), isP = a => pool.has(a) || GOM_POOL.has(a), by = {}, sold = {}, got = {}; let mint = 0, all = 0;
  for (const l of logs) { if (!okLog(l) || l.topics.length !== 3 || (l.data || '').length < 66) continue; const v = Number(BigInt(l.data.slice(0, 66))) / 10 ** dec, f = unpad(l.topics[1]), g = unpad(l.topics[2]); if (f === ZERO) { mint += v; got[g] = (got[g] || 0) + v; } const n = by[l.transactionHash] ||= {}; n[f] = (n[f] || 0) - v; n[g] = (n[g] || 0) + v; }
  for (const h in by) { const n = by[h], inP = Object.entries(n).reduce((s, [a, v]) => (isP(a) ? s + v : s), 0); if (!(inP > 0)) continue; const w = Object.entries(n).filter(([a]) => !isP(a)).sort((a, b) => a[1] - b[1])[0]; all += inP; if (w) { const k = w[0] === ZERO ? 'mới in' : w[0]; sold[k] = (sold[k] || 0) + Math.min(inP, -w[1]); } }
  const top = Object.entries(sold).sort((a, b) => b[1] - a[1])[0]; return { mint, sup, all, top: top && { a: top[0], v: top[1], fresh: top[0] === 'mới in' || !!got[top[0]] } };
}
export async function hwCheck(c) { // giá DEX có rơi thật không; nếu không có DEX thì phải thấy hai lượt liền
  let L = []; if (c.ck) try { await dsLim(); const l = await http(`https://api.dexscreener.com/token-pairs/v1/${CHAINS[c.ck].ds}/${c.a}`); L = (Array.isArray(l) ? l : []).filter(y => lc(y.baseToken?.address) === c.a && +y.liquidity?.usd >= 10000).sort((a, b) => b.liquidity.usd - a.liquidity.usd); } catch (e) { log('Soi coin rơi', c.s, e.message); }
  const ch = L.slice(0, 3).map(y => Math.min(+y.priceChange?.m5 || 0, +y.priceChange?.h1 || 0)); if (L.length && !ch.some(y => y <= c.d * 50)) return null; if (!L.length) { const w = HW.wait.get(c.id); HW.wait.set(c.id, now()); if (!(w && now() - w < beat(2e5)) || c.h1 > c.d * 50) return null; }
  const on = c.ck ? await within(hwOn(c, L).catch(e => (log('Soi hợp đồng', c.s, e.message), null)), 25000, null) : null, re = new RegExp(`(^|[^A-Za-z0-9])\\$?${c.s.replace(/[^A-Za-z0-9]/g, '.')}([^A-Za-z0-9]|$)`), nm = c.n.length >= 5 ? new RegExp(`(^|[^\\p{L}\\p{N}])${c.n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'u') : null, says = HW.txt.find(x => { if (!hwRead(x.ch, { text: x.s })) return false; const s = x.s.replace(/^(Network|Type|Chain):.*$/gim, ''); return (c.s.length >= 3 && !isBase(c.s) && re.test(s)) || (nm && nm.test(s)); }); // đúng nguyên chữ, đúng hoa thường; dòng Mạng, Kiểu thì bỏ
  return { dex: !!L.length, liq: L.reduce((s, y) => s + +y.liquidity.usd, 0), url: L[0]?.url, on, says };
}
export function hwText(c, k) {
  const o = k.on, mp = o && o.sup > 0 ? o.mint / o.sup : 0, big = o?.top && o.sup > 0 && o.top.v / o.sup >= 0.01 && o.top.v >= o.all * 0.4, [ic, why] = mp >= 0.03 ? ['🚨', 'NGHI BỊ HACK: có lượng lớn coin vừa được in thêm.'] : k.says ? ['🚨', 'NGHI BỊ HACK: kênh an ninh có nhắc tới coin này.'] : big ? ['⚠️', 'Một ví xả rất mạnh. Có thể là hack, cũng có thể là dự án hoặc MM tự bán.'] : ['⚠️', 'Chưa rõ lý do. Có thể là hack, xả hàng hoặc tin xấu.'];
  const tv = o?.top && o.top.v * c.p; return { ic, hack: ic === '🚨', t: `${ic} <b>${esc(c.s)} RƠI ${Math.round(-c.d * 100)}% TRONG ${c.min} PHÚT</b> · hạng ${c.r}\n${esc(c.n.slice(0, 60))}${c.ck ? ` · ${CHAINS[c.ck].name}` : ''}\n💲 ${price(c.pk)} → <b>${price(c.p)}</b> · vốn hoá còn ${usd(c.mc)}\n🔎 <b>${why}</b>${mp >= 0.001 ? `\n🏭 10 phút qua in thêm <b>${num(o.mint)}</b> coin, bằng <b>${pc(mp * 100)}</b> tổng cung` : ''}${o?.top && tv >= 1000 ? `\n🔻 Xả nhiều nhất: ${isAddr(o.top.a) ? lnk(short(o.top.a), addrUrl(c.ck, o.top.a)) : 'coin vừa in'}, ${num(o.top.v)} coin (~${usd(tv)} theo giá hiện tại)${o.top.fresh ? ', <b>là coin vừa in</b>' : ''}` : ''}${k.dex ? `\n🌊 Thanh khoản DEX còn ${usd(k.liq)}` : '\n🏦 Không thấy pool DEX đủ lớn, chỉ theo giá CoinMarketCap'}${k.says ? `\n📣 ${lnk(HW_TG[k.says.ch], `https://t.me/${k.says.ch}/${k.says.id}`)} đã nhắc tới` : ''}\n${[k.url && /^https:\/\/dexscreener\.com\//.test(k.url) ? lnk('Chart', k.url) : '', /^[a-z0-9-]+$/.test(c.g || '') ? lnk('CoinMarketCap', `https://coinmarketcap.com/currencies/${c.g}/`) : ''].filter(Boolean).join(' · ')} · ${clock()}${c.ck ? `\n<code>${c.a}</code>` : ''}\n<i>Đừng vội mua bắt đáy: coin bị hack có thể về 0 hoặc bị sàn khoá nạp rút.</i>` };
}
export async function hwShock() {
  const us = users().filter(hwWant); if (!us.length && !users().some(topWant)) return 0; const l = await hwCmc(), C = us.length ? hwScan(l, Math.min(...us.map(u => u.hwP)) / 100) : []; topMove(l, C.map(c => c.id)); for (const [k, t] of HW.wait) if (now() - t > beat(6e5, 5)) HW.wait.delete(k); if (!C.length) return 0; let n = 0;
  if (C.length > 20) { if (now() - HW.crash < 36e5) return 0; HW.crash = now(); hwEv('sh', `${C.length} coin cùng rơi`); return hwSend(`🌋 <b>CẢ THỊ TRƯỜNG RƠI MẠNH</b>\n<b>${C.length}</b> coin cùng rơi mạnh trong vài phút. Đây là sập chung, không phải từng coin bị hack.\n\n${C.slice(0, 10).map(c => `• ${esc(c.s)}: ${Math.round(c.d * 100)}%`).join('\n')}\n\n<i>Trong 1 giờ tới bot không báo lẻ từng coin khi có quá nhiều coin cùng rơi.</i>`); }
  const due = (u, c) => { const o = u.hwS?.[c.id]; return -c.d >= u.hwP / 100 && !(o && now() - o[0] < 216e5 && c.p > o[1] * 0.6); };
  const L = C.filter(c => us.some(u => due(u, c))), K = []; for (let i = 0; i < L.length; i += 5) K.push(...await Promise.all(L.slice(i, i + 5).map(c => hwCheck(c).catch(e => (log('Soi coin rơi', c.s, e.message), null))))); // soi đủ mọi coin, 5 coin một lúc
  for (const [i, c] of L.entries()) { const k = K[i]; if (!k) continue; const x = hwText(c, k); hwEv('sh', `${c.s} ${Math.round(c.d * 100)}%`); if (k.on && c.ck) sigAdd('rdd', c.ck, { t: c.a, sym: c.s, p: c.p });
    for (const u of us) as(u, () => { if (!due(u, c)) return; const q = rt().hwC = (rt().hwC || []).filter(t => now() - t < 36e5); if (q.length >= 20 && !x.hack) return; q.push(now()); u.hwS = { ...u.hwS, [c.id]: [now(), c.p] }; const ks = Object.keys(u.hwS); if (ks.length > 300) for (const y of ks.sort((a, b) => u.hwS[a][0] - u.hwS[b][0]).slice(0, 100)) delete u.hwS[y]; save(); alert(x.t, x.hack ? 1e13 : 1e9, null, true); n++; }); } return n;
}
export function hwReport(since = 0) { // bảng quét như một lượt kiểm tra
  const u = me(), ok = (k, ms) => now() - (HW.ok[k] || 0) < ms, ev = k => [...new Set(HW.ev.filter(x => x.k === k && x.t > since).map(x => x.n))], ln = (nm, k, ms, none) => { const e = ev(k === 'cmc' ? 'sh' : k); return `• ${nm}: ${!ok(k, ms) ? '⚠️ chưa đọc được lượt này' : e.length ? `🔴 <b>${e.slice(0, 5).map(esc).join(', ')}</b>${e.length > 5 ? ` và ${e.length - 5} tin khác` : ''}` : '🟢 ' + none}`; };
  const off = now() - PG.at < 9e5 ? pegGroups().filter(G => Math.abs(G.e) >= pegThr(u, G.x)).sort((a, b) => Math.abs(b.e) - Math.abs(a.e)) : null;
  return `🛰 <b>Quét ${when(now())}</b>\n${ln('Telegram (Defimon, ZachXBT)', 'tg', 9e5, 'không có vụ mới')}\n${ln('DefiLlama', 'll', 15e5, 'không có vụ hack mới')}\n• Peg stablecoin, coin bọc: ${off === null ? (pegWant(u) ? '⚠️ chưa đọc được lượt này' : '⚪ đang tắt') : off.length ? `🔴 ${off.slice(0, 5).map(G => `<b>${esc(G.sym)}</b> ${pegPc(G.e)}`).join(', ')}` : '🟢 bình thường'}\n${ln(`${HW.n ? HW.n.toLocaleString('vi-VN') : 'Các'} coin CoinMarketCap`, 'cmc', 6e5, 'không coin nào rơi bất thường')}\n• X: ⚪ không đọc được, X chặn bot miễn phí`;
}
export function hwTick() { let n = 0; for (const u of users().filter(hwWant)) as(u, () => { if (!u.hwR || u.away) return; if (!u.hwAt) { u.hwAt = now() - u.hwR * 60000 + 3e5; save(); return; } if (now() - u.hwAt < u.hwR * 60000) return; const a = u.hwAt; u.hwAt = now(); save(); alert(hwReport(a), 1, null, true, null, null, { quiet: true }); n++; }); return n; }
async function hwLoop() { await sleep(40000); for (;;) { const t = now(); if (!users().some(hwWant)) { if (users().some(topWant)) await hwShock().catch(e => log('Quét CMC:', e.message)); } else { await Promise.all([hwShock().catch(e => log('Quét CMC:', e.message)), hwTg(), now() - HW.llAt > 3e5 ? (HW.llAt = now(), hwLlama().catch(e => log('DefiLlama hacks:', e.message))) : 0]); hwTick(); } await sleep(Math.max(5000, 60000 * Math.min(HW_F, net.f) - (now() - t))); } }
export function hwPage(pre = '') {
  const u = me(), rp = u.hwR ? (u.hwR < 60 ? `${u.hwR} phút` : `${u.hwR / 60} giờ`) : 'tắt';
  return { t: `${pre}<b>🛡 CANH HACK</b>\n\n${hwReport(now() - 864e5)}\n<i>(tính trong 24 giờ qua)</i>\n\n<b>Báo ngay khi</b>\n🚨 Defimon, ZachXBT hoặc DefiLlama đăng vụ hack mới\n📉 một coin trên CoinMarketCap rơi từ <b>${u.hwP}%</b> trong vài phút, bot soi xem có in thêm coin hay ví nào xả\n\nMỗi phút quét một lượt mọi coin đang được xếp hạng. Chỉ báo coin có khối lượng 24 giờ từ ${usd(HW_VOL)} và vốn hoá trước khi rơi từ ${usd(HW_CAP)}, vì coin quá nhỏ nhảy giá liên tục.\nBảng quét gửi im lặng, mỗi: <b>${rp}</b>\n\n${u.hw ? '🟢 Đang bật' : '⏸ Đang tắt'}`,
    k: [[btn(`${on(u.hw)} Canh hack`, 'hk:t'), btn('🔄 Quét lại', 'p:hw')], [btn('➖', 'hk:-'), btn(`📉 Rơi từ ${u.hwP}%`, 'p:hw'), btn('➕', 'hk:+')], [btn(`🛰 Gửi bảng quét: ${rp}`, 'hk:r')], [btn('⚖️ Mất peg', 'p:pg')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressHw(c, x) { if (c !== 'hk') return null; const u = me(); if (x === 't') u.hw = !u.hw; else if (x === 'r') { u.hwR = HW_R[(HW_R.indexOf(u.hwR) + 1) % HW_R.length]; u.hwAt = now(); } else u.hwP = (x === '+' ? HW_P.find(v => v > u.hwP) : [...HW_P].reverse().find(v => v < u.hwP)) || u.hwP; save(); return [hwPage(), 'Đã lưu']; }

// =========================================================== PHẦN 3.5 ===
// ------------------------------------------- trang chọn chuyện gì gọi dậy ---
const sosOn = (u = me()) => u.sos?.m ?? u.id === S.admin; // chủ bot: bật sẵn; người khác tự bật
export function sosPage() {
  const u = me(), off = !u.groups.mm; return { t: `<b>🚨 TIN GẤP: MM DỒN COIN LÊN SÀN</b>\n\nKhi bạn đang <b>tắt tất cả thông báo</b>, chỉ chuyện này vẫn gọi bạn dậy: trong 24 giờ, một MM đưa lên sàn lượng coin từ <b>${usd(u.min.mm)}</b> và từ <b>0,5% vốn hoá</b> trở lên (đã trừ phần rút về). Coin không rõ vốn hoá thì từ $250K.\n\nBot nhắc lại mỗi phút, tối đa ${SOS.max} lần, tới khi bạn bấm Đã xem.${off ? '\n\n⚠️ <b>Bạn đang tắt theo dõi ví MM nên sẽ không có tin nào.</b> Bật lại ở nút Ví MM bên dưới.' : ''}\n\nChuông có kêu hay không còn tuỳ điện thoại: đừng tắt tiếng chat với bot, và cho Telegram kêu khi máy ở chế độ Không làm phiền. Bấm Thử chuông để kiểm tra.\n<i>Chưa có cho mạng Solana.</i>`,
    k: [[btn(`${on(sosOn())} 🐋 Gọi tôi khi MM dồn coin lên sàn`, 'so:m')], [btn('🔊 Thử chuông', 'so:t'), btn('🐋 Ví MM', 'p:mm')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
function pressSos(c, x) {
  if (c === 'so' && x === 't') { const u = me(), r = rt(); r.q.unshift({ text: '🚨 <b>TIN GẤP</b> (thử chuông)\nĐể yên không bấm gì, khoảng 1 phút sau bot sẽ nhắc lại. Bấm Đã xem để dừng.', value: Infinity, addr: null, bare: true, to: u.id, sos: true, test: true, kb: SOS_KB, later: [], slow: null }); pump(u, r); return [null, 'Đang gửi tin thử']; }
  if (c === 'so' && x === 'm') { me().sos = { m: !sosOn() }; save(); return [sosPage(), 'Đã lưu']; }
  if (c === 'so') return [sosPage(), 'Mục này đã bỏ']; // nút trong tin cũ
  return null;
}

// ------------------------------------------------- các ví cùng một chủ ---
// S.ties: 'o:X' các ví cùng gửi tới X, 'i:X' cùng nhận từ X, 'd:A:B' chuyển thẳng cho nhau. ok: 2 địa chỉ nạp sàn, 1 ví cá nhân, 0 nơi công cộng
const TIE_MAX = 8000, TIE_USD = 50, TIE_HUB = 12;
export function tie(sc, a, d) {
  if (d.opt || d.lpm || d.nft || !(d.value >= TIE_USD) || !!d.ins.length === !!d.outs.length || noteMin(a) === Infinity) return; const out = d.outs.length > 0; if (out && !d.own) return;
  const p = [...(out ? d.outs : d.ins)].sort((x, y) => y.usd - x.usd)[0].peer; if (!p || p === ZERO || p === a || p === HL_BRIDGE || CEX[p] || SCEX[p] || isMM(p)) return;
  const pal = W.has(p); if (pal && noteMin(p) === Infinity) return; const k = pal ? 'd:' + [a, p].sort().join(':') : (out ? 'o:' : 'i:') + p, e = S.ties[k] ||= { w: {} }; e.w[a] = now(); if (pal) { e.w[p] = now(); e.ok = 1; }
  const n = Object.keys(e.w).length; if (n > TIE_HUB) { e.ok = 0; e.w = { [a]: now() }; e.hub = 1; } else if (n > 1 && e.ok === undefined) vet(sc, k, p).catch(x => log('Ví cùng chủ:', x.message)); save();
  const ks = Object.keys(S.ties); if (ks.length > TIE_MAX) { const age = x => Math.max(...Object.values(S.ties[x].w)) + (Object.keys(S.ties[x].w).length > 1 ? 9e12 : 0); for (const x of ks.sort((x, y) => age(x) - age(y)).slice(0, TIE_MAX / 10)) delete S.ties[x]; } // đầy: bỏ mối đơn lẻ cũ nhất trước
}
export async function vet(sc, k, p) { // địa chỉ chung là của một người, hay là cầu nối, máy rút tiền, hợp đồng nhiều người dùng?
  const e = S.ties[k]; if (!e || e.hub) return; const lb = await labelOf(sc.ck, p); if (/deposit$/i.test(lb)) { e.ok = k[0] === 'o' ? 2 : 0; return save(); } if (lb) { e.ok = 0; return save(); }
  if (sc.ck === 'sol') { const [i, l] = [await sc.rpc1('getAccountInfo', [p, { encoding: 'base64' }]), await sc.rpc1('getSignaturesForAddress', [p, { limit: 1000 }])]; e.ok = (!i?.value || i.value.owner === '11111111111111111111111111111111') && Array.isArray(l) && l.length < 1000 ? 1 : 0; return save(); }
  const [code, nonce] = await Promise.all([sc.rpc.call('eth_getCode', [p, 'latest']), sc.rpc.call('eth_getTransactionCount', [p, 'latest'])]); if (code === null || nonce === null) return; e.ok = (/^0x$/i.test(code) || /^0xef0100/i.test(code)) && Number(nonce) < 2000 ? 1 : 0; save();
}
const WHY = { d: 'chuyển tiền cho nhau', o2: 'cùng nạp vào một địa chỉ sàn', o1: 'cùng gửi về một ví', i1: 'cùng nhận tiền từ một ví', co: 'hay mua cùng lúc' };
export function owners(list) { // gom ví thành từng người; chỉ xét trên các ví được đưa vào nên không lộ ví của người khác
  const set = new Set(list), up = new Map(list.map(a => [a, a])), why = []; const root = a => { while (up.get(a) !== a) a = up.get(a); return a; }, join = (a, b, y) => { why.push([a, y]); const x = root(a), z = root(b); if (x !== z) up.set(x, z); };
  for (const k in S.ties) { const e = S.ties[k]; if (!(e.ok > 0)) continue; const l = Object.keys(e.w).filter(a => set.has(a)); for (let i = 1; i < l.length; i++) join(l[0], l[i], WHY[k[0] === 'd' ? 'd' : k[0] + e.ok]); }
  // Mua cùng lúc: từ 4 coin khác nhau, cách nhau dưới một phút, chiếm phần lớn số coin của ví ít hơn
  const by = {}, cnt = {}; for (const a of list) { const seen = new Set(); for (const [t, ck, tk, , side] of S.tr[a] || []) if (side > 0 && ck !== 'hl') { (by[ck + tk] ||= []).push([t, a]); seen.add(ck + tk); } cnt[a] = seen.size; }
  const pair = {}; for (const k in by) { const l = by[k].sort((x, y) => x[0] - y[0]), got = new Set(); for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length && j < i + 50 && l[j][0] - l[i][0] <= 60000; j++) if (l[i][1] !== l[j][1]) got.add([l[i][1], l[j][1]].sort().join(' ')); for (const x of got) pair[x] = (pair[x] || 0) + 1; }
  for (const x in pair) { const [a, b] = x.split(' '); if (pair[x] >= 4 && pair[x] / Math.min(cnt[a], cnt[b]) >= 0.6) join(a, b, WHY.co); }
  const g = new Map(); for (const a of list) { const x = root(a); if (!g.has(x)) g.set(x, { l: [], why: new Set() }); g.get(x).l.push(a); } for (const [a, y] of why) g.get(root(a)).why.add(y); return [...g.values()];
}
const solo = () => [...ww().values()].filter(w => w.g.some(g => g !== 'proj' && g !== 'mm')).map(w => w.a);
export function linkPage() {
  const g = owners(solo()).filter(x => x.l.length > 1).sort((x, y) => y.l.length - x.l.length), nm = a => esc([...(ww().get(a)?.label || short(a))].slice(0, 26).join(''));
  return { t: `<b>🕸 VÍ CÙNG MỘT CHỦ</b>\n\n${g.length ? g.slice(0, 12).map((x, i) => `${i + 1}. ${x.l.slice(0, 6).map(nm).join(', ')}${x.l.length > 6 ? ` và ${x.l.length - 6} ví nữa` : ''}\n   <i>${[...x.why].join(', ')}</i>`).join('\n\n') + (g.length > 12 ? `\n\nCòn ${g.length - 12} nhóm nữa.` : '') : 'Chưa thấy ví nào có vẻ cùng một chủ. Bot tự ghi dần mỗi khi các ví bạn theo dõi chuyển tiền hoặc mua coin, nên cần vài ngày.'}\n\n<i>Đây là suy đoán từ dòng tiền, có thể nhầm. Hay mua cùng lúc cũng có khi chỉ là chép lệnh của nhau.</i>`, k: [[btn('🔄 Xem lại', 'lk')], [btn('↩️ Quay lại', 'p:cd')]] };
}
const kin = a => { const g = owners(solo()).find(x => x.l.includes(a)); return g && g.l.length > 1 ? `🕸 Có vẻ cùng chủ với: ${g.l.filter(x => x !== a).slice(0, 5).map(x => esc([...(ww().get(x)?.label || short(x))].slice(0, 26).join(''))).join(', ')} (${[...g.why].join(', ')})` : ''; };

// =========================================================== PHẦN 3.4 ===
// ------------------------------------------------------ vì sao không báo ---
const BOOT = now(), TX_LINK = /https?:\/\/([a-z0-9.-]+)\/(?:[^\s?#]*\/)?tx\/(0x[0-9a-f]{64}|[1-9A-HJ-NP-Za-km-z]{64,90})/i;
const WHY_HELP = '<b>❓ VÌ SAO BOT KHÔNG BÁO?</b>\n\nDán <b>link giao dịch</b> vào đây, ví dụ:\n<code>https://bscscan.com/tx/0x...</code>\n\nTrong tin của Etherdrops, bấm giữ chữ Tx hash rồi chọn sao chép liên kết. Bot sẽ nói rõ lý do, hoặc nhận là đã bỏ sót.\n\nChỉ gửi link, đừng dán dãy ký tự trần: bot sẽ tưởng là khoá ví và xoá đi.';
const sentKey = (h, a) => h.slice(-14) + a.slice(-6);
function logSent(u, h, a, ok) { const l = u.log ||= {}; l[sentKey(h, a)] = ok ? now() : -now(); const k = Object.keys(l); if (k.length > 600) for (const x of k.slice(0, 100)) delete l[x]; save(); }
const when = t => new Date(t).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
async function findTx(host, h) { // -> { ck, sc, at, all: địa chỉ có mặt, r (Solana) }
  if (!h.startsWith('0x')) { const sc = scanners.sol, r = await sc.rpc1('getTransaction', [h, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]); if (!r) return null; const m = r.meta || {}; return { ck: 'sol', sc, r, at: (r.blockTime || 0) * 1000, all: new Set([...(r.transaction?.message?.accountKeys || []).map(x => x.pubkey || x), ...[...(m.preTokenBalances || []), ...(m.postTokenBalances || [])].map(x => x.owner)].filter(isSol)) }; }
  h = h.toLowerCase(); const bare = x => x.replace(/^www\./, ''), evm = Object.keys(CHAINS).filter(k => !CHAINS[k].sol), hit = evm.filter(k => bare(new URL(CHAINS[k].ex).host) === bare(host.toLowerCase())); let ck = null, tx = null;
  if (hit.length) { ck = hit[0]; tx = await scanners[ck].rpc.call('eth_getTransactionByHash', [h]); }
  else await Promise.all(evm.map(async k => { const x = await scanners[k]?.rpc.call('eth_getTransactionByHash', [h]).catch(() => null); if (x && !tx) { tx = x; ck = k; } })); // trang lạ: hỏi mọi mạng
  if (!tx) return null; const sc = scanners[ck], rc = await sc.rpc.call('eth_getTransactionReceipt', [h]); if (!rc) return null;
  const b = await sc.rpc.call('eth_getBlockByNumber', [rc.blockNumber, false]).catch(() => null), all = new Set([lc(tx.from), lc(tx.to)]); for (const l of rc.logs) for (const t of l.topics.slice(1)) if (/^0x0{24}/.test(t)) all.add(unpad(t)); all.delete(ZERO); all.delete('');
  return { ck, sc, h, at: Number(b?.timestamp || 0) * 1000, all, tx };
}
export async function explain(text) {
  const [, host, raw] = TX_LINK.exec(text), h = raw.startsWith('0x') ? raw.toLowerCase() : raw, menuK = [[btn('📋 Menu', 'p:main')]]; if (/hyperliquid|hypurrscan/i.test(host)) return { t: 'Bot chưa giải thích được giao dịch trên sàn Hyperliquid. Gửi link giao dịch trên các mạng khác nhé.', k: menuK };
  const f = await findTx(host, h); if (!f) return { t: '🔎 Không tìm thấy giao dịch này. Có thể link sai, hoặc nằm trên mạng bot chưa hỗ trợ.', k: menuK };
  const u = me(), c = CHAINS[f.ck], mine = [...f.all].filter(a => u.manual[a] !== undefined || ww().has(a) || u.hidden[a]), head = `❓ <b>${lnk(short(h), `${c.ex}/tx/${h}`)}</b> · ${c.name}${f.at ? ` · ${when(f.at)}` : ''}`; rt().resend = null;
  if (!mine.length) return { t: `${head}\n\n👀 Không có ví nào của bạn trong giao dịch này.\nCác ví có mặt:\n${[...f.all].slice(0, 5).map(a => `<code>${a}</code>`).join('\n')}\n\nSo lại địa chỉ xem có thêm nhầm ví không. Coin gốc đi qua hợp đồng thì không hiện tên ví ở đây.`, k: menuK };
  mine.sort((a, b) => (u.manual[b] !== undefined) - (u.manual[a] !== undefined)); const L = [], k = [];
  for (const a of mine.slice(0, 3)) {
    const w = ww().get(a), name = esc(w?.label || cfg(a).name || u.manual[a] || short(a)), sent = u.log?.[sentKey(h, a)], y = [];
    if (sent > 0) { L.push(`👛 <b>${name}</b>\n✅ Bot đã báo lúc ${when(sent)}.${u.chat ? ` Tin gửi vào ${esc(u.chat)}.` : ''}`); continue; } if (sent < 0) { L.push(`👛 <b>${name}</b>\n🔕 Lúc đó bạn đang tắt tất cả thông báo, tin được tính vào bản tóm tắt.`); continue; }
    if (u.paused) y.push('Bot đang ở chế độ <b>ngừng theo dõi hẳn</b>. Bật lại trong Cài đặt.'); if (u.hidden[a]) y.push('Bạn đã bỏ ví này khỏi danh sách. Nhắn /khoiphuc để lấy lại.'); else if (!w) y.push('Nhóm chứa ví này đang tắt. Xem 🎚 Số lượng ví.');
    if (isMuted(a)) y.push('Thông báo của ví này đang <b>tắt</b>.'); if (u.chainsOff.includes(f.ck)) y.push(`Mạng ${c.name} đang tắt trong ⛓ Mạng.`); else if (!netOn(a, f.ck)) y.push(`Mạng ${c.name} đang tắt riêng cho ví này.`); else if (w?.no?.includes(f.ck)) y.push(`Ví này không được theo dõi trên ${c.name}.`);
    if (f.at && u.addAt?.[a] > f.at) y.push(`Ví được thêm lúc ${when(u.addAt[a])}, sau giao dịch này.`);
    const g = {}, d = await (f.r ? f.sc.read(a, f.r, g) : f.sc.read(a, h, f.sc.ep, 3, g)); let dry = null;
    if (!d) y.push(g.r || 'Không có coin có giá nào ra hoặc vào ví này. Thường là token rác hoặc coin chưa có giá.');
    else if (w) {
      const m = minFor(w, 'evm'); if (d.value < m) y.push(`Giao dịch trị giá <b>${usd(d.value)}</b>, thấp hơn mức báo <b>${usd(m)}</b> của ví này.`);
      dry = await f.sc.report(w, d.tx, d.ins, d.outs, d.value, d.nft, d.own, h, { ...d, dry: true }); if (!dry) y.push('Loại giao dịch bot cố ý bỏ qua, như đổi ETH sang WETH.'); else if (dry.big) y.push(`Bạn đang ẩn top coin <b>${esc(dry.big)}</b>. Mở lại ở ⚙️ Cài đặt → 🙈 Top coin, hoặc gõ /an ${esc(dry.big)}.`); else if (!dry.ok) y.push(quiet(w) && !PROJ_EV.has(dry.ev) || quiet(w) && dry.ev === 'cex' ? 'Ví dự án chỉ báo khi nạp lên sàn hoặc bán ra. Muốn nhận hết thì bật trong 🔔 Loại tin.' : `Loại tin "<b>${esc(EVN[dry.ev] || dry.ev)}</b>" đang tắt.`);
    }
    if (!y.length) {
      if (f.at && now() - f.at < 180000) y.push('Giao dịch mới quá, chờ thêm một hai phút.'); else if (f.at && f.at < BOOT) y.push(`Giao dịch có trước lúc bot khởi động lại (${when(BOOT)}). Nếu bạn không nhận được tin thì lúc đó bot đang nghỉ hoặc đã bỏ sót.`);
      else y.push(`⚠️ <b>Đáng lẽ phải báo, bot đã bỏ sót.</b> ${f.sc.seen.has(h + a) ? 'Bot có thấy giao dịch nhưng gửi tin không thành.' : `Bot không nhìn thấy giao dịch trên ${c.name}.`} Chụp tin này gửi người làm bot để sửa.`);
      if (w && d && !k.some(x => x[0].callback_data === 'rs')) { const s = me(); rt().resend = () => as(s, () => f.sc.report(w, d.tx, d.ins, d.outs, d.value, d.nft, d.own, h, d))?.catch(e => log('Gửi lại:', e.message)); k.push([btn('📨 Gửi lại tin này', 'rs')]); }
    }
    L.push(`👛 <b>${name}</b>\n${y.map(x => '• ' + x).join('\n')}`); if (w) k.push([btn(`⚙️ Mở ${[...(w.label)].slice(0, 28).join('')}`, 'w:' + a)]);
  }
  return { t: `${head}\n\n${L.join('\n\n')}`, k: [...k, ...menuK] };
}

// ---------------------------------------------------- sao lưu và khôi phục ---
// Ví của chủ bot để dạng đọc được; ví của khách và phần còn lại mã hoá bằng mã chủ (AES-256-GCM), chủ bot mở file cũng không đọc được ví của khách
const BK_KEYS = ['admin', 'users', 'maxGuests', 'guestMax', 'buyBots', 'extraRpc', 'hlOff', 'futAs', 'pegX', 'mmW', 'lab', 'tr', 'ties'], bkKey = salt => crypto.scryptSync(OWNER_CODE, salt, 32);
export function makeBackup() {
  const box = {}; for (const k of BK_KEYS) if (S[k] !== undefined) box[k] = S[k]; const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), out = { app: 'walletbot', v: 1, at: now(), bot: VERSION, nguoi: users().length, own: S.users[S.admin] };
  if (OWNER_CODE.length >= 8) { const c = crypto.createCipheriv('aes-256-gcm', bkKey(salt), iv), d = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(box))), c.final()]); out.box = [salt, iv, c.getAuthTag(), d].map(x => x.toString('base64')); }
  return JSON.stringify(out);
}
const isBackup = t => /^\s*\{"app":"walletbot"/.test(t.slice(0, 200).replace(/^\ufeff/, ''));
export function openBackup(text) {
  const j = JSON.parse(text.replace(/^\ufeff/, '')); let box = null; if (j.app !== 'walletbot' || !j.own || typeof j.own !== 'object') throw new Error('sai dạng');
  if (Array.isArray(j.box) && j.box.length === 4 && OWNER_CODE.length >= 8) try { const [salt, iv, tag, d] = j.box.map(x => Buffer.from(x, 'base64')), c = crypto.createDecipheriv('aes-256-gcm', bkKey(salt), iv, { authTagLength: 16 }); c.setAuthTag(tag); box = JSON.parse(zlib.gunzipSync(Buffer.concat([c.update(d), c.final()]), { maxOutputLength: 2e8 })); } catch { box = null; }
  return { at: +j.at || 0, own: j.own, box };
}
const num1 = (x, d) => (Number.isFinite(x) && x >= 0 ? x : d), plainObj = x => x && typeof x === 'object' && !Array.isArray(x);
function cleanUser(x, id) { // chỉ nhận đúng các mục đã biết, đúng kiểu; phần đọc được trong file có thể bị người khác sửa
  const u = structuredClone(USER); if (!plainObj(x)) return u; u.name = cleanLabel(x.name) || 'Người dùng ' + id;
  for (const k in USER) { const d = USER[k], v = x[k]; if (typeof d === 'boolean' && typeof v === 'boolean') u[k] = v; else if (typeof d === 'number') u[k] = num1(v, d); }
  for (const k of ['n', 'min', 'groups', 'events']) for (const j in USER[k]) { const v = x[k]?.[j]; if (typeof v === typeof USER[k][j]) u[k][j] = typeof v === 'number' ? num1(v, USER[k][j]) : v; }
  if (Array.isArray(x.big)) { const l = [...new Set(x.big.filter(s => typeof s === 'string' && BIG_OK.test(s)))]; u.big = (x.bigV >= 3 ? l : big3(x.bigV >= 2 ? l : bigUp(l, x.bigSt))).slice(0, 100); } u.bigV = 3; if (Array.isArray(x.bigOn)) u.bigOn = x.bigOn.filter(s => typeof s === 'string' && BIG_OK.test(s)).slice(0, 100); if (['day', 'week', 'month', 'allTime'].includes(x.hlWin)) u.hlWin = x.hlWin; if (Array.isArray(x.chainsOff)) u.chainsOff = x.chainsOff.filter(c => c === 'hl' || Object.hasOwn(CHAINS, c));
  for (const a in plainObj(x.manual) ? x.manual : {}) if (isWal(a)) u.manual[lc(a)] = cleanLabel(x.manual[a]) || short(a); for (const k of ['hidden', 'muted']) for (const a in plainObj(x[k]) ? x[k] : {}) if (isWal(a)) u[k][lc(a)] = num1(+x[k][a], 1) || 1;
  for (const a in plainObj(x.cfg) ? x.cfg : {}) if (isWal(a) && plainObj(x.cfg[a])) { const g = x.cfg[a], o = {}; if (typeof g.name === 'string') o.name = cleanLabel(g.name); if (Number.isFinite(g.min) && g.min >= 0) o.min = g.min; if (g.fav) o.fav = true; if (Array.isArray(g.off)) o.off = g.off.filter(c => c === 'hl' || Object.hasOwn(CHAINS, c)); if (plainObj(g.ev)) o.ev = Object.fromEntries(Object.entries(g.ev).filter(([k, v]) => k in USER.events && typeof v === 'boolean')); u.cfg[lc(a)] = o; }
  if (typeof x.sos?.m === 'boolean') u.sos = { m: x.sos.m };
  if (plainObj(x.fx)) { u.fx = {}; for (const k in FX) if (typeof x.fx[k] === typeof FX[k]) u.fx[k] = typeof FX[k] === 'number' ? Math.max(2, Math.min(10, Math.round(num1(x.fx[k], FX[k])))) : x.fx[k]; } return u;
}
export function restorePage(text) {
  if (!isOwner()) return 'File này là bản sao lưu của chủ bot, chỉ chủ bot khôi phục được.'; let b; try { b = openBackup(text); } catch { return 'File sao lưu bị hỏng nên không đọc được.'; }
  rt().bk = b; const n = Object.keys(cleanUser(b.own).manual).length, us = b.box ? Object.keys(b.box.users || {}).length : 0;
  return { t: `💾 <b>KHÔI PHỤC BẢN SAO LƯU</b>\nLưu lúc ${when(b.at)}\n\n👛 Ví của bạn: <b>${n}</b>\n${b.box ? `👥 Khách: <b>${Math.max(0, us - 1)}</b> người, kèm ví và cài đặt của họ` : '⚠️ Mã chủ bot hiện tại khác lúc lưu, nên chỉ lấy lại được <b>ví và cài đặt của bạn</b>. Khách phải được mời lại.'}\n\nCài đặt đang có sẽ bị thay bằng bản này.`, k: [[btn('✅ Khôi phục', 'bx:1'), btn('❌ Thôi', 'bx:0')]] };
}
function restoreApply(x) {
  const b = rt().bk; rt().bk = null; if (!isOwner() || !b) return [null, 'Nút này đã cũ, gửi lại file']; if (x !== '1') return [menu(), 'Đã thôi']; const id = S.admin, now0 = S.users[id];
  if (b.box) { const { users: us, admin, ...rest } = b.box; for (const k in rest) if (BK_KEYS.includes(k)) S[k] = rest[k]; for (const k in us || {}) if (/^\d+$/.test(k) && +k !== +admin && +k !== +id && plainObj(us[k])) S.users[k] = { ...us[k], id: +k }; }
  const own = b.box?.users?.[b.box.admin]; Object.assign(now0, own ? { ...own, id: now0.id, name: now0.name } : { ...cleanUser(b.own, id), id: now0.id, name: now0.name }); now0.paused = false; now0.away = null;
  migrate(); trN = -1; rebuildAll(); save(); flush(); return [{ t: `✅ Đã khôi phục <b>${Object.keys(now0.manual).length}</b> ví của bạn${b.box ? ` và <b>${users().length - 1}</b> khách` : ''}.`, k: [[btn('📋 Menu', 'p:main')]] }, 'Xong'];
}
export async function sendBackup(quietly = false) {
  const f = new FormData(); f.set('chat_id', String(S.admin)); f.set('caption', '💾 Bản sao lưu của bot. Cứ để đây, không cần tải về. Khi cài lại máy chủ, chuyển tiếp file này cho bot để lấy lại ví và cài đặt.'); if (quietly) f.set('disable_notification', 'true');
  f.set('document', new Blob([makeBackup()], { type: 'application/json' }), `sao-luu-${vnDay()}.json`); const j = await (await fetch(tgUrl('sendDocument'), { method: 'POST', body: f, signal: AbortSignal.timeout(120000) })).json(); if (!j.ok) throw new Error(j.description || 'Telegram lỗi'); return j.result.message_id;
}
let bkNext = 0;
export async function backupTick(t = now()) { // mỗi tối một bản, không kêu, chỉ giữ hai bản mới nhất trong chat
  if (!S.admin || !S.users[S.admin] || vnHour(t) < 21 || S.bkDay === vnDay(t) || t < bkNext) return 0; bkNext = t + 1800000; const m = await sendBackup(true); S.bkDay = vnDay(t); bkNext = 0;
  S.bkMsg = [...(S.bkMsg || []), m]; while (S.bkMsg.length > 2) await tg('deleteMessage', { chat_id: S.admin, message_id: S.bkMsg.shift() }).catch(() => {}); save(); return 1;
}

// =========================================================== PHẦN 3.5 ===
// ------------------------------------------ chấm điểm tin MM theo giá thật ---
const SIG_H = [1, 4, 24], SIG_MIN = 10000, SIG_N = { ex: '🎯 Thực hiện quyền mua', gr: '📝 Được cấp quyền mua', bor: '🤝 Mượn coin từ escrow', add: '💧 Thêm thanh khoản', rem: '🚱 Rút thanh khoản', cex: '🏦 Dồn lên sàn', fcex: '🏦 Rút khỏi sàn', buy: '🟢 Gom trên DEX', sell: '🔴 Xả trên DEX', fut: '🧨 Futures dễ bị ép giá', gom: '🕸 Mạng ví gom', rdu: '🚀 Radar: tăng mạnh', rdd: '🩸 Radar: giảm mạnh', itm: '🎫 Giá vượt giá quyền mua', cxin: '🏦⬆️ Nạp lớn lên sàn (mọi ví)', cxout: '🏦⬇️ Rút lớn khỏi sàn (mọi ví)' };
export function sigAdd(k, ck, m) { // S.sig: { t: lúc, k: loại, ck, a: token, s: tên, p: giá, e: giá ETH, r: { giờ: [giá, giá ETH] | null } }
  if (k === 'cl') k = 'ex'; if (!SIG_N[k] || !m?.t || !(m.p > 0) || ck === 'sol' || isBase(String(m.sym))) return 0; const t = now(); if (S.sig.some(x => x.k === k && x.a === m.t && x.ck === ck && t - x.t < 6 * 36e5)) return 0; // cùng coin cùng loại trong 6 giờ chỉ tính một lần
  const row = { t, k, ck, a: m.t, s: String(m.sym), p: m.p, e: 0, r: {} }; S.sig.push(row); if (S.sig.length > 1500) S.sig.shift(); save(); nativePrice('eth').then(e => { row.e = e || 0; }).catch(() => {}); return 1;
}
export async function sigTick() {
  S.ts.sig = now(); const t = now(), due = []; S.sig = S.sig.filter(x => t - x.t < 45 * 864e5);
  for (const x of S.sig) for (const h of SIG_H) if (x.r[h] === undefined && t >= x.t + h * 36e5) { if (t - x.t - h * 36e5 > Math.max(12e5, h * 9e5)) x.r[h] = null; else due.push([x, h]); } // bot nghỉ quá lâu nên lỡ mốc thì bỏ, không lấy giá sai giờ
  if (due.length) { const e = await nativePrice('eth'), by = {}; for (const [x] of due) (by[x.ck] ||= new Set()).add(x.a); for (const ck in by) { const px = await getPrices(ck, [...by[ck]]); for (const [x, h] of due) if (x.ck === ck && px[x.a]?.p > 0) x.r[h] = [px[x.a].p, e || 0]; } }
  save(); return due.length;
}
const median = l => { const x = [...l].sort((a, b) => a - b), n = x.length; return n ? (n % 2 ? x[n >> 1] : (x[n / 2 - 1] + x[n / 2]) / 2) : 0; };
export function sigPage(days = 30) {
  const all = S.sig.filter(x => now() - x.t < days * 864e5), pct = x => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`, L = [];
  for (const k in SIG_N) {
    const l = all.filter(x => x.k === k); if (!l.length) continue; const R = [];
    for (const h of SIG_H) { const d = l.filter(x => x.r[h]), v = d.map(x => x.r[h][0] / x.p - 1); if (!d.length) continue; const e = d.filter(x => x.e && x.r[h][1]).map(x => x.r[h][1] / x.e - 1); R.push(`   ${h} giờ: ${pct(median(v))} · tăng ${v.filter(x => x > 0).length}, giảm ${v.filter(x => x < 0).length}${h === 24 && e.length ? ` · ETH ${pct(median(e))}` : ''}`); }
    L.push(`<b>${SIG_N[k]}</b>: ${l.length} tin${R.length ? '\n' + R.join('\n') : ', chưa đủ giờ để chấm'}${R.length && l.filter(x => x.r[24]).length < 10 ? '\n   <i>còn ít tin, chưa kết luận được</i>' : ''}`);
  }
  return { t: `📊 <b>CHẤM ĐIỂM TIN MM</b> · ${days} ngày\n\n${L.join('\n\n') || 'Chưa có tin nào để chấm. Bot bắt đầu ghi từ lúc cài bản này, sau 24 giờ mới có kết quả đầy đủ.'}\n\nSố % là mức thay đổi giá ở giữa (một nửa số tin cao hơn, một nửa thấp hơn), tính từ lúc bot thấy. ETH để so với thị trường chung.\n<i>Quá khứ không bảo đảm lần sau.</i>`, k: [[btn('🐋 Ví MM', 'p:mm'), btn('📋 Menu', 'p:main')]] };
}
export function sigWeekly(t = now()) { // tối Chủ nhật
  if (new Date(t + 7 * 36e5).getUTCDay() !== 0 || vnHour(t) < 20 || S.sigWeek === vnDay(t)) return 0; S.sigWeek = vnDay(t); save(); if (S.sig.filter(x => x.r[24]).length < 5) return 0; let n = 0;
  for (const u of users()) as(u, () => { if (!u.paused && u.groups.mm) { alert(sigPage().t, 1e12); n++; } }); return n;
}

// ------------------------------- quét quyền mua của ví lạ (hợp đồng kiểu MYSO) ---
// Không cần biết trước địa chỉ hợp đồng gốc: tìm theo mã sự kiện, rồi hỏi thẳng escrow giá mua và hạn để loại hàng giả
const T_OPT = ['0x2603b553dc2ab4d1a644bb67a527695755c7c1adc290f4718813e649cc6c7188', '0x7ebea06143b46f005fced4223cf841b88854a21cb67516c71838990a9f56f8e8', '0x2e8d3d935843ef13282538bbbb45c3c49faa9797fe651d3fcb327f436a91116f', '0x5ee515779e0ca72dbfbc93b30480bbecf67910142933d89d3d89be8e28a9c850', '0x0f6b57650350b4f610474b25b5969726ade85bd32d17cf9de29015bd617cc9fd'];
const OPT_ON = ['eth', 'bsc', 'base', 'arb', 'op', 'poly', 'avax', 'mantle'], optWant = u => !u.paused && u.groups.mm && u.mmOpt;
export async function optFind(sc, h) { // -> { a: ví cầm quyền, d } hoặc null
  const rc = await sc.rpc.call('eth_getTransactionReceipt', [h]); if (!rc) throw new Error('chưa có biên nhận'); if (rc.status === '0x0') return null;
  for (const l of rc.logs || []) { if (l.topics?.[0] !== T_TRANSFER || l.topics.length !== 3) continue; const f = unpad(l.topics[1]), t = unpad(l.topics[2]), a = f === ZERO ? t : t === ZERO ? f : ''; if (!a || a === ZERO || !await sc.optInfo(lc(l.address))) continue; const d = await sc.read(a, h, sc.ep, 3, { opt: true }); if (d?.opt && !d.opt.guess) return { a, d }; }
  return null;
}
export async function optSeen(sc, logs) {
  let n = 0; for (const h of new Set(logs.filter(l => T_OPT.includes(l.topics?.[0])).map(l => l.transactionHash))) {
    if (S.optSeen[h]) continue; let x = null, ok = false; for (let i = 0; i < 3 && !ok; i++) try { x = await optFind(sc, h); ok = true; } catch (e) { if (i === 2) log('Quyền mua', sc.ck, e.message); else await sleep(3000); }
    S.optSeen[h] = now(); const ks = Object.keys(S.optSeen); if (ks.length > 1000) for (const k of ks.slice(0, 200)) delete S.optSeen[k]; save(); if (!x || isMM(x.a)) continue; // ví MM đã có tin riêng
    const { a, d } = x, o = d.opt; await capFill(sc.ck, o.u); if (!(o.u.p > 0) || !(o.value > 0)) continue; if (o.value >= SIG_MIN) sigAdd(o.k, sc.ck, o.u);
    const lb = await within(labelOf(sc.ck, a).catch(() => ''), 5000, '') || '', one = l => l.filter(Boolean).map(y => `${full2(y.amt)} ${esc(y.sym)}${y.usd ? ` (~${usd(y.usd)})` : ''}`).join(' + '), z = await optText(sc, o, one), fu = await within(futures(o.u.sym, o.u.p).catch(() => null), 6000, null); n++;
    for (const u of users()) as(u, async () => {
      if (!optWant(u) || isOff(o.u.sym) || o.value < u.min.mm || ww().has(a)) return; const own = isOwner() && !lb; if (own) { u.mmName = { ...u.mmName, [a]: cleanLabel(`${o.u.sym}-MM ${short(a)}`) }; save(); }
      const [txt, later] = await footer(() => coinStats(sc.ck, o.u), o.u.p, buyLinks(sc.ck, o.u.t), lnk(short(h), `${sc.c.ex}/tx/${h}`), f => `<b>${z.title}</b> · ${usd(o.value)}\n🔎 <b>${esc(lb || 'Ví lạ')}</b>, chưa có trong danh sách\n<code>${a}</code>\n${[...z.lines, ...futLines(fu, o.u.cap)].join('\n')}\n⛓ ${sc.c.name} · ${lnk('Ví', addrUrl(sc.ck, a))} · ${lnk('Chart', `https://dexscreener.com/${sc.c.ds}/${o.u.t}`)}\n${f}`);
      alert(txt, o.value, null, false, later, null, { kb: isOwner() ? [[btn('🐋 Thêm vào ví MM', 'ml:' + a), btn('❌ Bỏ qua', 'mx:' + a)]] : undefined });
    })?.catch(e => log('Báo quyền mua:', e.message));
  } return n;
}
async function optLoop() {
  const last = {}; await sleep(45000);
  for (;;) {
    if (users().some(optWant)) for (const ck of OPT_ON) if (scanners[ck]) try {
      const sc = scanners[ck], p = await sc.rpc.pick(); if (!p) continue; const head = p.head - 3; if (!last[ck]) { last[ck] = head; continue; } let from = Math.max(last[ck] + 1, head - Math.ceil(1200 / sc.rpc.bt)); const logs = [];
      while (from <= head) { const end = Math.min(head, from + p.ep.range - 1); logs.push(...(await sc.rpc.raw(p.ep, 'eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(end), topics: [OP_ALL] }], 20000) || []).filter(okLog)); from = end + 1; } last[ck] = head; optHealth[ck] = now(); if (logs.length) { await optSeen(sc, logs); await opSeen(sc, logs); }
    } catch (e) { log('Quyền mua', ck, e.message); }
    await sleep(60000 * net.f);
  }
}
const optHealth = {};

// =========================================================== PHẦN 4.1 ===
// ------ sổ quyền mua ký quỹ (escrow kiểu MYSO): dự án khoá coin, MM cầm quyền mua ở giá định sẵn ---
const OP_T = { '0x081c9ad95e93f5f9d217a45f3b87fd8f86ab622929ac7342f8eafacbd2c4ad3e': 'new', '0x957cced42c73d5e844e49787802497a4b4e27b8a7f239e76e7c35133f4a1ada0': 'new', '0xe826ecb5c03d4897f8ab426ee94064e06179dff39cd9fdd0776904cd935c95d8': 'wd', '0xf6c7cbea93a9318a02e83b81b74aa67de77eaf4585af0f3118f30108f513849a': 'rep' }, OP_ALL = [...T_OPT, ...Object.keys(OP_T)], OP_MINT = T_OPT[2], OP_DAYS = 150, DAY = 864e5;
const opOpen = o => o.left > 0 && o.exp > now(), opKusd = o => o.K * (o.qp || 1), opVal = o => (o.left || 0) * (o.p || 0), opPx = v => (v > 0 ? price(v) : 'chưa rõ');
export async function opRead(sc, e) { // đọc điều khoản và số coin ký quỹ thật đang nằm trong escrow
  let r = null; for (const ep of sc.rpc.list().slice(0, 4)) try { r = await sc.rpc.raw(ep, 'eth_call', [{ to: e, data: '0x2844e1e0' }, 'latest'], 8000); break; } catch (x) { if (x.rpc && /revert|invalid opcode|out of gas|execution/i.test(x.message)) return null; } if (r === null) throw new Error('không đọc được escrow'); if (r.length < 2 + 11 * 64) return null;
  const w = i => r.slice(2 + i * 64, 66 + i * 64), n = i => BigInt('0x' + w(i)), u = '0x' + w(0).slice(24), q = '0x' + w(2).slice(24), exp = Number(n(1)) * 1000, ee = Number(n(3)) * 1000; if (!/^0{24}/.test(w(0)) || !/^0{24}/.test(w(2)) || u === ZERO || q === ZERO || u === q || !n(4) || (exp && (exp < 16e11 || exp > 4e12))) return null;
  const px = await getPrices(sc.ck, [u, q]), P = { ...(px[u] || { p: 0 }) }, du = await sc.dec(u, P), dq = await sc.dec(q, { ...(px[q] || {}) }), [bal, left, bor, ow] = await Promise.all([sc.count(u, '0x70a08231' + pad(e).slice(2), du), sc.count(e, '0x18160ddd', du), sc.count(e, '0x4c19386c', du), sc.rpc.call('eth_call', [{ to: e, data: '0x8da5cb5b' }, 'latest']).catch(() => '')]);
  if (bal === null || left === null) throw new Error('không đọc được số coin'); const m = { ...P, t: u, sym: P.sym || await sc.symbol(u).catch(() => '?') }; if (P.p) await capFill(sc.ck, m);
  return { u, q, sym: m.sym, qs: px[q]?.sym || '?', qp: px[q]?.p || 0, n: Number(n(4)) / 10 ** du, K: Number(n(5)) / 10 ** dq, exp, ee, bc: Number(n(6)) / 1e18, bal, left, bor: bor || 0, own: /^0x[0-9a-f]{64}$/i.test(ow || '') ? unpad(ow) : '', p: P.p || 0, cap: m.cap || 0, t: now() };
}
export async function opPut(sc, e) { // chỉ ghi khi escrow thật sự giữ coin (hoặc đã cho mượn ra)
  const k = sc.ck + ':' + e, x = await opRead(sc, e); if (!x) return null; const old = S.op[k]; if (!old && !(x.bal + x.bor >= Math.max(x.left, x.exp ? 0 : x.n) * 0.5 && x.bal + x.bor > 0)) return null;
  const K = opKusd(x), o = S.op[k] = { ...x, f: old?.f || now(), a: old?.a || { i: x.K > 0 && x.p >= K, n: x.K > 0 && x.p >= K * 0.9 } }, ks = Object.keys(S.op); if (ks.length > 600) for (const y of ks.filter(y => !opOpen(S.op[y]) && S.op[y].exp).sort((p, q) => S.op[p].t - S.op[q].t).slice(0, 100)) delete S.op[y]; save(); return o;
}
const opDays = t => { const d = (t - now()) / DAY; return d >= 2 ? `còn ${Math.floor(d)} ngày` : d > 0 ? `còn ${Math.max(1, Math.round(d * 24))} giờ` : 'đã hết hạn'; };
function opLines(k, o) {
  const ck = k.split(':')[0], K = opKusd(o), up = o.p > 0 && K > 0 ? K / o.p - 1 : 0, L = [`🔒 Ký quỹ trong escrow: <b>${num(o.bal)} ${esc(o.sym)}</b> (${usd(o.bal * o.p)}${o.cap > 0 ? `, bằng ${pc(o.bal * o.p / o.cap * 100)} vốn hoá` : ''})`];
  if (K > 0) L.push(`🎯 Giá mua theo quyền: <b>${opPx(K)}</b> · thị trường ${opPx(o.p)}${o.p > 0 ? (up > 0 ? ` · giá phải tăng <b>${pc(up * 100)}</b> thì người cầm quyền mới có lời` : ` · người cầm quyền đang lời khoảng <b>${usd((o.p - K) * o.left)}</b>`) : ''}`); else L.push('🎯 Giá mua: sẽ chốt khi có người khớp lệnh đấu giá');
  if (o.exp) L.push(`⏳ Hạn: ${vnDate(o.exp)} (${opDays(o.exp)}) · còn ${num(o.left)} quyền chưa dùng${o.ee > now() ? ` · được dùng từ ${vnDate(o.ee)}` : ''}`); if (o.bor >= 1) L.push(`🤝 Đang cho mượn ra ${num(o.bor)} ${esc(o.sym)}`); else if (o.bc > 0) L.push(`🤝 Cho phép mượn trước tới ${pc(o.bc * 100)} số coin`);
  L.push(`📄 ${lnk('Escrow', addrUrl(ck, k.split(':')[1]))}${o.own && o.own !== ZERO ? ` · ${lnk('Chủ ký quỹ', addrUrl(ck, o.own))}` : ''}`); return L;
}
async function opSay(k, o, head, why, v, h = '', extra = []) {
  const ck = k.split(':')[0], sc = scanners[ck], us = users().filter(u => optWant(u) && !isOff(o.sym, u) && !u.chainsOff.includes(ck) && v >= u.min.mm); if (!us.length) return 0; const m = { t: o.u, sym: o.sym, p: o.p, cap: o.cap }, f = o.p > 0 ? await within(futures(o.sym, o.p).catch(() => null), 6000, null) : null;
  for (const u of us) as(u, async () => { const [t, later] = await footer(() => coinStats(ck, m), o.p, buyLinks(ck, o.u), h ? lnk(short(h), `${sc.c.ex}/tx/${h}`) : 'không có, bot tự canh', z => `🎫 <b>${esc(o.sym)}: ${head}</b> · ${usd(v)}\n${[...extra, ...opLines(k, o), ...futLines(f, o.cap)].join('\n')}\n<i>${why}</i>\n⛓ ${sc.c.name} · ${lnk('Chart', `https://dexscreener.com/${sc.c.ds}/${o.u}`)}\n${z}`); alert(t, 1e13, null, false, later); })?.catch(e => log('Báo ký quỹ:', e.message)); return us.length;
}
export async function opSeen(sc, logs, quiet = false) { // mọi sự kiện của hợp đồng gốc: cập nhật sổ; nhận và dùng quyền đã có tin riêng
  let n = 0; for (const l of logs) { const T = l.topics?.[0]; if (!OP_ALL.includes(T)) continue; const kind = OP_T[T] || '', id = l.transactionHash + (l.logIndex || ''); if (S.opSeen[id]) continue; let es = [];
    try {
      if (T === OP_MINT) { const rc = await sc.rpc.call('eth_getTransactionReceipt', [l.transactionHash]); es = [...new Set((rc?.logs || []).filter(x => x.topics?.[0] === T_TRANSFER && x.topics.length === 3 && unpad(x.topics[1]) === ZERO).map(x => lc(x.address)))].slice(0, 4); } else es = [unpad(l.topics[T === Object.keys(OP_T)[1] ? 3 : 2] || '')];
      for (const e of es) { if (!isAddr(e) || e === ZERO) continue; const old = S.op[sc.ck + ':' + e], o = await opPut(sc, e); if (!o) continue; S.opR[sc.ck] ||= lc(l.address); if (quiet) { n++; continue; }
        if (kind === 'new') n += await opSay(sc.ck + ':' + e, o, '🆕 VỪA KÝ QUỸ COIN ĐỂ BÁN QUYỀN MUA', 'Dự án khoá coin và mời MM đấu giá quyền mua. MM cầm quyền sẽ có lý do để giá vượt giá mua.', o.bal * o.p, l.transactionHash);
        else if (kind === 'rep') { const q = Number(BigInt('0x' + (l.data || '').slice(66, 130) || 0)) / 10 ** await sc.dec(o.u, {}); n += await opSay(sc.ck + ':' + e, o, '🤝 TRẢ COIN ĐÃ MƯỢN', 'Trả coin về escrow thường là đóng vị thế bán hoặc phòng hộ.', q * o.p, l.transactionHash, [`📤 Trả ${num(q)} ${esc(o.sym)}`]); }
        else if (kind === 'wd' && unpad(l.topics[3]) === o.u) { const q = Number(BigInt('0x' + l.data.slice(66, 130))) / 10 ** await sc.dec(o.u, {}), ended = o.exp && o.exp <= now(); n += await opSay(sc.ck + ':' + e, o, ended ? '📤 RÚT KÝ QUỸ SAU KHI HẾT HẠN' : '📤 HUỶ ĐẤU GIÁ, RÚT KÝ QUỸ', 'Coin ra khỏi escrow, có thể quay lại thị trường. Để ý xem có bị nạp lên sàn không.', q * o.p, l.transactionHash, [`📤 Rút ${num(q)} ${esc(o.sym)}, trong sổ trước đó còn ${num(old?.bal ?? q)}`]); }
      } S.opSeen[id] = now();
    } catch (e) { log('Sổ quyền mua', sc.ck, e.message); } } const ks = Object.keys(S.opSeen); if (ks.length > 3000) for (const y of ks.slice(0, 800)) delete S.opSeen[y]; save(); return n;
}
export async function opTick() { // 10 phút một lần: giá chạm giá mua, sắp hết hạn
  let n = 0; const by = {}; for (const k in S.op) if (opOpen(S.op[k])) (by[k.split(':')[0]] ||= []).push(k); for (const ck in by) { const sc = scanners[ck]; if (!sc) continue; const px = await getPrices(ck, by[ck].flatMap(k => [S.op[k].u, S.op[k].q])).catch(() => ({}));
    for (const k of by[ck]) try {
      let o = S.op[k]; if (px[o.q]?.p) o.qp = px[o.q].p; const p = px[o.u]?.p; if (!(p > 0) || !(o.K > 0)) continue; if (now() - o.t > 6 * 36e5) { o = await opPut(sc, k.split(':')[1]) || o; if (!opOpen(o)) continue; } o.p = p; const K = opKusd(o), v = opVal(o), a = o.a, d = o.exp - now();
      if (!a.i && p >= K) { a.i = a.n = true; sigAdd('itm', ck, { t: o.u, sym: o.sym, p }); n += await opSay(k, o, '🎯 GIÁ ĐÃ VƯỢT GIÁ MUA CỦA QUYỀN', 'Người cầm quyền có lời từ đây: có thể mua coin từ escrow giá rẻ rồi bán ra thị trường. Nguồn cung mới dễ xuất hiện.', v); }
      else if (!a.n && p >= K * 0.9) { a.n = true; n += await opSay(k, o, '👀 GIÁ SẮP CHẠM GIÁ MUA CỦA QUYỀN', 'Vùng này người cầm quyền có lý do để đẩy giá thêm, hoặc dự án có lý do giữ giá dưới mức đó.', v); } if (a.i && p < K * 0.9) a.i = false; if (a.n && p < K * 0.8) a.n = false;
      if (d < DAY && !a.d1) { a.d1 = a.d7 = true; n += await opSay(k, o, '⏳ QUYỀN MUA HẾT HẠN TRONG 24 GIỜ', p >= K ? 'Đang có lời nên khả năng cao sẽ được dùng trước hạn.' : 'Chưa có lời. Nếu hết hạn mà không dùng, dự án lấy lại được số coin ký quỹ.', v); }
      else if (d < 7 * DAY && !a.d7) { a.d7 = true; n += await opSay(k, o, '⏳ QUYỀN MUA CÒN DƯỚI 7 NGÀY', p >= K ? 'Đang có lời, để ý coin ra khỏi escrow.' : 'Chưa có lời. Gần hạn là lúc giá dễ bị đẩy hoặc bị ghìm.', v); }
    } catch (e) { log('Sổ quyền mua', k, e.message); } } S.ts.op = now(); save(); return n;
}
export async function opBack(sc, calls = 12) { // dò ngược tối đa 150 ngày để tìm hợp đồng mở từ trước; tự nới khoảng hỏi, bị từ chối thì thu lại
  const p = await sc.rpc.pick(); if (!p) return 0; const B = S.opB[sc.ck] ||= { lo: p.head - 3, end: Math.max(1, p.head - Math.ceil(OP_DAYS * 86400 / sc.rpc.bt)), r: 5000 }; let n = 0;
  for (let i = 0; i < calls && B.lo > B.end; i++) { const from = Math.max(B.end, B.lo - B.r + 1); let l; try { l = await sc.rpc.raw(p.ep, 'eth_getLogs', [{ ...(S.opR[sc.ck] ? { address: S.opR[sc.ck] } : {}), fromBlock: hex(from), toBlock: hex(B.lo), topics: [OP_ALL] }], 20000) || []; } catch (e) { if (B.r <= Math.max(100, p.ep.range)) break; B.r = Math.max(100, p.ep.range, B.r >> 1); continue; } l = l.filter(okLog); if (l.length) n += await opSeen(sc, l, true); B.lo = from - 1; B.r = Math.min(50000, Math.ceil(B.r * 1.3)); } B.t = now() - (p.head - B.lo) * sc.rpc.bt * 1000; save(); return n;
}
async function opLoop() { let t = 0; await sleep(120000); for (;;) { if (users().some(optWant)) { for (const ck of OPT_ON) if (scanners[ck] && !(S.opB[ck] && S.opB[ck].lo <= S.opB[ck].end)) await opBack(scanners[ck]).catch(e => log('Dò ngược', ck, e.message)); if (now() - t > 6e5) { t = now(); await opTick().catch(e => log('Sổ quyền mua:', e.message)); } } await sleep(60000 * net.f); } }
export const opOf = sym => Object.keys(S.op).filter(k => opOpen(S.op[k]) && String(S.op[k].sym).toUpperCase() === String(sym).toUpperCase()).sort((a, b) => opVal(S.op[b]) - opVal(S.op[a]));
const opShort = k => { const o = S.op[k], K = opKusd(o); return `${num(o.left)} ${esc(o.sym)} (${usd(opVal(o))}), giá mua ${opPx(K)} ${o.p > 0 && K > 0 ? (o.p >= K ? '✅ đang lời' : `cần tăng ${pc((K / o.p - 1) * 100)}`) : ''}, ${opDays(o.exp)}`; };
export const opRow = sym => opOf(sym).slice(0, 2).map(k => `🎫 Quyền mua đang mở: ${opShort(k)}`);
export function opPage(pre = '') {
  const ks = Object.keys(S.op), l = ks.filter(k => opOpen(S.op[k])).sort((a, b) => opVal(S.op[b]) - opVal(S.op[a])), au = ks.filter(k => !S.op[k].exp && S.op[k].bal > 0).slice(0, 4), line = k => `• ${lnk(CHAINS[k.split(':')[0]].name, addrUrl(...k.split(':')))}: ${opShort(k)}`, soon = l.filter(k => S.op[k].exp - now() < 14 * DAY).sort((a, b) => S.op[a].exp - S.op[b].exp).slice(0, 4), back = OPT_ON.filter(c => S.opB[c]).map(c => `${CHAINS[c].name} ${S.opB[c].lo <= S.opB[c].end ? 'xong' : 'tới ' + vnDate(S.opB[c].t || now()).slice(0, 5)}`);
  return { t: `${pre}<b>🎫 QUYỀN MUA KÝ QUỸ TRÊN DEX</b>\n\nDự án khoá coin vào hợp đồng, MM cầm quyền mua ở giá định sẵn. Giống vụ DWF Labs với AIN.\n\n<b>Đang mở: ${l.length} hợp đồng</b>, tổng ${usd(l.reduce((s, k) => s + opVal(S.op[k]), 0))}\n${l.slice(0, 8).map(line).join('\n') || '• chưa tìm thấy'}${soon.length ? `\n\n⏳ <b>Sắp hết hạn</b>\n${soon.map(line).join('\n')}` : ''}${au.length ? `\n\n🆕 <b>Đang đấu giá</b>\n${au.map(k => `• ${esc(S.op[k].sym)}: ${num(S.op[k].bal)} coin (${usd(S.op[k].bal * S.op[k].p)})`).join('\n')}` : ''}\n\n<b>Báo khi</b>\n🆕 dự án ký quỹ coin mới · 📤 rút ký quỹ\n📝 ví được cấp quyền · ✍️ dùng quyền · 🤝 mượn, trả coin\n👀 giá sắp chạm, 🎯 vượt giá mua\n⏳ còn 7 ngày, còn 24 giờ\nChỉ báo từ <b>${usd(me().min.mm)}</b> (chỉnh ở Ví MM).\n\n🔎 Dò ngược ${OP_DAYS} ngày: ${back.join(' · ') || 'chưa bắt đầu'}\n${optWant(me()) ? '🟢 Đang canh' : '⏸ Đang tắt'}\n<i>Chỉ đọc được hợp đồng kiểu MYSO v3. Thoả thuận ký riêng ngoài chuỗi thì không thấy.</i>${isOwner() ? '\n\nThêm tay một escrow:\n<code>/option 0x...</code>' : ''}`,
    k: [[btn(`${on(me().mmOpt)} Báo quyền mua ký quỹ`, 'ob:t')], [btn('🔄 Xem lại', 'p:op'), btn('🐋 Ví MM', 'p:mm')], [btn('⬅️ Quay lại', 'p:cd')]] };
}
const pressOp = (c, x) => { if (c !== 'ob' || x !== 't') return null; me().mmOpt = !me().mmOpt; save(); return [opPage(), 'Đã lưu']; };
export async function opCommand(text) { // /option 0x...: tìm trên mọi mạng
  const a = lc(text.trim().split(/\s+/)[0] || ''); if (!a || !isOwner()) return opPage(); if (!isAddr(a)) return 'Không phải địa chỉ hợp đồng. Gõ ví dụ:\n<code>/option 0x...</code>'; let bad = 0; for (const ck of OPT_ON) if (scanners[ck]) try { const o = await opPut(scanners[ck], a); if (o) return { t: `✅ <b>Đã thêm vào sổ: ${esc(o.sym)}</b> · ${CHAINS[ck].name}\n\n${opLines(ck + ':' + a, o).join('\n')}`, k: [[btn('🎫 Xem cả sổ', 'p:op')]] }; } catch { bad++; }
  return `Không thấy quyền mua ký quỹ ở địa chỉ này${bad ? `, nhưng có ${bad} mạng đang không trả lời, thử lại sau ít phút` : '. Có thể nó không phải hợp đồng kiểu MYSO, hoặc đã hết coin'}.`;
}


// ---------------------------------------------------------------- bảo mật ---
// Địa chỉ nhái: trùng đầu và đuôi với một địa chỉ quen nhưng khác ở giữa. Kẻ gian tạo ra để bạn sao chép nhầm từ lịch sử
export const lookAlike = (a, l) => { const s = x => x.slice(0, x.startsWith('0x') ? 6 : 4) + x.slice(-4); return a && a !== ZERO ? l.find(x => x !== a && s(x) === s(a)) || '' : ''; };
export function fakePeer(u, w, peer, out, dry) { // chỉ xét ví tự thêm; nhớ 40 địa chỉ gần nhất mỗi ví từng gửi tới
  if (!peer || u.manual[w] === undefined) return ''; const seen = u.peers?.[w] || [], hit = lookAlike(peer, [...seen, ...Object.keys(u.manual)]);
  if (out && !hit && !dry && peer !== ZERO) { u.peers = { ...u.peers, [w]: [peer, ...seen.filter(x => x !== peer)].slice(0, 40) }; for (const a in u.peers) if (u.manual[a] === undefined) delete u.peers[a]; save(); }
  return hit ? `🚨 <b>${out ? 'CÓ THỂ GỬI NHẦM ĐỊA CHỈ NHÁI' : 'ĐỊA CHỈ NHÁI, ĐỪNG SAO CHÉP'}</b>\nĐịa chỉ này: <code>${peer}</code>\nGần giống nhưng KHÁC: <code>${hit}</code>` : '';
}
const selfSum = () => { try { return crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex'); } catch { return ''; } }, SELF = selfSum(), LIVE_HOST = fs.existsSync('cap-nhat.sh');
async function newInfo() {
  const r = await fetch(NEW, { cache: 'no-store', signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); const l = String(await r.text()).slice(0, 3000).split(/\r?\n/); return { v: l[0], sum: l[1] || '', note: l.slice(2).join('\n').trim().slice(0, 1500), ok: /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(l[0]) && /^[0-9a-f]{64}$/.test(l[1] || '') };
}
let ghState = null; // lần xem GitHub gần nhất: { at, st: ok | new | bad }
export async function ghWatch(self = SELF, live = LIVE_HOST) { // kho code bị ai khác sửa thì chủ bot biết ngay, trước khi lỡ tay bấm cài
  S.ts.gh = now(); if (!live || !S.admin) return 0; const x = await newInfo(), bad = !x.ok || (x.v === VERSION && self && x.sum !== self), nw = x.ok && newer(x.v, VERSION); ghState = { at: now(), st: bad ? 'bad' : nw ? 'new' : 'ok' }; const id = (bad ? 'b' : 'n') + x.v.slice(0, 12) + x.sum.slice(0, 64); if ((!bad && !nw) || S.ghSeen === id) return 0; 
  S.ghSeen = id; save(); const warn = 'Nếu bạn <b>không</b> nhờ ai làm: đừng cài, đổi mật khẩu GitHub ngay và bật xác minh hai lớp.';
  await say(S.admin, bad ? { t: `🚨 <b>KHO CODE TRÊN GITHUB BỊ THAY ĐỔI LẠ</b>\n\nThông tin trên GitHub không khớp với bản ${VERSION} đang chạy. Bot vẫn chạy bản cũ, chưa bị ảnh hưởng.\n\n${warn}`, k: [[btn('🛡 Bảo mật', 'p:bm')]] } : { t: `⬆️ <b>GITHUB VỪA CÓ BẢN ${esc(x.v)}</b>\nVân tay: <code>${x.sum.slice(0, 16)}</code>\n\nBạn đang chờ bản này thì bấm xem. ${warn}`, k: [[btn('⬆️ Xem bản mới', 'up'), btn('🛡 Bảo mật', 'p:bm')]] }); return 1;
}
export function secPage(pre = '') {
  if (!isOwner()) return { t: 'Chỉ chủ bot xem được trang này.', k: [[btn('📋 Menu', 'p:main')]] }; const inv = Object.values(S.invites).filter(t => t > now()).length, g = ghState, bad = [...tries.values()].flat().filter(t => now() - t < 864e5).length, L = [];
  L.push(!LIVE_HOST ? '⬜ Chưa kiểm tra được mã trên GitHub' : !g ? '⏳ Đang chờ kiểm tra GitHub' : g.st === 'ok' ? `✅ Mã đang chạy khớp với GitHub (${when(g.at)})` : g.st === 'new' ? '⬆️ GitHub có bản mới, chỉ cài nếu bạn đang chờ' : '🚨 GitHub không khớp bản đang chạy');
  L.push(`${S.bkDay ? '✅' : '⚠️'} Sao lưu gần nhất: ${S.bkDay || 'chưa có'}`, `${OWNER_CODE.length >= 12 ? '✅' : '⚠️'} Mã chủ bot ${OWNER_CODE.length >= 12 ? 'đủ dài' : 'hơi ngắn. Lần cài lại sau nên đặt từ 12 ký tự'}`, `👥 Khách: ${guests().length} người · 🎟 link mời còn hiệu lực: ${inv}`, ...(bad ? [`👀 ${bad} lần nhập mã hoặc link sai trong 24 giờ`] : []));
  return { t: `${pre}<b>🛡 BẢO MẬT</b>\n\n${L.join('\n')}\n\n<b>Bạn tự làm, mỗi thứ 2 phút:</b>\n1. Telegram → Cài đặt → Quyền riêng tư → <b>Xác minh hai bước</b>. Mất Telegram là mất bot.\n2. Telegram → Thiết bị: đăng xuất máy lạ.\n3. GitHub → Settings → Password and authentication → bật <b>Two-factor</b>.\n4. Đổi mật khẩu BitLaunch thành mật khẩu riêng, không dùng chung.\n\nBot chỉ cần địa chỉ ví. Ai hỏi khoá ví hay 12 từ, kể cả tự xưng là bot này, đều là lừa đảo.`, k: [...(inv ? [[btn('🎟 Huỷ mọi link mời', 'sb:i')]] : []), [btn('👥 Người dùng', 'us'), btn('💾 Sao lưu ngay', 'bk')], [btn('⬅️ Quay lại', 'p:cd')]] };
}

// --------------------------------------------------------- nút Cập nhật ---
// Bot KHÔNG tự sửa được mã của mình: nó chỉ ghi mã vân tay của bản chủ bot đã duyệt, cap-nhat.sh chạy ngoài bot mới tải và thay
const NEW = 'https://raw.githubusercontent.com/mirror20512/bot-vi/main/ban-moi.txt', UPD = path.join(DATA_DIR, 'cap-nhat');
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const UPERR = { 'khong-tai-duoc': 'không tải được từ GitHub', 'khong-khop-ban-da-duyet': 'bản trên GitHub vừa thay đổi so với lúc bạn duyệt', 'sai-van-tay': 'file tải về sai dấu vân tay', 'khong-moi-hon': 'không phải bản mới hơn' };
let offer = null, updAt = 0;
export async function updatePage(d) {
  const stBack = [btn('↩️ Quay lại', 'p:st')];
  if (!isOwner()) return { t: 'Chỉ chủ bot dùng được nút này.', k: [] };
  if (!fs.existsSync('cap-nhat.sh')) return { t: 'Máy chủ này chưa cài phần cập nhật.', k: [stBack] };
  if (now() - updAt < 300000) return { t: '⏳ Đang cập nhật, chờ vài phút. Xong bot sẽ nhắn.', k: [stBack] };
  if (d.startsWith('uq:')) {
    if (!offer || offer.sum.slice(0, 16) !== d.slice(3)) return { t: 'Nút này đã cũ. Bấm kiểm tra lại.', k: [[btn('⬆️ Kiểm tra lại', 'up')], stBack] };
    flush(); fs.writeFileSync(UPD + '.tmp', offer.sum, { mode: 0o600 }); fs.renameSync(UPD + '.tmp', UPD); updAt = now(); const v = offer.v; offer = null;
    return { t: `⏳ Đang cài bản <b>${v}</b>. Bot nghỉ khoảng nửa phút rồi nhắn kết quả. Ví và cài đặt giữ nguyên.`, k: [] };
  }
  let x; try { x = await newInfo(); } catch (e) { log('Cập nhật:', e.message); return { t: '🔴 Chưa hỏi được GitHub. Thử lại sau ít phút.', k: [[btn('🔄 Thử lại', 'up')], stBack] }; }
  const { v, sum } = x; if (!x.ok) return { t: '🔴 Thông tin bản mới không đúng dạng nên mình không cài.', k: [stBack] };
  if (!newer(v, VERSION)) return { t: `✅ Đang dùng bản mới nhất: <b>${VERSION}</b>`, k: [stBack] };
  offer = { v, sum }; return { t: `⬆️ <b>CÓ BẢN MỚI ${v}</b> (đang dùng ${VERSION})\n\n${esc(x.note)}\n\nChỉ cài khi bạn đang chờ bản này. Thấy lạ thì đừng bấm.\nVân tay: <code>${sum.slice(0, 16)}</code>`, k: [[btn('✅ Cài bản này', 'uq:' + sum.slice(0, 16)), btn('❌ Thôi', 'p:st')]] };
}
export function updateResult() { // cap-nhat.sh ghi kết quả vào file mà bot chỉ đọc được
  let x; try { x = fs.readFileSync('ket-qua', 'utf8').trim().split(' '); } catch { return null; }
  if (x.length !== 3 || S.updSeen === x[0]) return null; S.updSeen = x[0]; save(); flush(); updAt = 0;
  return x[1] === 'xong' ? `✅ Đã cập nhật lên bản <b>${esc(x[2])}</b>. Ví và cài đặt giữ nguyên.` : x[1] === 'tra-lai' ? `⚠️ Bản ${esc(x[2])} không chạy được nên đã tự quay về bản <b>${VERSION}</b>. Bot vẫn hoạt động bình thường.` : `⚠️ Chưa cập nhật được: ${UPERR[x[2]] || 'lỗi trên máy chủ'}. Vẫn dùng bản <b>${VERSION}</b>. Thử lại sau 5 phút.`;
}

async function onUpdate(u) { // chạy trong ngữ cảnh của đúng người gửi
  const id = me().id, m = u.message, q = u.callback_query; hush(me()); // dùng bot tức là đã thức
  if (q) {
    if (q.data === 'ok') { await tg('answerCallbackQuery', { callback_query_id: q.id, text: me().away ? 'Đã ghi nhận. Các thông báo khác vẫn đang tắt.' : 'Đã ghi nhận' }).catch(() => {}); if (q.message) await tg('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id }).catch(() => {}); return; }
    if (q.data === 'bk') { await tg('answerCallbackQuery', { callback_query_id: q.id, text: isOwner() ? 'Đang gửi file...' : 'Chỉ chủ bot dùng được nút này' }).catch(() => {}); return isOwner() ? void await sendBackup() : undefined; }
    if (/^(sc:|sl$)/.test(q.data || '')) { await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Đang tính, chờ vài giây...' }).catch(() => {}); return say(id, q.data === 'sl' ? await rankPage() : await scorePage(lc(q.data.slice(3)))); }
    if (/^mg:/.test(q.data || '')) { const t = pressMag('mg', q.data.slice(3)); await tg('answerCallbackQuery', { callback_query_id: q.id, text: t || undefined }).catch(() => {}); const pg = await magPage(); if (q.message?.chat.type !== 'private') return say(id, pg); try { await tg('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, ...prep(pg) }); } catch (e) { if (!/not modified/.test(e.message)) throw e; } return; }
    if (/^(up$|uq:)/.test(q.data || '')) { await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {}); return q.message?.chat.type === 'private' ? say(id, await updatePage(q.data)) : undefined; }
    const [pg0, note, fresh] = press(String(q.data || '')), pg = S.users[id] && typeof pg0 === 'string' ? menu(pg0) : pg0; await tg('answerCallbackQuery', { callback_query_id: q.id, text: note || undefined });
    if (pg && (fresh || q.message?.chat.type !== 'private')) await say(id, pg); // bấm trong nhóm -> bảng cài đặt gửi riêng, không lộ ra nhóm
    else if (pg && q.message) try { await tg('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, ...prep(pg) }); } catch (e) { if (!/not modified/.test(e.message)) throw e; }
    return;
  }
  if (!m || m.chat.type !== 'private') return;
  if (m.document) {
    const d = m.document, cap = isOwner() ? 15e6 : 1e6;
    if (!/\.(txt|csv|tsv|json)$/i.test(d.file_name || '') || !(d.file_size <= cap)) return say(id, `Mình chỉ đọc file .txt hoặc .csv (dưới ${cap / 1e6} MB). File Excel thì chọn Lưu thành .csv trước.`);
    const f = await tg('getFile', { file_id: d.file_id }), x = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(60000) }); if (!x.ok) throw new Error('tải file HTTP ' + x.status);
    const body = await x.text(); return say(id, isBackup(body) ? restorePage(body) : importText(body));
  }
  if (!m.text) return;
  if (looksSecret(m.text)) {
    await tg('deleteMessage', { chat_id: id, message_id: m.message_id }).catch(() => {});
    return say(id, '⚠️ Tin vừa rồi giống private key hoặc cụm từ khôi phục nên mình đã xoá và không lưu. Nếu đúng là khoá ví thì hãy coi như đã lộ và chuyển tiền sang ví mới ngay. Bot này không bao giờ cần khoá ví, chỉ cần địa chỉ 0x gồm 40 ký tự.');
  }
  if (/^\/xuat/i.test(m.text)) {
    const f = new FormData(); f.set('chat_id', String(id)); f.set('caption', 'Danh sách ví của bạn. Gửi lại file này cho bot để thêm lại.');
    f.set('document', new Blob(['\ufeff' + exportCsv()], { type: 'text/csv' }), 'danh-sach-vi.csv'); await fetch(tgUrl('sendDocument'), { method: 'POST', body: f, signal: AbortSignal.timeout(60000) }); return;
  }
  if (TX_LINK.test(m.text)) { await say(id, '🔎 Đang xem giao dịch này...'); return say(id, await explain(m.text).catch(e => { log('Vì sao:', e.message); return 'Chưa đọc được giao dịch này, máy chủ mạng đó đang bận. Thử lại sau một phút.'; })); }
  await say(id, await command(m.text, m));
}
export function dispatch(u) {
  const mc = u.my_chat_member, src = u.message || u.callback_query || mc, id = src?.from?.id, user = S.users[id];
  if (mc) { // người lạ kéo bot vào nhóm/kênh -> tự thoát
    if (mc.chat.type !== 'private' && !user && /member|administrator/.test(mc.new_chat_member?.status) && !users().some(x => String(x.chat) === String(mc.chat.id))) tg('leaveChat', { chat_id: mc.chat.id }).catch(e => log('leaveChat:', e.message));
    return;
  }
  if (!user) { if (u.callback_query) tg('answerCallbackQuery', { callback_query_id: u.callback_query.id }).catch(() => {}); else stranger(u.message).catch(e => log('Người lạ:', e.message)); return; }
  const r = rt(user), t = now(); r.hits = r.hits.filter(x => t - x < 60000); if (r.hits.length >= 60) return; r.hits.push(t); // chống bấm phá: 60 lượt/phút
  if (u.message?.text?.startsWith('/start') && user.paused) { user.paused = false; save(); as(user, rebuild); }
  r.chain = r.chain.then(() => S.users[id] === user && as(user, () => onUpdate(u))).catch(e => log('Xử lý tin nhắn:', e.message)); // mỗi người một hàng, không phải chờ nhau
}
async function botLoop() {
  let off = 0; if (!S.admin && OWNER_CODE.length < 8) log('CHƯA ĐẶT OWNER_CODE: chưa ai nhận quyền chủ bot được');
  const CMD = [['menu', 'Bảng điều khiển'], ['tat', 'Tắt tất cả thông báo'], ['bat', 'Online lại, bật thông báo'], ['vi', 'Danh sách ví, chỉnh từng ví'], ['them', 'Thêm một hoặc nhiều ví'], ['tim', 'Tìm ví: /tim tên'], ['xuat', 'Tải danh sách ví về'], ['soluong', 'Chỉnh số lượng ví'], ['min', 'Chỉnh mức tiền báo'], ['mm', 'Ví MM: DWF, Wintermute, Jump, Galaxy...'], ['chamdiem', 'Chấm điểm tin MM'], ['hack', 'Canh hack, coin rơi bất thường'], ['peg', 'Stablecoin, coin bọc mất peg'], ['an', 'Ẩn hoặc mở một coin: /an PEPE'], ['option', 'Quyền mua ký quỹ trên DEX'], ['top', 'Radar: tăng, giảm mạnh, funding cao'], ['gom', 'Mạng ví đang gom coin (BSC...)'], ['naprut', 'Nạp rút lớn trên sàn'], ['magma', 'Theo dõi riêng MAGMA'], ['caidat', 'Cài đặt'], ['visao', 'Vì sao không báo?'], ['tinhnang', 'Bật tắt tính năng'], ['tongket', 'Tổng kết 24 giờ qua'], ['kenh', 'Gửi tin vào kênh/nhóm'], ['tinhtrang', 'Kiểm tra bot']];
  for (;;) {
    if (!botName) try { await tg('deleteWebhook'); botName = (await tg('getMe')).username; try { fs.writeFileSync(path.join(DATA_DIR, 'song'), VERSION, { mode: 0o600 }); } catch {} await tg('setMyCommands', { commands: CMD.map(([command, description]) => ({ command, description })) }); } catch (e) { log('Telegram:', e.message); }
    let ups; try { ups = await tg('getUpdates', { offset: off, timeout: 25, allowed_updates: ['message', 'callback_query', 'my_chat_member'] }, 40000); } catch (e) { log('Telegram:', e.message); await sleep(e.code === 409 ? 15000 : 5000); continue; }
    for (const u of ups) { off = u.update_id + 1; try { dispatch(u); } catch (e) { log('Xử lý tin nhắn:', e.message); } }
  }
}
async function every(name, key, ms, fn) {
  for (;;) { if (now() - (S.ts[key] || 0) > ms) try { await fn(); } catch (e) { log(name, e.message); await sleep(60000); } await sleep(5000); }
}

export async function main() {
  if (!TOKEN) { console.error('Thiếu TELEGRAM_TOKEN. Lấy token từ @BotFather rồi đặt vào biến môi trường TELEGRAM_TOKEN.'); process.exit(1); }
  if (SHARED) { delete process.env.TELEGRAM_TOKEN; delete process.env.OWNER_CODE; }
  loadState(); known = new Set(S.coins.map(c => c.key)); rebuildAll(); sending = true;
  process.on('unhandledRejection', e => log('Lỗi ngầm:', e?.message || e)); process.on('uncaughtException', e => log('Lỗi:', e?.stack || e));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { flush(); process.exit(0); });
  setInterval(flush, 10000); setInterval(() => { const t = S.admin && updateResult(); if (t) say(S.admin, t).catch(e => log('Báo cập nhật:', e.message)); }, 5000); setInterval(netTick, 60000); setInterval(() => hlFlush().catch(e => log(e.message)), 3000);
  log('Bot khởi động:', users().length, 'người dùng,', W.size, 'ví');
  for (const ck in CHAINS) if (CHAINS[ck].sol) { const s = scanners[ck] ||= new SolScanner(); s.loop(); s.listen(); } else { const s = scanners[ck] ||= new Scanner(ck); s.loop(); if (LIVE[ck]) { (s.live = new Live(s)).loop(); new Live(s, true).loop(); s.fastLoop(); } }
  setInterval(() => { try { sigWeekly(); } catch (e) { log('Chấm điểm tuần:', e.message); } }, 60000);
  krLoop(); setInterval(() => backupTick().catch(e => log('Sao lưu:', redact(e.message))), 60000); setInterval(() => { try { dailyTick(); } catch (e) { log('Tổng kết:', e.message); } }, 60000); setTimeout(prune, 30000);
  botLoop(); hlLoop(); ledgerLoop(); projectLoop();
  every('Top HL:', 'hl', 6 * 36e5, async () => { while (S.hlOff) await sleep(2000); await refreshHl(); }); every('Smart DEX:', 'dex', 36e5, refreshDex); every('Futures MM:', 'mmf', 6e5, mmFutTick); every('Chấm điểm:', 'sig', 3e5, sigTick); every('GitHub:', 'gh', 18e5, () => ghWatch()); optLoop(); cxLoop(); altLoop(); gomLoop(); opLoop(); pegLoop(); hwLoop();
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) main();
