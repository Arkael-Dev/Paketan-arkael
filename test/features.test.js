'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const fs=require('node:fs'); const os=require('node:os'); const path=require('node:path');
const sf=require('../smartfren'); const {createSkuStore,applyOverrides,cleanSku}=require('../sku-store');
const {createServer}=require('../server'); const {createOrdersStore}=require('../orders');
test('sanitizeUpstream menyembunyikan rahasia',()=>{const o=sf.sanitizeUpstream({token:'x',nested:{sessionId:'y',status:'1'},otp:'123'});assert.equal(o.token,'[disembunyikan]');assert.equal(o.nested.sessionId,'[disembunyikan]');assert.equal(o.nested.status,'1');});
test('normalizeHistoryItem status',()=>{assert.equal(sf.normalizeHistoryItem({title:'Pulsa',status:'success',amount:50000}).status,'success');assert.equal(sf.normalizeHistoryItem({title:'X'}).status,'unknown');});
test('normalizeDaily check-in',()=>{const d=sf.normalizeDaily({data:{result:{isCheckin:false,dailyCheckin:[{day:1,smartpoin:50,checkinDate:'2026-12-13'},{day:2,smartpoin:75}]}}});assert.equal(d.canClaim,true);assert.equal(d.day,2);assert.equal(d.days[0].checked,true);});
test('sku-store persisten + override + hot',()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sku-'));const file=path.join(dir,'o.json');const st=createSkuStore({file});st.upsert({code:'BARU1',name:'Paket Baru',price:10000,category:'Internet'});st.setHotOrder(['BARU1']);const st2=createSkuStore({file});const eff=applyOverrides([{code:'LAMA',name:'Lama',price:5000,hotRank:1,purchaseModes:'balance'}],st2.data());assert.equal(eff.find(s=>s.code==='BARU1').hotRank,1);assert.equal(eff.find(s=>s.code==='LAMA').hotRank,0);fs.rmSync(dir,{recursive:true,force:true});});
test('cleanSku menolak harga invalid',()=>{assert.throws(()=>cleanSku({code:'ABC',name:'x',price:0}));});
async function start(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'feat-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stub={...sf,async verifyOtp(mdn){return{mdn:sf.normalizeMdn(mdn),refreshToken:'r',sessionId:'s',sessionExp:Math.floor(Date.now()/1000)+3600};},
 async getAccount(s,mdn){return{mdn,statusLabel:'Aktif',balance:100000,validUntil:'2027-01-01',offerName:'SF',locationName:'JKT'};},
 async getActivePlan(){return{packages:[],benefits:[]};},
 async getRewardSummary(){return{points:350,tier:'Red'};},
 async getHistory(){return{items:[{id:'1',title:'Unlimited',subtitle:'',date:'',amount:40000,status:'success',type:'paket'}]};},
 async getRewards(){return{points:350,tier:'Red',categories:[],items:[],page:1,pageSize:12,total:0,totalPages:1};},
 async redeemReward(){return{success:true,message:'ok',pointsRemaining:315,vouchers:[]};},
 async claimDailyCheckIn(){return{success:true,message:'ok',daily:{days:[]}};},
 async getPackageDetail(s,code){return{code,name:code,price:10000,validity:'1 Hari',quota:'1GB',description:'',benefits:[],productType:'PACKAGE'};}};
 const server=createServer({smartfren:stub,sessionSecret:'tes-secret',adminMdn:'088800000001',ordersFile:path.join(dir,'orders.json'),skuStoreFile:path.join(dir,'sku.json'),qrisAdminImage:path.join(dir,'q.png')});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));return 'http://127.0.0.1:'+server.address().port;}
async function login(base,mdn){const r=await fetch(base+'/api/auth/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mdn,otp:'123456'})});return r.headers.get('set-cookie').split(';')[0];}
test('tamu ditolak poin/riwayat, login bisa, konfirmasi wajib',async(t)=>{const base=await start(t);
 assert.equal((await fetch(base+'/api/rewards')).status,401);
 assert.equal((await fetch(base+'/api/history')).status,401);
 const cookie=await login(base,'088800000002');
 const me=await (await fetch(base+'/api/me',{headers:{cookie}})).json();assert.equal(me.points.points,350);assert.ok(me.recommended.length>0);assert.equal(me.recentActivity.length,1);
 assert.equal((await fetch(base+'/api/rewards/9/redeem',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:'{}'})).status,400);
 const ok=await fetch(base+'/api/rewards/9/redeem',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({confirm:true})});assert.equal(ok.status,200);
 assert.equal((await fetch(base+'/api/rewards/daily/claim',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:'{}'})).status,400);});
