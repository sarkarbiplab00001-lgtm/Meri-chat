'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const DIR=process.env.DATA_DIR||process.env.RAILWAY_VOLUME_MOUNT_PATH||path.join(__dirname,'data'),MEDIA=path.join(DIR,'media'),DB=path.join(DIR,'db.json');
const CODE=process.env.INVITE_CODE||'';
fs.mkdirSync(MEDIA,{recursive:true});
const db=fs.existsSync(DB)?JSON.parse(fs.readFileSync(DB)):{users:{},sessions:{},contacts:{},messages:[],statuses:[],seq:0};
const save=()=>{fs.writeFileSync(DB+'.tmp',JSON.stringify(db));fs.renameSync(DB+'.tmp',DB)};
const fail=(status,msg)=>{throw Object.assign(new Error(msg),{status})};
const norm=p=>{let s=String(p||'').replace(/[\s\-()]/g,'');if(/^0\d{10}$/.test(s))s=s.slice(1);
  if(/^\d{10}$/.test(s))s='+91'+s;else if(/^91\d{10}$/.test(s))s='+'+s;return /^\+\d{8,15}$/.test(s)?s:null};
const live=new Map(),tries=new Map();
const push=(p,ev,data={})=>live.get(p)?.forEach(r=>r.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
const saved=(a,b)=>!!db.contacts[a]?.[b];
const mutual=(a,b)=>saved(a,b)&&saved(b,a);
const canSee=(v,t)=>saved(t,v)||db.messages.some(m=>m.from===t&&m.to===v);
const view=(m,u)=>{const{from,to,...r}=m;return{...r,mine:from===u,peer:from===u?to:from}};
const fresh=s=>Date.now()-s.time<864e5;
const image=d=>{const x=/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(d||'');if(!x)fail(400,'Photo sahi nahi hai');
  const id=crypto.randomBytes(16).toString('hex');fs.writeFileSync(path.join(MEDIA,id),Buffer.from(x[1],'base64'));return id};
const presence=u=>{for(const v of live.keys())if(v!==u&&canSee(v,u))push(v,'presence',{phone:u,online:live.has(u),lastSeen:db.users[u].lastSeen})};
const send=(res,code,data,head={})=>{res.writeHead(code,{'Content-Type':'application/json',...head});res.end(JSON.stringify(data))};
const body=req=>new Promise((ok,no)=>{const c=[];let n=0;req.on('data',d=>{n+=d.length;if(n>8e6){req.destroy();no(new Error('big'))}else c.push(d)});
  req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(c))||{})}catch{ok({})}});req.on('error',no)});
