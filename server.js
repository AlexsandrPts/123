const express=require('express'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const app=express(),PORT=Number(process.env.PORT||3000),ROOT=__dirname;
const IS_R=!!process.env.PORT;
const DATA_DIR=IS_R?'/data':path.join(ROOT,'data');
const DB_FILE=path.join(DATA_DIR,'database.json');
const UPLOAD_DIR=IS_R?'/data/uploads/toys':path.join(ROOT,'public','uploads','toys');
const BRAND_DIR=IS_R?'/data/uploads/brand':path.join(ROOT,'public','uploads','brand');
const SESSION_TTL=7*24*60*60*1000,MAX_BYTES=8*1024*1024,MAX_PHOTOS=10;
const CATS=['packaging','fastening','clicker','other'];
const UNITS=['pcs','cm2'];
const DEFAULT_MARGIN=15;
[DATA_DIR,UPLOAD_DIR,BRAND_DIR].forEach(d=>{try{fs.mkdirSync(d,{recursive:true})}catch(e){}});

function hashPin(pin,salt=crypto.randomBytes(16).toString('hex')){return{salt,hash:crypto.scryptSync(String(pin),salt,64).toString('hex')}}
function verifyPin(pin,st){if(!st||!st.salt||!st.hash)return false;const c=crypto.scryptSync(String(pin),st.salt,64),o=Buffer.from(st.hash,'hex');return c.length===o.length&&crypto.timingSafeEqual(c,o)}
function defaultDb(){return{users:[{id:'admin',name:'Администратор',role:'admin',pin:hashPin('2468')},{id:'worker',name:'Работник',role:'worker',pin:hashPin('1357')}],products:[],entries:[],deposits:[],warehouse:[],categories:[],branding:{banner:null,avatar:null}}}

function norm(s){return String(s||'').toLowerCase().replace(/ё/g,'е').replace(/[×]/g,'x').replace(/[х]/g,'x').replace(/[.,\-_/\\()]/g,' ').replace(/\s+/g,' ').trim()}
function lev(a,b){a=String(a||'');b=String(b||'');if(a===b)return 0;if(!a.length)return b.length;if(!b.length)return a.length;const v=[];for(let j=0;j<=b.length;j++)v[j]=j;for(let i=1;i<=a.length;i++){let p=v[0];v[0]=i;for(let j=1;j<=b.length;j++){const t=v[j],c=a[i-1]===b[j-1]?0:1;v[j]=Math.min(v[j]+1,v[j-1]+1,p+c);p=t}}return v[b.length]}
function matchField(field,list){const k=norm(field);if(!k||!list||!list.length)return null;for(const w of list)if(norm(w.name)===k)return w;const sc=[];for(const w of list){const wk=norm(w.name);if(!wk)continue;const mn=Math.min(wk.length,k.length),mx=Math.max(wk.length,k.length);if(mn>=3&&(wk.includes(k)||k.includes(wk))){sc.push({w,s:Math.abs(wk.length-k.length)});continue}if(mn>=4){const d=lev(wk,k);if(d<=1)sc.push({w,s:10+d});else if(mx>=8&&d<=2&&d<=mx*0.25)sc.push({w,s:20+d})}}if(!sc.length)return null;sc.sort((a,b)=>a.s-b.s);if(sc.length>1&&sc[0].s===sc[1].s)return null;return sc[0].w}

function calcBubbleCm2(widthCm,heightCm,marginPct){
  const w=Number(widthCm)||0,h=Number(heightCm)||0,m=Number(marginPct);
  if(!(w>0)||!(h>0))return 0;
  const margin=Number.isFinite(m)&&m>=0?m:DEFAULT_MARGIN;
  return Math.round(w*h*(1+margin/100)*100)/100;
}
function resolveBubble(product,categories){
  const w=Number(product&&product.bubbleWrapWidthCm)||0;
  const h=Number(product&&product.bubbleWrapHeightCm)||0;
  const m=(product&&product.bubbleWrapMarginPct===undefined)?DEFAULT_MARGIN:Number(product.bubbleWrapMarginPct);
  if(w>0&&h>0)return{widthCm:w,heightCm:h,marginPct:m,cm2:calcBubbleCm2(w,h,m),source:'own'};
  const cat=(categories||[]).find(c=>c.id===product.categoryId);
  if(cat){
    const cw=Number(cat.bubbleWrapWidthCm)||0,ch=Number(cat.bubbleWrapHeightCm)||0;
    const cm=cat.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(cat.bubbleWrapMarginPct);
    if(cw>0&&ch>0)return{widthCm:cw,heightCm:ch,marginPct:cm,cm2:calcBubbleCm2(cw,ch,cm),source:'category'};
  }
  return{widthCm:0,heightCm:0,marginPct:m,cm2:0,source:'none'};
}

function toCount(v){const n=Number(v);if(!Number.isFinite(n)||n<1)return 1;return Math.round(n)}
function clickerMult(v){
  if(v===undefined||v===null||v==='')return 1;
  const n=Number(v);
  if(!Number.isFinite(n)||n<0)return 1;
  return Math.round(n);
}
function clickerCountFor(product){
  if(!product||!String(product.clicker||'').trim())return 0;
  return toCount(product.clickerCountPerItem===undefined?1:product.clickerCountPerItem);
}

function usageOf(list,entries,products,categories){
  const u={};list.forEach(w=>u[w.id]=0);
  const film=list.find(w=>w.unit==='cm2');
  for(const e of entries||[]){
    const q=Number(e.quantity)||0;if(q<=0)continue;
    const prod=(products||[]).find(p=>p.id===e.productId);
    if(e.packaging){const w=matchField(e.packaging,list);if(w&&w.unit!=='cm2')u[w.id]=(u[w.id]||0)+q}
    if(e.fastening){const w=matchField(e.fastening,list);if(w&&w.unit!=='cm2')u[w.id]=(u[w.id]||0)+q}
    if(e.clicker){
      const w=matchField(e.clicker,list);
      if(w&&w.unit!=='cm2'){
        const raw=(e.clickerCount!==undefined&&e.clickerCount!==null)?e.clickerCount:(prod&&prod.clickerCountPerItem);
        const mult=clickerMult(raw);
        u[w.id]=(u[w.id]||0)+q*mult;
      }
    }
    if(film){
      const b=resolveBubble(prod||{},categories);
      if(b.cm2>0)u[film.id]=(u[film.id]||0)+q*b.cm2;
    }
  }
  return u;
}

function guessCat(name,products){const k=norm(name);if(!k)return 'other';for(const p of products||[]){if(p.packaging&&norm(p.packaging)===k)return 'packaging';if(p.fastening&&norm(p.fastening)===k)return 'fastening';if(p.clicker&&norm(p.clicker)===k)return 'clicker'}return 'other'}

function migrate(db){
  let ch=false;
  if(!Array.isArray(db.users)||db.users.length<2){for(const d of defaultDb().users)if(!db.users.some(u=>u.id===d.id||u.role===d.role)){db.users.push(d);ch=true}}
  for(const u of db.users)if(!u.pin||!u.pin.salt||!u.pin.hash){u.pin=hashPin(u.role==='admin'?'2468':'1357');ch=true}
  if(!Array.isArray(db.categories)){db.categories=[];ch=true}
  for(const c of db.categories){
    if(c.bubbleWrapWidthCm===undefined){c.bubbleWrapWidthCm=0;ch=true}
    if(c.bubbleWrapHeightCm===undefined){c.bubbleWrapHeightCm=0;ch=true}
    if(c.bubbleWrapMarginPct===undefined){c.bubbleWrapMarginPct=DEFAULT_MARGIN;ch=true}
  }
  for(const p of db.products){
    if(!Array.isArray(p.photos)){p.photos=p.photo?[p.photo]:[];ch=true}
    if(p.photo===undefined){p.photo=null;ch=true}
    if(p.photo&&!p.photos.includes(p.photo)){p.photos.unshift(p.photo);ch=true}
    if(!p.photo&&p.photos.length){p.photo=p.photos[0];ch=true}
    if(p.packaging===undefined){p.packaging='';ch=true}
    if(p.fastening===undefined){p.fastening='';ch=true}
    if(p.clicker===undefined){p.clicker='';ch=true}
    if(p.clickerCountPerItem===undefined){p.clickerCountPerItem=String(p.clicker||'').trim()?1:0;ch=true}
    else if(!String(p.clicker||'').trim()&&Number(p.clickerCountPerItem)>0){p.clickerCountPerItem=0;ch=true}
    if(p.categoryId===undefined){p.categoryId=null;ch=true}
    if(p.bubbleWrapWidthCm===undefined){p.bubbleWrapWidthCm=0;ch=true}
    if(p.bubbleWrapHeightCm===undefined){p.bubbleWrapHeightCm=0;ch=true}
    if(p.bubbleWrapMarginPct===undefined){p.bubbleWrapMarginPct=DEFAULT_MARGIN;ch=true}
    if(p.bubbleWrapCm2===undefined){p.bubbleWrapCm2=0;ch=true}
    if('stockStatus' in p){delete p.stockStatus;ch=true}
  }
  for(const e of db.entries){
    if('paid' in e){delete e.paid;ch=true}
    if('paidAt' in e){delete e.paidAt;ch=true}
    if(e.clicker===undefined){e.clicker='';ch=true}
    if(e.clickerCount===undefined){e.clickerCount=String(e.clicker||'').trim()?1:0;ch=true}
    else if(!String(e.clicker||'').trim()&&Number(e.clickerCount)>0){e.clickerCount=0;ch=true}
  }
  if(!Array.isArray(db.deposits)){db.deposits=[];ch=true}
  if(!Array.isArray(db.warehouse)){db.warehouse=[];ch=true}
  for(const w of db.warehouse){
    if(w.received===undefined){w.received=Number(w.quantity!==undefined?w.quantity:0);ch=true}
    if(w.minQty===undefined){w.minQty=10;ch=true}
    if(!w.category||!CATS.includes(w.category)){w.category=guessCat(w.name,db.products);ch=true}
    if(!w.unit||!UNITS.includes(w.unit)){w.unit='pcs';ch=true}
    if('quantity' in w){delete w.quantity;ch=true}
  }
  if(!db.branding||typeof db.branding!=='object'){db.branding={banner:null,avatar:null};ch=true}
  else{if(db.branding.banner===undefined){db.branding.banner=null;ch=true}if(db.branding.avatar===undefined){db.branding.avatar=null;ch=true}}
  return ch;
}
function loadDb(){
  if(!fs.existsSync(DB_FILE)){const d=defaultDb();fs.writeFileSync(DB_FILE,JSON.stringify(d,null,2),'utf8');return d}
  let db;try{db=JSON.parse(fs.readFileSync(DB_FILE,'utf8'))}catch(e){console.error('Не удалось прочитать database.json:',e.message);process.exit(1)}
  db.users||=[];db.products||=[];db.entries||=[];db.deposits||=[];db.warehouse||=[];db.categories||=[];
  if(migrate(db)){try{const s=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);fs.copyFileSync(DB_FILE,path.join(DATA_DIR,`database.backup-${s}.json`))}catch(e){}fs.writeFileSync(DB_FILE,JSON.stringify(db,null,2),'utf8')}
  return db;
}
let db=loadDb();
function saveDb(){const t=DB_FILE+'.tmp';fs.writeFileSync(t,JSON.stringify(db,null,2),'utf8');fs.renameSync(t,DB_FILE)}

