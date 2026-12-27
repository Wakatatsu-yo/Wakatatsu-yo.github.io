(async()=>{
'use strict';
const $=id=>document.getElementById(id);
const root=$('cinema'), player=$('player'), video=$('movie'), cover=$('curtain'), hud=$('hud');
const scrub=$('scrub'), popup=$('options'), levels={auto:-1,lite:0,hd:1};
const path='/films/media/', pad=n=>String(n).padStart(2,'0');
const clock=s=>pad(Math.floor(s/60))+':'+pad(Math.floor(s%60));
const read=k=>{try{return localStorage.getItem('screening/'+k)}catch{return null}};
const write=(k,v)=>{try{localStorage.setItem('screening/'+k,v)}catch{}};
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const icon=(button,id)=>button.querySelector('use').setAttribute('href','#i-'+id);
function make(tag,cls,label){
 const node=document.createElement(tag);
 if(cls)node.className=cls;
 if(label!=null)node.textContent=label;
 return node;
}
function glyph(id){
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
 use.setAttribute('href','#i-'+id);svg.append(use);return svg;
}
const notice=s=>{$('notice').textContent=s;$('notice').hidden=!s};
function lights(day){
 const msg=day?'关灯':'开灯';
 document.documentElement.dataset.house=day?'day':'night';
 $('theme-toggle').setAttribute('aria-label',msg);
 $('theme-toggle').title=msg+' · 仅在放映厅内';
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',day?'#f6eee0':'#100e0e');
}
if($('theme-toggle')){
 lights(read('house')==='day');
 $('theme-toggle').addEventListener('click',event=>{
  event.stopImmediatePropagation();
  lights(document.documentElement.dataset.house!=='day');
  write('house',document.documentElement.dataset.house);
 },true);
}
const embedded=$('programmeData');
const items=embedded?JSON.parse(embedded.textContent):await fetch(root.dataset.program,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error();return r.json()});
const premiere=items.find(f=>f.lock),release=Date.parse(premiere?.lock.date);
const locked=f=>!!f.lock&&!f.key;
const last=f=>{const t=Number(read(f.year));return t>5&&t<f.seconds-6?t:0};
let selected, stream, blob, pending, timer, epoch=0, loaded=false, playbackStarted=false, switching=false;
let still=0, bufferTimer=0, recoveryTimer=0, transient=0, activeChapter=-1, savedAt=-1, seekTo=null, menuButton=null;
let retried=false, requestedTime=0;
let unlocking=false, retryAt=0, rate=1, pathMode='', wantPlay=false;
const hasHls=()=>!!(window.Hls?.isSupported()||video.canPlayType('application/vnd.apple.mpegurl'));
let choice=['auto','lite','hd','full'].includes(read('quality'))?read('quality'):'auto';
const qualityNames={auto:'自动',lite:'360p',hd:'720p',full:'1080p'};
const fullAvailable=f=>!!f.full&&!locked(f);
function mode(){
 if(fullAvailable(selected)&&(choice==='full'||(!selected.lock&&!hasHls())))return 'full';
 if(selected.lock)return 'hd';
 return choice==='full'?'auto':choice;
}
const showQuality=()=>{
 const v=mode();
 $('quality').hidden=locked(selected)||(selected.lock?!fullAvailable(selected):!hasHls());
 $('quality').querySelector('span').textContent=qualityNames[v];
 $('quality').setAttribute('aria-label','播放画质，当前为'+qualityNames[v]);
};
function updateLabel(f){
 const n=last(f);
 f.label.replaceChildren();
 if(locked(f))f.label.append(glyph('lock'),'跨年场');
 else f.label.textContent=n?'续播 '+clock(n):clock(f.seconds);
 f.progress.style.width=n?(100*n/f.seconds)+'%':'0';
 f.button.setAttribute('aria-label',f.year+' '+f.title+' '+f.label.textContent);
}
function remember(){
 if(!loaded||!playbackStarted||switching||video.readyState===0||video.seeking)return;
 savedAt=video.ended?0:Math.floor(video.currentTime);
 write(selected.year,savedAt);updateLabel(selected);
}
for(const f of items){
 const b=make('button','reel'), frame=make('span','frame'), image=new Image(), meta=make('span','meta');
 b.type='button';b.title=f.year+' · '+f.title;
 image.width=480;image.height=270;image.alt='';image.decoding='async';image.fetchPriority='low';image.src=path+f.year+'-thumb.jpg';
 f.progress=make('i','elapsed');frame.append(image,f.progress);
 f.label=make('small');meta.append(make('em','',String(f.year)),f.label);
 b.append(frame,meta);f.button=b;updateLabel(f);b.onclick=()=>choose(f,true);
 $('reels').append(b);
}
$('reels').addEventListener('keydown',e=>{
 if(e.ctrlKey||e.altKey||e.metaKey)return;
 const i=items.findIndex(f=>f.button===e.target);
 if(i<0||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
 const next=e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowLeft'?-1:1)+items.length)%items.length;
 e.preventDefault();
 const card=items[next].button;
 card.focus({preventScroll:true});card.scrollIntoView({block:'nearest',inline:'center',behavior:reduced.matches?'instant':'smooth'});
});
function positionStrip(instant=false){
 const rail=$('strip'), card=selected.button;
 if(rail.scrollWidth<=rail.clientWidth)return;
 const x=card.getBoundingClientRect().left-rail.getBoundingClientRect().left+rail.scrollLeft;
 rail.scrollTo({left:x-(rail.clientWidth-card.offsetWidth)/2,behavior:instant||reduced.matches?'instant':'smooth'});
}
function focusScreen(){
 const rect=player.getBoundingClientRect();
 if(rect.top<-1||rect.bottom>innerHeight)player.scrollIntoView({behavior:reduced.matches?'instant':'smooth',block:'center'});
}
function chapters(open){
 $('chapters').hidden=!open;
 $('chapterBtn').setAttribute('aria-expanded',String(open));
 $('chapterBtn').lastElementChild.textContent=open?'收起章节':'选章节';
}
function introText(){
 $('nowText').textContent=locked(selected)?'2026 年 · 跨年首映':selected.year+' 年　·　'+clock(selected.seconds)+'　·　'+selected.chapters.length+' 个章节';
}
function resetVideo(){
 epoch++;retried=false;requestedTime=0;loaded=false;wantPlay=false;playbackStarted=false;switching=false;seekTo=null;
 clearTimeout(still);clearTimeout(bufferTimer);clearTimeout(recoveryTimer);clearTimeout(transient);transient=0;
 scrub.style.setProperty('--loaded','0%');$('hoverTime').hidden=true;
 closeOptions();notice('');player.classList.remove('quiet');root.classList.remove('is-playing');
 pending?.abort();pending=null;
 stream?.destroy();stream=null;
 video.pause();video.removeAttribute('src');video.load();
 if(blob){URL.revokeObjectURL(blob);blob=null}
}
function entrance(){
 const wait=locked(selected),n=last(selected);
 activeChapter=-1;player.dataset.mode=wait?'locked':'poster';
 video.hidden=true;cover.hidden=false;$('play').hidden=wait;
 $('play').disabled=false;$('play').setAttribute('aria-label',n?'从 '+clock(n)+' 继续播放':'开始放映');
 $('countdown').hidden=!wait;hud.hidden=wait;
 for(const id of ['timeline','toggle','volumeBox','rate'])$(id).hidden=true;
 $('readout').textContent=n?'继续 '+clock(n)+' / '+clock(selected.seconds):clock(selected.seconds);
 $('chapterBtn').hidden=wait;$('ticketBtn').hidden=!wait;
 $('ticketBtn').querySelector('span').textContent=read('ticket')?'我的跨年票':'取跨年票';
 $('nowTitle').textContent=selected.title;
 player.setAttribute('aria-label',selected.year+' 年 · '+selected.title);
 showQuality();introText();
 for(const child of $('chapters').children)child.removeAttribute('aria-current');
}
function choose(f,scroll=false){
 if(f===selected){focusScreen();return}
 remember();resetVideo();savedAt=-1;selected=f;chapters(false);
 cover.src=path+f.year+'.jpg';$('chapters').replaceChildren();$('marks').replaceChildren();
 for(const i of items)i.button.setAttribute('aria-pressed',String(i===f));
 history.replaceState(null,'','#'+f.year);entrance();
 if(!locked(f))for(const [n,title] of f.chapters){
  const b=make('button');b.append(make('time','',clock(n)),title);
  b.onclick=()=>{start(n);focusScreen()};$('chapters').append(b);
  if(n>0){const marker=make('i');marker.style.left=100*n/f.seconds+'%';$('marks').append(marker)}
 }
 positionStrip(!scroll);if(scroll)focusScreen();
 if(locked(f))tick();
}
function flash(s,ms=3200){
 clearTimeout(transient);notice(s);
 transient=setTimeout(()=>{transient=0;if($('notice').textContent===s)notice('')},ms);
}
function wake(){
 clearTimeout(still);player.classList.remove('quiet');
 if(!video.paused&&loaded&&!menuButton&&seekTo===null){
  still=setTimeout(()=>{
   if(!video.paused&&loaded&&!menuButton&&!player.querySelector('button:focus-visible,input:focus-visible'))player.classList.add('quiet');
  },2450);
 }
}
function closeOptions(restore=false){
 if(menuButton){menuButton.setAttribute('aria-expanded','false');if(restore)menuButton.focus({preventScroll:true})}
 popup.hidden=true;menuButton=null;wake();
}
function options(control,list,selectedValue,apply){
 if(menuButton===control){closeOptions(true);return}
 closeOptions();menuButton=control;control.setAttribute('aria-expanded','true');
 popup.setAttribute('aria-label',control.id==='quality'?'选择播放画质':'选择播放速度');
 popup.replaceChildren();
 for(const [value,title,note] of list){
  const el=make('button','',title);
  el.setAttribute('aria-pressed',String(value===selectedValue));
  el.dataset.value=value;
  if(note)el.append(make('small','',note));
  if(value===selectedValue)el.append(glyph('check'));
  el.onclick=()=>{closeOptions(true);if(value!==selectedValue)apply(value);wake()};
  popup.append(el);
 }
 popup.hidden=false;wake();popup.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
}
$('quality').onclick=()=>{
 const list=selected.lock?[]:[['auto','自动','跟随网速']];
 if(fullAvailable(selected))list.push(['full','1080p','原片 · 60 帧']);
 list.push(['hd','720p','高清']);
 if(!selected.lock)list.push(['lite','360p','流畅']);
 options($('quality'),list,mode(),changeQuality);
};
$('rate').onclick=()=>options($('rate'),[.75,1,1.25,1.5,2].map(n=>[n,n+'×',n===1?'正常':'']),rate,n=>{
 rate=n;video.playbackRate=rate;$('rate').textContent=n+'×';
});
document.addEventListener('pointerdown',e=>{
 if(menuButton&&!popup.contains(e.target)&&!menuButton.contains(e.target)){
  closeOptions();
  if(e.target===video||e.target===cover)e.target.addEventListener('click',x=>x.stopImmediatePropagation(),{once:true,capture:true});
 }
});
document.addEventListener('focusin',e=>{if(menuButton&&!popup.contains(e.target)&&!menuButton.contains(e.target))closeOptions()});
popup.addEventListener('keydown',e=>{
 if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
 e.preventDefault();e.stopPropagation();
 const all=Array.from(popup.children), i=all.indexOf(document.activeElement);
 const next=e.key==='Home'?0:e.key==='End'?all.length-1:(i+(e.key==='ArrowDown'?1:-1)+all.length)%all.length;
 all[next].focus();
});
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
 const url='/films/premiere.mp4';
 if('serviceWorker' in navigator){
  try{
   await navigator.serviceWorker.register('/films/projection-worker.js',{type:'module',scope:'/films/'});
   if(!navigator.serviceWorker.controller)await Promise.race([
    new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true})),
    new Promise(resolve=>setTimeout(resolve,3800))
   ]);
   if(navigator.serviceWorker.controller){
    const resp=await fetch(url,{method:'HEAD',signal});
    if(resp.ok&&+resp.headers.get('Content-Length')===f.lock.size)return url;
   }
  }catch{signal.throwIfAborted()}
 }
 return fallback(f,signal);
}
function showPlayer(){
 player.dataset.mode='movie';cover.hidden=true;video.hidden=false;$('play').hidden=true;
 for(const id of ['timeline','toggle','volumeBox','rate'])$(id).hidden=false;
 scrub.max=selected.seconds;
 hud.hidden=false;wake();
}
function watchBuffer(){
 clearTimeout(recoveryTimer);
 if(!loaded||!wantPlay||(selected.lock&&pathMode!=='full'))return;
 const token=epoch,at=video.currentTime;
 recoveryTimer=setTimeout(()=>{
  if(token!==epoch||!loaded||!wantPlay||video.paused||video.readyState>=3)return;
  if(Math.abs(video.currentTime-at)>.5){watchBuffer();return}
  playbackError();
 },pathMode==='full'?18000:12000);
}
function playbackError(){
 if(!loaded&&!pending)return;
 const at=loaded?(video.currentTime||requestedTime||Number(scrub.value)||0):last(selected),resume=wantPlay;
 const full=pathMode==='full', retry=!!stream&&!retried;
 resetVideo();
 if(full&&(selected.lock||hasHls())){
  choice='auto';write('quality','auto');showQuality();
  start(at,resume);flash('原片暂时无法加载，已切换至'+(selected.lock?'高清':'自动画质')+'。');return;
 }
 // A stalled segment or interrupted level switch gets one fresh playlist at
 // the same playhead. Never keep retrying a broken source indefinitely.
 if(retry){
  retried=true;
  if(choice==='hd'){choice='auto';showQuality()}
  start(at,resume);flash('正在从刚才的位置重新缓冲…');return;
 }
 entrance();notice('暂时无法加载影片，请检查网络后重试。');
}
function setHls(url,at,token){
 const hls=stream=new Hls({startPosition:at,startLevel:Math.max(0,levels[mode()]),testBandwidth:false,
  maxBufferLength:45,maxMaxBufferLength:65,backBufferLength:20,capLevelOnFPSDrop:true,
  fpsDroppedMonitoringThreshold:.08});
 hls.on(Hls.Events.MANIFEST_PARSED,()=>{
  if(token===epoch&&mode()!=='auto')hls.loadLevel=levels[mode()];
 });
 hls.on(Hls.Events.ERROR,(_,e)=>{if(e.fatal&&token===epoch)playbackError()});
 hls.attachMedia(video);hls.loadSource(url);
}
async function start(at,autoplay=true){
 if(locked(selected)||pending)return;
 const token=epoch, f=selected;
 wantPlay=autoplay;
 at=Math.min(f.seconds-.05,Math.max(0,at));
 if(loaded&&stream&&Math.abs(at-video.currentTime)>8&&!buffered(at)){
  // Avoid carrying a half-loaded quality switch into an unbuffered chapter.
  remember();resetVideo();return start(at,autoplay);
 }
 requestedTime=at;
 try{
  if(!loaded){
   pending=new AbortController();$('play').disabled=true;
   const q=mode(),full=q==='full';
   pathMode=q;switching=true;video.preload='auto';
   if(f.lock&&!full)notice('正在准备跨年场…');
   const base=path+f.year+'/';
   // Keep the permanent Releases URL. The browser follows the temporary CDN redirect
   // and requests byte ranges itself, without requiring a CORS-enabled fetch.
   if(full)video.src=f.full;
   else if(f.lock){
    const url=await premiereURL(f,pending.signal);if(token!==epoch)return;
    video.src=url;
   }else if(window.Hls?.isSupported())setHls(base+'master.m3u8',at,token);
   else if(video.canPlayType('application/vnd.apple.mpegurl'))video.src=base+(q==='auto'?'master.m3u8':q+'/index.m3u8');
   else throw Error('No supported source');
   if(token!==epoch)return;
   video.playbackRate=rate;
   loaded=true;pending=null;$('play').disabled=false;notice('');
   showPlayer();if(document.activeElement===document.body||document.activeElement===$('play'))player.focus({preventScroll:true});
  }
  video.currentTime=at;renderTime(at);
  if(autoplay){watchBuffer();await video.play()}
 }catch(err){
  if(token!==epoch||err.name==='AbortError')return;
  if(err.name==='NotAllowedError'){wantPlay=false;flash('请轻触画面开始放映');return}
  playbackError();
 }
}
function buffered(at){
 for(let i=0;i<video.buffered.length;i++)
  if(video.buffered.start(i)<=at&&at<video.buffered.end(i))return true;
 return false;
}
function changeQuality(value){
 if(locked(selected)||pending)return;
 const prev=mode();
 choice=value;write('quality',value);showQuality();
 if(!loaded||prev===value)return;
 if(stream&&value!=='full'&&stream.levels.length){
  pathMode=value;stream.nextLevel=levels[value];return;
 }
 const at=video.currentTime||Number(scrub.value),resume=!video.paused;
 remember();resetVideo();start(at,resume);
}
function toggle(){
 if(locked(selected))return;
 if(!loaded){start(last(selected));return}
 wantPlay=video.paused;
 if(video.paused)video.play().catch(e=>{if(e.name!=='AbortError')flash('请重新播放')});
 else video.pause();
}
function showProgress(track,n){track.style.setProperty('--fill',Math.max(0,Math.min(100,n*100))+'%')}
function renderTime(t){
 const now=Math.max(0,Math.min(selected.seconds,t||0));
 scrub.value=now;showProgress(scrub,now/selected.seconds);
 const readout=clock(now)+' / '+clock(selected.seconds);
 if($('readout').textContent!==readout){
  $('readout').textContent=readout;scrub.setAttribute('aria-valuetext',readout);
 }
 if(seekTo!==null)return;
 const i=selected.chapters.findLastIndex(c=>c[0]<=now+.025);
 if(i>=0&&i!==activeChapter){
  activeChapter=i;
  $('nowText').textContent=selected.year+'　/　'+pad(i+1)+'　'+selected.chapters[i][1];
  Array.from($('chapters').children).forEach((el,j)=>i===j?el.setAttribute('aria-current','true'):el.removeAttribute('aria-current'));
 }
}
function updateControls(){
 const paused=video.paused;
 root.classList.toggle('is-playing',!paused&&loaded);
 icon($('toggle'),paused?'play':'pause');$('toggle').setAttribute('aria-label',paused?'播放':'暂停');
 wake();
}
function updateVolume(){
 const muted=video.muted||video.volume===0;
 icon($('mute'),muted?'muted':'volume');$('mute').setAttribute('aria-label',muted?'取消静音':'静音');
 $('volume').value=muted?0:video.volume;showProgress($('volume'),Number($('volume').value));
}
video.onplaying=()=>{if(!loaded)return;retried=false;requestedTime=0;clearTimeout(recoveryTimer);clearTimeout(bufferTimer);if(!transient)notice('');playbackStarted=true;switching=false;updateControls()};
video.onplay=()=>{if(loaded&&!video.paused){wantPlay=true;watchBuffer();updateControls()}};
video.onseeking=()=>{if(loaded)watchBuffer()};
video.onpause=()=>{clearTimeout(recoveryTimer);clearTimeout(bufferTimer);if(loaded&&video.paused){if(!video.error&&!switching)wantPlay=false;remember();if(!transient)notice('');updateControls()}};
video.onloadedmetadata=()=>{if(loaded){switching=false;video.playbackRate=rate;updateControls()}};
video.onwaiting=()=>{
 watchBuffer();clearTimeout(bufferTimer);
 bufferTimer=setTimeout(()=>{
  if(loaded&&!video.paused&&video.readyState<3&&!transient)notice(mode()==='full'?'正在缓冲，可以切换至较低画质':'正在缓冲…');
 },1200);
};
video.onerror=()=>{if(loaded&&video.getAttribute('src')&&video.error)playbackError()};
video.ontimeupdate=()=>{
 if(!loaded||seekTo!==null)return;
 if(playbackStarted&&Math.abs(video.currentTime-savedAt)>=4)remember();
 renderTime(video.currentTime);
};
video.onprogress=()=>{
 if(!loaded)return;
 const t=video.currentTime;
 let end=t;
 for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=t+.2&&video.buffered.end(i)>t)end=video.buffered.end(i);
 scrub.style.setProperty('--loaded',100*end/selected.seconds+'%');
};
video.onended=()=>{
 if(!loaded)return;
 write(selected.year,0);updateLabel(selected);resetVideo();entrance();
};
video.onvolumechange=updateVolume;updateVolume();
$('play').onclick=toggle;cover.onclick=toggle;$('toggle').onclick=toggle;
$('mute').onclick=()=>{if(!video.volume){video.volume=.65;video.muted=false}else video.muted=!video.muted;updateVolume()};
$('volume').oninput=()=>{video.volume=Number($('volume').value);video.muted=!video.volume};
$('chapterBtn').onclick=()=>chapters($('chapters').hidden);
player.addEventListener('pointermove',e=>{if(e.pointerType==='mouse')wake()});
player.addEventListener('focusin',wake);
video.onclick=()=>{
 if(player.classList.contains('quiet')){wake();if(matchMedia('(pointer:coarse)').matches)return}
 toggle();
};
window.addEventListener('pagehide',remember);
document.addEventListener('visibilitychange',()=>{if(document.hidden)remember()});
window.addEventListener('resize',()=>positionStrip(true));
scrub.oninput=()=>{seekTo=Number(scrub.value);renderTime(seekTo);wake()};
scrub.onchange=()=>{
 const at=Number(scrub.value);seekTo=null;
 if(loaded)start(at,!video.paused);
 wake();
};
scrub.onpointercancel=()=>{seekTo=null;wake()};
scrub.onpointermove=e=>{
 if(e.pointerType!=='mouse')return;
 const rect=scrub.getBoundingClientRect(),x=Math.max(0,Math.min(rect.width,e.clientX-rect.left));
 const t=x/rect.width*selected.seconds;
 const tip=$('hoverTime');
 tip.hidden=false;tip.textContent=clock(t)+'   '+(selected.chapters.findLast(([s])=>s<=t)?.[1]||'');
 tip.style.left=Math.max(tip.offsetWidth/2,Math.min(rect.width-tip.offsetWidth/2,x))+'px';
};
scrub.onpointerleave=()=>{$('hoverTime').hidden=true};
function fsActive(){return document.fullscreenElement===player||player.classList.contains('full-window')}
function reflectFullscreen(){
 icon($('expand'),fsActive()?'exit':'expand');
 $('expand').setAttribute('aria-label',fsActive()?'退出全屏':'全屏播放');wake();
}
async function expand(){
 try{
  if(document.fullscreenElement)await document.exitFullscreen();
  else if(player.classList.contains('full-window'))player.classList.remove('full-window');
  else if(player.requestFullscreen&&document.fullscreenEnabled)await player.requestFullscreen();
  else if(loaded&&video.webkitEnterFullscreen)video.webkitEnterFullscreen();
  else player.classList.add('full-window');
 }catch{player.classList.toggle('full-window')}
 reflectFullscreen();
}
$('expand').onclick=expand;
document.addEventListener('fullscreenchange',reflectFullscreen);
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape')return;
 if(menuButton){closeOptions(true);e.preventDefault()}
 else if(player.classList.contains('full-window')){player.classList.remove('full-window');reflectFullscreen()}
});
player.addEventListener('keydown',e=>{
 if(e.altKey||e.ctrlKey||e.metaKey||e.target.tagName==='INPUT'||locked(selected))return;
 if(e.key===' '||e.key==='Enter'){
  if(e.target!==player&&e.target!==video)return;
  e.preventDefault();toggle();
 }else if(e.key.toLowerCase()==='f'){expand()}
 else if(e.key.toLowerCase()==='m'){$('mute').click()}
 else if(loaded&&['ArrowLeft','ArrowRight'].includes(e.key)){
  e.preventDefault();video.currentTime=Math.max(0,Math.min(selected.seconds,video.currentTime+(e.key==='ArrowLeft'?-5:5)));
 }else return;
 wake();
});
const digits=Array.from(document.querySelectorAll('.digits b'));
function tick(){
 if(!premiere||premiere.key)return;
 const left=Math.max(0,Math.ceil((release-Date.now())/1000));
 const d=[Math.floor(left/86400),Math.floor(left/3600)%24,Math.floor(left/60)%60,left%60].map(pad);
 digits.forEach((b,i)=>{b.textContent=d[i]});
 $('midnight').hidden=false;
 $('midnight').querySelector('span').textContent=left?'跨年场　'+d[0]+' 天 '+d.slice(1).join(':'):'跨年场 · 正在验票';
 if(!left&&!unlocking&&Date.now()>=retryAt)unlock();
}
async function unlock(){
 unlocking=true;
 try{
   const {openEnvelope}=await import('/films/unseal.js');
   premiere.key=await openEnvelope(premiere.lock);
   // The first successful post-premiere deployment advertises the original.
   // Keep the encrypted 720p stream immediately available without this request.
   fetch(root.dataset.program,{cache:'no-cache'}).then(r=>r.json()).then(list=>{
    const current=list.find(f=>f.year===premiere.year);
    if(current?.full&&current.lock?.round===premiere.lock.round){
     premiere.full=current.full;
     if(selected===premiere){
      // Don't relabel or restart an in-progress 720p session.
      if((loaded||pending)&&choice==='full')choice='hd';
      closeOptions();showQuality();
     }
    }
   }).catch(()=>{});
   clearInterval(timer);$('ticket').close();updateLabel(premiere);
   $('midnight').querySelector('span').textContent='2026 · 跨年场已开映';
   if(selected===premiere){
    selected=null;choose(premiere);
    $('nowText').textContent='新年好，欢迎来看 2027 年的第一场电影。';
   }
 }catch{
   if(selected===premiere)notice('正在等跨年时间信标，稍后自动重试。');
   retryAt=Date.now()+8000;
 }finally{unlocking=false}
}
$('midnight').onclick=()=>choose(premiere,true);
choose(items.find(f=>'#'+f.year===location.hash)||items.filter(f=>!locked(f)).at(-1)||items[0]);
if(premiere){timer=setInterval(tick,500);tick()}
window.addEventListener('hashchange',()=>{const f=items.find(i=>'#'+i.year===location.hash);if(f)choose(f,true)});
$('ticketBtn').onclick=()=>{
 const number=read('ticket')||'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(26*Math.random())]+' '+pad(1+Math.floor(26*Math.random()));
 write('ticket',number);$('seatNo').textContent=number;$('ticketBtn').querySelector('span').textContent='我的跨年票';$('ticket').showModal();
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
 ctx.font='36px Georgia';ctx.fillText('wakatatsu-yo.github.io/films/#2026',74,1290);
 const a=document.createElement('a');a.download='2026-跨年电影票.png';a.href=c.toDataURL();a.click();
};
})().catch(()=>{const n=document.getElementById('notice');n.hidden=false;n.textContent='节目单加载失败，请刷新重试。'});