const TYPES={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',json:'application/json',png:'image/png'};
const FILES=['index.html','style.css','app.js','sw.js','manifest.json','icon-192.png','icon-512.png','.well-known/assetlinks.json'];

function auth(req,res,p,b){
  const phone=norm(b.phone),pass=String(b.password||'');
  if(!phone)fail(400,'Sahi phone number daalein');
  const hash=salt=>crypto.scryptSync(pass,salt,32);
  if(p==='/api/register'){
    const name=String(b.name||'').trim().slice(0,40);
    if(!name||pass.length<6)fail(400,'Naam aur kam se kam 6 akshar ka password daalein');
    if(CODE&&b.code!==CODE)fail(403,'Invite code galat hai');
    if(db.users[phone])fail(409,'Is number ka account pehle se hai');
    const salt=crypto.randomBytes(16).toString('hex');
    db.users[phone]={name,salt,hash:hash(salt).toString('hex')};
    for(const v of live.keys())if(saved(v,phone))push(v,'refresh');
  }else{
    let t=tries.get(phone);if(!t||Date.now()>t.until)tries.set(phone,t={n:0,until:Date.now()+9e5});
    if(++t.n>10)fail(429,'Bahut koshish ho gayi, 15 minute baad try karein');
    const u=db.users[phone];
    if(!u||!crypto.timingSafeEqual(hash(u.salt),Buffer.from(u.hash,'hex')))fail(401,'Number ya password galat hai');
    tries.delete(phone);
  }
  const sid=crypto.randomBytes(32).toString('hex');db.sessions[sid]=phone;save();
  const secure=req.headers['x-forwarded-proto']==='https'?'; Secure':'';
  send(res,200,{me:{phone,name:db.users[phone].name}},{'Set-Cookie':`sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}`});
}

async function handle(req,res){
  const url=new URL(req.url,'http://x'),p=url.pathname;
  if(!p.startsWith('/api/')){
    const name=p==='/'?'index.html':p.slice(1),file=path.join(__dirname,name.split('/').pop());
    if(!FILES.includes(name)||!fs.existsSync(file))return send(res,404,{error:'Nahi mila'});
    res.writeHead(200,{'Content-Type':TYPES[name.split('.').pop()]});return res.end(fs.readFileSync(file));
  }
  if(p==='/api/config')return send(res,200,{needsCode:!!CODE});
  if(req.method==='POST'&&!String(req.headers['content-type']).startsWith('application/json'))fail(415,'JSON chahiye');
  const b=req.method==='POST'?await body(req):{};
  if(p==='/api/register'||p==='/api/login')return auth(req,res,p,b);
  const sid=/(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie||'')?.[1];
  const u=sid&&db.sessions[sid];
  if(!u)fail(401,'Login karein');
  const done=(data={ok:true})=>send(res,200,data);
  const mine=db.contacts[u]||={};

  if(p==='/api/logout'){delete db.sessions[sid];save();return done()}
  if(p==='/api/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','X-Accel-Buffering':'no'});res.write(':ok\n\n');
    if(!live.has(u))live.set(u,new Set());live.get(u).add(res);
    if(live.get(u).size===1)presence(u);
    const senders=new Set();
    db.messages.forEach(m=>{if(m.to===u&&!m.delivered){m.delivered=true;senders.add(m.from)}});
    if(senders.size){save();senders.forEach(s=>push(s,'receipt'))}
    const beat=setInterval(()=>res.write(':\n\n'),25000);
    req.on('close',()=>{clearInterval(beat);live.get(u)?.delete(res);
      if(!live.get(u)?.size){live.delete(u);db.users[u].lastSeen=Date.now();save();presence(u)}});
    return;
  }
  if(p==='/api/state'){
    const msgs=db.messages.filter(m=>m.from===u||m.to===u);
    const phones=new Set([...Object.keys(mine),...msgs.map(m=>m.from===u?m.to:m.from)]);
    return done({me:{phone:u,name:db.users[u].name},peers:[...phones].map(q=>{
      const list=msgs.filter(m=>m.from===q||m.to===q),see=canSee(u,q),last=list.at(-1);
      return{phone:q,saved:mine[q],profile:db.users[q]?.name,registered:!!db.users[q],online:see&&live.has(q),
        lastSeen:see?db.users[q]?.lastSeen:null,last:last&&view(last,u),unread:list.filter(m=>m.to===u&&!m.read).length};
    })});
  }
  if(p==='/api/contacts'){
    const q=norm(b.phone),name=String(b.name||'').trim().slice(0,40);
    if(!q||!name||q===u)fail(400,'Naam aur sahi number daalein');
    mine[q]=name;save();push(q,'refresh');return done();
  }
  if(p==='/api/contacts/delete'){const q=norm(b.phone);delete mine[q];save();push(q,'refresh');return done()}
  if(p==='/api/statuses'){
    const out=new Map(),own=[];
    for(const s of db.statuses.filter(fresh)){
      if(s.phone===u)own.push(s);
      else if(mutual(u,s.phone))out.set(s.phone,[...(out.get(s.phone)||[]),s]);
    }
    return done({mine:own,others:[...out].map(([phone,items])=>({phone,items}))});
  }
  if(p==='/api/status'){
    const text=String(b.text||'').trim().slice(0,500),media=b.image?image(b.image):null;
    if(!text&&!media)fail(400,'Kuch likhein ya photo chunein');
    db.statuses=db.statuses.filter(s=>fresh(s)||(s.media&&fs.rmSync(path.join(MEDIA,s.media),{force:true}),false));
    db.statuses.push({id:++db.seq,phone:u,text,media,time:Date.now()});save();
    Object.keys(mine).filter(q=>mutual(u,q)).forEach(q=>push(q,'status'));return done();
  }
  if(p==='/api/status/delete'){
    const s=db.statuses.find(s=>s.id===b.id&&s.phone===u);
    if(s){db.statuses=db.statuses.filter(x=>x!==s);if(s.media)fs.rmSync(path.join(MEDIA,s.media),{force:true});save();
      Object.keys(mine).forEach(q=>push(q,'status'))}
    return done();
  }
  if(p.startsWith('/api/media/')){
    const id=p.slice(11);
    const ok=/^[a-f0-9]{32}$/.test(id)&&(db.messages.some(m=>m.media===id&&(m.from===u||m.to===u))||
      db.statuses.some(s=>s.media===id&&(s.phone===u||(fresh(s)&&mutual(u,s.phone)))));
    if(!ok)fail(404,'Nahi mila');
    res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=86400'});
    return res.end(fs.readFileSync(path.join(MEDIA,id)));
  }
  if(p==='/api/read'){
    const q=norm(b.with);db.messages.forEach(m=>{if(m.from===q&&m.to===u)m.read=m.delivered=true});
    save();push(q,'receipt');return done();
  }
  if(p==='/api/messages'&&req.method==='GET'){
    const q=norm(url.searchParams.get('with'));
    return done({messages:db.messages.filter(m=>(m.from===u&&m.to===q)||(m.from===q&&m.to===u)).map(m=>view(m,u))});
  }
  if(p==='/api/messages'){
    const to=norm(b.to),clientId=String(b.clientId||'').slice(0,80);
    if(!to||to===u||!db.users[to])fail(400,'Yeh number app par nahi hai');
    let m=db.messages.find(m=>m.from===u&&m.clientId===clientId);
    if(!m){
      m={from:u,to,clientId,type:b.type,time:Date.now(),delivered:live.has(to),read:false};
      if(b.type==='text'){m.text=String(b.text||'').slice(0,4000);if(!m.text)fail(400,'Message khali hai')}
      else if(b.type==='image')m.media=image(b.image);
      else if(b.type==='location'&&Number.isFinite(b.lat)&&Number.isFinite(b.lng))Object.assign(m,{lat:b.lat,lng:b.lng});
      else fail(400,'Galat message');
      m.id=++db.seq;db.messages.push(m);save();push(to,'msg',view(m,to));push(u,'msg',view(m,u));
    }
    return done({message:view(m,u)});
  }
  fail(404,'Nahi mila');
}
http.createServer((req,res)=>handle(req,res).catch(e=>{
  if(!e.status)console.error(e);
  if(!res.headersSent)send(res,e.status||500,{error:e.status?e.message:'Server mein gadbad'});
})).listen(process.env.PORT||3000,()=>console.log('Chal raha hai'));