const sessions=new Map();
const makeToken=()=>crypto.randomBytes(32).toString('hex');
setInterval(()=>{const n=Date.now();for(const [t,s] of sessions)if(s.expires<n)sessions.delete(t)},3600000).unref();

app.use(express.json({limit:'50mb'}));
app.use(express.static(path.join(ROOT,'public')));
app.use('/uploads/toys',express.static(UPLOAD_DIR));
app.use('/uploads/brand',express.static(BRAND_DIR));

function auth(req,res,next){
  const ck=req.headers.cookie||'';const m=ck.split(';').map(x=>x.trim()).find(x=>x.startsWith('toy_session='));
  const token=m&&m.slice('toy_session='.length);const s=token&&sessions.get(token);
  if(!s||s.expires<Date.now()){if(token)sessions.delete(token);return res.status(401).json({error:'Сначала войдите по PIN-коду.'})}
  const u=db.users.find(x=>x.id===s.userId);if(!u)return res.status(401).json({error:'Пользователь не найден.'});
  req.user=u;req.token=token;next();
}
function adminOnly(req,res,next){if(req.user.role!=='admin')return res.status(403).json({error:'Недостаточно прав.'});next()}
const safeUser=u=>({id:u.id,name:u.name,role:u.role});
const validPin=p=>typeof p==='string'&&/^\d{4,8}$/.test(p);
const nid=()=>crypto.randomUUID();

