(async()=>{
'use strict';
const $=id=>document.getElementById(id), root=$('cinema'), movie=$('movie');
const path='/films/media/', pad=n=>String(n).padStart(2,'0'),clock=s=>pad(Math.floor(s/60))+':'+pad(Math.floor(s%60));
const read=(k)=>{try{return localStorage.getItem('screening/'+k)}catch{return null}};
const write=(k,v)=>{try{localStorage.setItem('screening/'+k,v)}catch{}};
const notice=s=>{$('notice').textContent=s;$('notice').hidden=!s};
const items=await fetch(root.dataset.program,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json()});
const premiere=items.find(f=>f.lock), release=Date.parse(premiere?.lock.date);
let selected, ready=false, timer, unlocking=false, frame=0, blob, launched=false, pending, playing=false, tries=0, stream;
const quality=$('quality'), levels={auto:-1,lite:0,hd:1};
const saved=read('quality');
quality.value=Object.hasOwn(levels,saved)?saved:'auto';
let lastChapter=-1, lastSave=-1, waitingTimer;
const locked=f=>!!f.lock&&!ready;
const last=f=>{const n=Number(read(f.year));return n>5&&n<f.seconds-6?n:0};
function updateLabel(f){
 const n=last(f);
 f.label.textContent=locked(f)?'跨年首映':n?'续播 '+clock(n):clock(f.seconds);
 f.button.setAttribute('aria-label',f.year+' '+f.title+' '+f.label.textContent);
}
for(const film of items){
 const b=document.createElement('button');
 b.className='reel';b.type='button';
 const img=new Image();img.alt='';img.loading='lazy';img.fetchPriority='low';img.decoding='async';
 img.src=path+film.year+'-thumb.jpg';img.width=320;img.height=180;
 const line=document.createElement('span'),yr=document.createElement('em'),label=document.createElement('small'),name=document.createElement('strong');
 yr.textContent=film.year;name.textContent=film.title;
 line.append(yr,label);b.append(img,line,name);
 film.button=b;film.label=label;updateLabel(film);
 b.onclick=()=>choose(film,true);$('reels').append(b);
}
function entrance(){
 $('screen').hidden=false;movie.hidden=true;
 $('curtain').src=path+selected.year+'.jpg';
 $('qualityPicker').hidden=!!selected.lock;
 lastChapter=-1;
 const wait=locked(selected);
 $('countdown').hidden=!wait;document.querySelector('.entrance').hidden=wait;
 $('chapterBtn').hidden=wait;$('ticketBtn').hidden=!wait;
 $('filmLine').textContent=selected.year+'　/　'+clock(selected.seconds);
 $('play').lastElementChild.textContent=last(selected)?'继续 '+clock(last(selected)):'开始放映';
 $('nowTitle').textContent=selected.title;
 $('nowText').textContent=wait?'留一张票，等新年的第一秒。':selected.year+' 年　·　'+clock(selected.seconds)+'　·　'+selected.chapters.length+' 个章节';
 $('ticketBtn').textContent=read('ticket')?'我的跨年票':'取跨年票';
}
function remember(){
 if(!selected||!launched||!playing||movie.readyState===0)return;
 lastSave=movie.ended?0:Math.floor(movie.currentTime);
 write(selected.year,lastSave);updateLabel(selected);
}
function menu(open){
 $('chapters').hidden=!open;$('chapterBtn').setAttribute('aria-expanded',String(open));
 $('chapterBtn').lastElementChild.textContent=open?'−':'＋';
}
function choose(f,scroll=false){
 remember();frame++;launched=false;playing=false;lastSave=-1;clearTimeout(waitingTimer);
 pending?.abort();pending=null;stream?.destroy();stream=null;movie.pause();movie.removeAttribute('src');movie.load();
 if(blob){URL.revokeObjectURL(blob);blob=null}
 selected=f;notice('');menu(false);$('play').disabled=false;$('screen').classList.remove('premiere-open');
 for(const i of items)i.button.setAttribute('aria-pressed',String(i===f));
 history.replaceState(null,'','#'+f.year);
 entrance();$('chapters').replaceChildren();
 if(!locked(f))for(const [n,title] of f.chapters){
  const b=document.createElement('button'),time=document.createElement('time');time.textContent=clock(n);b.append(time,title);
  b.onclick=()=>{start(n);focusScreen()};$('chapters').append(b);
 }
 if(scroll)focusScreen();
 if(locked(f))tick();
}
function focusScreen(){
 const box=$('screen').parentElement.getBoundingClientRect();
 if(box.top<0||box.bottom>innerHeight)root.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
async function fallback(f,signal){
 const {size,chunk}=f.lock, pieces=[];
 for(let offset=0,n=0;offset<size;offset+=chunk,n++){
   const r=await fetch(path+'locked-'+String(n).padStart(3,'0')+'.bin',{signal});
   if(!r.ok)throw Error('Missing segment');
   const data=new Uint8Array(await r.arrayBuffer());
   const additionalData=new TextEncoder().encode('2026/'+offset);
   pieces.push(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData},f.key,data.subarray(12)));
   notice('正在加载跨年场 '+Math.floor(100*Math.min(1,(offset+chunk)/size))+'%');
 }
 signal.throwIfAborted();
 blob=URL.createObjectURL(new Blob(pieces,{type:'video/mp4'}));return blob;
}
async function premiereURL(f,signal){
 if('serviceWorker' in navigator){
  try{
   await navigator.serviceWorker.register('/films/projection-worker.js',{type:'module',scope:'/films/'});
   if(!navigator.serviceWorker.controller)await Promise.race([
    new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true})),
    new Promise(resolve=>setTimeout(resolve,3800))
   ]);
   if(navigator.serviceWorker.controller){
    const resp=await fetch('/films/premiere.mp4',{method:'HEAD',signal});
    if(resp.ok&&+resp.headers.get('Content-Length')===f.lock.size)return '/films/premiere.mp4';
   }
  }catch{signal.throwIfAborted()}
 }
 return fallback(f,signal);
}
function playlist(f){
 const file=quality.value==='auto'?'master.m3u8':quality.value+'/index.m3u8';
 return path+f.year+'/'+file;
}
async function start(at,autoplay=true){
 if(locked(selected)||pending)return;
 const f=selected,token=frame;
 try{
  if(!launched){
    pending=new AbortController();$('play').disabled=true;
    if(f.lock)notice('正在准备跨年场…');
    const url=f.lock?await premiereURL(f,pending.signal):playlist(f);
    if(token!==frame)return;
    if(!f.lock&&window.Hls?.isSupported()){
      stream?.destroy();
      // Start with a small segment and estimate bandwidth before moving up to HD.
      stream=new Hls({startPosition:at,startLevel:Math.max(0,levels[quality.value]),
        testBandwidth:false,maxBufferLength:45,maxMaxBufferLength:65,backBufferLength:20,
        capLevelOnFPSDrop:true,fpsDroppedMonitoringThreshold:.08});
      stream.on(Hls.Events.MANIFEST_PARSED,()=>{
        if(token===frame&&quality.value!=='auto')stream.loadLevel=levels[quality.value];
      });
      stream.on(Hls.Events.ERROR,(_,e)=>{
       if(e.fatal&&token===frame){stream?.destroy();stream=null;launched=false;entrance();notice('影片加载失败，请重新播放。')}
      });
      stream.attachMedia(movie);stream.loadSource(path+f.year+'/master.m3u8');
    }else movie.src=url;
    launched=true;pending=null;$('play').disabled=false;
  }
  notice('');$('screen').hidden=true;movie.hidden=false;
  movie.currentTime=at;
  if(autoplay)await movie.play();
 }catch(err){
  if(token!==frame)return;
  pending=null;$('play').disabled=false;
  if(err.name==='NotAllowedError'){notice('请轻触播放器开始播放');return}
  if(err.name!=='AbortError'){launched=false;entrance();notice('加载中断，请检查网络后重试。')}
 }
}
$('play').onclick=()=>start(last(selected));
$('chapterBtn').onclick=()=>menu($('chapters').hidden);
quality.onchange=()=>{
 write('quality',quality.value);
 if(!launched||selected.lock)return;
 if(stream){
  if(stream.levels.length)stream.nextLevel=levels[quality.value];
 }else{
  // Native HLS exposes no level selector. Reopen the selected playlist in place.
  const at=movie.currentTime, resume=!movie.paused;
  remember();launched=false;playing=false;
  start(at,resume);
 }
};
movie.onwaiting=()=>{
 clearTimeout(waitingTimer);
 waitingTimer=setTimeout(()=>{
  if(launched&&!movie.paused&&movie.readyState<3)
   notice(quality.value==='hd'&&!selected.lock?'正在缓冲，可切换到「流畅 360p」':'正在缓冲…');
 },1200);
};
movie.onplaying=()=>{clearTimeout(waitingTimer);notice('');playing=true};
movie.onerror=()=>{if(launched&&movie.getAttribute('src')){launched=false;entrance();notice('影片加载失败，请重新播放。')}};
movie.onpause=()=>{clearTimeout(waitingTimer);if(launched){remember();notice('')}};
window.addEventListener('pagehide',remember);
movie.ontimeupdate=()=>{
 if(!launched)return;
 const now=movie.currentTime;
 if(playing&&Math.abs(now-lastSave)>=4)remember();
 const i=selected.chapters.findLastIndex(c=>c[0]<=now+.02);
 if(i>=0&&i!==lastChapter){
  lastChapter=i;
  $('nowText').textContent=selected.year+'　/　'+pad(i+1)+'　'+selected.chapters[i][1];
  Array.from($('chapters').children).forEach((el,j)=>i===j?el.setAttribute('aria-current','true'):el.removeAttribute('aria-current'));
 }
};
movie.onended=()=>{write(selected.year,0);updateLabel(selected);playing=false;entrance()};
const digits=Array.from(document.querySelectorAll('.digits b'));
function tick(){
 if(!premiere||ready)return;
 const left=Math.max(0,Math.ceil((release-Date.now())/1000));
 const d=[Math.floor(left/86400),Math.floor(left/3600)%24,Math.floor(left/60)%60,left%60].map(pad);
 digits.forEach((b,i)=>{b.textContent=d[i]});
 $('midnight').hidden=false;
 $('midnight').textContent=left?'跨年场　'+d[0]+' 天 '+d.slice(1).join(':'):'跨年场 · 正在验票';
 if(!left&&!unlocking&&Date.now()>=tries)unlock();
}
async function unlock(){
 unlocking=true;
 try{
   const {openEnvelope}=await import('/films/unseal.js');
   premiere.key=await openEnvelope(premiere.lock);
   ready=true;clearInterval(timer);$('ticket').close();updateLabel(premiere);
   $('midnight').textContent='2026 · 跨年场已开映';
   if(selected===premiere){
    choose(premiere);$('screen').classList.add('premiere-open');
    $('nowText').textContent='新年好，欢迎来看 2027 年的第一场电影。';
   }
 }catch{
   if(selected===premiere)notice('正在等跨年时间信标，稍后自动重试。');
   tries=Date.now()+8000;
 }finally{unlocking=false}
}
$('midnight').onclick=()=>choose(premiere,true);
choose(items.find(f=>'#'+f.year===location.hash)||items.filter(f=>!locked(f)).at(-1)||items[0]);
if(premiere){timer=setInterval(tick,500);tick()}
window.addEventListener('hashchange',()=>{const f=items.find(i=>'#'+i.year===location.hash);if(f)choose(f,true)});
$('ticketBtn').onclick=()=>{
 const number=read('ticket')||'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(26*Math.random())]+' '+pad(1+Math.floor(26*Math.random()));
 write('ticket',number);$('seatNo').textContent=number;$('ticketBtn').textContent='我的跨年票';$('ticket').showModal();
};
$('saveTicket').onclick=async()=>{
 const poster=$('curtain');
 try{await poster.decode()}catch{notice('海报尚未加载，请稍后再保存票根。');return}
 if(selected!==premiere)return;
 const c=document.createElement('canvas');c.width=1080;c.height=1420;
 const ctx=c.getContext('2d');ctx.fillStyle='#10232a';ctx.fillRect(0,0,1080,1420);
 ctx.drawImage(poster,0,0,1080,608);
 ctx.fillStyle='#f8e8cb';ctx.font='34px Georgia';ctx.fillText('WAKATATSU-YO    /    ADMIT ONE',74,710);
 ctx.font='62px serif';ctx.fillText('跨年首映　·　自由座 '+$('seatNo').textContent,74,853);
 ctx.font='42px serif';ctx.fillText('2027.01.01　00:00　北京时间',74,955);
 ctx.strokeStyle='#d6a565';ctx.setLineDash([12,16]);ctx.beginPath();ctx.moveTo(74,1045);ctx.lineTo(1006,1045);ctx.stroke();
 ctx.font='38px serif';ctx.fillText('新年的第一场电影，给准时赴约的你。',74,1150);
 ctx.font='36px Georgia';ctx.fillText(location.host+'/films/#2026',74,1290);
 const a=document.createElement('a');a.download='2026-跨年电影票.png';a.href=c.toDataURL();a.click();
};
})().catch(()=>{const n=document.getElementById('notice');n.hidden=false;n.textContent='节目单加载失败，请刷新重试。'});
