// Chạy cả bot với mạng giả lập: chủ bot, một khách được mời và người lạ cùng nhắn
import assert from 'node:assert'; import fs from 'node:fs';
fs.rmSync('/tmp/wb-smoke',{recursive:true,force:true}); process.env.DATA_DIR='/tmp/wb-smoke'; process.env.TELEGRAM_TOKEN='x'; process.env.OWNER_CODE='MaBiMat99';
const A='0x'+'a1'.repeat(20), sent=[]; let step=0, link; const J=o=>new Response(JSON.stringify(o));
const say=(id,text)=>()=>({update_id:++step,message:{message_id:step,from:{id,first_name:'N'+id},chat:{id,type:'private'},text:typeof text==='function'?text():text}});
const tap=(id,data,chat={id,type:'private'})=>()=>({update_id:++step,callback_query:{id:'q'+step,from:{id},data,message:{chat,message_id:5}}});
const script=[say(8,'/start'),say(8,'/start doanbua'),say(7,'/start MaBiMat99'),say(8,'/start MaBiMat99'),say(7,'0x'+'ab'.repeat(32)),()=>({update_id:++step,my_chat_member:{chat:{id:-5,type:'group'},from:{id:8},new_chat_member:{status:'member'}}}),
 tap(8,'ui'),tap(7,'ui'),say(9,()=>'/start '+link),say(8,()=>'/start '+link),say(7,'/them '+A+' Cá chủ'),say(9,'/them '+A+' Cá khách'),say(9,'/kenh @kenhcuachu'),tap(9,'pause',{id:-6,type:'group'}),tap(9,'pause'),tap(8,'pause')];
globalThis.fetch=async(u,o={})=>{u=String(u);const b=typeof o.body==='string'?JSON.parse(o.body):{};
 if(u.includes('telegram')){const m=u.split('/').pop();if(m==='getMe')return J({ok:true,result:{username:'thu_bot'}});if(m==='getChatMember')return J({ok:true,result:{status:'member'}});if(m==='getUpdates'){await new Promise(r=>setTimeout(r,250));const f=script.shift();return J({ok:true,result:f?[f()]:[]});}
  link=/start=(?!w_)([\w-]+)/.exec(b.text||'')?.[1]||link; sent.push([m,b]);return J({ok:true,result:{}});}
 if(u.includes('hyperliquid.xyz/info')){if(b.type==='metaAndAssetCtxs')return J([{universe:[{name:'BTC'}]},[{dayNtlVlm:'1'}]]);if(b.type==='spotMetaAndAssetCtxs')return J([{tokens:[{index:0,name:'USDC'},{index:1,name:'HYPE'}],universe:[{name:'@1',tokens:[1,0]}]},[{coin:'@1',dayNtlVlm:'2'}]]);if(b.type==='perpDexs')return J([null]);if(b.type==='allMids')return J({HYPE:'40'});return J([]);}
 return new Response('no',{status:503});};
globalThis.WebSocket=class{constructor(){setTimeout(()=>{this.onopen();let i=0;this.t=setInterval(()=>++i>8&&i<13&&this.onmessage({data:JSON.stringify({channel:'trades',data:[{coin:'@1',px:'40',sz:'10000',time:Date.now(),tid:i,users:['0x0',A]}]})}),1000);},100);}send(){}close(){clearInterval(this.t);this.onclose?.();}};
const M=await import('../bot.mjs'); M.S.hlOff=false; await M.main(); await M.sleep(42000);
const t=sent.filter(x=>x[0]==='sendMessage').map(x=>[x[1].chat_id,x[1].text.replace(/<[^>]+>/g,'')]), to=id=>t.filter(x=>x[0]===id).map(x=>x[1]).join('\n---\n');
for(const x of t)console.log(x[0],x[1].slice(0,70).replace(/\n/g,' | '));
assert.equal(M.S.admin,7); assert.deepEqual(Object.keys(M.S.users),['7','9']); assert.equal(M.S.users[7].paused,false); assert.equal(M.S.users[9].paused,false);
assert(sent.some(x=>x[0]==='leaveChat'&&x[1].chat_id===-5)); assert(/khôi phục nên/.test(to(7))); assert(/N9 vừa vào bot/.test(to(7)));
assert(/Cá chủ · HYPERLIQUID \| ✏️\n🔴 BÁN SPOT HYPE\/USDC/.test(to(7))&&!/Cá khách/.test(to(7))); assert(/Cá khách · HYPERLIQUID \| ✏️\n🔴 BÁN SPOT HYPE\/USDC/.test(to(9))&&!/Cá chủ/.test(to(9)));
assert(/phải là quản trị viên/.test(to(9))); assert(!t.some(x=>x[0]===-6||x[0]==='@kenhcuachu')); assert(!/MUA|BÁN|menu|🛰/.test(to(8)));
assert.equal(fs.statSync('/tmp/wb-smoke/state.json').mode&0o777,0o600); assert(!fs.readFileSync('/tmp/wb-smoke/state.json','utf8').includes(link)); console.log('SMOKE ĐẠT'); process.exit(0);