function saveImg(dataUrl,dir,prefix){
  if(typeof dataUrl!=='string')return null;
  const m=dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);if(!m)return null;
  const ext=m[1].toLowerCase()==='jpeg'?'jpg':m[1].toLowerCase();
  const buf=Buffer.from(m[2],'base64');if(!buf.length)return null;
  if(buf.length>MAX_BYTES){const e=new Error('Изображение больше 8 МБ.');e.status=400;throw e}
  const fn=crypto.randomUUID()+'.'+ext;fs.writeFileSync(path.join(dir,fn),buf);return prefix+'/'+fn;
}
function delImg(p,dir,prefix){if(!p||typeof p!=='string'||!p.startsWith(prefix+'/'))return;try{const f=path.join(dir,path.basename(p));if(fs.existsSync(f))fs.unlinkSync(f)}catch(e){}}
const savePhoto=d=>saveImg(d,UPLOAD_DIR,'/uploads/toys');
const delPhoto=p=>delImg(p,UPLOAD_DIR,'/uploads/toys');
const delBrand=p=>delImg(p,BRAND_DIR,'/uploads/brand');

function processPhotos(list,coverIdx,coverPhoto){
  if(!Array.isArray(list))return{error:'Некорректный список фото.'};
  if(list.length>MAX_PHOTOS)return{error:`Не больше ${MAX_PHOTOS} фото.`};
  const out=[],newly=[];
  try{
    for(const it of list){
      if(typeof it!=='string'||!it)return{error:'Некорректный элемент фото.'};
      if(/^\/uploads\/toys\/[A-Za-z0-9._-]+$/.test(it))out.push(it);
      else if(/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(it)){const s=savePhoto(it);if(!s)return{error:'Некорректный формат фото.'};out.push(s);newly.push(s)}
      else return{error:'Некорректный формат ссылки на фото.'};
    }
  }catch(e){newly.forEach(delPhoto);return{error:e.message||'Ошибка сохранения фото.'}}
  let cover=null;
  if(out.length){
    const ci=Number(coverIdx);
    if(coverIdx!==undefined&&coverIdx!==null&&Number.isInteger(ci)&&ci>=0&&ci<out.length)cover=out[ci];
    else if(typeof coverPhoto==='string'){const i=list.indexOf(coverPhoto);cover=(i>=0&&i<out.length)?out[i]:(out.includes(coverPhoto)?coverPhoto:out[0])}
    else cover=out[0];
  }
  return{photos:out,photo:cover};
}

