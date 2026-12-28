// Giả lập toàn bộ mạng: Telegram, Hyperliquid, RPC EVM, giá, Blockscout, CMC, GeckoTerminal
import assert from 'node:assert';
const pad=a=>'0x'+a.slice(2).toLowerCase().padStart(64,'0'), w=n=>BigInt(n).toString(16).padStart(64,'0');
const A='0x'+'a1'.repeat(20), B='0x'+'b2'.repeat(20), POOL='0x'+'c3'.repeat(20), USDC='0x'+'d4'.repeat(20), PEPE='0x'+'e5'.repeat(20), FAKE='0x'+'f6'.repeat(20), WETH='0x'+'17'.repeat(20), AUSD='0x'+'18'.repeat(20), Z='0x'+'0'.repeat(40);
const CEX='0x28c6c06298d514db089934071355e5743bf21d60', T='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const h=i=>'0x'+String(i).padStart(64,'0'), hx=n=>'0x'+BigInt(n).toString(16);
const tr=(tok,f,t,amt,dec)=>({address:tok,topics:[T,pad(f),pad(t)],data:'0x'+w(BigInt(Math.round(amt*1e6))*10n**BigInt(dec-6))});
let head=1000; const txs={}; const bal={}; // bal[addr]=[[block,wei],...]
const setBal=(a,b,eth)=>(bal[a]??=[[0,10n**21n]]).push([b,BigInt(Math.round(eth*1e6))*10n**12n]);
const getBal=(a,b)=>{let v=10n**21n;for(const[x,y]of bal[a]||[])if(x<=b)v=y;return v;};
function tx(i,block,from,to,value,logs,input='0x'){txs[h(i)]={hash:h(i),from,to,value:hx(BigInt(Math.round(value*1e6))*10n**12n),input,blockNumber:hx(block),logs:logs.map((l,k)=>({...l,blockNumber:hx(block),transactionHash:h(i),logIndex:hx(k)}))};}
let statDown=false,noCompact=false; const sent=[]; let rpcCalls={}, failFirst=true;
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s});
const PX={[USDC]:['USDC',1,6],[PEPE]:['PEPE',0.00001,18],[WETH]:['WETH',4000,18],[AUSD]:['aUSDC',1,6]};
globalThis.fetch=async(u,o={})=>{
  u=String(u); const body=o.body?JSON.parse(o.body):null;
  if(u.includes('api.telegram.org')){const m=u.split('/').pop(); if(m==='sendMessage')sent.push(body); return J({ok:true,result:m==='getUpdates'?[]:{message_id:1}});}
  if(u.includes('llama.fi')){const c={};for(const k of u.split('current/')[1].split(',')){if(k.startsWith('coingecko'))c[k]={price:4000};else{const a=k.split(':')[1];if(a===AUSD)c[k]={price:1,symbol:'aUSDC',decimals:6,confidence:.99};}}return J({coins:c});}
  if(u.includes('dexscreener')){return J(u.split('/').pop().split(',').filter(a=>PX[a]&&a!==AUSD).map(a=>({baseToken:{address:a,symbol:PX[a][0]},quoteToken:{address:Z},priceUsd:String(PX[a][1]),priceNative:'1',liquidity:{usd:5e6},marketCap:4e9,fdv:9.74e6,volume:{h24:14420}})).concat(u.includes(FAKE)?[{baseToken:{address:FAKE,symbol:'SCAM'},quoteToken:{address:Z},priceUsd:'1',priceNative:'1',liquidity:{usd:900}}]:[]));}
  if(u.includes('api.coingecko.com')&&u.includes('ids='))return statDown?new Response('x',{status:429}):J([{id:'ethereum',fully_diluted_valuation:48e10,total_volume:2e10},{id:'usd-coin',market_cap:7e10,total_volume:9e9}]);
  if(u.includes('blockscout')){
    if(u.includes('/holders'))return J({items:[
      {address:{hash:CEX,is_contract:false},value:'300',token:{total_supply:'1000'}},
      {address:{hash:'0x'+'91'.repeat(20),is_contract:true,name:'UniswapV2Pair'},value:'200'},
      {address:{hash:'0x'+'92'.repeat(20),is_contract:true,name:'GnosisSafeProxy'},value:'150'},
      {address:{hash:'0x'+'93'.repeat(20),is_contract:false},value:'90'},
      {address:{hash:'0x'+'94'.repeat(20),is_contract:false,metadata:{tags:[{name:'Upbit 41'}]}},value:'80'}]});
    return J({creator_address_hash:'0x'+'95'.repeat(20)});}
  if(u.includes('coinmarketcap')){const s=+new URL(u).searchParams.get('start');return J({data:Array.from({length:100},(_,i)=>({cmc_rank:s+i,symbol:'C'+(s+i),name:'Coin',platform:i%2?{name:'Ethereum',slug:'ethereum',token_address:'0x'+(s+i).toString(16).padStart(40,'7')}:null}))});}
  if(u.includes('stats-data')){const rows=[A,B].map((a,i)=>({ethAddress:a,accountValue:'1000000',displayName:i?null:'Sói "{x}\\ ế',windowPerformances:[['day',{pnl:'1',vlm:'1'}],['week',{pnl:'1',vlm:'1'}],['month',{pnl:String(9e5-i),vlm:i?'9e9':'5e6'}],['allTime',{pnl:'5e6',vlm:'1'}]]}));
    const t=new TextEncoder().encode(JSON.stringify({leaderboardRows:rows})); return new Response(new ReadableStream({start(c){for(let i=0;i<t.length;i+=7)c.enqueue(t.slice(i,i+7));c.close();}}));}
  if(u.includes('api.hyperliquid.xyz/info')){
    if(body.type==='userFillsByTime')return J([{coin:'BTC',side:'B',sz:'5',px:'100000',dir:'Close Short',closedPnl:'25000',hash:h(77)}]); if(body.type==='metaAndAssetCtxs')return J([{universe:[{name:'BTC'},{name:'ETH'},{name:'kPEPE'}]},[{markPx:'100000',dayNtlVlm:'5e9'},{markPx:'4000',dayNtlVlm:'1e9'},{markPx:'0.01',dayNtlVlm:'3e7'}]]);
    if(body.type==='clearinghouseState')return J({assetPositions:[{position:{coin:'BTC',szi:'-2',positionValue:'200000',leverage:{value:10},entryPx:'105000',unrealizedPnl:'10000',liquidationPx:'120000'}}]});
    return J({});}
  if(body?.method){ // EVM RPC
    rpcCalls[body.method]=(rpcCalls[body.method]||0)+1; const p=body.params, R=r=>J({jsonrpc:'2.0',id:1,result:r});
    if(u.includes('arc.io')&&body.method==='eth_chainId')return R('0x13b2'); if(u.includes('publicnode')&&failFirst&&body.method==='eth_getLogs')return J({error:{code:-32602,message:'Please specify an address in your request'}});
    switch(body.method){
      case 'eth_chainId':return R('0x1'); case 'eth_blockNumber':return R(hx(head));
      case 'eth_getLogs':{const[f]=p; if((f.topics[1]||f.topics[2]||[]).length>300)return J({error:{code:-32602,message:'too many topics'}}); const a=Number(f.fromBlock),b=Number(f.toBlock);if(b-a>19)return J({error:{code:-32602,message:'eth_getLogs is limited to 0 - 20 blocks range'}});
        return R(Object.values(txs).flatMap(t=>t.logs).filter(l=>{const n=Number(l.blockNumber);return n>=a&&n<=b&&f.topics.every((t,i)=>t===null||t===undefined||(Array.isArray(t)?t.includes(l.topics[i]):t===l.topics[i]));}));}
      case 'eth_call':{const d=p[0].data;if(!p[0].to){if(noCompact)return J({error:{code:-32000,message:'missing to'}});const hx=d.slice(2+104);let r='0x';for(let i=0;i<hx.length;i+=40)r+=getBal('0x'+hx.slice(i,i+40),Number(p[1])).toString(16).padStart(32,'0');return R(r);}if(d.startsWith('0x252dba42')){const n=Number(BigInt('0x'+d.slice(10+64,10+128)));const as=[];for(let i=0;i<n;i++){const off=Number(BigInt('0x'+d.slice(10+128+i*64,10+192+i*64)));const s=10+128+off*2;assert.equal('0x'+d.slice(s+24,s+64),'0xca11bde05977b3631167028862be2a173976ca11'.slice(0,42));assert.equal(d.slice(s+192,s+200),'4d2301cc');as.push('0x'+d.slice(s+200+24,s+264));}
          let r='0x'+w(1)+w(64)+w(n);for(let i=0;i<n;i++)r+=w(n*32+i*64);for(const a of as)r+=w(32)+w(getBal(a,Number(p[1])));return R(r);}
        if(d==='0x313ce567')return R('0x'+w(PX[p[0].to.toLowerCase()]?.[2]??18)); if(d==='0x8da5cb5b')return R(pad('0x'+'96'.repeat(20))); return R('0x');}
      case 'eth_getTransactionByHash':return R(txs[p[0]]||null);
      case 'eth_getTransactionReceipt':{const t=txs[p[0]];return R(t&&{status:'0x1',blockNumber:t.blockNumber,gasUsed:'0x0',effectiveGasPrice:'0x1',logs:t.logs});}
      case 'eth_getBlockByNumber':return R({transactions:Object.values(txs).filter(t=>t.blockNumber===p[0])});
    }}
  throw new Error('mock thiếu '+u);
};
process.env.TELEGRAM_TOKEN='x'; process.env.OWNER_CODE='MaBiMat99'; process.env.DATA_DIR='/tmp/wb-test';
const M=await import('../bot.mjs'); const G=M.S; G.admin=1; assert.equal(G.hlOff,true,'mặc định tắt'); G.hlOff=false; const S=M.newUser(1,'Chủ'); M.als.enterWith(S); const NOFX={cluster:false,safe:false,follow:false,daily:false,kr:false}; S.fx={...NOFX}; S.projAll=true;
const msgs=[]; const strip=s=>s.replace(/<[^>]+>/g,'');
// gom tin bằng cách bật vòng gửi thật
// --- 1. lệnh menu
assert.match((await M.command('/them '+A+' Ví cá mập <b>',{})).t,/Đã thêm/); assert.match(await M.command('/them abc',{}),/Không thấy|THÊM VÍ/);
await M.command('/them '+B+' Quỹ B',{}); await M.command('/min vitoi 5k',{}); assert.equal(S.min.manual,5000);
await M.command('/min hl 1.000.000',{}); assert.equal(S.min.hl,1000000); S.min.hl=100000;
await M.command('/soluong duan 750',{}); assert.equal(S.n.proj,750);
for(const p of ['main','n','min','ev','ch','my','st']){const m=M.menu(p);assert(m.t.length<4096);for(const r of m.k)for(const b of r)assert(Buffer.byteLength(b.callback_data)<=64&&b.text);}
for(const d of ['pause','pause','g:hl','g:hl','n:proj:200','mn:hl:+','mn:hl:-','e:buy','e:buy','c:bsc','c:bsc','hw:week'])M.press(d); assert.equal(S.hlWin,'week'); M.press('hw:month');
assert.equal(S.paused,false);
// --- 2. quét EVM
const out=[]; const realPush=Array.prototype.push; // đọc hàng đợi qua senderLoop: chạy main bớt vòng
const sc=new M.Scanner('eth'); M.scanners.eth=sc;
await sc.cycle();head=1010;await sc.cycle(); assert(sc.rpc.eps[0].lu>Date.now()&&!sc.rpc.eps[0].until,'publicnode từ chối tra log -> đổi RPC ngay trong vòng quét, vẫn dùng được cho việc khác');
failFirst=true; const run=async()=>{for(let i=0;i<4;i++)try{await sc.cycle();return;}catch(e){sc.err=e.stack}throw new Error('không quét được: '+sc.err+JSON.stringify(sc.rpc.eps));};
await run();
const q=()=>M.drain().map(x=>strip(x.text)); const fin=async()=>(await M.sleep(200),Promise.all(M.drain().map(async x=>strip((await Promise.all(x.later)).filter(Boolean).at(-1)||x.text)))); const step=async(n=3)=>{head+=n;await run();return fin();};
let r;
tx(1,head+1,A,POOL,0,[tr(USDC,A,POOL,50000,6),tr(PEPE,POOL,A,5e9,18)]); r=await step(); assert.equal(r.length,1); assert.match(r[0],/Đã mua: 5\.00B PEPE \(~\$50\.0K\) bằng 50,000\.00 USDC/); assert.match(r[0],/\n\nGiá: \$0\.00001\nFDV: \$9\.74 M\nKL 24h: \$14,420\.00\nTx hash · Chart · Buy with Uniswap \/ Jumper$/); console.log(r[0]+'\n');
tx(2,head+1,A,POOL,0,[tr(PEPE,A,POOL,5e9,18)]); setBal(A,head+1,1012.5); r=await step(); assert.equal(r.length,1); assert.match(r[0],/Đã bán: 5\.00B PEPE/); assert.match(r[0],/lấy 12\.50 ETH/); console.log(r[0]+'\n');
tx(3,head+1,A,CEX,30,[]); setBal(A,head+1,982.5); r=await step(45); assert.equal(r.length,1); assert.match(r[0],/Đã gửi: 30\.00 ETH/); assert.match(r[0],/Sàn Binance/); assert.match(r[0],/FDV: \$480\.00 B\nKL 24h: \$20\.00 B/); console.log(r[0]+'\n');
tx(4,head+1,POOL,FAKE,0,[tr(FAKE,A,POOL,1e6,18),tr(FAKE,POOL,B,1e6,18)]); r=await step(); assert.equal(r.length,0,'token rác phải bị lọc');
tx(5,head+1,A,AUSD,0,[tr(USDC,A,AUSD,80000,6),tr(AUSD,Z,A,80000,6)],'0x617ba037'); r=await step(); assert.equal(r.length,1); assert.match(r[0],/Đã gửi vào giao thức/); console.log(r[0]+'\n');
tx(6,head+1,A,B,0,[tr(USDC,A,B,70000,6)]); r=await step(); assert.equal(r.length,2); assert.match(r.join(),/Đã gửi: 70,000\.00 USDC/); assert.match(r.join(),/Đã nhận: 70,000\.00 USDC/); assert.match(r.find(x=>/Đã gửi/.test(x)),/Đến: Quỹ B/); console.log(r[0]+'\n');
tx(7,head+1,A,WETH,10,[{address:WETH,topics:['0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c',pad(A)],data:'0x'+w(10n**19n)}],'0xd0e30db0'); setBal(A,head+1,972.5); r=await step(); assert.equal(r.length,0,'wrap ETH không báo');
setBal(B,head+2,1100); r=await step(4); assert.equal(r.length,1); assert.match(r[0],/Đã nhận: .* qua hợp đồng/);
tx(8,head+1,A,POOL,0,[tr(USDC,A,POOL,100,6),tr(PEPE,POOL,A,1e7,18)]); r=await step(); assert.equal(r.length,0,'dưới mức tối thiểu');
r=await step(); assert.equal(r.length,0,'không báo trùng');
assert.match(r=(tx(80,head+1,A,POOL,0,[tr(USDC,A,POOL,60000,6)]),await step())[0],/Giá: \$1\nFDV: \$70\.00 B/);
// --- 3. Hyperliquid
G.sup={BTC:21e6,PEPE:420e12};
M.HL.names['@1']='HYPE/USDC'; const t=Date.now();
for(let i=0;i<5;i++)M.onTrade({coin:'BTC',px:'100000',sz:'1',time:t,tid:i,users:[A,POOL]}); M.onTrade({coin:'BTC',px:'100000',sz:'1',time:t,tid:4,users:[A,POOL]});
for(const o of M.HL.agg.values()){assert.equal(o.ntl,500000);o.last-=20000;} await M.hlFlush(); await M.sleep(7000); r=q(); assert.equal(r.length,1); assert.match(r[0],/ĐÓNG SHORT BTC\n/); assert.match(r[0],/Chốt lãi \$25\.0K/); assert.match(r[0],/Giá: \$100,000\nFDV: \$2\.10 T\nKL 24h: \$5\.00 B\nTx hash · Chart · Buy with Hyperliquid/); console.log(r[0]+'\n');
assert.match(M.ledgerText(A,{type:'cStakingTransfer',token:'HYPE',amount:'1000',isDeposit:true},40)[1],/STAKE HYPE/); assert.equal(M.ledgerText(A,{type:'send',user:A,destination:A,token:'USDC',amount:'5',usdcValue:'5'},40),null);
assert.match(M.ledgerText(A,{type:'send',user:B,destination:A,token:'USDC',amount:'5',usdcValue:'5'},40)[1],/NHẬN/);
// --- 4. danh sách
await M.refreshHl(); assert.equal(G.lists.hl.month.length,2); assert.equal(M.hlTop(G.lists.hl.month,'month',9,true).length,1,'bot tạo lập phải bị loại'); assert.equal(M.hlTop(G.lists.hl.month,'month',9,false).length,2); assert.equal(G.lists.hl.month[0].a,A);
const cw=await M.coinWallets({ck:'eth',a:PEPE,sym:'PEPE',key:'eth:'+PEPE}); console.log(cw.w); assert.deepEqual(cw.w.map(x=>x.role.split(' ')[0]),['Owner','Deployer','Quỹ/Multisig','Ví']);
const tk=(a,k,v,n)=>({attributes:{tx_from_address:a,kind:k,volume_in_usd:String(v),to_token_amount:k==='buy'?String(n):'0',from_token_amount:k==='sell'?String(n):'0'}});
const pp=M.poolPnl([tk(A,'buy',1000,100),tk(A,'sell',900,50),tk(B,'sell',99999,5)],20); assert.deepEqual(pp,[{a:A,buy:1000,pnl:900}]);
G.dexPnl={[B]:{x:[900,1000,Date.now()],y:[500,1000,Date.now()]},[A]:{x:[9000,1000,Date.now()]}}; M.rankDex(); assert.deepEqual(G.lists.dex.map(x=>x.a),[B]);
if(process.argv.includes('--cmc')){await M.refreshCoins();assert.equal(G.coins.length,500);assert.equal(G.coins[0].ck,'eth');console.log('CMC ok');}
for(const [n,k] of [['BNB Smart Chain (BEP20)','bsc'],['BNB','bsc'],['Ethereum','eth'],['Base','base'],['Arbitrum','arb'],['Solana',null],['Ethereum Classic',null],['Polygon','poly'],['Robinhood Chain','rbh']])assert.equal(M.platformKey({name:n}),k,n);