test('admin CRUD SKU langsung tampil, non-admin ditolak, UNL50 tampil tamu UNL40 sembunyi katalog tapi deep-link detail terbuka',async(t)=>{const base=await start(t);
 const user=await login(base,'088800000002');
 assert.equal((await fetch(base+'/api/admin/skus',{method:'POST',headers:{cookie:user,'Content-Type':'application/json'},body:JSON.stringify({code:'BARU1',name:'Baru',price:10000})})).status,403);
 const admin=await login(base,'088800000001');
 const r=await fetch(base+'/api/admin/skus',{method:'POST',headers:{cookie:admin,'Content-Type':'application/json'},body:JSON.stringify({code:'BARU1',name:'Paket Baru Tes',price:10000,category:'Internet'})});assert.equal(r.status,200);
 const cat=await (await fetch(base+'/api/catalog?q=BARU1')).json();assert.equal(cat.items[0].code,'BARU1');
 const guest=await (await fetch(base+'/api/catalog?perPage=60')).json();
 const codes=[...guest.hot,...guest.unlimited,...guest.items].map(x=>x.code);
 assert.ok(!codes.includes('UNL40K28D5G_CLM'));
 const detail50=await fetch(base+'/api/package/UNL50K28D5G_CLM');assert.equal(detail50.status,200);
 const d40=await fetch(base+'/api/package/UNL40K28D5G_CLM');assert.equal(d40.status,200);const j40=await d40.json();assert.equal(j40.package.price,40000);assert.equal(j40.package.adminOnly,true);assert.ok(j40.package.adminFee>0);});
test('klaim harian web satu request persis referensi, error asli utuh',async()=>{
 const realFetch=global.fetch;const calls=[];
 global.fetch=async(url,init={})=>{calls.push({url:String(url),init});
  return{ok:false,status:400,text:async()=>JSON.stringify({code:400,message:'Request tidak valid atau salah format'})};};
 try{await assert.rejects(sf.getDailyCheckIn('main-token'),
  /Request tidak valid atau salah format \(HTTP 400, kode 400\)$/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].init.headers.sessionId,'main-token');
 }finally{global.fetch=realFetch;}});
test('klaim harian web sesi invalid: satu request, error asli, tanpa refresh-ulang',async()=>{
 const realFetch=global.fetch;const calls=[];
 global.fetch=async(url,init={})=>{calls.push({url:String(url),init});
  return{ok:false,status:400,text:async()=>JSON.stringify({code:400,message:'Session is invalid or has expired'})};};
 try{await assert.rejects(sf.getDailyCheckIn('stale-token'),
  /Session is invalid or has expired \(HTTP 400, kode 400\)$/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].init.headers.sessionId,'stale-token');
 }finally{global.fetch=realFetch;}});

test('tombol Buka di mySF web khusus admin, tidak untuk user biasa/tamu',()=>{const app=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');const server=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');assert.ok(app.includes('Buka di mySF'));assert.ok(app.includes('isAdmin && pkg.mysfUrl'));assert.ok(!app.includes('mysf.id'));assert.ok(server.includes('auth && auth.isAdmin && isUnlimited'));});

test('katalog JLA rapi: harga satu warna, tab tidak terpotong, grid HP 2 kolom',()=>{const css=fs.readFileSync(path.join(__dirname,'..','public','style.css'),'utf8');assert.ok(!css.includes('.pkg-card:nth-child'));assert.ok(css.includes('.pkg-card .pkg-price{color:var(--jla-blue-d)}'));assert.ok(css.includes('.tab.active{background:var(--jla-blue)'));assert.ok(css.includes('.tabs{flex-wrap:wrap;overflow-x:visible}'));assert.ok(css.includes('grid-template-columns:repeat(2,minmax(0,1fr))'));});

test('Cara Beli bisa dibuka saat sudah login',()=>{const app=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');assert.ok(app.includes("document.querySelectorAll('a[href=\"#cara-beli\"]')"));assert.ok(app.includes("section.classList.remove('hidden')"));assert.ok(app.includes("section.scrollIntoView"));});

test('tema gelap kontras + Cara Beli link langsung',()=>{const css=fs.readFileSync(path.join(__dirname,'..','public','style.css'),'utf8');const app=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');assert.ok(css.includes('html[data-theme="dark"] .jla-chip{background:#0c2342'));assert.ok(css.includes('html[data-theme="dark"] .pkg-validity{background:#12325c;color:#7dd3fc}'));assert.ok(css.includes('html[data-theme="dark"] input::placeholder{color:#8fb0d8}'));assert.ok(css.includes('.detail-row{gap:16px}'));assert.ok(app.includes("window.location.hash === '#cara-beli'"));assert.ok(app.includes("window.addEventListener('hashchange', openCaraBeliFromHash)"));assert.ok(app.includes('openCaraBeliFromHash();\n})();'));});