app.get('/api/status',(q,r)=>r.json({ok:true,app:'Учёт игрушек'}));
app.post('/api/login',(req,res)=>{
  const pin=String(req.body&&req.body.pin||'');const u=db.users.find(x=>verifyPin(pin,x.pin));
  if(!u)return res.status(401).json({error:'Неверный PIN-код.'});
  const t=makeToken();sessions.set(t,{userId:u.id,expires:Date.now()+SESSION_TTL});
  res.setHeader('Set-Cookie',`toy_session=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL/1000}`);
  res.json({user:safeUser(u)});
});
app.post('/api/logout',auth,(req,res)=>{sessions.delete(req.token);res.setHeader('Set-Cookie','toy_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');res.json({ok:true})});
app.get('/api/me',auth,(req,res)=>res.json({user:safeUser(req.user)}));

app.get('/api/data',auth,(req,res)=>{
  const categories=(db.categories||[]).map(c=>{
    const w=Number(c.bubbleWrapWidthCm)||0,h=Number(c.bubbleWrapHeightCm)||0;
    const m=c.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(c.bubbleWrapMarginPct);
    return{id:c.id,name:c.name,bubbleWrapWidthCm:w,bubbleWrapHeightCm:h,bubbleWrapMarginPct:m,bubbleWrapCm2:calcBubbleCm2(w,h,m)};
  });
  const products=db.products.map(p=>{
    const ph=Array.isArray(p.photos)&&p.photos.length?p.photos:(p.photo?[p.photo]:[]);
    const b=resolveBubble(p,db.categories);
    return{
      id:p.id,name:p.name,price:p.price,active:p.active,
      packaging:p.packaging||'',fastening:p.fastening||'',clicker:p.clicker||'',
      clickerCountPerItem:clickerCountFor(p),
      categoryId:p.categoryId||null,
      bubbleWrapWidthCm:Number(p.bubbleWrapWidthCm)||0,
      bubbleWrapHeightCm:Number(p.bubbleWrapHeightCm)||0,
      bubbleWrapMarginPct:p.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(p.bubbleWrapMarginPct),
      bubbleWrapCm2:b.cm2,
      bubbleWrapSource:b.source,
      effBubbleWrapWidthCm:b.widthCm,
      effBubbleWrapHeightCm:b.heightCm,
      effBubbleWrapMarginPct:b.marginPct,
      photos:ph,photo:p.photo||ph[0]||null
    };
  });
  const entries=db.entries.slice().sort((a,b)=>b.date.localeCompare(a.date)||String(b.createdAt).localeCompare(String(a.createdAt)));
  const deposits=db.deposits.slice().sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const u=usageOf(db.warehouse,db.entries,db.products,db.categories);
  const warehouse=db.warehouse.map(w=>{const rc=Number(w.received??0),us=Number(u[w.id]||0);return{id:w.id,name:w.name,category:w.category||'other',unit:w.unit||'pcs',received:+rc.toFixed(2),used:+us.toFixed(2),quantity:+(rc-us).toFixed(2),minQty:Number(w.minQty??10),createdAt:w.createdAt}});
  res.json({users:db.users.map(safeUser),products,categories,entries,deposits,warehouse,branding:db.branding||{banner:null,avatar:null},currentUser:safeUser(req.user)});
});

