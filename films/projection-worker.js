import {openEnvelope} from './unseal.js';
/* Narrow scope: only the virtual URL for the premiere is handled. */
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
let state;
async function getState(){
  if(!state)state=(async()=>{
    const r=await fetch('/films/program.json',{cache:'no-cache'});
    if(!r.ok)throw Error('Off air');
    const film=(await r.json()).find(f=>f.year===2026&&f.lock);
    if(!film)throw Error('Off air');
    return {...film.lock,key:await openEnvelope(film.lock)};
  })().catch(e=>{state=null;throw e});
  return state;
}
const blocks=new Map();
function readBlock(n,s) {
  if(!blocks.has(n)){
    if(blocks.size>=6)blocks.delete(blocks.keys().next().value);
    const block=(async()=>{
      const start=n*(s.chunk+28),length=Math.min(s.size-n*s.chunk,s.chunk)+28;
      const r=await fetch('/films/media/2026.bin',{headers:{Range:'bytes='+start+'-'+(start+length-1)}});
      if(r.status!==206||!r.headers.get('Content-Range')?.startsWith('bytes '+start+'-'))throw Error('Range required');
      const data=new Uint8Array(await r.arrayBuffer());
      if(data.length!==length)throw Error('Short read');
      const aad=new TextEncoder().encode('2026/'+n*s.chunk);
      return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:aad},s.key,data.subarray(12)));
    })().catch(e=>{blocks.delete(n);throw e});
    blocks.set(n,block);
  }
  return blocks.get(n);
}
async function serve(req){
  const s=await getState();
  const range=req.headers.get('Range'), m=/^bytes=(\d*)-(\d*)$/.exec(range||'');
  const a=m?(m[1]?+m[1]:Math.max(s.size-Number(m[2]),0)):0;
  const b=m&&m[1]&&m[2]?Math.min(+m[2],s.size-1):s.size-1;
  if(a>b||a>=s.size||range&&!m)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+s.size}});
  const headers={'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':String(b-a+1),'Cache-Control':'no-store'};
  if(m)headers['Content-Range']='bytes '+a+'-'+b+'/'+s.size;
  let current=a,cancelled=false;
  const body=req.method==='HEAD'?null:new ReadableStream({
    async pull(controller){
      const n=Math.floor(current/s.chunk),block=await readBlock(n,s);
      if(cancelled)return;
      const end=Math.min((n+1)*s.chunk,b+1);
      controller.enqueue(block.slice(current-n*s.chunk,end-n*s.chunk));
      current=end;
      if(current>b)controller.close();
    },cancel(){cancelled=true}
  });
  return new Response(body,{headers,status:m?206:200});
}
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(url.origin===location.origin&&url.pathname==='/films/premiere.mp4')
    event.respondWith(serve(event.request).catch(()=>new Response(null,{status:503})));
});