// --- 5. chỉnh riêng từng ví
const P=async(d)=>{const r=M.press(d);const pg=typeof r[0]==='string'?M.menu(r[0]):r[0];if(pg)for(const row of pg.k){assert(row.length<=8);for(const b of row){assert(b.text);assert(Buffer.byteLength(b.callback_data)<=64,b.callback_data);}}return [pg,r[1],r[2]];};
let g=await P('w:'+A); assert.match(g[0].t,/HYPERLIQUID.*PLS.*ZKS.*ARC/); assert.deepEqual(g[0].k.flat().map(b=>b.text),['📊 Chấm điểm ví này','⭐ Ưa thích: Tắt','🔊 Thông báo: Bật','📡 Mạng','⚙️ Bộ lọc','✏️ Đổi tên','🗑 Xóa','↩️ Quay lại']);
const buy=async()=>{const i=100+Math.floor(Math.random()*1e6);tx(i,head+1,A,POOL,0,[tr(USDC,A,POOL,50000,6),tr(PEPE,POOL,A,5e9,18)]);const x=await step();return x.concat(await step(6));};
r=await buy(); if(r.length!==1)console.log(r); assert.equal(r.length,1);
await P('wt:'+A); assert.equal((await buy()).length,0,'tắt thông báo'); await P('wt:'+A); r=await buy(); if(r.length!==1)console.log(r); assert.equal(r.length,1);
await P(`wc:${A}:eth`); assert.equal((await buy()).length,0,'tắt mạng'); await P(`wc:${A}:eth`); assert.equal((await buy()).length,1);
await P(`we:${A}:buy`); assert.equal((await buy()).length,0,'tắt loại tin'); await P(`we:${A}:buy`); assert.equal(S.cfg[A].ev,undefined); assert.equal((await buy()).length,1);
await P('wi:'+A); assert.match(await M.command('abc',{}),/Chưa đọc/); assert.match((await M.command('60k',{})).t,/\$60\.0K<\/b> \(riêng/); assert.equal((await buy()).length,0,'mức tiền riêng'); await P(`wm:${A}:-`); assert.equal(S.cfg[A].min,50000); await P(`wm:${A}:d`); assert.equal((await buy()).length,1);
await P('wr:'+A); assert.match((await M.command('VÍ NHÀ CÁI AIOZ',{})).t,/VÍ NHÀ CÁI AIOZ/);
await P('wf:'+A); r=await buy(); assert.match(r[0],/^⭐ VÍ NHÀ CÁI AIOZ · ETH/); assert.equal((await P('wx:'+A))[2],true);
await P(`wc:${A}:bsc`); await P(`wA:${A}:n`); await P(`wB:${A}:n`); assert.deepEqual(S.cfg[B].off,['bsc']); await P(`wa:${A}:1`);
await P('ma:0'); assert(!M.walletsOn('eth').has(A)); await P('ma:1');
// xoá
await P('wd:'+B); await P('wD:'+B); assert(!M.W.has(B)); 
// thêm hàng loạt, đủ kiểu định dạng
const pw=M.parseWallets(`address,name\r\n${B},"Quỹ, B"\nCá 2: 0x${'AB'.repeat(20)}\n0x${'cd'.repeat(32)}\n0x${'11'.repeat(20)} 0x${'22'.repeat(20)}`); assert.deepEqual([...pw],[[B,'Quỹ B'],['0x'+'ab'.repeat(20),'Cá 2'],['0x'+'11'.repeat(20),''],['0x'+'22'.repeat(20),'']]);
const many=Array.from({length:6000},(_,i)=>'0x'+(i+1e6).toString(16).padStart(40,'3')+' Ví số '+i).join('\n'); const im=M.importText(many); assert.match(im.t,/bỏ qua 1001 ví/); assert.equal(Object.keys(S.manual).length,5000);
for(const v of ['my','fav','off','q','hl','proj'])for(const pg of [0,3,9999]){const l=M.listPage(v,pg);assert(l.t.length<4000);assert(l.k.flat().every(b=>Buffer.byteLength(b.callback_data)<=64));}
assert.match((await M.command('/tim ví số 4321',{})).k[0][0].text,/Ví số 4321/); assert.match((await M.command('/tim aioz',{})).k[0][0].text,/⭐ VÍ NHÀ CÁI AIOZ/);
const csv=M.exportCsv(); assert.equal(M.parseWallets(csv).size,5000); assert.equal(M.parseWallets(csv).get(A),'VÍ NHÀ CÁI AIOZ');
sc.calls=0; const t0=Date.now(); r=await buy(); assert.equal(r.length,1,'5000 ví vẫn bắt được'); console.log('5000 ví:',sc.calls,'lượt gọi,',Date.now()-t0,'ms, topics/lượt',sc.rpc.eps.map(e=>e.tp).join('/'));
// Arc: một khoản USDC sinh 2 log, chỉ báo 1 lần và tính đúng 1 lần
head+=60; const ar=new M.Scanner('arc'); for(let i=0;i<4;i++)try{await ar.cycle();break;}catch{} const SYS='0x'+'f'.repeat(39)+'e',U6='0x3600000000000000000000000000000000000000';
tx(999,head+1,A,U6,0,[tr(SYS,A,POOL,90000,18),tr(U6,A,POOL,90000,6)]); head+=9; for(let i=0;i<4;i++)try{await ar.cycle();break;}catch(e){} r=q(); assert.equal(r.length,1); assert.match(r[0],/Đã gửi: 90,000\.00 USDC \(~\$90\.0K\)/);

// --- 6. NFT không được báo, LP vẫn báo
S.cfg={}; M.rebuild(); q(); const T4=(c,f,t,id)=>({address:c,topics:[T,pad(f),pad(t),h(id)],data:'0x'}), NF='0x'+'19'.repeat(20), S1155='0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
let ni=5e6; const go=async(from,to,val,logs,bal)=>{tx(++ni,head+1,from,to,val,logs);if(bal)setBal(A,head+1,bal);return (await step()).concat(await step(6));};
assert.equal((await go(A,NF,20,[T4(NF,POOL,A,1)],900)).length,0,'mua NFT'); assert.equal((await go(A,NF,20,[T4(NF,Z,A,2)],880)).length,0,'mint NFT');
assert.equal((await go(A,NF,20,[{address:NF,topics:[S1155,pad(POOL),pad(POOL),pad(A)],data:'0x'+w(1)+w(1)}],860)).length,0,'NFT 1155');
assert.equal((await go(POOL,NF,0,[T4(NF,A,POOL,3)],880)).length,0,'bán NFT nhận ETH'); assert.equal((await go(POOL,NF,0,[T4(NF,A,POOL,4),tr(WETH,POOL,A,20,18)])).length,0,'bán NFT nhận WETH');
r=await go(A,NF,0,[tr(USDC,A,POOL,50000,6),T4(NF,Z,A,5),{address:NF,topics:['0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f',h(5)],data:'0x'}]); assert.equal(r.length,1); assert.match(r[0],/Đã thêm thanh khoản: 50,000\.00 USDC/);
assert.equal((await go(A,B,20,[],860)).length,1,'chuyển ETH thường vẫn báo');
// --- 7. bảo mật
assert.equal(M.claim(1,'/start'),'ask'); for(let i=0;i<5;i++)assert.equal(M.claim(1,'/start sai'),'bad'); assert.equal(M.claim(1,'/start MaBiMat99'),'lock'); assert.equal(M.claim(2,'/start MaBiMat99'),'ok');
assert(M.looksSecret('0x'+'ab'.repeat(32))&&M.looksSecret('apple river stone cloud tiger lemon ocean piano chair grape house zebra')); assert(!M.looksSecret(A)&&!M.looksSecret('/them '+A+' Cá')&&!M.looksSecret('Ví nhà cái AIOZ'));
assert.equal(M.cleanLabel('Claim https://evil.com/x @scam t.me/abc'),'Claim  scam t me abc'); assert.equal(M.cleanLabel('vitalik.eth'),'vitalik.eth');
assert(!M.redact('lỗi 123456789:'+'A'.repeat(35)).includes('AAAA')); for(const u of ['http://a.com','https://127.0.0.1','https://localhost','https://[::1]/','https://169.254.169.254/x','https://x.internal','https://a.com:22'])assert(!M.safeRpcUrl(u),u); assert(M.safeRpcUrl('https://eth.drpc.org'));
assert.equal(M.checkRpc('eth_getLogs',[{address:A,topics:[T],data:'0x',transactionHash:'"><a href=x>'}]).length,0); assert.throws(()=>M.checkRpc('eth_getTransactionByHash',{hash:'<b>',from:A}));

// --- 8. nhiều người dùng: tách biệt hoàn toàn
q(); G.lists.hl={}; G.lists.dex=[]; S.manual={}; M.rebuildAll(); M.importText(A+' Cá của chủ'); S.min.manual=5000;
const code=M.invite(); assert.equal(M.redeem(2,'Lan','sai'),'bad'); assert.equal(M.redeem(2,'Lan <b>',code),'ok'); assert.equal(M.redeem(3,'Kẻ xài lại',code),'bad','link chỉ dùng một lần');
const c2=M.invite(); G.invites[Object.keys(G.invites)[0]]=Date.now()-1; assert.equal(M.redeem(3,'Trễ',c2),'bad','link hết hạn');
const U2=G.users[2], in2=f=>M.als.run(U2,f); G.maxGuests=1; assert.equal(M.redeem(4,'Dư',M.invite()),'full'); G.maxGuests=10;
assert.equal(Object.keys(U2.manual).length,0); in2(()=>M.importText(A+' Ví Lan đặt')); in2(()=>{U2.min.manual=100000;});
const both=async()=>{const i=7e6+Math.floor(Math.random()*1e6);tx(i,head+1,A,POOL,0,[tr(USDC,A,POOL,50000,6),tr(PEPE,POOL,A,5e9,18)]);head+=3;await run();const x=M.drain();head+=6;await run();return x.concat(M.drain()).map(m=>[m.uid,strip(m.text)]);};
r=await both(); assert.deepEqual(r.map(x=>x[0]),[1],'mức tiền riêng'); assert.match(r[0][1],/Cá của chủ/); assert.doesNotMatch(r[0][1],/Lan/);
U2.min.manual=1000; r=await both(); assert.deepEqual(r.map(x=>x[0]).sort(),[1,2]); assert.match(r.find(x=>x[0]===2)[1],/Ví Lan đặt/); assert.doesNotMatch(r.find(x=>x[0]===2)[1],/Cá của chủ/);
in2(()=>M.press('wt:'+A)); r=await both(); assert.deepEqual(r.map(x=>x[0]),[1],'tắt thông báo riêng'); in2(()=>M.press('wt:'+A));
M.press('c:eth'); r=await both(); assert.deepEqual(r.map(x=>x[0]),[2],'tắt mạng riêng'); M.press('c:eth'); await both();
in2(()=>M.press('pause')); r=await both(); assert.deepEqual(r.map(x=>x[0]),[1]); in2(()=>M.press('pause')); await both();
// Hyperliquid cho hai người, chỉ hỏi API một lần
for(let i=0;i<3;i++)M.onTrade({coin:'ETH',px:'4000',sz:'100',time:Date.now(),tid:900+i,users:[POOL,A]}); for(const o of M.HL.agg.values())o.last-=20000; await M.hlFlush(); await M.sleep(7000); r=M.drain(); assert.deepEqual(r.map(x=>x.uid).sort(),[1,2]);
// khách không đụng được vào phần của chủ
for(const d of ['us','ui','uv:1','uD:1','um:+','ug:+'])assert.equal(in2(()=>M.press(d))[0],null,d); assert.equal(G.guestMax,500); assert(G.users[1]);
assert.doesNotMatch(await in2(()=>M.command('/rpc eth https://evil.com',{})),/Đã thêm/); assert(!in2(()=>M.menu()).k.flat().some(b=>/Người dùng/.test(b.text))); assert(M.menu('cd').k.flat().some(b=>/Người dùng/.test(b.text)));
assert.match(in2(()=>M.importText(many)).t,/vì đủ 500/); assert.equal(Object.keys(U2.manual).length,500);
assert.match(M.usersPage().t,/1\/10/); assert.match(M.press('uv:2')[0].t,/Lan &lt;b&gt;/); assert.doesNotMatch(JSON.stringify([M.usersPage(),M.press('uv:2')[0]]),new RegExp(A)); M.press('uD:2'); assert(!G.users[2]); assert.equal(M.W.get(A).length,1);
// chuyển dữ liệu bản cũ
const keep={...G.users}; for(const k in G.users)delete G.users[k]; Object.assign(G,{manual:{[B]:'Ví cũ'},min:{hl:1,smart:2,proj:3,manual:4},stats:{sent:9}}); M.migrate(); assert.equal(G.users[1].manual[B],'Ví cũ'); assert.equal(G.users[1].min.manual,4); assert.equal(G.users[1].sent,9); assert.equal(G.manual,undefined); assert(G.users[1].events.buy);

// --- 9. thông số cuối tin
G.sup={PEPE:420e12}; let ft=await M.hlCoinStats('kPEPE'); assert.equal(Math.round(ft.fdv/1e6),4200); G.sup=undefined;
ft=await M.footer(()=>Promise.reject(new Error('x')),0,[['A','https://a.com/?x=1&y="']],''); ft=(await ft[1])||ft[0]; assert.match(ft,/Giá: <b>chưa có dữ liệu/); assert.match(ft,/x=1&amp;y=&quot;/);
assert.match((M.als.enterWith(G.users[1]),await M.command('/nutmua Maestro https://t.me/maestro?start='+A+'-r-abc',{})),/Đã thêm nút mua/); assert.deepEqual(M.buyLinks('bsc',PEPE).map(x=>x[0]),['Maestro','PancakeSwap','Jumper']); assert.equal(M.buyLinks('bsc',PEPE)[0][1],'https://t.me/maestro?start='+PEPE+'-r-abc'); assert.match(await M.command('/nutmua X http://x.com',{}),/Thêm nút mua/);

// --- 10. hai mẫu tin: ví cá nhân gọn, smart money/dự án đầy đủ
{ const me1=G.users[1]; M.als.enterWith(me1); me1.manual={[A]:'VÍ ALPHA BINANCE'}; me1.cfg={}; me1.min={hl:1e5,smart:1e4,proj:5e4,manual:10}; G.buyBots=[]; M.setBotName('thu_bot'); M.rebuildAll(); q(); head+=20; await run(); q();
tx(9001,head+1,A,POOL,0,[tr(PEPE,A,POOL,2.1e6,18)]); head+=3; await run(); let raw=M.drain(); assert.equal(raw.length,1); assert.equal(raw[0].bare,true); assert.match(raw[0].text,/start=w_0xa1a1/); console.log('\n'+strip(raw[0].text)+'\n'); assert.match(strip(raw[0].text),/^VÍ ALPHA BINANCE · ETH \| ✏️\nĐã gửi: 2\.10M PEPE \(~\$21\) Đến: 0xc3c3…c3c3\n\nGiá/);
assert.match((await M.command('/start w_'+A,{})).t,/VÍ ALPHA BINANCE/); assert.match(await M.command('/start w_'+POOL,{}),/không có trong/);
me1.manual={}; G.coins=[{rank:9,sym:'LINK',ck:'eth',key:'eth:x',a:PEPE}]; G.coinWallets={'eth:x':{w:[{a:A,role:'Deployer'}],t:Date.now()}}; me1.groups.proj=true; me1.projAll=true; M.rebuildAll(); head+=20; await run(); q();
tx(9002,head+1,A,POOL,0,[tr(PEPE,A,POOL,9e9,18)]); head+=3; await run(); raw=M.drain(); assert.equal(raw.length,1); assert(!raw[0].bare); console.log(strip(raw[0].text)); assert.match(strip(raw[0].text),/^📤 CHUYỂN PEPE · \$90\.0K\n🏗 LINK · Deployer[\s\S]*Buy: Uniswap \/ Jumper\nTXID: 0x0000…9002$/); }

// --- 11. băng thông: số dư gọn, tự lùi về cách cũ, tự giãn nhịp
{ const ep=sc.rpc.eps.find(e=>e.compact); assert(ep,'dùng cách gọn'); noCompact=true; const s2=new M.Scanner('eth'), e2={u:'https://eth.merkle.io',tp:1000,bad:0,until:0}; const v=await s2.balAt(e2,Array.from({length:700},(_,i)=>i?POOL:A),head); assert.equal(v.length,700); assert.equal(v[0],getBal(A,head)); assert.equal(e2.compact,false); noCompact=false;
M.net.log=[[Date.now()-600000,0,0]]; M.net.out=6e8; M.net.in=0; M.net.f=1; const g=M.netMonth(); assert(g>2000); for(let i=0;i<5;i++)M.netTick(); assert(M.net.f>3,'vượt gói thì giãn nhịp '+M.net.f); M.net.log=[[Date.now()-600000,M.net.in,M.net.out]]; for(let i=0;i<80;i++)M.netTick(); assert.equal(M.net.f,1,'nhẹ lại thì về nhịp thường'); }
console.log('RPC calls',rpcCalls,'\nTẤT CẢ ĐẠT')
// --- 2.4: không bỏ mất giao dịch khi RPC/nguồn giá trục trặc, và báo tức thì qua WebSocket
{ const wait=ms=>new Promise(r=>setTimeout(r,ms)), of=globalThis.fetch, C1='0x'+'5a'.repeat(20), C2='0x'+'5b'.repeat(20); failFirst=false; M.drain();
  let subs={}, sid=0, ws=null, maxT=1e9, dropWs=false; const push=i=>{for(const l of txs[h(i)].logs)for(const[k,t]of Object.entries(subs))if(t.every((x,j)=>x===null||(Array.isArray(x)?x.includes(l.topics[j]):x===l.topics[j])))ws.onmessage({data:JSON.stringify({jsonrpc:'2.0',method:'eth_subscription',params:{subscription:k,result:l}})});};
  globalThis.WebSocket=class{constructor(u){assert.match(u,/^wss:\/\//);ws=this;subs={};setTimeout(()=>this.onopen?.(),5);}send(m){const j=JSON.parse(m);let result=true,error;if(j.method==='eth_subscribe'){const t=j.params[1].topics;if((t[1]||t[2]).length>maxT)error={message:'too many topics'};else subs[result='0x'+(++sid).toString(16)]=t;}else if(j.method==='eth_unsubscribe')delete subs[j.params[0]];setTimeout(()=>this.onmessage?.({data:JSON.stringify({jsonrpc:'2.0',id:j.id,...(error?{error}:{result})})}),2);}close(){this.onclose?.();}};
  await M.command('/them '+C1+' VÍ MẠNH',{}); await M.command('/min vitoi 10',{}); const s4=new M.Scanner('eth'); await (async()=>{for(let i=0;i<4;i++)try{return await s4.cycle();}catch{}})(); M.drain();
  s4.live=new M.Live(s4); const lv=s4.live; lv.part=60; for(let i=0;i<70;i++)await M.command('/them 0x'+(1000+i).toString(16).padStart(40,'8')+' phụ',{}); maxT=30; lv.run(); await wait(1500);  assert(lv.up>0&&lv.part<=30,'tự chia nhỏ khi máy chủ giới hạn số ví');
  tx(9101,head+1,C1,POOL,0,[tr(USDC,C1,POOL,350,6)]); head+=2; let t0=Date.now(); push(9101); let o=[]; while(!o.length&&Date.now()-t0<4000){await wait(20);o=M.drain();} assert.equal(o.length,1); assert.match(strip(o[0].text),/VÍ MẠNH · ETH[\s\S]*Đã gửi: 350\.00 USDC/); console.log('báo tức thì sau',Date.now()-t0,'ms');
  await (async()=>{for(let i=0;i<4;i++)try{return await s4.cycle();}catch{}})(); o=M.drain(); assert(!o.some(x=>x.text.includes('350.00')),'vòng quét không được báo lặp'); assert.equal(o.length,0,'không báo giao dịch có trước lúc bot bật');
  await M.command('/them '+C2+' VÍ MỚI',{}); await wait(2600); const n=Object.keys(subs).length; assert(Object.values(subs).some(t=>JSON.stringify(t).includes('5b5b5b'))); 
  // biên nhận tới trễ + nguồn giá sập rồi hồi
  let miss=8, down=3; M.drain(); globalThis.fetch=async(u,q={})=>{const b=q.body&&String(u).indexOf('telegram')<0?JSON.parse(q.body):{}; if(b.method==='eth_getTransactionReceipt'&&miss-->0)return J({jsonrpc:'2.0',id:1,result:null}); return of(u,q);};
  tx(9102,head+1,C2,POOL,0,[tr(USDC,C2,POOL,777,6)]); head+=2; push(9102); await wait(9000); o=M.drain(); assert.equal(o.length,1); assert.match(o[0].text,/777\.00/);
  const NEW='0x'+'6c'.repeat(20); PX[NEW]=['NEWC',2,18]; globalThis.fetch=async(u,q={})=>(/dexscreener/.test(u)&&down-->0?new Response('x',{status:502}):of(u,q));
  tx(9103,head+1,C2,POOL,0,[tr(NEW,C2,POOL,100,18)]); head+=2; push(9103); await wait(20000); o=M.drain(); assert.equal(o.length,1,'nguồn giá lỗi tạm thời thì báo muộn chứ không mất'); assert.match(strip(o[0].text),/NEWC/);
  // log bị thu hồi (reorg) và log rác: im lặng
  globalThis.fetch=of; ws.onmessage({data:JSON.stringify({method:'eth_subscription',params:{result:{...txs[h(9101)].logs[0],removed:true,transactionHash:h(9104)}}})}); ws.onmessage({data:'{rác'}); await wait(500); assert.equal(M.drain().length,0);
  // coin gốc: vòng dày báo, vòng thường không báo lặp
  await s4.fast(); tx(9105,head+1,C1,POOL,0.5,[]); setBal(C1,head+1,999.5); head+=3; await s4.fast(); o=M.drain(); assert.equal(o.length,1); assert.match(strip(o[0].text),/0\.50 ETH/); for(let i=0;i<4;i++)try{await s4.cycle();break;}catch{} assert.equal(M.drain().length,0);
  // giới hạn tần suất không được làm hẹp khoảng quét
  assert.equal(s4.lost,0);
  const us=G.users, ts=G.ts.dex; G.users={}; G.ts.dex=0; await M.refreshDex(); assert.equal(G.ts.dex,0,'chưa có chủ thì chưa tính là đã chấm'); G.users=us; G.ts.dex=ts;
  ws.close(); console.log('2.4 ĐẠT');
}
// --- 2.4.1: đặt mức báo 0$ thì vẫn không được báo số dư đứng yên, token rác hay bụi
{ failFirst=false; const Q='0x'+'7d'.repeat(20), JUNK='0x'+'7e'.repeat(20); await M.command('/them '+Q+' VÍ KHÔNG',{}); console.log(await M.command('/min vitoi 0',{})); assert.equal(M.als.getStore().min.manual,0); M.drain();
  const s5=new M.Scanner('eth'), go=async()=>{for(let i=0;i<4;i++)try{return await s5.cycle();}catch{}}; await go(); M.drain(); const mine=()=>M.drain().map(x=>strip(x.text)).filter(x=>x.includes('VÍ KHÔNG'));
  let n=0; for(let i=0;i<4;i++){head+=3;await go();if(s5.fast)await s5.fast();n+=mine().length;} assert.equal(n,0,'đứng yên mà vẫn báo '+n+' tin');
  tx(9201,head+1,POOL,JUNK,0,[tr(JUNK,POOL,Q,5000,18)]); tx(9202,head+1,POOL,USDC,0,[tr(USDC,POOL,Q,0.001,6)]); head+=3; await go(); assert.deepEqual(mine(),[],'rác và bụi người khác gửi vào');
  setBal(Q,head+1,999.9999); head+=3; await go(); assert.deepEqual(mine(),[],'phí gas lẻ');
  tx(9203,head+1,Q,POOL,0,[tr(USDC,Q,POOL,2,6)]); head+=3; await go(); await M.sleep(200); let o=mine(); assert.equal(o.length,1,'2$ thật thì phải báo'); assert.match(o[0],/Đã gửi: 2\.00 USDC/);
  setBal(Q,head+1,998.9999); head+=3; await go(); await M.sleep(200); o=mine(); assert.equal(o.length,1); assert.match(o[0],/Đã gửi: 1\.00 ETH .*qua hợp đồng/); assert.doesNotMatch(o[0],/Giá: chưa có/);
  console.log('2.4.1 ĐẠT'); }
// --- 2.5: nút Cập nhật
{ const fs=await import('node:fs'), of=globalThis.fetch, cwd=process.cwd(), D='/tmp/wb-upd', V=M.VERSION, sum='ab'.repeat(32); fs.rmSync(D,{recursive:true,force:true}); fs.mkdirSync(D); process.chdir(D);
  const U=process.env.DATA_DIR+'/cap-nhat'; fs.rmSync(U,{force:true}); let man='99.0.0\n'+sum+'\nSửa <b>lỗi</b>'; globalThis.fetch=async(u,o)=>String(u).includes('ban-moi.txt')?new Response(man):of(u,o);
  const own=M.S.admin, me=M.als.getStore(); M.S.admin=me.id;
  assert.match((await M.updatePage('up')).t,/chưa cài phần cập nhật/); fs.writeFileSync('cap-nhat.sh','');
  M.S.admin=-1; assert.match((await M.updatePage('uq:'+sum.slice(0,16))).t,/Chỉ chủ bot/); assert(!fs.existsSync(U)); M.S.admin=me.id;
  assert.match((await M.updatePage('uq:'+sum.slice(0,16))).t,/đã cũ/); assert(!fs.existsSync(U),'chưa xem thì không cài được');
  man=V+'\n'+sum; assert.match((await M.updatePage('up')).t,/mới nhất/); man='1.0.0\n'+sum; assert.match((await M.updatePage('up')).t,/mới nhất/); man='9.9.9\nxyz'; assert.match((await M.updatePage('up')).t,/không đúng dạng/);
  man='99.0.0\n'+sum+'\nSửa <b>lỗi</b>'; let g=await M.updatePage('up'); assert.match(g.t,/CÓ BẢN MỚI 99\.0\.0/); assert(g.t.includes('&lt;b&gt;')); for(const r of g.k)for(const b of r)assert(Buffer.byteLength(b.callback_data)<=64);
  g=await M.updatePage(g.k[0][0].callback_data); assert.match(g.t,/Đang cài/); assert.equal(fs.readFileSync(U,'utf8'),sum); assert.match((await M.updatePage('up')).t,/Đang cập nhật/);
  assert.equal(M.updateResult(),null); fs.writeFileSync('ket-qua','111 xong 99.0.0\n'); assert.match(M.updateResult(),/Đã cập nhật/); assert.equal(M.updateResult(),null,'chỉ báo một lần'); fs.writeFileSync('ket-qua','112 tra-lai 99.0.0\n'); assert.match(M.updateResult(),/quay về/); fs.writeFileSync('ket-qua','113 loi sai-van-tay\n'); assert.match(M.updateResult(),/sai dấu vân tay/);
  assert.equal(JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))).version,V); M.S.admin=own; globalThis.fetch=of; process.chdir(cwd); fs.rmSync(U,{force:true}); console.log('2.5 ĐẠT'); }
// --- 2.5.1: máy chủ công cộng lỗi, chậm, giới hạn
{ const of=globalThis.fetch, name=u=>new URL(u).hostname; failFirst=false; let mode={}, seen={}; const Q='0x'+'8a'.repeat(20); S.paused=false; await M.command('/them '+Q+' VÍ BNB',{}); await M.command('/min vitoi 10',{}); M.drain();
  globalThis.fetch=async(u,q={})=>{ u=String(u); const b=q.body&&!u.includes('telegram')?JSON.parse(q.body):{}; if(!b.method||!/^https/.test(u)||u.includes('hyperliquid.xyz/info'))return of(u,q); const n=name(u), m=mode[n]||mode['*']; (seen[n]??={})[b.method]=(seen[n][b.method]||0)+1;
    if(m==='429')return new Response('x',{status:429}); if(m==='chet')throw new Error('fetch failed'); if(b.method==='eth_chainId')return J({result:'0x38'}); if(m==='cham'&&b.method==='eth_blockNumber')return J({result:hx(head-900)});
    if(n.startsWith('bsc-dataseed')&&b.method==='eth_getLogs')throw new Error('KHÔNG ĐƯỢC tra log ở máy lite'); if(b.method==='eth_getBlockByNumber'&&!b.params[1])return J({result:{transactions:[],timestamp:hx(Math.floor(1e9+Number(b.params[0])*0.4))}}); return of(u,q); };
  const mine=()=>M.drain().map(x=>strip(x.text)).filter(x=>x.includes('VÍ BNB')); let id=9300; const send=async(sc)=>{const i=++id; tx(i,head+1,Q,POOL,0,[tr(USDC,Q,POOL,100+i,6)]); head+=9; await sc.cycle(); return mine().length;};
  const mk=async()=>{const x=new M.Scanner('bsc'); await x.cycle(); M.drain(); return x;}; let b=await mk(); assert(Math.abs(b.rpc.bt-0.4)<0.01,'tự đo tốc độ block'); assert.equal(await send(b),1);
  mode={'bsc-rpc.publicnode.com':'429','bsc.drpc.org':'chet'}; assert.equal(await send(b),1,'hai máy cũ cùng hỏng thì vẫn báo ngay trong vòng đó');
  mode={'*':'429'}; await assert.rejects(b.cycle()); await assert.rejects(b.cycle()); assert(b.rpc.eps.every(e=>e.until<=Date.now()+121000),'nghỉ tối đa 2 phút'); mode={}; assert.equal(await send(b),1,'mạng hồi là chạy lại ngay, không phải chờ hết giờ nghỉ');
  mode={}; b=await mk(); mode={'bsc-rpc.publicnode.com':'cham'}; assert.equal(await send(b),1,'máy tụt lại phía sau không được làm bot tưởng yên ắng'); assert.equal(b.skipped,0);
  seen={}; mode={}; for(let i=0;i<8;i++){head+=2;await b.fast();} const used=Object.keys(seen).length; assert(used>=5,'việc nhẹ phải chia đều: '+used); assert(Math.max(...Object.values(seen).map(x=>x.eth_call||0))<=4);
  // số dư cũ đã bị máy chủ xoá: vẫn phải báo theo số dư
  setBal(Q,head+1,900); const g=globalThis.fetch, lo=head; head+=30; globalThis.fetch=async(u,q={})=>{const z=q.body&&!String(u).includes('telegram')?JSON.parse(q.body):{}; if(z.method==='eth_call'&&Number(z.params[1])<head-3)return J({error:{code:-32000,message:'missing trie node'}}); return g(u,q);};
  await b.fast(); await new Promise(r=>setTimeout(r,16000)); const o=mine(); assert.equal(o.length,1); assert.match(o[0],/Đã gửi: 100\.00 BNB .*theo số dư ví/); globalThis.fetch=of; console.log('2.5.1 ĐẠT'); }
// --- 2.6: tắt tất cả thông báo khi vắng mặt
{ const u=M.als.getStore(); u.paused=false; M.drain(); assert.equal(M.menu().k[0][0].callback_data,'aw:1'); const W1=Object.keys(u.manual)[0]; assert(W1); u.cfg[W1]={...(u.cfg[W1]||{}),fav:true};
  M.alert('đang chờ gửi',5); let p=M.press('aw:1'); assert.equal(p[0],'main'); assert.equal(M.drain().length,0,'tin đang chờ cũng không được gửi nữa'); assert.match(M.menu().t,/ĐANG TẮT THÔNG BÁO/); assert.equal(M.menu().k[0][0].callback_data,'aw:0');
  for(let i=1;i<=30;i++)M.alert('<b><a href="https://x/address/1">VÍ '+i+'</a></b> · BNB\nĐã gửi: '+i+' USDT\n\nGiá: 1\n<a href="https://bscscan.com/tx/0x'+i+'">Tx hash</a>',i); M.alert('⭐ ưa thích\nVÍ RUỘT',1,W1); assert.equal(M.drain().length,0,'ví ưa thích cũng phải im');
  M.press('aw:1'); assert.equal(u.away.n,32,'bấm lại không mất tin đã giữ'); const u2=JSON.parse(JSON.stringify(u.away)); assert.equal(u2.top.length,10); assert(u2.top.every(x=>Number.isFinite(x.v)));
  p=M.press('aw:0'); assert.equal(p[2],true); assert.match(p[0].t,/có <b>32<\/b> tin/); assert(p[0].t.includes('VÍ 30')&&!p[0].t.includes('VÍ 5<')&&p[0].t.includes('/tx/0x30')); assert(strip(p[0].t).length<4096); assert.equal((p[0].t.match(/<a /g)||[]).length,(p[0].t.match(/<\/a>/g)||[]).length);
  M.alert('tin mới',5); assert.equal(M.drain().length,1,'bật lại thì báo bình thường'); await M.command('/tat',{}); M.alert('x',1); assert.equal(M.drain().length,0); assert.match((await M.command('/bat',{})).t,/có <b>1<\/b> tin/); await M.command('/tat',{}); assert.match((await M.command('/bat',{})).t,/không có tin nào/); assert.equal(M.press('aw:0')[0],'main');
  const v=M.newUser(77,'Khách'); await M.command('/tat',{}); M.als.run(v,()=>M.alert('cho khách',1)); assert.equal(M.drain().length,1,'mỗi người một công tắc'); await M.command('/bat',{}); M.removeUser(77); console.log('2.6 ĐẠT'); }
// --- 2.7: gửi ngay, điền sau; ví tự thêm đi trước
{ const u=M.als.getStore(), of=globalThis.fetch, wait=ms=>new Promise(r=>setTimeout(r,ms)); u.manual={}; u.cfg={}; u.min.manual=10; u.paused=false; const Q='0x'+'9b'.repeat(20), P2='0x'+'9c'.repeat(20); await M.command('/them '+Q+' VÍ GẤP',{}); M.drain();
  M.alert('smart 1',1e9); M.alert('smart 2',1e9); M.alert('gấp 1',5,Q); M.alert('gấp 2',5,Q); assert.deepEqual(M.drain().map(x=>x.text),['gấp 1','gấp 2','smart 1','smart 2']);
  globalThis.fetch=async(x,q={})=>{ if(String(x).includes('blockscout')&&String(x).toLowerCase().includes(P2)){await wait(900);return J({metadata:{tags:[{name:'Binance Deposit'}]}});} return of(x,q); };
  failFirst=false; const s7=new M.Scanner('eth'); await s7.cycle(); M.drain(); s7.rpc.err=''; tx(9700,head+1,Q,P2,0,[tr(USDC,Q,P2,350,6)]); head+=3; const t0=Date.now(); await s7.tx(Q,h(9700),s7.ep); let o; while(!(o=M.drain()).length)await wait(10); const ms=Date.now()-t0; assert(ms<800,'không được chờ nhãn: '+ms); assert.equal(o.length,1); assert(!/Binance/.test(o[0].text)&&/350\.00/.test(o[0].text)); const l=(await Promise.all(o[0].later)).filter(Boolean).at(-1); assert.match(strip(l),/Đến: Binance Deposit 🏦/); assert(!l.includes('⏳'));
  // hai đường nghe cùng báo một giao dịch: chỉ một tin
  tx(9701,head+1,Q,POOL,0,[tr(USDC,Q,POOL,360,6)]); head+=3; const j={h:h(9701),a:Q,l:[[USDC,360000000n]]}; await Promise.all([s7.handle([{...j}],s7.ep,0,true),s7.handle([{...j}],s7.ep,0,true)]); await wait(1200); assert.equal(M.drain().length,1); await s7.cycle(); await wait(300); assert.equal(M.drain().length,0); globalThis.fetch=of; console.log('2.7 ĐẠT'); }
// --- 3.0: tám tính năng mới
{ const of=globalThis.fetch, wait=ms=>new Promise(r=>setTimeout(r,ms)), ad=x=>'0x'+x.repeat(20), last=async x=>strip((await Promise.all(x.later)).filter(Boolean).at(-1)||x.text), pull=async(ms=300)=>{await wait(ms);const o=M.drain();return Promise.all(o.map(async x=>({t:await last(x),raw:x,uid:x.uid})));};
  failFirst=false; for(const k of Object.keys(G.users))if(+k!==1)M.removeUser(k); const u=G.users[1]; M.als.enterWith(u); G.admin=1; Object.assign(u,{paused:false,away:null,manual:{},cfg:{},muted:{},hidden:{},chainsOff:[],fx:{},chat:null}); u.min={hl:1e5,smart:1e4,proj:5e4,manual:10}; G.buyBots=[]; for(const k in G.tr)delete G.tr[k];
  const X=['21','22','23','24','25'].map(ad), MEME=ad('31'), TOK2=ad('32'), DEP=ad('41'), NEWW=ad('42'), BIN='0x8894e0a0c962cb723c1976a4421c95949be2d4e3', UP='0x390de26d772d2e2005c6d1d24afc902bae37a4bb'; PX[MEME]=['MEME',0.5,18]; PX[TOK2]=['TOKB',2,18]; const PXS={};
  let gp={}, meta={}, gpHit=0, logsBy=null, code='0x', nonce=2; const SOLM='DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  let solTx={}, solSigs={};
  globalThis.fetch=async(url,q={})=>{ url=String(url); const b=q.body&&!url.includes('telegram')?JSON.parse(q.body):{};
    if(url.includes('gopluslabs')){gpHit++;const a=url.split('contract_addresses=')[1];if(!gp[a])return J({code:1,result:{}});return J({code:1,result:{[a]:gp[a]}});}
    if(url.includes('metadata.services')){const a=/addresses=(0x\w+)/.exec(url)[1];return J({addresses:meta[a]?{[a]:{tags:meta[a]}}:{}});}
    if(url.includes('upbit.com')||url.includes('bithumb.com'))return J(Array.from({length:120},(_,i)=>({market:'KRW-L'+i})).concat(url.includes('bithumb')?[{market:'KRW-TOKB'}]:[],[{market:'KRW-PEPE'}]));
    if(url.includes('dexscreener')&&url.includes('/solana/'))return J(url.split('/').pop().split(',').filter(a=>a===SOLM).map(a=>({baseToken:{address:a,symbol:'Bonk'},quoteToken:{address:'x'},priceUsd:'0.00002',priceNative:'1',liquidity:{usd:5e6},fdv:1.8e9,volume:{h24:3e6}})));
    if(/solana-rpc|mainnet-beta|solana\.drpc|solana\.api/.test(url)){const R=r=>J({jsonrpc:'2.0',id:1,result:r}); if(b.method==='getTransaction'){const x=solTx[b.params[0]];if(x&&x.miss-->0)return R(null);return R(x?.r||null);} if(b.method==='getSignaturesForAddress'){const l=solSigs[b.params[0]]||[],i=l.findIndex(z=>z.signature===b.params[1].until);return R(i<0?l.slice(0,25):l.slice(0,i));} if(b.method==='getTokenAccountsByOwner')return R({value:[]}); return R('ok');}
    if(b.method==='eth_getLogs'&&typeof b.params[0].topics[1]==='string'&&Number(b.params[0].toBlock)-Number(b.params[0].fromBlock)>50){if(Number(b.params[0].toBlock)-Number(b.params[0].fromBlock)>9500)return J({error:{code:-32000,message:'range too large'}});return J({result:Object.values(txs).flatMap(x=>x.logs).filter(l=>l.topics[0]===T&&l.topics[1]===b.params[0].topics[1])});}
    if(b.method==='eth_getCode')return J({result:code}); if(b.method==='eth_getTransactionCount')return J({result:hx(nonce)}); if(b.type==='portfolio')return J([['week',{pnlHistory:[[1,'0'],[2,'12000']]}],['month',{pnlHistory:[[1,'0'],[2,'-3000']]}]]);
    if(url.includes('llama')&&url.includes('solana:'))return J({coins:Object.fromEntries(url.split('current/')[1].split(',').filter(k=>k.includes('EPjFW')).map(k=>[k,{price:1,symbol:'USDC',decimals:6,confidence:.99}]))}); return of(url,q); };
  for(const [i,a] of X.entries())await M.command('/them '+a+' Cá '+(i+1),{}); M.drain(); const sc=new M.Scanner('eth'); M.scanners.eth=sc; await sc.cycle(); await sc.cycle(); M.drain(); let id=20000; head+=2000; await sc.cycle(); const go=async(...a)=>{const i=++id;tx(i,head+1,...a);head+=3;for(let k=0;k<3;k++)try{await sc.cycle();break;}catch{}return i;};
  // 1 + 3: ba ví cùng mua, kèm an toàn coin
  const buy=(a,usd,t=MEME,p=.5)=>go(a,POOL,0,[tr(USDC,a,POOL,usd,6),tr(t,POOL,a,usd/p,18)]); gp[MEME]={is_honeypot:'1',buy_tax:'0.03',sell_tax:'0.25',is_open_source:'1',is_mintable:'1',owner_address:ad('99'),holders:[{address:ad('77'),percent:'0.55',is_contract:0,is_locked:0},{address:ad('78'),percent:'0.3',is_contract:1}]};
  await buy(X[0],5000); let o=await pull(); assert.equal(o.length,1); assert.match(o[0].t,/An toàn: ⛔ KHÔNG BÁN RA ĐƯỢC, thuế mua 3%, bán 25%/); assert(!/CÙNG MUA/.test(o[0].t)); console.log('\n'+o[0].t); await buy(X[1],3000); o=await pull(); assert(!o.some(x=>/CÙNG MUA/.test(x.t))); await buy(X[1],2000); o=await pull(); assert(!o.some(x=>/CÙNG MUA/.test(x.t)),'một ví mua hai lần vẫn là một ví');
  await buy(X[2],7000); o=await pull(); let c=o.find(x=>/CÙNG MUA/.test(x.t)); assert(c); assert.match(c.t,/3 VÍ CÙNG MUA MEME[\s\S]*tổng \$17\.0K[\s\S]*Cá 3: \$7\.0K[\s\S]*An toàn: ⛔/); console.log('\n'+c.t+'\n'); await buy(X[3],6000); o=await pull(); assert(!o.some(x=>/CÙNG MUA/.test(x.t)),'thêm một ví chưa nhắc lại');
  assert.equal(gpHit,1,'an toàn coin chỉ hỏi một lần');
  assert.match(M.judge({trust_list:'1',is_mintable:'1',owner_address:'0x1'}),/^✅/); assert.match(M.judge({is_open_source:'0'}),/⚠️ mã nguồn đóng/); assert.match(M.judge({buy_tax:'0',sell_tax:'0',holders:[{address:ad('01'),percent:'0.02',is_contract:0,is_locked:0}]}),/^✅ .*thuế mua 0%, bán 0%, 10 ví lớn giữ 2%/); assert.match(M.judgeSol({mintable:{status:'1'},freezable:{status:'1'}}),/^⛔ chủ đóng băng được ví, chủ in thêm được/); assert.match(M.judgeSol({trusted_token:1,mintable:{status:'1'}}),/^✅/);
  // ví smart money mua dưới mức báo vẫn được đếm
  M.setLists?.(); G.lists.dex=[ad('51'),ad('52'),ad('53')].map((a,i)=>({a,label:'DEX Smart #'+(i+1),info:''})); M.rebuildAll(); for(const a of [ad('51'),ad('52'),ad('53')])await buy(a,2000,TOK2,2); o=await pull(); assert.equal(o.length,1,'chỉ có tin gộp, không có ba tin lẻ dưới 10K'); assert.match(o[0].t,/3 VÍ CÙNG MUA TOKB/); G.lists.dex=[]; M.rebuildAll();
  // 2: nhãn sàn: có sẵn, và học từ đường tiền đi
  const Dd=ad('43'); meta[Dd]=[{tagType:'generic',name:'DEPOSIT ADDRESS',meta:'{"info":["Binance Deposit Address"]}'},{tagType:'protocol',name:'Binance'}]; await go(X[0],USDC,0,[tr(USDC,X[0],Dd,350,6)],'0xa9059cbb'); o=await pull(); assert.match(o[0].t,/Đã gửi: 350\.00 USDC \(~\$350\) Đến: Binance Deposit 🏦/);
  await go(X[0],USDC,0,[tr(USDC,X[0],DEP,360,6)],'0xa9059cbb'); M.drain.length; await wait(300); const w1=M.drain(); assert.equal(w1.length,1); assert(!/Binance/.test(w1[0].text)); await go(DEP,USDC,0,[tr(USDC,DEP,BIN,360,6)]); const fixed=await w1[0].slow; assert.match(strip(fixed),/360\.00 USDC .*Đến: Binance Deposit 🏦/,'nhận ra sau thì sửa vào tin cũ'); assert.equal(G.lab[DEP],'Binance Deposit'); await go(X[1],USDC,0,[tr(USDC,X[1],DEP,20,6)],'0xa9059cbb'); o=await pull(); assert.match(o[0].t,/Đến: Binance Deposit/);
  assert.equal(await M.sendsTo(sc,X[0]),'','ví thường gửi nhiều nơi không phải địa chỉ nạp'); assert.equal(M.tagName([{tagType:'name',name:'Upbit: Hot Wallet',ordinal:10},{tagType:'generic',name:'DEPOSIT ADDRESS'},{tagType:'generic',name:'HOT WALLET'}]),'Upbit: Hot Wallet');
  // 5: ví phụ
  M.drain(); assert.equal(await M.suggest(sc,X[0],NEWW,1500,'USDC',10),0,'dưới 2000$ thì thôi'); assert.equal(await M.suggest(sc,X[0],NEWW,50000,'USDC',10),1); o=M.drain(); assert.match(strip(o[0].text),/VÍ PHỤ MỚI\?\nCá 1 vừa gửi \$50\.0K USDC/); assert.equal(o[0].kb[0][0].callback_data,'nf:'+NEWW); assert.equal(await M.suggest(sc,X[0],NEWW,50000,'USDC',10),0,'không hỏi lại'); let p=M.press('nf:'+NEWW); assert.match(p[0].t,/Ví phụ của Cá 1/); assert(u.manual[NEWW]);
  code='0x6001'; assert.equal(await M.suggest(sc,X[0],ad('44'),50000,'USDC',10),0,'hợp đồng'); code='0x'; nonce=500; assert.equal(await M.suggest(sc,X[0],ad('45'),50000,'USDC',10),0,'ví cũ'); nonce=1; assert.equal(await M.suggest(sc,X[0],DEP,50000,'USDC',10),0,'địa chỉ nạp sàn'); assert.match(M.press('nx:'+ad('46'))[0].t,/bỏ qua/);
  // 4: chấm điểm
  M.drain(); PX[MEME]=['MEME',1,18]; for(const k of ['41','42','43','44','45','46'])PX[ad('6'+k[1])]=['T'+k,1,18]; const T0=Date.now(), S1=X[4]; G.tr[S1]=[]; for(let i=0;i<6;i++)G.tr[S1].push([T0-(i+1)*864e5*(i<3?1:4),'eth',ad('6'+(i+1)),'T'+i,1,1000,1000],[T0-1000,'eth',ad('6'+(i+1)),'T'+i,-1,i<4?1500:400,1000]); let s=await M.dexScore(S1,30); assert.equal(s.n,6); assert.equal(s.win,4); assert.equal(Math.round(s.pnl),4*500-2*600); s=await M.dexScore(S1,7); assert.equal(s.n,3);
  let pg=await M.scorePage(S1); assert.match(strip(pg.t),/🟢 Mua bán coin trên DEX: Đang làm tốt/); assert.match(strip(pg.t),/30 ngày: 🟢 \+\$800 · thắng 67% \(4\/6\)/); assert.match(strip(pg.t),/Hyperliquid/); console.log('\n'+strip(pg.t)); pg=await M.rankPage(); assert.match(strip(pg.t),/1\. ⚪? ?.*Cá/); console.log('\n'+strip(pg.t)); assert(pg.k.flat().every(b=>Buffer.byteLength(b.callback_data)<=64)); assert.deepEqual(M.grade({n:3,pnl:9,win:3})[0],'⚪'); assert.deepEqual(M.grade({n:10,pnl:-9,win:2})[0],'🔴');
  // 6: tổng kết
  let d=strip(M.dailyText()); assert.match(d,/Mua nhiều nhất trên DEX\n• MEME \(ETH\): 4 ví/); assert(d.length<4096); console.log('\n'+d); const at21=Date.parse('2026-12-25T14:05:00Z'); assert.equal(M.dailyTick(at21-36e5),0,'20 giờ chưa gửi'); assert.equal(M.dailyTick(at21),1); assert.equal(M.dailyTick(at21+6e4),0,'mỗi ngày một lần'); assert.equal(M.drain().length,1); assert.equal(M.dailyTick(at21+864e5),1); M.drain();
  // 7: coin lạ vào ví sàn Hàn
  const L=(t,f,to,amt)=>({address:t,topics:[T,pad(f),pad(to)],data:'0x'+w(BigInt(Math.round(amt*1e6))*10n**12n),transactionHash:h(++id)}); assert.equal(await M.krCheck(sc,[L(TOK2,ad('71'),UP,1000),L(PEPE,ad('71'),UP,1e9),L(USDC,ad('71'),UP,1e6),L(TOK2,BIN,ad('72'),1e6)]),1); o=await pull(); assert.equal(o.length,1); assert.match(o[0].t,/COIN LẠ VÀO VÍ UPBIT: TOKB[\s\S]*Upbit chưa có TOKB, nhưng Bithumb đã có/); console.log('\n'+o[0].t); assert.equal(await M.krCheck(sc,[L(TOK2,ad('71'),UP,5000)]),0,'7 ngày mới nhắc lại'); assert.equal(await M.krCheck(sc,[L(MEME,ad('71'),UP,3)]),0,'quá nhỏ');
  // tắt từng tính năng
  for(const k of ['cluster','safe','follow','daily','kr']){assert.match(M.press('fx:'+k)[0].t,/TÍNH NĂNG/);assert.equal(u.fx[k],false);} assert.equal(await M.krCheck(sc,[L(MEME,ad('71'),UP,3000)]),1); assert.equal(M.drain().length,0); for(const k of ['cluster','safe','follow','daily','kr'])M.press('fx:'+k); M.press('fn:+'); assert.equal(u.fx.clusterN,4); M.press('fn:-');
  // 8: Solana
  const SW='7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2', SP='GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ', US='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', BINS='9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', sg=i=>(String(i).replace(/0/g,'9')+'5'.repeat(88)).slice(0,88); assert(M.isSol(SW)&&!M.isSol(SW.toLowerCase()+'l')&&!M.isSol('0x'+'a1'.repeat(20)));
  let r0=await M.command(SW+' Cá Solana',{}); assert.match(r0.t,/Đã thêm/); assert(u.manual[SW],'giữ nguyên chữ hoa thường'); assert(r0.t.includes('solscan.io/account/'+SW)&&!r0.t.includes('etherscan')); for(const b of [...r0.k,...M.netPage(SW).k,...M.filterPage(SW).k].flat())assert(Buffer.byteLength(b.callback_data)<=64); assert(!M.walletsOn('eth').has(SW)&&M.walletsOn('sol').has(SW)&&!M.walletsOn('sol').has(X[0])); assert(M.looksSecret(sg(1))); assert.match((await M.command('/start w_'+SW,{})).t,/Cá Solana/); assert(M.exportCsv().includes(SW)); assert.equal(M.parseWallets('https://solscan.io/account/'+SW).size,1);
  const tb=(o,m,a,dec)=>({owner:o,mint:m,uiTokenAmount:{amount:String(Math.round(a*10**dec)),decimals:dec}}), mk=(sig,keys,pre,post,pt,qt,miss=0)=>{solTx[sig]={miss,r:{blockTime:Math.floor(Date.now()/1000)-1,transaction:{message:{accountKeys:keys.map((k,i)=>({pubkey:k,signer:i===0}))}},meta:{err:null,fee:5000,preBalances:pre.map(x=>Math.round(x*1e9)),postBalances:post.map(x=>Math.round(x*1e9)),preTokenBalances:pt,postTokenBalances:qt}}};};
  const ss=new M.SolScanner(); M.scanners.sol=ss; await ss.poll(SW); M.drain(); const add=(sig,...a)=>{mk(sig,...a);(solSigs[SW]??=[]).unshift({signature:sig,err:null,blockTime:Math.floor(Date.now()/1000)});};
  gp[SOLM]={mintable:{status:'0'},freezable:{status:'0'},holders:[{account:SP,percent:'0.1',is_locked:0}]}; add(sg(11),[SW,SP],[10,0],[7.499995,2.5],[tb(SP,SOLM,1e9,5)],[tb(SW,SOLM,5e8,5),tb(SP,SOLM,5e8,5)],1); await ss.poll(SW); o=await pull(); assert.equal(o.length,1); assert.match(o[0].t,/Cá Solana · SOL[\s\S]*Đã mua: 500\.00M Bonk .*bằng 2\.50 SOL/); assert.match(o[0].t,/An toàn: ✅/); assert.match(o[0].t,/Jupiter/); assert(o[0].raw.text.includes('solscan.io/tx/'+sg(11))); console.log('\n'+o[0].t); await ss.poll(SW); assert.equal((await pull()).length,0,'không báo lặp'); assert(G.tr[SW]?.some(x=>x[1]==='sol'&&x[2]===SOLM));
  add(sg(12),[SW,SP],[5,1],[4.999995,1],[tb(SW,US,1000,6),tb(BINS,US,0,6)],[tb(SW,US,650,6),tb(BINS,US,350,6)]); await ss.poll(SW); o=await pull(); assert.match(o[0].t,/Đã gửi: 350\.00 USDC \(~\$350\) Đến: Sàn Binance 🏦/); add(sg(13),[SP,SW],[9,1],[6.999995,3],[],[]); await ss.poll(SW); o=await pull(); assert.match(o[0].t,/Đã nhận: 2\.00 SOL .*Từ: GThU/); solTx[sg(14)]=null; mk(sg(14),[SP,SW],[9,1],[8.99,1],[],[tb(SW,sg(3).slice(0,43),1e6,6)]); solSigs[SW].unshift({signature:sg(14),blockTime:Date.now()/1000}); await ss.poll(SW); assert.equal((await pull()).length,0,'token rác');
  // Solana nghe trực tiếp
  let sw=null,n=0; const subs={}; globalThis.WebSocket=class{constructor(x){assert.match(x,/^wss:/);sw=this;setTimeout(()=>this.onopen?.(),5);}send(m){const j=JSON.parse(m);let result='ok';if(j.method==='logsSubscribe'){result=++n;subs[n]=j.params[0].mentions[0];}setTimeout(()=>this.onmessage?.({data:JSON.stringify({id:j.id,result})}),2);}close(){this.onclose?.();}}; ss.run(); await wait(400); assert.equal(ss.live.up,1); assert(Object.values(subs).includes(SW)); mk(sg(15),[SW,SP],[5,1],[3.999995,2],[],[],2); const t0=Date.now(); sw.onmessage({data:JSON.stringify({method:'logsNotification',params:{subscription:+Object.keys(subs).find(k=>subs[k]===SW),result:{value:{signature:sg(15),err:null}}}})}); let z; while(!(z=M.drain()).length&&Date.now()-t0<5000)await wait(20); assert.equal(z.length,1); console.log('Solana báo sau',Date.now()-t0,'ms'); assert.match(strip(z[0].text),/Đã gửi: 1\.00 SOL/); sw.close(); for(const pgx of ['main','fx','st','ch']){const m=M.menu(pgx);assert(m.t.length<4096);for(const b of m.k.flat())assert(Buffer.byteLength(b.callback_data)<=64&&b.text);}
  { const B2='CuieVDEDtLo7FypA9SbLM9saXFdb1dsshEkyErMqkRQq', s9=new M.SolScanner(); G.lists.dex=[{a:B2,label:'DEX Smart #1',info:''}]; M.rebuildAll(); assert(s9.want().includes(B2)); for(let i=0;i<30;i++)s9.noisy.get(B2)||await (mk(sg(700+i),[SP,SW],[1,1],[1,1],[],[]),s9.tx(B2,sg(700+i))); assert(!s9.want().includes(B2)&&s9.want().includes(SW),'ví bot dày đặc phải nghỉ'); G.lists.dex=[]; M.rebuildAll(); }
  // Hyperliquid: cụm mở long
  M.drain(); for(let i=0;i<4;i++)M.cluster({a:ad('8'+i),label:'HL '+i,g:['hl']},{key:'hlLONGkPEPE',ck:'hl',coin:'kPEPE',sym:'kPEPE',usd:2e5,h:'',hl:'LONG'}); o=await pull(); assert.equal(o.length,1); assert.match(o[0].t,/4 VÍ CÙNG MỞ LONG kPEPE · Hyperliquid/); for(let i=0;i<6;i++)M.cluster({a:ad('8'+i),label:'HL '+i,g:['hl']},{key:'hlLONGBTC',ck:'hl',coin:'BTC',sym:'BTC',usd:2e5,h:'',hl:'LONG'}); assert.equal((await pull()).length,0,'BTC đòi nhiều ví hơn');
  assert.equal(sc.lost,0); globalThis.fetch=of; console.log('3.0 ĐẠT'); }
// --- 3.1: chủ bot tắt Hyperliquid cho mọi người
{ const H1='0x'+'d1'.repeat(20), H2='0x'+'d2'.repeat(20); for(const w of ['day','week','month','allTime'])G.lists.hl[w]=[{a:H1,name:'',pnl:9e6,vol:1e7,roi:1,av:1e7}]; const o=G.users[1], v=M.newUser(88,'Khách'); for(const u of [o,v]){u.paused=false;u.away=null;u.chainsOff=[];u.groups.hl=true;M.als.run(u,()=>M.command('/them '+H2+' Cá riêng',{}));} M.rebuildAll(); M.drain();
  assert(M.walletsOn('hl').has(H2)); const top=M.walletsOn('eth').has(H1); let r=M.als.run(v,()=>M.press('hx:0')); assert.match(r[1],/Chỉ chủ bot/); assert.equal(G.hlOff,false); assert(!M.als.run(v,()=>M.menu('cd')).k.flat().some(b=>/^hx/.test(b.callback_data)));
  M.als.run(o,()=>M.press('hx:0')); assert.equal(G.hlOff,true); assert(!M.walletsOn('hl').has(H1)&&!M.walletsOn('eth').has(H1),'ví top tắt với mọi người'); assert(M.walletsOn('hl').has(H2),'ví tự thêm vẫn báo trên Hyperliquid'); assert.match(M.als.run(v,()=>M.press('g:hl'))[1],/Chủ bot đang tắt/); assert(M.walletsOn('eth').has(H2),'ví tự thêm vẫn chạy trên mạng khác'); M.onTrade({coin:'BTC',side:'B',px:'100000',sz:'100',time:Date.now(),hash:'0x'+'1'.repeat(64),users:[H1,'0x'+'d3'.repeat(20)]}); await M.hlFlush(); assert.equal(M.drain().length,0); for(const u of [o,v]){const m=M.als.run(u,()=>M.menu());assert.match(m.t,/Top Hyperliquid: tắt cho cả bot/);assert.match(M.als.run(u,()=>M.menu('st')).t,/Top Hyperliquid: ⬜ tắt cho cả bot/);}
  assert.equal(M.als.run(o,()=>M.menu('cd')).k.flat().find(b=>/^hx/.test(b.callback_data)).callback_data,'hx:1'); M.als.run(o,()=>M.press('hx:1')); assert(M.walletsOn('hl').has(H1)); assert.equal(M.walletsOn('eth').has(H1),top,'bật lại thì danh sách cũ quay về'); M.removeUser(88); console.log('3.1 ĐẠT'); }
// --- 3.2: ví MM: thanh khoản, quyền mua, theo đường đi của coin
{ const of=globalThis.fetch, AIN='0x'+'a7'.repeat(20), O2='0x'+'07'.repeat(20), O9='0x'+'09'.repeat(20), PAIR='0x'+'b7'.repeat(20), SPAM='0x'+'5b'.repeat(20), D1='0xd4b69e8d62c880e9dd55d419d5e07435c3538342', DN='0x78'+'c6'.repeat(19), WM='0xdbf5e9c5206d0db70a90108bf936da60221dc080', OWN='0x'+'f2'.repeat(20), ad=x=>'0x'+x.repeat(20), opts={}, bals={}; let futOn=true, id=9e6;
  const s18=n=>'0x'+w(BigInt(Math.round(n*1e6))*10n**12n), info=(u,q,strike,exp)=>'0x'+[BigInt(u),BigInt(exp),BigInt(q),0n,10n**24n,BigInt(Math.round(strike*1e6)),0n,1n,0n,0n,0n].map(w).join('');
  PX[AIN]=['AIN',0.0632,18]; for(const x of [O2,O9])opts[x]=info(AIN,USDC,x===O2?0.05421:0.1,Math.floor(Date.now()/1000)+30*86400);
  globalThis.fetch=async(u,o={})=>{ u=String(u); const b=o.body&&typeof o.body==='string'?JSON.parse(o.body):null;
    if(u.includes('fapi.binance.com')){ if(!futOn)return J({code:-1121},400); if(!u.includes('AINUSDT'))return J({code:-1121},400); return u.includes('premiumIndex')?J({markPrice:'0.064',lastFundingRate:'-0.0021'}):J(Array.from({length:25},(_,i)=>({sumOpenInterest:String(100+i*2),sumOpenInterestValue:'12330000'}))); }
    if(u.includes('api.bybit.com'))return J({result:{list:u.includes('=AINUSDT')?[{lastPrice:'9.9',fundingRate:'0',openInterestValue:'5'}]:[]}});
    if(b?.method==='eth_call'&&b.params[0].to){ const to=b.params[0].to.toLowerCase(), d=b.params[0].data, R=r=>J({jsonrpc:'2.0',id:1,result:r});
      if(d==='0x2844e1e0')return opts[to]?R(opts[to]):J({error:{code:3,message:'execution reverted'}}); if(d==='0x18160ddd')return R(s18(1.2e6)); if(d.startsWith('0x70a08231'))return R(s18(bals['0x'+d.slice(-40)]||0));
      if(d==='0x95d89b41')return R('0x'+w(32)+w(2)+Buffer.from(to===O2?'O2':'O9').toString('hex').padEnd(64,'0')); }
    return of(u,o); };
  for(const u of M.S.users?Object.values(G.users):[])u.paused=true; const u=M.newUser(320,'MM'); M.als.enterWith(u); u.fx={...NOFX}; G.admin=320; G.hlOff=true; for(const g of ['hl','dex','proj','founder'])u.groups[g]=false; M.rebuildAll();
  assert(M.walletsOn('bsc').has(D1)&&M.walletsOn('bsc').has(WM)); assert(!M.walletsOn('hl').has(D1),'ví MM không nghe Hyperliquid'); assert(M.walletsOn('eth').has('0x4f3a120e72c76c22ae802d129f599bfdbc31cb81')&&!M.walletsOn('op').has('0x4f3a120e72c76c22ae802d129f599bfdbc31cb81'));
  let r=await M.command('/mm '+DN+' DWF Labs AIN',{}); assert.match(strip(r.t),/Đã thêm 1 ví MM[\s\S]*DWF Labs: 5 ví[\s\S]*Wintermute: 7 ví[\s\S]*Jump Trading: 8 ví[\s\S]*GSR: 1 ví[\s\S]*Cumberland: 2 ví[\s\S]*Amber Group: 10 ví/); assert.match(strip((await M.command('/mm '+D1,{})).t),/1 ví đã có sẵn/);
  const sc=new M.Scanner('eth'); M.scanners.eth=sc; await sc.cycle(); head+=5; await sc.cycle(); M.drain();
  const go=async(from,to,logs,input='0x')=>{tx(++id,head+1,from,to,0,logs,input); head+=3; await sc.cycle(); await M.sleep(350); return Promise.all(M.drain().map(async x=>{const l=(await Promise.all(x.later)).filter(Boolean); return strip(l.at(-1)||x.text);}));};
  const ev=(ad,topic,data)=>({address:ad,topics:[topic,pad(DN),pad(DN)],data});
  // mua bán thường của ví MM: không báo, nhưng nhớ
  let m=await go(DN,POOL,[tr(USDC,DN,POOL,60000,6),tr(AIN,POOL,DN,950000,18)]); assert.equal(m.length,0,'MM mua thường thì im lặng');
  // đúng giao dịch trong ảnh của chủ bot
  m=await go(DN,OWN,[tr(O2,DN,Z,844678,18),tr(AIN,O2,DN,844678,18),tr(USDC,DN,OWN,45789.99,6)]); assert.equal(m.length,1); console.log('\n'+m[0]+'\n');
  assert.match(m[0],/🎯 THỰC HIỆN QUYỀN MUA AIN · \$53\.4K/); assert.match(m[0],/Nhận 844,678\.00 AIN, trả 45,789\.99 USDC/); assert.match(m[0],/Giá mua theo quyền: \$0\.05421, thị trường \$0\.0632/); assert.match(m[0],/Rẻ hơn 14%, lời khoảng \$7\.\dK/); assert.match(m[0],/Hạn quyền: .* còn 1\.20M quyền chưa dùng/); assert.match(m[0],/Futures Binance: OI \$12\.\d+M \(24h \+48%\).*funding -0\.210%/); assert.match(m[0],/mua DEX \$60\.0K/); assert.match(m[0],/Cần để ý: đã mua \$60\.0K trên DEX trong 24 giờ trước/); assert.match(m[0],/Giá:[\s\S]*FDV:[\s\S]*KL 24h:[\s\S]*Buy:[\s\S]*TXID:/);
  // rồi nạp lên sàn: coin đang theo nên báo tiếp
  m=await go(DN,AIN,[tr(AIN,DN,CEX,800000,18)],'0xa9059cbb'); assert.equal(m.length,1); assert.match(m[0],/NẠP LÊN SÀN AIN/); assert.match(m[0],/nạp coin lên sàn 1 phút sau khi thực hiện quyền mua/); console.log(m[0]+'\n');
  m=await go(DN,PEPE,[tr(PEPE,DN,CEX,2e9,18)],'0xa9059cbb'); assert.equal(m.length,0,'coin khác nạp sàn thì không báo'); m=await go(WM,AIN,[tr(AIN,WM,CEX,800000,18)],'0xa9059cbb'); assert.equal(m.length,0,'hãng khác không tính chung');
  // mượn, trả
  m=await go(DN,OWN,[tr(O2,DN,Z,400000,18),tr(AIN,O2,DN,400000,18),tr(USDC,DN,O2,21684,6)]); assert.match(m[0],/🤝 MƯỢN COIN TỪ ESCROW: AIN[\s\S]*thế chấp 21,684\.00 USDC/); m=await go(DN,OWN,[tr(O2,Z,DN,400000,18),tr(AIN,DN,O2,400000,18),tr(USDC,O2,DN,21684,6)]); assert.match(m[0],/↩️ TRẢ COIN ĐÃ MƯỢN/);
  // được cấp quyền mua: người khác gửi, token không có giá; token rác và escrow rỗng thì bỏ
  bals[O9]=3e6; m=await go(OWN,O9,[tr(AIN,OWN,O9,3e6,18),tr(O9,Z,DN,3e6,18)]); assert.equal(m.length,1); assert.match(m[0],/📝 ĐƯỢC CẤP QUYỀN MUA AIN[\s\S]*giá phải tăng 58% mới có lời/); console.log(m[0]+'\n'); m=await go(OWN,SPAM,[tr(SPAM,Z,DN,3e6,18)]); assert.equal(m.length,0); const O7='0x'+'0a'.repeat(20); opts[O7]=opts[O9]; m=await go(OWN,O7,[tr(O7,Z,DN,3e6,18)]); assert.equal(m.length,0,'escrow không giữ coin thật'); assert.equal(sc.lost,0);
  // quyền kiểu khác, không đọc được điều khoản
  const VO='0x'+'0b'.repeat(20); m=await go(DN,OWN,[tr(VO,DN,Z,500000,18),tr(AIN,OWN,DN,500000,18),tr(USDC,DN,OWN,20000,6)]); assert.match(m[0],/THỰC HIỆN QUYỀN MUA AIN[\s\S]*\$0\.04,[\s\S]*Nhận ra theo dòng tiền/);
  // thanh khoản v2
  const V2M='0x4c209b5fc8ad50758f13e2e1088ba56a560dff690a1c6fef26394f4c03821c4f', V2B='0xdccd412f0b1252819cb1fd330b93224ca42612892bb3f4f789976e6d81936496', V3B='0x0c396cd989a39f4459b5fa1aed6a9a8dcdbc45908acfd67e028cd568da98982c', V3I='0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f';
  m=await go(DN,OWN,[tr(AIN,DN,PAIR,1e6,18),tr(USDC,DN,PAIR,63200,6),tr(PAIR,Z,DN,1000,18),ev(PAIR,V2M,'0x'+w(1)+w(1))]); assert.equal(m.length,1); assert.match(m[0],/💧 THÊM THANH KHOẢN AIN · \$126/); assert.match(m[0],/Bằng khoảng 2\.5% pool lớn nhất/);
  m=await go(DN,OWN,[tr(PAIR,DN,PAIR,1000,18),tr(PAIR,PAIR,Z,1000,18),tr(AIN,PAIR,DN,2e7,18),tr(USDC,PAIR,DN,1.264e6,6),ev(PAIR,V2B,'0x'+w(1)+w(1))]); assert.match(m[0],/🚱 RÚT THANH KHOẢN AIN · \$2\.53M/); assert.match(m[0],/Cần để ý: rút phần lớn thanh khoản/); console.log(m[0]+'\n');
  // v3: rút thật, chỉ lấy phí
  m=await go(DN,OWN,[tr(AIN,POOL,DN,5e5,18),tr(USDC,POOL,DN,30000,6),ev(POOL,V3B,'0x'+w(5)+w(1)+w(1))]); assert.match(m[0],/RÚT THANH KHOẢN AIN/); m=await go(DN,OWN,[tr(AIN,POOL,DN,5e5,18),tr(USDC,POOL,DN,30000,6),ev(POOL,V3B,'0x'+w(0)+w(0)+w(0))]); assert.match(m[0],/LẤY PHÍ/); m=await go(DN,OWN,[tr(AIN,DN,POOL,5e5,18),ev(OWN,V3I,'0x'+w(5)+w(1)+w(1))]); assert.match(m[0],/THÊM THANH KHOẢN AIN/);
  // coin có thuế tự thêm LP khi người ta bán: vẫn là bán, không phải thêm LP
  assert.equal(M.lpOf([tr(AIN,D1,PAIR,1e6,18),tr(PAIR,Z,AIN,5,18),ev(PAIR,V2M,'0x')],D1,[],[{t:AIN,sym:'AIN',usd:5e4}],true),null);
  assert.equal(M.lpOf([{address:POOL,topics:['0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec',pad(Z),pad(Z)],data:'0x'+w(0)+w(0)+w((1n<<256n)-5n)+w(0)}],D1,[{t:AIN,sym:'AIN',usd:5e4}],[],true).k,'rem','v4: số âm là rút');
  m=await go(DN,OWN,[tr(WETH,DN,PAIR,10,18),tr(USDC,DN,PAIR,40000,6),tr(PAIR,Z,DN,1,18),ev(PAIR,V2M,'0x'+w(1)+w(1))]); assert.equal(m.length,0,'LP cặp ETH/USDC của MM không báo');
  // ví tự thêm cũng nhận ra quyền mua, mẫu tin gọn
  futOn=false; const ME=ad('6e'); await M.command('/them '+ME+' Ví của tôi',{}); m=await go(ME,OWN,[tr(O2,ME,Z,1000,18),tr(AIN,O2,ME,1000,18),tr(USDC,ME,OWN,54.21,6)]); assert.equal(m.length,1); assert.match(m[0],/^Ví của tôi · ETH[\s\S]*THỰC HIỆN QUYỀN MUA AIN/); m=await go(ME,POOL,[tr(USDC,ME,POOL,500,6),tr(AIN,POOL,ME,7900,18)]); assert.match(m[0],/Đã mua: 7,900/);
  // nút bấm
  let p=M.press('p:mm'); p=M.menu(p[0]); assert(p.t.length<4096&&p.k.flat().every(b=>Buffer.byteLength(b.callback_data)<=64)); M.press('mk:a'); assert.equal(u.mmAll,true); m=await go(D1,POOL,[tr(USDC,D1,POOL,60000,6),tr(PEPE,POOL,D1,6e9,18)]); assert.match(m[0],/🟢 MUA PEPE/); M.press('mk:a'); M.press('mk:+'); assert.equal(u.min.mm,25000); M.press('mk:-'); M.press('we:'+D1+':buy'); assert.equal(u.cfg[D1].ev.buy,true); m=await go(D1,POOL,[tr(USDC,D1,POOL,60000,6),tr(PEPE,POOL,D1,6e9,18)]); assert.equal(m.length,1,'bật riêng một loại tin cho một ví MM'); M.press('we:'+D1+':buy'); assert.equal(u.cfg[D1].ev,undefined);
  assert.equal(M.listPage('mm',0).t.match(/: (\d+) ví/)[1],'33'); M.press('mk:g'); assert(!M.walletsOn('eth').has(D1)); M.press('mk:g'); r=await M.command('/mm xoa '+DN,{}); assert(!M.walletsOn('eth').has(DN)); const v=M.newUser(321,'Khách'); M.als.run(v,()=>M.mmCommand(DN+' x')); assert(!(DN in G.mmW),'khách không thêm được ví MM');
  // phát hiện ví MM mới: chỉ hỏi chủ bot
  { M.als.enterWith(u); M.drain(); const NW=ad('3e'), NM=ad('4e'), of2=globalThis.fetch; let nonce=2; globalThis.fetch=async(x,o={})=>{const b=o.body&&typeof o.body==='string'?JSON.parse(o.body):{}; if(b.method==='eth_getCode')return J({jsonrpc:'2.0',id:1,result:'0x'}); if(b.method==='eth_getTransactionCount')return J({jsonrpc:'2.0',id:1,result:hx(nonce)}); return of2(x,o);};
    assert.equal(await M.mmOffer(sc,D1,NW,20000,'',10),0,'dưới 50K không hỏi'); assert.equal(await M.mmOffer(sc,D1,NW,80000,'Uniswap',10),0,'có nhãn khác'); assert.equal(await M.mmOffer(sc,D1,NW,80000,'',10),1); let o=M.drain(); assert.equal(o.length,1); assert.equal(o[0].uid,320); assert.match(strip(o[0].text),/VÍ MM MỚI\?\nDWF Labs vừa gửi \$80\.0K[\s\S]*cũng có thể là khách/); assert.equal(await M.mmOffer(sc,D1,NW,80000,'',10),0,'không hỏi lại');
    assert.equal(await M.mmOffer(sc,WM,NM,0,'Wintermute 9',10),1); o=M.drain(); assert.match(strip(o[0].text),/nhãn công khai: Wintermute 9/); assert.equal(await M.mmOffer(sc,WM,ad('5e'),0,'Wintermute Exploiter',10),0); assert.equal(await M.mmOffer(sc,WM,ad('5d'),9e4,'Jump Trading: Binance Deposit',10),0); assert.equal(await M.mmOffer(sc,WM,'0x51c72848c68a965f66fa7a88855f9f7784502a7f',9e6,'Wintermute: Market Maker',10),0); nonce=900; assert.equal(await M.mmOffer(sc,D1,ad('6d'),9e5,'',10),0,'ví cũ');
    assert.match(M.als.run(v,()=>M.press('ml:'+NM))[1],/Chỉ chủ bot/); assert(!(NM in G.mmW)); const pg=M.press('ml:'+NM); assert.match(pg[0].t,/Đã thêm[\s\S]*Wintermute 9/); assert.equal(G.mmW[NM],'Wintermute 9'); assert.match(strip(M.mmPage().t),/Wintermute: 8 ví/); assert.match(M.press('mx:'+NW)[0].t,/bỏ qua/); globalThis.fetch=of2; }
  // nâng cấp từ bản cũ: giữ lựa chọn cũ
  v.events={perp:true,buy:true,sell:true,swap:true,transfer:true,cex:true,stake:false,ledger:true}; v.min={hl:1,smart:2,proj:3,manual:4}; v.groups={hl:true,dex:false,proj:true,founder:true,manual:true}; delete v.mmAll; M.migrate(); assert.deepEqual([v.events.lp,v.events.opt,v.min.mm,v.min.hl,v.groups.mm,v.groups.dex,v.mmAll],[false,true,10000,1,true,false,false]);
  console.log('3.2 ĐẠT');
  // --- 3.3: dồn sàn, lệnh chia nhỏ, futures dễ bị ép giá, nhật ký xuyên mạng
  { M.als.enterWith(u); v.paused=true; u.groups.mm=true; u.mmAll=false; G.mmW={}; G.mmT={}; G.mmI={}; G.mmG={}; u.mmBig={}; u.mmF={}; await M.command('/mm '+DN+' DWF Labs AIN',{}); M.drain();
    const SML='0x'+'6a'.repeat(20), KN='0x'+'6b'.repeat(20), SMB='0x'+'6c'.repeat(20), DP='0x'+'6e6f'.repeat(10), of3=globalThis.fetch; PX[SML]=['SML',0.1,18]; PX[KN]=['KNW',2,18]; PX[SMB]=['SML',0.101,18]; let fund='-0.0021', oi=[100,2], oiv='12330000';
    globalThis.fetch=async(x,o={})=>{ x=String(x);
      if(x.includes('dexscreener')){ const r=await of3(x,o), l=await r.json(); if(Array.isArray(l))for(const p of l){ const a=p.baseToken.address; if(a===SML||a===SMB)Object.assign(p,{marketCap:1e7,liquidity:{usd:5e5}}); if(a===KN)Object.assign(p,{marketCap:2e7,liquidity:{usd:4e4}}); if(a===AIN)p.marketCap=1.17e7; } return J(l); }
      if(o.body&&String(o.body).includes('eth_getLogs')&&JSON.parse(o.body).params?.[0]?.topics?.[1]===pad(DP)) return J({jsonrpc:'2.0',id:1,result:Object.values(txs).flatMap(q=>q.logs).filter(l=>l.topics[1]===pad(DP))});
      if(x.includes('llama.fi')&&x.includes(KN)) return J({coins:{['ethereum:'+KN]:{price:2,symbol:'KNW',decimals:18,confidence:.99}}});
      if(x.includes('fapi.binance.com')){ const s=x.match(/symbol=(\w+)/)[1]; if(!['AINUSDT','SMLXUSDT'].includes(s))return J({code:-1121},400); if(x.includes('premiumIndex'))return J({markPrice:s==='AINUSDT'?'0.064':'0.1',lastFundingRate:fund}); if(x.includes('fundingRate'))return J([{fundingTime:1e12},{fundingTime:1e12+4*36e5}]); return J(Array.from({length:25},(_,i)=>({sumOpenInterest:String(oi[0]+i*oi[1]),sumOpenInterestValue:oiv}))); }
      return of3(x,o); };
    // chia nhỏ: mỗi lần 9K, dưới mức báo 10K; 0,5% vốn hoá = 50K
    let m; for(let i=0;i<5;i++){ const f=i%2?D1:DN; m=await go(f,SML,[tr(SML,f,CEX,90000,18)],'0xa9059cbb'); assert.equal(m.length,0,'lần '+i); }
    m=await go(DN,SML,[tr(SML,DN,CEX,90000,18)],'0xa9059cbb'); assert.equal(m.length,1); console.log('\n'+m[0]+'\n'); assert.match(m[0],/🏦 DWF LABS DỒN SML LÊN SÀN · \$54\.0K/); assert.match(m[0],/24 giờ qua: 6 lệnh, 2 ví/); assert.match(m[0],/Bằng 0\.5% vốn hoá \(\$10\.\d+M\)/); assert.match(m[0],/Giá:[\s\S]*FDV:[\s\S]*TXID:/); assert.match(m[0],/nạp lên sàn 6 lần \$54\.0K/);
    m=await go(DN,SML,[tr(SML,DN,CEX,90000,18)],'0xa9059cbb'); assert.equal(m.length,0,'chưa gấp đôi thì không báo lại'); m=await go(DN,SML,[tr(SML,DN,CEX,5e5,18)],'0xa9059cbb'); assert.equal(m.length,1,'gấp đôi thì báo lại');
    // mua bán qua lại: trừ nhau, im lặng; coin gốc và coin to thì im lặng
    for(const [q,w2] of [[4e5,1],[4e5,0],[4e5,1]]) { m=await go(WM,POOL,w2?[tr(USDC,WM,POOL,q*.1,6),tr(SML,POOL,WM,q,18)]:[tr(SML,WM,POOL,q,18),tr(USDC,POOL,WM,q*.1,6)]); assert.equal(m.length,0); }
    m=await go(WM,POOL,[tr(USDC,WM,POOL,40000,6),tr(SML,POOL,WM,4e5,18)]); assert.equal(m.length,1); assert.match(m[0],/🟢 WINTERMUTE GOM SML TRÊN DEX · \$80\.0K[\s\S]*tổng \$120\.0K, trừ chiều ngược lại còn \$80\.0K/); m=await go(DN,PEPE,[tr(PEPE,DN,CEX,2e10,18)],'0xa9059cbb'); assert.equal(m.length,0,'200K so với vốn hoá 4 tỷ là chuyện thường');
    // coin trong danh sách CMC (giá từ nguồn khác): vẫn phải có vốn hoá
    m=await go(DN,KN,[tr(KN,DN,CEX,60000,18)],'0xa9059cbb'); assert.equal(m.length,1); assert.match(m[0],/DỒN KNW LÊN SÀN[\s\S]*Bằng 0\.6% vốn hoá \(\$20/);
    // địa chỉ nạp riêng chưa có nhãn: vài giây sau mới biết là của sàn
    G.mmT={}; G.mmI={}; G.mmG={}; u.mmBig={}; m=await go(DN,SML,[tr(SML,DN,DP,7e5,18)],'0xa9059cbb'); assert.equal(m.length,0); tx(++id,head+1,DP,SML,0,[tr(SML,DP,CEX,7e5,18)],'0xa9059cbb'); head+=3; await sc.cycle(); await M.sleep(5500); m=M.drain(); assert.equal(m.length,1,'nhận ra địa chỉ nạp muộn'); assert.match(strip(m[0].text),/DỒN SML LÊN SÀN · \$70\.0K/);
    // tắt được
    u.mmBig={}; M.press('mk:f'); assert.equal(u.mmFlow,false); m=await go(DN,SML,[tr(SML,DN,CEX,7e5,18)],'0xa9059cbb'); assert.equal(m.length,0); M.press('mk:f');
    // xuyên mạng: cùng tên, giá sát nhau thì chung nhật ký; giá lệch xa hoặc cùng mạng khác hợp đồng thì không
    assert.equal(M.mmGid('base',{t:SMB,sym:'SML',p:0.101}),'eth:'+SML); assert.equal(M.mmGid('bsc',{t:ad('7a'),sym:'SML',p:5}),'bsc:'+ad('7a')); assert.equal(M.mmGid('base',{t:ad('7b'),sym:'SML',p:0.1}),'base:'+ad('7b'));
    { const nb=M.scanners.base||(M.scanners.base=new M.Scanner('base')), it=(o)=>({t:SMB,sym:'SML',amt:1e5,usd:1e4,p:.101,...o}); G.mmT={}; G.mmI={}; G.mmG={}; await M.mmTrack(sc,DN,{value:3e4,outs:[{t:SML,sym:'SML',amt:3e5,usd:3e4,p:.1,peer:Z}],ins:[]}); const x=await M.mmTrack(nb,DN,{value:1e4,outs:[it({peer:CEX})],ins:[]}); assert.match(strip(x.lines.join('\n')),/chuyển qua cầu nối \$30\.0K/); assert.match(strip(x.lines.join('\n')),/nạp coin lên sàn 1 phút sau khi chuyển coin qua mạng khác/); const y=await M.mmTrack(nb,DN,{value:1e4,outs:[it({peer:CEX})],ins:[]}); assert.match(strip(y.lines.join('\n')),/\(Ethereum\)[\s\S]*\(Base\)/); }
    // futures: theo chu kỳ thật, mỗi coin một lần
    G.mmT={}; G.mmI={}; G.mmG={}; M.drain(); m=await go(DN,OWN,[tr(O2,DN,Z,844678,18),tr(AIN,O2,DN,844678,18),tr(USDC,DN,OWN,45789.99,6)]); assert.equal(m.length,1);
    oiv='5000000000'; const T0=Date.now; Date.now=()=>T0()+61000; assert.equal(await M.mmFutTick(),1); m=M.drain(); console.log(strip(m[0].text)+'\n'); assert.match(strip(m[0].text),/AIN: FUTURES DỄ BỊ ÉP GIÁ[\s\S]*bằng \d+% vốn hoá · funding -0\.210% mỗi 4 giờ \(quy ra 8 giờ: -0\.420%\)[\s\S]*futures lớn hơn cả vốn hoá; funding âm sâu[\s\S]*thực hiện quyền mua/); assert.equal(await M.mmFutTick(),0,'không lặp lại');
    fund='0.0001'; oiv='1000000'; Date.now=()=>T0()+140000; u.mmF={}; assert.equal(await M.mmFutTick(),0,'futures bình thường'); M.press('mk:u'); fund='-0.01'; Date.now=()=>T0()+220000; assert.equal(await M.mmFutTick(),0,'đã tắt'); M.press('mk:u'); Date.now=T0;
    assert.deepEqual(M.futRisk({oi:4e6,f:0.0001,ch:0.1,h:8},1e7),{lv:0,W:[],go:false}); assert.equal(M.futRisk({oi:6e6,f:0.0001,ch:0.4,h:8},1e7).go,true); assert.equal(M.futRisk({oi:1e6,f:-0.0003,ch:0,h:1},1e7).go,true,'funding 1 giờ phải quy ra 8 giờ'); assert.equal(M.futRisk({oi:1e6,f:-0.0003,ch:0,h:8},1e7).go,false);
    // coin đổi mã
    assert.equal(await M.futures('SML',0.1),null); assert.match((await M.command('/futures sml smlx',{})),/SMLX/); assert.equal((await M.futures('SML',0.1)).ex,'Binance'); await M.command('/futures sml',{}); assert.deepEqual(G.futAs,{}); assert.match(M.als.run(v,()=>M.command('/futures a b',{}))?.then?await M.als.run(v,()=>M.command('/futures a b',{})):'',/Chỉ chủ bot/);
    v.paused=false; assert(M.mmPage().t.length<4096); assert.equal(v.mmFlow,true); assert.equal(v.mmFut,true); assert.equal(sc.lost,0); globalThis.fetch=of3; }
  globalThis.fetch=of; console.log('3.3 ĐẠT'); }
// --- 3.4: menu gọn, bớt tin dự án, vì sao không báo, sao lưu
{ const of=globalThis.fetch, wait=ms=>new Promise(r=>setTimeout(r,ms)), ad=x=>'0x'+x.repeat(20); failFirst=false; for(const k of Object.keys(G.users))if(+k!==1)M.removeUser(k); const u=G.users[1]; M.als.enterWith(u); G.admin=1; Object.assign(u,{paused:false,away:null,manual:{},cfg:{},muted:{},hidden:{},chainsOff:[],fx:{...NOFX},chat:null,projAll:false,addAt:{},log:{}}); u.min={hl:1e5,smart:1e4,proj:5e4,mm:1e4,manual:10}; for(const g in u.groups)u.groups[g]=true; M.rebuildAll(); M.drain();
  // menu
  assert.deepEqual(M.menu().k.flat().map(b=>b.callback_data),['aw:1','lv:my:0','ad','sl','dy','p:cd']); const all=M.menu('cd').k.flat().map(b=>b.callback_data); for(const d of ['p:n','p:min','p:ev','p:ch','p:mm','p:fx','p:st','p:wy','us','bk','pause'])assert(all.includes(d),d); for(const pg of ['main','cd','n','min','ev','ch','fx','mm','st','wy']){const m=M.menu(pg);assert(m.t.length<4096&&m.k.length);for(const b of m.k.flat())assert(b.text&&Buffer.byteLength(b.callback_data)<=64);if(pg!=='main')assert(m.k.flat().some(b=>b.callback_data===(pg==='cd'?'p:main':'p:cd')),pg+' phải có đường về');}
  const v0=M.newUser(77,'Khách'); assert(!M.als.run(v0,()=>M.menu('cd')).k.flat().some(b=>/^(us|bk|hx)/.test(b.callback_data))); M.removeUser(77);
  // ví dự án
  const PJ=ad('a7'), BIN='0x8894e0a0c962cb723c1976a4421c95949be2d4e3', C0=G.coins, CW=G.coinWallets; G.coins=[{key:'eth:x',sym:'PEPE',rank:9,p:{}}]; G.coinWallets={'eth:x':{w:[{a:PJ,role:'Deployer'}]}}; M.rebuildAll(); assert(M.walletsOn('eth').has(PJ));
  const sc=new M.Scanner('eth'); M.scanners.eth=sc; head+=500; const cyc=async()=>{for(let k=0;k<4;k++)try{return await sc.cycle();}catch{}}; await cyc(); await cyc(); M.drain(); let id=30000; const go=async(...a)=>{const i=++id;tx(i,head+1,...a);head+=3;await cyc();await wait(700);return i;}, out=()=>M.drain().map(x=>strip(x.text));
  await go(PJ,PEPE,0,[tr(PEPE,PJ,ad('b1'),9e9,18)]); assert.deepEqual(out(),[],'chuyển nội bộ: im'); await go(BIN,PEPE,0,[tr(PEPE,BIN,PJ,9e9,18)]); assert.deepEqual(out(),[],'rút từ sàn về: im'); await go(PJ,POOL,0,[tr(USDC,PJ,POOL,9e4,6),tr(PEPE,POOL,PJ,9e9,18)]); assert.deepEqual(out(),[],'mua lại: im');
  await go(PJ,PEPE,0,[tr(PEPE,PJ,BIN,9e9,18)]); let o=out(); assert.equal(o.length,1); assert.match(o[0],/NẠP LÊN SÀN PEPE/); await go(PJ,POOL,0,[tr(PEPE,PJ,POOL,9e9,18),tr(USDC,POOL,PJ,9e4,6)]); o=out(); assert.equal(o.length,1); assert.match(o[0],/BÁN PEPE/);
  M.press('pa'); assert.equal(u.projAll,true); await go(PJ,PEPE,0,[tr(PEPE,PJ,ad('b2'),9e9,18)]); assert.equal(out().length,1,'bật lại thì báo hết'); M.press('pa'); await M.command('/them '+PJ+' Riêng',{}); await go(PJ,PEPE,0,[tr(PEPE,PJ,ad('b3'),9e9,18)]); assert.equal(out().length,1,'ví tự thêm thì không bị lọc'); delete u.manual[PJ]; M.rebuildAll();
  // vì sao không báo
  globalThis.fetch=async(x,q={})=>{const b=q.body&&!String(x).includes('telegram')?JSON.parse(q.body):{}; if(b.method==='eth_getBlockByNumber'&&!b.params[1])return J({result:{transactions:[],timestamp:hx(Math.floor(tsNow/1000))}}); return of(x,q);}; let tsNow=Date.now()+1000; const A1=ad('c1'), link=i=>'https://etherscan.io/tx/'+h(i), why=async i=>{const r=await M.explain('xem '+link(i));assert(r.t.length<4096);return {t:strip(r.t),k:r.k.flat().map(b=>b.callback_data)};};
  await M.command('/them '+A1+' Ví 139',{}); u.addAt[A1]=1; M.drain(); let i=await go(ad('c9'),USDC,0,[tr(USDC,ad('c9'),A1,350,6)]); assert.equal(out().length,1); u.log={}; let r=await why(i); assert.match(r.t,/Ví 139/); assert.match(r.t,/Giao dịch mới quá/); assert(r.k.includes('rs'));
  M.press('rs'); await wait(500); o=out(); assert.equal(o.length,1,'gửi lại'); assert.match(o[0],/Đã nhận: 350\.00 USDC/); assert.match(M.press('rs')[1],/đã cũ/); u.log={}; M.S.users[1].log['0x']=1;
  const few=async(set,re,undo)=>{set();const z=await why(i);assert.match(z.t,re);assert(!/bỏ sót/.test(z.t));undo();}; await few(()=>{u.min.manual=500;},/trị giá \$350, thấp hơn mức báo \$500/,()=>{u.min.manual=10;}); await few(()=>{u.muted[A1]=Date.now()+9e6;},/đang tắt/,()=>{delete u.muted[A1];}); await few(()=>{u.chainsOff=['eth'];},/Mạng Ethereum đang tắt trong/,()=>{u.chainsOff=[];}); await few(()=>{u.cfg[A1]={off:['eth']};},/tắt riêng cho ví này/,()=>{u.cfg={};}); await few(()=>{u.events.transfer=false;},/Loại tin ".*" đang tắt/,()=>{u.events.transfer=true;}); await few(()=>{u.addAt[A1]=tsNow+6e4;},/sau giao dịch này/,()=>{u.addAt[A1]=1;}); await few(()=>{u.paused=true;},/ngừng theo dõi hẳn/,()=>{u.paused=false;}); await few(()=>{u.hidden[A1]=1;M.rebuildAll();},/đã bỏ ví này/,()=>{delete u.hidden[A1];M.rebuildAll();});
  M.press('aw:1'); await go(ad('c9'),USDC,0,[tr(USDC,ad('c9'),A1,60,6)]); r=await why(id); assert.match(r.t,/đang tắt tất cả thông báo/); M.press('aw:0'); M.drain(); i=await go(ad('c9'),ad('c8'),0,[tr(ad('ee'),ad('c9'),A1,1e6,18)]); r=await why(i); assert.match(r.t,/token rác/); assert.equal(out().length,0); i=await go(ad('c9'),USDC,0,[tr(USDC,ad('c9'),ad('c7'),99,6)]); r=await why(i); assert.match(r.t,/Không có ví nào của bạn/); assert(r.t.includes(ad('c7')));
  i=++id; tx(i,head+1,ad('c9'),USDC,0,[tr(USDC,ad('c9'),A1,77,6)]); tsNow=Date.now()-600000; r=await why(i); assert.match(r.t,/trước lúc bot khởi động lại/); r=await M.explain('https://etherscan.io/tx/0x'+'9'.repeat(64)); assert.match(r.t,/Không tìm thấy/); assert.match((await M.explain('https://hypurrscan.io/tx/0x'+'9'.repeat(64))).t,/Hyperliquid/); assert.match((await M.command('/visao',{})).t,/link giao dịch/); assert.deepEqual(out(),[],'giải thích không được tự gửi tin'); globalThis.fetch=of;
  // sao lưu
  const g1=M.newUser(55,'An'), SECRETW=ad('5c'); M.als.run(g1,()=>M.command('/them '+SECRETW+' Ví kín của An',{})); u.cfg[A1]={name:'Ví <b>139</b>',min:25,fav:true}; u.fx={clusterN:5}; const bk=M.makeBackup(); assert(!bk.includes(SECRETW)&&!bk.includes('Ví kín')&&!bk.includes('An"'),'ví khách phải được mã hoá'); assert(!/TELEGRAM|123456:/.test(bk)&&!bk.includes(process.env.OWNER_CODE||'@@@'),'không lộ token, mã chủ'); assert(M.openBackup(bk).box,'mở được bằng đúng mã'); 
  let pg=M.restorePage(bk); assert.match(strip(pg.t),/Khách: 1 người/); M.removeUser(55); u.manual={}; u.cfg={}; M.rebuildAll(); assert.match(M.als.run(M.newUser(66,'B'),()=>M.restorePage(bk)),/chỉ chủ bot/); M.removeUser(66); let ap=M.press('bx:1'); assert.match(strip(ap[0].t),/1 ví của bạn và 1 khách/); assert(G.users[55].manual[SECRETW]&&G.users[1].manual[A1]); assert.equal(G.users[1].cfg[A1].min,25); assert(M.walletsOn('eth').has(SECRETW)); assert.match(M.press('bx:1')[1],/đã cũ/);
  const bad=JSON.parse(bk); bad.box[3]=bad.box[3].slice(0,-8)+'AAAAAAA='; bad.own.manual={[A1]:'<img src=x>',['0xbad']:'x',[ad('5d')]:'ok'}; bad.own.chat='@hacker'; bad.own.min={manual:'abc'}; bad.own.chainsOff=['eth','__proto__']; pg=M.restorePage(JSON.stringify(bad)); assert.match(strip(pg.t),/chỉ lấy lại được ví và cài đặt của bạn/); G.users[1].chat=null; M.press('bx:1'); assert.equal(Object.keys(G.users[1].manual).length,2); assert.equal(G.users[1].chat,null,'phần đọc được không được đổi nơi nhận tin'); assert.equal(G.users[1].min.manual,10); assert.deepEqual(G.users[1].chainsOff,['eth']); assert(G.users[55],'khách đang có không bị mất'); assert.match(M.restorePage('{"app":"walletbot"'),/hỏng/);
  G.users[1].chainsOff=[]; const sentB=[]; let mid=900; globalThis.fetch=async(x,q={})=>{x=String(x);if(x.includes('api.telegram.org')){const m=x.split('/').pop();sentB.push([m,m==='sendDocument'?q.body.get('disable_notification'):JSON.parse(q.body).message_id]);return J({ok:true,result:{message_id:++mid}});}return of(x,q);}; const d0=Date.parse('2027-01-03T14:10:00Z'); assert.equal(await M.backupTick(d0-36e5),0); for(let d=0;d<4;d++){assert.equal(await M.backupTick(d0+d*864e5),1);assert.equal(await M.backupTick(d0+d*864e5+6e4),0);} assert.equal(sentB.filter(x=>x[0]==='sendDocument'&&x[1]==='true').length,4); assert.equal(sentB.filter(x=>x[0]==='deleteMessage').length,2); globalThis.fetch=of; M.removeUser(55); G.coins=C0; G.coinWallets=CW; console.log('3.4 ĐẠT'); }
process.exit(0);