app.post('/api/categories',auth,adminOnly,(req,res)=>{
  try{
    const b=req.body||{};
    const name=String(b.name||'').trim().slice(0,100);
    if(!name)return res.status(400).json({error:'Укажи название категории.'});
    if((db.categories||[]).some(c=>norm(c.name)===norm(name)))return res.status(400).json({error:'Такая категория уже есть.'});
    const w=Number(b.bubbleWrapWidthCm)||0,h=Number(b.bubbleWrapHeightCm)||0;
    const m=b.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(b.bubbleWrapMarginPct);
    if(!Number.isFinite(w)||!Number.isFinite(h)||w<0||h<0)return res.status(400).json({error:'Проверь размеры пупырки.'});
    if(!Number.isFinite(m)||m<0||m>500)return res.status(400).json({error:'Запас пупырки — от 0 до 500%.'});
    const cat={id:nid(),name,bubbleWrapWidthCm:Math.round(w*100)/100,bubbleWrapHeightCm:Math.round(h*100)/100,bubbleWrapMarginPct:Math.round(m*100)/100,createdAt:new Date().toISOString()};
    db.categories.push(cat);saveDb();
    const out=Object.assign({},cat,{bubbleWrapCm2:calcBubbleCm2(cat.bubbleWrapWidthCm,cat.bubbleWrapHeightCm,cat.bubbleWrapMarginPct)});
    res.json({category:out});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});
app.patch('/api/categories/:id',auth,adminOnly,(req,res)=>{
  try{
    const cat=(db.categories||[]).find(c=>c.id===req.params.id);
    if(!cat)return res.status(404).json({error:'Категория не найдена.'});
    const b=req.body||{};
    const name=b.name===undefined?cat.name:String(b.name).trim().slice(0,100);
    if(!name)return res.status(400).json({error:'Укажи название категории.'});
    if(db.categories.some(c=>c.id!==cat.id&&norm(c.name)===norm(name)))return res.status(400).json({error:'Такая категория уже есть.'});
    const w=b.bubbleWrapWidthCm===undefined?Number(cat.bubbleWrapWidthCm)||0:Number(b.bubbleWrapWidthCm);
    const h=b.bubbleWrapHeightCm===undefined?Number(cat.bubbleWrapHeightCm)||0:Number(b.bubbleWrapHeightCm);
    const m=b.bubbleWrapMarginPct===undefined?(cat.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(cat.bubbleWrapMarginPct)):Number(b.bubbleWrapMarginPct);
    if(!Number.isFinite(w)||!Number.isFinite(h)||w<0||h<0)return res.status(400).json({error:'Проверь размеры пупырки.'});
    if(!Number.isFinite(m)||m<0||m>500)return res.status(400).json({error:'Запас пупырки — от 0 до 500%.'});
    cat.name=name;cat.bubbleWrapWidthCm=Math.round(w*100)/100;cat.bubbleWrapHeightCm=Math.round(h*100)/100;cat.bubbleWrapMarginPct=Math.round(m*100)/100;
    saveDb();
    const out=Object.assign({},cat,{bubbleWrapCm2:calcBubbleCm2(cat.bubbleWrapWidthCm,cat.bubbleWrapHeightCm,cat.bubbleWrapMarginPct)});
    res.json({category:out});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});
app.delete('/api/categories/:id',auth,adminOnly,(req,res)=>{
  const exists=(db.categories||[]).some(c=>c.id===req.params.id);
  if(!exists)return res.status(404).json({error:'Категория не найдена.'});
  db.categories=db.categories.filter(c=>c.id!==req.params.id);
  for(const p of db.products){if(p.categoryId===req.params.id)p.categoryId=null}
  saveDb();res.json({ok:true});
});

app.post('/api/products',auth,adminOnly,(req,res)=>{
  try{
    const b=req.body||{};
    const name=String(b.name||'').trim(),price=Number(b.price);
    const packaging=String(b.packaging||'').trim().slice(0,100);
    const fastening=String(b.fastening||'').trim().slice(0,100);
    const clicker=String(b.clicker||'').trim().slice(0,100);
    const clickerCountPerItem=clicker?toCount(b.clickerCountPerItem===undefined?1:b.clickerCountPerItem):0;
    const wCm=Number(b.bubbleWrapWidthCm)||0,hCm=Number(b.bubbleWrapHeightCm)||0;
    const mPct=b.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(b.bubbleWrapMarginPct);
    let categoryId=b.categoryId===undefined?null:(b.categoryId||null);
    if(categoryId&&!db.categories.some(c=>c.id===categoryId))return res.status(400).json({error:'Категория не найдена.'});
    if(!name||name.length>80||!Number.isFinite(price)||price<0||price>1e7)return res.status(400).json({error:'Проверь название и расценку.'});
    if(wCm<0||hCm<0||!Number.isFinite(wCm)||!Number.isFinite(hCm))return res.status(400).json({error:'Проверь размеры пупырки.'});
    if(!Number.isFinite(mPct)||mPct<0||mPct>500)return res.status(400).json({error:'Запас пупырки должен быть от 0 до 500%.'});
    let inp=[];if(Array.isArray(b.photos))inp=b.photos;else if(b.photo)inp=[b.photo];
    const p=processPhotos(inp,b.coverIndex,b.coverPhoto);if(p.error)return res.status(400).json({error:p.error});
    const prod={id:nid(),name,price:Math.round(price*100)/100,packaging,fastening,clicker,clickerCountPerItem,categoryId,bubbleWrapWidthCm:Math.round(wCm*100)/100,bubbleWrapHeightCm:Math.round(hCm*100)/100,bubbleWrapMarginPct:Math.round(mPct*100)/100,bubbleWrapCm2:0,photos:p.photos,photo:p.photo,active:true};
    prod.bubbleWrapCm2=resolveBubble(prod,db.categories).cm2;
    db.products.push(prod);saveDb();res.json({product:prod});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.patch('/api/products/:id',auth,adminOnly,(req,res)=>{
  try{
    const p=db.products.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Изделие не найдено.'});
    const b=req.body||{};
    const name=String(b.name??p.name).trim(),price=Number(b.price??p.price);
    const active=b.active===undefined?p.active:Boolean(b.active);
    const packaging=b.packaging===undefined?p.packaging:String(b.packaging).trim().slice(0,100);
    const fastening=b.fastening===undefined?p.fastening:String(b.fastening).trim().slice(0,100);
    const clicker=b.clicker===undefined?p.clicker:String(b.clicker).trim().slice(0,100);
    let cc;
    if(b.clickerCountPerItem===undefined) cc=(p.clickerCountPerItem===undefined?(clicker?1:0):p.clickerCountPerItem);
    else cc=b.clickerCountPerItem;
    const clickerCountPerItem=clicker?toCount(cc):0;
    const wCm=b.bubbleWrapWidthCm===undefined?Number(p.bubbleWrapWidthCm)||0:Number(b.bubbleWrapWidthCm);
    const hCm=b.bubbleWrapHeightCm===undefined?Number(p.bubbleWrapHeightCm)||0:Number(b.bubbleWrapHeightCm);
    const mPct=b.bubbleWrapMarginPct===undefined?(p.bubbleWrapMarginPct===undefined?DEFAULT_MARGIN:Number(p.bubbleWrapMarginPct)):Number(b.bubbleWrapMarginPct);
    let categoryId=p.categoryId||null;
    if(b.categoryId!==undefined){categoryId=b.categoryId||null;if(categoryId&&!db.categories.some(c=>c.id===categoryId))return res.status(400).json({error:'Категория не найдена.'})}
    if(!name||name.length>80||!Number.isFinite(price)||price<0||price>1e7)return res.status(400).json({error:'Проверь название и расценку.'});
    if(!Number.isFinite(wCm)||!Number.isFinite(hCm)||wCm<0||hCm<0)return res.status(400).json({error:'Проверь размеры пупырки.'});
    if(!Number.isFinite(mPct)||mPct<0||mPct>500)return res.status(400).json({error:'Запас пупырки должен быть от 0 до 500%.'});
    const old=Array.isArray(p.photos)&&p.photos.length?p.photos.slice():(p.photo?[p.photo]:[]);
    let fin=old,cover=p.photo||old[0]||null,changed=false;
    if(Array.isArray(b.photos)){const pr=processPhotos(b.photos,b.coverIndex,b.coverPhoto);if(pr.error)return res.status(400).json({error:pr.error});fin=pr.photos;cover=pr.photo;changed=true}
    else if(b.photo!==undefined){
      if(b.photo===null||b.photo===''){fin=[];cover=null}
      else{const pr=processPhotos([b.photo],0,null);if(pr.error)return res.status(400).json({error:pr.error});fin=pr.photos;cover=pr.photo}
      changed=true;
    }else if(b.coverIndex!==undefined||b.coverPhoto!==undefined){
      if(fin.length){const ci=Number(b.coverIndex);if(b.coverIndex!==undefined&&b.coverIndex!==null&&Number.isInteger(ci)&&ci>=0&&ci<fin.length)cover=fin[ci];else if(typeof b.coverPhoto==='string'&&fin.includes(b.coverPhoto))cover=b.coverPhoto}
    }
    if(changed){const set=new Set(fin);old.forEach(o=>{if(!set.has(o))delPhoto(o)})}
    Object.assign(p,{name,price:Math.round(price*100)/100,packaging,fastening,clicker,clickerCountPerItem,categoryId,bubbleWrapWidthCm:Math.round(wCm*100)/100,bubbleWrapHeightCm:Math.round(hCm*100)/100,bubbleWrapMarginPct:Math.round(mPct*100)/100,active,photos:fin,photo:cover});
    p.bubbleWrapCm2=resolveBubble(p,db.categories).cm2;
    saveDb();res.json({product:p});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.delete('/api/products/:id',auth,adminOnly,(req,res)=>{
  const p=db.products.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Изделие не найдено.'});
  (Array.isArray(p.photos)&&p.photos.length?p.photos:(p.photo?[p.photo]:[])).forEach(delPhoto);
  db.products=db.products.filter(x=>x.id!==req.params.id);
  saveDb();res.json({ok:true});
});

app.post('/api/entries',auth,(req,res)=>{
  const b=req.body||{},date=String(b.date||''),note=String(b.note||'').trim().slice(0,500),items=b.items,createdAt=new Date().toISOString();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date)))return res.status(400).json({error:'Укажи корректную дату.'});
  if(!Array.isArray(items)||!items.length)return res.status(400).json({error:'Добавь хотя бы одно изделие.'});
  let ownerId=req.user.id;
  if(req.user.role==='admin'&&b.userId){
    const target=db.users.find(u=>u.id===b.userId);
    if(!target)return res.status(400).json({error:'Пользователь не найден.'});
    ownerId=target.id;
  }
  const arr=[];
  for(const it of items){
    const p=db.products.find(x=>x.id===it.productId&&x.active),qty=Number(it.quantity);
    if(!p)return res.status(400).json({error:'Выбрано недействительное изделие.'});
    if(!Number.isInteger(qty)||qty<1||qty>100000)return res.status(400).json({error:'Количество от 1 до 100000.'});
    arr.push({id:nid(),userId:ownerId,productId:p.id,productName:p.name,price:p.price,packaging:p.packaging||'',fastening:p.fastening||'',clicker:p.clicker||'',clickerCount:clickerCountFor(p),quantity:qty,total:Math.round(p.price*qty*100)/100,date,note,createdAt});
  }
  db.entries.push(...arr);saveDb();res.json({entries:arr});
});

app.patch('/api/entries/:id',auth,(req,res)=>{
  const e=db.entries.find(x=>x.id===req.params.id);if(!e)return res.status(404).json({error:'Запись не найдена.'});
  if(req.user.role!=='admin'&&e.userId!==req.user.id)return res.status(403).json({error:'Можно редактировать только свои записи.'});
  const b=req.body||{};
  const productId=b.productId!==undefined?b.productId:e.productId;
  const p=db.products.find(x=>x.id===productId);
  if(!p)return res.status(404).json({error:'Изделие не найдено.'});
  if(!p.active&&p.id!==e.productId)return res.status(400).json({error:'Изделие отключено — выбери другое.'});
  const qty=b.quantity===undefined?e.quantity:Number(b.quantity);
  if(!Number.isInteger(qty)||qty<1||qty>100000)return res.status(400).json({error:'Количество от 1 до 100000.'});
  e.productId=p.id;e.productName=p.name;e.price=p.price;
  e.packaging=p.packaging||'';e.fastening=p.fastening||'';e.clicker=p.clicker||'';
  e.clickerCount=clickerCountFor(p);
  e.quantity=qty;e.total=Math.round(p.price*qty*100)/100;
  saveDb();res.json({entry:e});
});

app.post('/api/shifts/:createdAt/entries',auth,(req,res)=>{
  const ref=db.entries.find(x=>x.createdAt===req.params.createdAt);
  if(!ref)return res.status(404).json({error:'Смена не найдена.'});
  if(req.user.role!=='admin'&&ref.userId!==req.user.id)return res.status(403).json({error:'Недостаточно прав.'});
  const b=req.body||{};
  const p=db.products.find(x=>x.id===b.productId);
  if(!p)return res.status(404).json({error:'Изделие не найдено.'});
  const qty=Number(b.quantity);
  if(!Number.isInteger(qty)||qty<1||qty>100000)return res.status(400).json({error:'Количество от 1 до 100000.'});
  const entry={id:nid(),userId:ref.userId,productId:p.id,productName:p.name,price:p.price,packaging:p.packaging||'',fastening:p.fastening||'',clicker:p.clicker||'',clickerCount:clickerCountFor(p),quantity:qty,total:Math.round(p.price*qty*100)/100,date:ref.date,note:ref.note||'',createdAt:ref.createdAt};
  db.entries.push(entry);saveDb();res.json({entry:entry});
});

app.patch('/api/shifts/:createdAt/worker',auth,adminOnly,(req,res)=>{
  const userId=String(req.body&&req.body.userId||'');
  const target=db.users.find(u=>u.id===userId);
  if(!target)return res.status(400).json({error:'Пользователь не найден.'});
  let count=0;
  for(const e of db.entries){if(e.createdAt===req.params.createdAt){e.userId=target.id;count++}}
  if(!count)return res.status(404).json({error:'Смена не найдена.'});
  saveDb();res.json({ok:true,userId:target.id,updated:count});
});

app.delete('/api/entries/:id',auth,(req,res)=>{
  const e=db.entries.find(x=>x.id===req.params.id);if(!e)return res.status(404).json({error:'Запись не найдена.'});
  if(req.user.role!=='admin'&&e.userId!==req.user.id)return res.status(403).json({error:'Можно удалять только свои записи.'});
  db.entries=db.entries.filter(x=>x.id!==req.params.id);saveDb();res.json({ok:true});
});

app.post('/api/deposits',auth,adminOnly,(req,res)=>{
  try{
    const b=req.body||{},amount=Number(b.amount),note=String(b.note||'').trim().slice(0,250),date=String(b.date||new Date().toLocaleDateString('en-CA'));
    if(!Number.isFinite(amount)||amount===0||Math.abs(amount)>1e8)return res.status(400).json({error:'Введи корректную сумму.'});
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date)))return res.status(400).json({error:'Укажи корректную дату.'});
    const d={id:nid(),amount:Math.round(amount*100)/100,note,date,createdAt:new Date().toISOString()};
    db.deposits.push(d);saveDb();res.json({deposit:d});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});
app.delete('/api/deposits/:id',auth,adminOnly,(req,res)=>{
  if(!db.deposits.some(d=>d.id===req.params.id))return res.status(404).json({error:'Запись не найдена.'});
  db.deposits=db.deposits.filter(d=>d.id!==req.params.id);saveDb();res.json({ok:true});
});

app.post('/api/warehouse',auth,adminOnly,(req,res)=>{
  try{
    const b=req.body||{},name=String(b.name||'').trim().slice(0,100),qIn=Number(b.quantity);
    const minQty=b.minQty===undefined?10:Number(b.minQty);
    const category=CATS.includes(b.category)?b.category:'packaging';
    const unit=UNITS.includes(b.unit)?b.unit:'pcs';
    if(!name)return res.status(400).json({error:'Укажи название расходника.'});
    if(!Number.isFinite(qIn))return res.status(400).json({error:'Укажи корректное количество.'});
    if(!Number.isFinite(minQty)||minQty<0)return res.status(400).json({error:'Укажи корректный порог.'});
    if(db.warehouse.some(w=>norm(w.name)===norm(name)))return res.status(400).json({error:'Такой расходник уже есть на складе.'});
    const tmp=usageOf([{id:'t',name,unit}],db.entries,db.products,db.categories);
    const item={id:nid(),name,category,unit,received:+((qIn+(tmp['t']||0))).toFixed(2),minQty:+minQty.toFixed(2),createdAt:new Date().toISOString()};
    db.warehouse.push(item);saveDb();res.json({item});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.patch('/api/warehouse/:id',auth,adminOnly,(req,res)=>{
  try{
    const w=db.warehouse.find(x=>x.id===req.params.id);if(!w)return res.status(404).json({error:'Расходник не найден.'});
    const b=req.body||{};
    const name=b.name===undefined?w.name:String(b.name).trim().slice(0,100);
    const minQty=b.minQty===undefined?w.minQty:Number(b.minQty);
    const category=b.category===undefined?(w.category||'other'):(CATS.includes(b.category)?b.category:(w.category||'other'));
    const unit=b.unit===undefined?(w.unit||'pcs'):(UNITS.includes(b.unit)?b.unit:(w.unit||'pcs'));
    if(!name)return res.status(400).json({error:'Укажи название.'});
    if(!Number.isFinite(minQty)||minQty<0)return res.status(400).json({error:'Укажи корректный порог.'});
    if(db.warehouse.some(x=>x.id!==w.id&&norm(x.name)===norm(name)))return res.status(400).json({error:'Расходник с таким названием уже есть.'});
    const tmp=db.warehouse.map(x=>x.id===w.id?{...x,name,unit}:x);
    const u=usageOf(tmp,db.entries,db.products,db.categories),used=u[w.id]||0;
    if(b.quantity!==undefined){const q=Number(b.quantity);if(!Number.isFinite(q))return res.status(400).json({error:'Укажи корректное количество.'});w.received=+(q+used).toFixed(2)}
    w.name=name;w.minQty=+minQty.toFixed(2);w.category=category;w.unit=unit;
    saveDb();res.json({item:w});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.post('/api/warehouse/:id/receive',auth,adminOnly,(req,res)=>{
  try{
    const w=db.warehouse.find(x=>x.id===req.params.id);if(!w)return res.status(404).json({error:'Расходник не найден.'});
    const add=Number(req.body&&req.body.add);
    if(!Number.isFinite(add)||add<=0)return res.status(400).json({error:'Введи положительное число.'});
    w.received=+((Number(w.received)||0)+add).toFixed(2);saveDb();res.json({item:w});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.delete('/api/warehouse/:id',auth,adminOnly,(req,res)=>{
  if(!db.warehouse.some(w=>w.id===req.params.id))return res.status(404).json({error:'Расходник не найден.'});
  db.warehouse=db.warehouse.filter(w=>w.id!==req.params.id);saveDb();res.json({ok:true});
});

app.post('/api/branding',auth,adminOnly,(req,res)=>{
  try{
    if(!db.branding)db.branding={banner:null,avatar:null};
    const b=req.body||{};let ch=false;
    for(const k of ['banner','avatar']){
      if(b[k]===undefined)continue;
      const old=db.branding[k];
      if(b[k]===null||b[k]===''){if(old)delBrand(old);db.branding[k]=null;ch=true}
      else{const s=saveImg(b[k],BRAND_DIR,'/uploads/brand');if(!s)return res.status(400).json({error:'Некорректный формат изображения.'});if(old)delBrand(old);db.branding[k]=s;ch=true}
    }
    if(ch)saveDb();res.json({branding:db.branding});
  }catch(e){res.status(500).json({error:'Ошибка сервера: '+e.message})}
});

app.post('/api/change-pin',auth,(req,res)=>{
  const b=req.body||{},o=String(b.oldPin||''),n=String(b.newPin||'');
  if(!verifyPin(o,req.user.pin))return res.status(400).json({error:'Старый PIN указан неверно.'});
  if(!validPin(n))return res.status(400).json({error:'Новый PIN — 4–8 цифр.'});
  if(db.users.some(u=>u.id!==req.user.id&&verifyPin(n,u.pin)))return res.status(400).json({error:'У другого пользователя уже такой PIN.'});
  req.user.pin=hashPin(n);saveDb();res.json({ok:true});
});
app.post('/api/admin/worker-pin',auth,adminOnly,(req,res)=>{
  const pin=String(req.body&&req.body.pin||'');
  if(!validPin(pin))return res.status(400).json({error:'PIN — 4–8 цифр.'});
  const w=db.users.find(u=>u.role==='worker');if(!w)return res.status(404).json({error:'Работник не найден.'});
  if(verifyPin(pin,req.user.pin))return res.status(400).json({error:'PIN работника должен отличаться от твоего.'});
  w.pin=hashPin(pin);saveDb();res.json({ok:true});
});

app.get('/api/export.csv',auth,(req,res)=>{
  const rows=[['Дата','Работник','Изделие','Упаковка','Крепление','Кликер','Свитчей на шт.','Количество','Цена','Сумма','Комментарий']];
  for(const e of db.entries.slice().sort((a,b)=>a.date.localeCompare(b.date))){
    const u=db.users.find(x=>x.id===e.userId);
    rows.push([e.date,u?u.name:'Удалённый пользователь',e.productName,e.packaging||'',e.fastening||'',e.clicker||'',e.clickerCount!=null?e.clickerCount:'',e.quantity,e.price,e.total,e.note||'']);
  }
  const csv='\uFEFF'+rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(';')).join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');
  res.setHeader('Content-Disposition','attachment; filename="uchet-igrushek.csv"');
  res.send(csv);
});

app.listen(PORT,'0.0.0.0',()=>console.log(`Сайт запущен на порту ${PORT}.`));
