// e-Rev Dash — UI, themes and the loop that feeds the bike (or touch controls) into the engine.
'use strict';
(function(){
const {Vehicle,PROFILES,clamp,ratio}=window.EREV;
const B=window.BIKE;
const $=id=>document.getElementById(id);

// ---------------- settings ----------------
const S={profile:'s1',theme:'apex',mode:'exact',map:'scale',bikeIdle:1800,bikeRed:11000,thrFull:40,smooth:120,vol:0};
try{Object.assign(S,JSON.parse(localStorage.getItem('erev-dash')||'{}'));}catch(e){}
if(!PROFILES[S.profile])S.profile={bac_mono:'s1',ferr_458:'s2',procar:'s3'}[S.profile]||'s1';
const save=()=>{try{localStorage.setItem('erev-dash',JSON.stringify(S));}catch(e){}};

const THEMES={apex:{name:'APEX',dot:'#ff1e1e'},hyper:{name:'HYPER',dot:'#21d4fd'},classic:{name:'CLASSIC',dot:'#ff9a1f'},pulse:{name:'PULSE',dot:'#c6ff00'}};
const SANS='"Avenir Next","Segoe UI",system-ui,-apple-system,Roboto,sans-serif',MONO='ui-monospace,"SF Mono",Menlo,Consolas,monospace';

// ---------------- vehicle ----------------
const vehicle=new Vehicle();
let status='idle',profileSwitch=false;
const keys={};
let limiterHold=0,lastT=performance.now(),dispRpm=0,lastBikeGear=-1;
// ignition: off → dash dimmed + silent. On → needle sweep, then the engine fires with a small blip.
const SWEEP=1100,BLIP=320;
let ign=false,ignAt=-1e9;
function startEngine(sweep){
  const v=vehicle;if(status!=='ready')return;
  v.engine.init(PROFILES[S.profile].engine);v.drivetrain.gear=0;v.drivetrain.omega=0;v.engine.throttle=0;
  ignAt=performance.now()-(sweep?0:SWEEP);
  const c=v.audio&&v.audio.ctx;if(c&&c.state!=='running')c.resume().catch(()=>{});
}
// ignition = the app/dash is on (key on, bike in neutral). The sound only plays once the
// bike's engine is actually running — or while the DEMO drawer is open.
let demo=false,demoAt=-1e9;
function setIgn(on){
  ign=on;$('app').classList.toggle('off',!on);
  if(on){if(status==='ready')startEngine(true);else if(status==='idle')loadProfile(S.profile);
  }
  else{if(demo)setDemo(false);}
  applyVolume(false);
}
function setDemo(on){
  demo=on;$('demo').classList.toggle('open',on);$('demoFab').classList.toggle('on',on);keys.thr=keys.brk=false;
  document.documentElement.style.setProperty('--drawerH',$('demo').offsetHeight+'px');$('app').classList.toggle('demoOpen',on);
  if(on){if(!ign)setIgn(true);if(status==='ready'){vehicle.engine.init(PROFILES[S.profile].engine);vehicle.drivetrain.gear=0;vehicle.drivetrain.omega=0;demoAt=performance.now()+(cranking(performance.now())?SWEEP:0);}toast('Demo','touch controls drive the sound','demo');}
  else if(B.active())toast('Back to your R15','bike data drives the sound','ok');
}
const cranking=now=>now<ignAt+SWEEP;

async function loadProfile(k){
  if(status==='loading')return;
  S.profile=k;save();renderSeg();
  status='loading';$('loading').hidden=false;$('loadBar').style.width='0%';$('loadTxt').textContent='Loading '+PROFILES[k].name+'…';
  try{
    await vehicle.init(PROFILES[k],(d,t)=>{$('loadBar').style.width=(100*d/t)+'%';});
    status='ready';if(ign)startEngine(!profileSwitch);profileSwitch=true;applyVolume(true);
  }catch(e){status='idle';$('loadTxt').textContent='Could not load this sound. Check the connection and tap the profile again.';return;}
  $('loading').hidden=true;
}
function applyVolume(now){
  const a=vehicle.audio;if(!a||!a.ctx||!a.out)return;
  const t=performance.now(),engineOff=!demo&&(!B.active()||B.bike.rpm<300),silent=!ign||cranking(t)||engineOff;
  const g=silent?0:Math.pow(10,S.vol/20);
  if(now)a.out.gain.value=g;else a.out.gain.setTargetAtTime(g,a.ctx.currentTime,ign?.06:.25);
}
document.addEventListener('visibilitychange',()=>{const c=vehicle.audio&&vehicle.audio.ctx;if(!c)return;if(document.hidden){c.state==='running'&&c.suspend().catch(()=>{});}else{c.state==='suspended'&&c.resume().catch(()=>{});}});

const bikeDriving=()=>!demo&&B.active();

// ---------------- main loop ----------------
function tick(now){
  requestAnimationFrame(tick);
  const dt=Math.min((now-lastT)/1000,.05);lastT=now;
  if(dt>0&&status==='ready'){
    const n=vehicle.engine,d=vehicle.drivetrain;
    if(!ign||cranking(now)||(!demo&&!B.active())){
      // engine stopped (or key just turned): spin down, no throttle
      n.throttle=0;if(!bikeDriving())d.gear=0;keys.thr=keys.brk=false;
      n.rpm*=Math.exp(-dt*(ign?12:3));if(n.rpm<5)n.rpm=0;n.omega=n.rpm*2*Math.PI/60;n.theta=0;n.prevTheta=0;d.theta=0;d.prevTheta=0;d.omega=0;
      if(vehicle.audio.ctx)n.applySounds(vehicle.audio.samples,0);
    }else if(bikeDriving()){
      const bk=B.bike,thrT=clamp(bk.thrRaw/Math.max(1,S.thrFull),0,1);
      n.throttle=n.throttle<thrT?Math.min(thrT,n.throttle+.2):Math.max(thrT,n.throttle-.2);   // the app's own 0.2/frame ramp
      if(S.mode==='exact'){
        if(d.gear!==bk.gear){d.gear=bk.gear;d.downShift=false;}
        let target=bk.rpm;
        if(S.map==='scale'){const lo=n.idle||1000,hi=n.limiter||9000,span=Math.max(500,S.bikeRed-S.bikeIdle);target=lo+(bk.rpm-S.bikeIdle)*(hi-lo)/span;}
        target=bk.rpm>=300?clamp(target,0,n.limiter||12000):0;
        const tau=Math.max(0,S.smooth)/1000,k=tau>0?1-Math.exp(-dt/tau):1;
        n.rpm+=(target-n.rpm)*k;n.omega=n.rpm*2*Math.PI/60;
        if(vehicle.audio.ctx)n.applySounds(vehicle.audio.samples,d.gear);
      }else{
        if(bk.gear!==lastBikeGear){lastBikeGear=bk.gear;if(d.gear!==bk.gear)d.changeGear(bk.gear);}
        vehicle.update(now,dt);
      }
    }else{
      lastBikeGear=-1;
      if(d.downShift)n.throttle=.8;
      else if(now>=demoAt&&now<demoAt+BLIP)n.throttle=clamp(n.throttle+.2,0,.6);   // demo start-up blip
      else if(keys.thr)n.throttle=clamp(n.throttle+.2,0,1);
      else n.throttle=clamp(n.throttle-.2,0,1);
      if(keys.brk)d.omega-=.3;
      vehicle.update(now,dt);
    }
    if(n.soft_limiter>0&&n.rpm>=n.soft_limiter*.985)limiterHold=now+200;
    applyVolume(false);
  }
  draw(now,dt);
}

// ---------------- telemetry for the dash ----------------
function telemetry(now,dt){
  const n=vehicle.engine,d=vehicle.drivetrain,bk=B.bike,live=bikeDriving();
  let rpm,red,lim,gearTxt,speed;
  if(live&&S.mode==='exact'){
    const tau=Math.max(.04,S.smooth/1000);dispRpm+=(bk.rpm-dispRpm)*(1-Math.exp(-dt/tau));
    rpm=dispRpm;lim=S.bikeRed;red=S.bikeRed*.97;
  }else{rpm=Math.max(0,n.rpm);lim=n.limiter||9000;red=n.soft_limiter||lim;dispRpm=rpm;}
  if(live){gearTxt=bk.gear?String(bk.gear):'N';speed=bk.speed;}
  else{gearTxt=d.gear===0?'N':String(d.gear);speed=vehicle.getVelocityKmh();}
  const max=Math.ceil(lim/1000)*1000+1000;
  if(ign&&cranking(now)){const p=(now-ignAt)/SWEEP,e=p<.5?Math.sin(p*Math.PI):Math.sin(p*Math.PI)**1.6;rpm=max*.97*e;dispRpm=0;gearTxt=live?gearTxt:'N';speed=0;}
  else if(!ign){gearTxt='–';}
  else if(!live&&!demo){gearTxt='N';rpm=0;speed=0;}
  const atLim=live&&S.mode==='exact'?rpm>=lim*.985:now<limiterHold;
  return{rpm,max,red,lim,shiftLo:lim*.72,shiftHi:red,frac:clamp(rpm/max,0,1),gearTxt,speed,thr:clamp(n.throttle,0,1),flash:atLim,now,live};
}

// ---------------- drawing ----------------
const cv=$('gauge'),cx=cv.getContext('2d');
let W=0,H=0,DPR=1;
function fit(){const r=cv.getBoundingClientRect();DPR=Math.min(3,window.devicePixelRatio||1);W=r.width;H=r.height;cv.width=Math.round(W*DPR);cv.height=Math.round(H*DPR);}
new ResizeObserver(fit).observe(cv);fit();

const rr=(c,x,y,w,h,r)=>{c.beginPath();c.moveTo(x+r,y);c.arcTo(x+w,y,x+w,y+h,r);c.arcTo(x+w,y+h,x,y+h,r);c.arcTo(x,y+h,x,y,r);c.arcTo(x,y,x+w,y,r);c.closePath();};
const fmt=v=>Math.round(v).toLocaleString('en-US');

// THEME 1 — APEX: F1-wheel shift lights, giant gear, segmented bar
function drawApex(c,w,h,T){
  const pad=w*.05,n=15,lw=w-pad*2,step=lw/n,r=Math.min(step*.36,h*.045),ly=h*.1;
  const lit=Math.ceil(ratio(T.rpm,T.shiftLo,T.shiftHi)*n),blink=T.flash&&Math.floor(T.now/60)%2===0;
  for(let i=0;i<n;i++){
    const col=i<5?'#22ff55':i<10?'#ff2020':'#3a7bff',on=T.flash?blink:i<lit;
    const x=pad+step*(i+.5);
    c.beginPath();c.arc(x,ly,r,0,7);c.fillStyle=on?(T.flash?'#3a7bff':col):'#1b1b20';
    c.shadowColor=on?(T.flash?'#3a7bff':col):'transparent';c.shadowBlur=on?r*2.4:0;c.fill();c.shadowBlur=0;
  }
  // gear
  const gs=Math.min(h*.46,w*.36);
  c.font='900 italic '+gs+'px '+SANS;c.textAlign='center';c.textBaseline='middle';
  c.fillStyle=T.flash&&blink?'#3a7bff':'#fff';c.fillText(T.gearTxt,w/2,h*.47);
  c.font='800 '+Math.max(9,h*.03)+'px '+SANS;c.fillStyle='#777';c.fillText('GEAR',w/2,h*.47+gs*.5);
  // rpm + speed side panels
  const ss=Math.min(h*.11,w*.085);
  c.textAlign='left';c.font='800 '+ss+'px '+MONO;c.fillStyle='#fff';c.fillText(fmt(T.rpm),pad,h*.42);
  c.font='800 '+Math.max(9,h*.028)+'px '+SANS;c.fillStyle='#ff1e1e';c.fillText('RPM',pad,h*.42+ss*.75);
  c.textAlign='right';c.font='800 '+ss+'px '+MONO;c.fillStyle='#fff';c.fillText(Math.round(T.speed),w-pad,h*.42);
  c.font='800 '+Math.max(9,h*.028)+'px '+SANS;c.fillStyle='#ff1e1e';c.fillText('KM/H',w-pad,h*.42+ss*.75);
  // segmented bar
  const segs=40,by=h*.8,bh=h*.075,gap=Math.max(1.5,lw/segs*.22),sw=lw/segs-gap;
  for(let i=0;i<segs;i++){
    const v=(i+.5)/segs*T.max,on=v<=T.rpm,inRed=v>=T.red;
    c.fillStyle=on?(inRed?'#ff1e1e':'#ffffff'):(inRed?'#3a0d0d':'#1d1d22');
    if(on){c.shadowColor=inRed?'#ff1e1e':'rgba(255,255,255,.6)';c.shadowBlur=8;}
    const hh=bh*(.55+.45*i/segs);rr(c,pad+i*(sw+gap),by+bh-hh,sw,hh,2);c.fill();c.shadowBlur=0;
  }
  c.font='700 '+Math.max(9,h*.028)+'px '+MONO;c.textAlign='center';c.fillStyle='#666';
  for(let k=0;k<=T.max;k+=2000){c.fillText(String(k/1000),pad+lw*k/T.max,by+bh+h*.05);}
}

// THEME 2 — HYPER: glowing 270° arc with gradient sweep
function drawHyper(c,w,h,T){
  const R=Math.min(w*.42,h/2.3),cxp=w/2,cy=h*.5+R*.04,a0=.75*Math.PI,sweep=1.5*Math.PI,ang=v=>a0+sweep*clamp(v/T.max,0,1),lw=R*.11;
  c.lineCap='round';
  c.beginPath();c.arc(cxp,cy,R,a0,a0+sweep);c.strokeStyle='rgba(255,255,255,.07)';c.lineWidth=lw;c.stroke();
  c.beginPath();c.arc(cxp,cy,R+lw*.95,ang(T.red),a0+sweep);c.strokeStyle='rgba(255,40,90,.85)';c.lineWidth=lw*.25;c.stroke();
  // ticks
  for(let v=0;v<=T.max;v+=500){
    const a=ang(v),maj=v%1000===0,r1=R-lw*.9,r2=r1-(maj?lw*.7:lw*.35);
    c.beginPath();c.moveTo(cxp+Math.cos(a)*r1,cy+Math.sin(a)*r1);c.lineTo(cxp+Math.cos(a)*r2,cy+Math.sin(a)*r2);
    c.strokeStyle=v>=T.red?'#ff3d7f':(maj?'rgba(255,255,255,.7)':'rgba(255,255,255,.25)');c.lineWidth=maj?2:1;c.lineCap='butt';c.stroke();
    if(maj){const rl=r2-lw*.7;c.font='700 '+Math.max(9,R*.085)+'px '+MONO;c.fillStyle=v>=T.red?'#ff3d7f':'#9fb4d6';c.textAlign='center';c.textBaseline='middle';c.fillText(String(v/1000),cxp+Math.cos(a)*rl,cy+Math.sin(a)*rl);}
  }
  // value arc
  if(T.rpm>10){
    let g;if(c.createConicGradient){g=c.createConicGradient(a0,cxp,cy);g.addColorStop(0,'#21d4fd');g.addColorStop(.55,'#7b5cff');g.addColorStop(.75,'#ff2d95');g.addColorStop(1,'#ff2d95');}else g='#21d4fd';
    c.beginPath();c.arc(cxp,cy,R,a0,ang(T.rpm));c.strokeStyle=g;c.lineWidth=lw;c.lineCap='round';c.shadowColor=T.flash?'#ff2d95':'#21d4fd';c.shadowBlur=T.flash?30:18;c.stroke();c.shadowBlur=0;
    const a=ang(T.rpm);c.beginPath();c.arc(cxp+Math.cos(a)*R,cy+Math.sin(a)*R,lw*.32,0,7);c.fillStyle='#fff';c.shadowColor='#fff';c.shadowBlur=16;c.fill();c.shadowBlur=0;
  }
  // centre
  c.textAlign='center';c.textBaseline='middle';
  c.font='800 '+R*.36+'px '+MONO;c.fillStyle=T.flash&&Math.floor(T.now/70)%2?'#ff2d95':'#fff';c.fillText(fmt(T.rpm),cxp,cy-R*.05);
  c.font='800 '+Math.max(9,R*.08)+'px '+SANS;c.fillStyle='#21d4fd';c.fillText('RPM',cxp,cy+R*.2);
  const gw=R*.5,gh=R*.36,gy=cy+R*.36;rr(c,cxp-gw/2,gy,gw,gh,gh*.3);c.fillStyle='rgba(33,212,253,.1)';c.fill();c.strokeStyle='rgba(33,212,253,.5)';c.lineWidth=1.5;c.stroke();
  c.font='900 italic '+gh*.78+'px '+SANS;c.fillStyle='#fff';c.fillText(T.gearTxt,cxp,gy+gh*.53);
  c.font='800 '+R*.13+'px '+MONO;c.fillStyle='#cfe3ff';c.fillText(Math.round(T.speed)+' km/h',cxp,cy+R*.98);
}

// THEME 3 — CLASSIC: analogue dial with a sprung needle on carbon
let needle={p:0,v:0},carbon=null;
function carbonPat(c){if(carbon)return carbon;const o=document.createElement('canvas');o.width=o.height=8;const g=o.getContext('2d');g.fillStyle='#16140f';g.fillRect(0,0,8,8);g.fillStyle='#1f1c16';g.fillRect(0,0,4,4);g.fillRect(4,4,4,4);g.fillStyle='rgba(255,255,255,.03)';g.fillRect(0,0,4,1);g.fillRect(4,4,4,1);carbon=c.createPattern(o,'repeat');return carbon;}
function drawClassic(c,w,h,T,dt){
  const R=Math.min(w*.44,h/2.24),cxp=w/2,cy=h*.5,a0=.75*Math.PI,sweep=1.5*Math.PI,ang=v=>a0+sweep*clamp(v/T.max,0,1);
  // sprung needle (slight overshoot like a real gauge)
  const tgt=clamp(T.rpm,0,T.max),k=180,damp=22;needle.v+=(k*(tgt-needle.p)-damp*needle.v)*dt;needle.p+=needle.v*dt;
  if(!isFinite(needle.p))needle={p:tgt,v:0};
  // bezel + face
  let g=c.createLinearGradient(0,cy-R,0,cy+R);g.addColorStop(0,'#6b6458');g.addColorStop(.5,'#1c1a16');g.addColorStop(1,'#4a453c');
  c.beginPath();c.arc(cxp,cy,R*1.06,0,7);c.fillStyle=g;c.fill();
  c.beginPath();c.arc(cxp,cy,R,0,7);c.fillStyle=carbonPat(c);c.fill();
  const rg=c.createRadialGradient(cxp,cy-R*.4,R*.1,cxp,cy,R);rg.addColorStop(0,'rgba(255,255,255,.08)');rg.addColorStop(1,'rgba(0,0,0,.35)');c.fillStyle=rg;c.fill();
  // red zone
  c.beginPath();c.arc(cxp,cy,R*.9,ang(T.red),a0+sweep);c.strokeStyle='#d6251b';c.lineWidth=R*.07;c.lineCap='butt';c.stroke();
  // ticks + numbers
  for(let v=0;v<=T.max;v+=250){
    const a=ang(v),maj=v%1000===0,mid=v%500===0,r1=R*.94,r2=R*(maj?.8:mid?.85:.88);
    c.beginPath();c.moveTo(cxp+Math.cos(a)*r1,cy+Math.sin(a)*r1);c.lineTo(cxp+Math.cos(a)*r2,cy+Math.sin(a)*r2);
    c.strokeStyle=v>=T.red?'#ff5a4a':'#f4ead6';c.lineWidth=maj?R*.018:R*.008;c.stroke();
    if(maj){c.font='italic 700 '+R*.12+'px '+SANS;c.fillStyle=v>=T.red?'#ff5a4a':'#f4ead6';c.textAlign='center';c.textBaseline='middle';c.fillText(String(v/1000),cxp+Math.cos(a)*R*.67,cy+Math.sin(a)*R*.67);}
  }
  c.font='700 '+R*.06+'px '+SANS;c.fillStyle='#b9ae98';c.textAlign='center';c.fillText('x1000 r/min',cxp,cy-R*.3);
  // gear window + speed lcd
  const gw=R*.34,gh=R*.3;rr(c,cxp-gw/2,cy+R*.2,gw,gh,R*.04);c.fillStyle='#0b0a08';c.fill();c.strokeStyle='#5a5244';c.lineWidth=1.5;c.stroke();
  c.font='900 '+gh*.8+'px '+SANS;c.fillStyle='#ff9a1f';c.textBaseline='middle';c.fillText(T.gearTxt,cxp,cy+R*.2+gh*.54);
  c.font='700 '+R*.11+'px '+MONO;c.fillStyle='#f4ead6';c.fillText(Math.round(T.speed)+' km/h',cxp,cy+R*.68);
  c.font='700 '+R*.075+'px '+MONO;c.fillStyle='#b9ae98';c.fillText(fmt(T.rpm)+' rpm',cxp,cy+R*.83);
  // shift lamp
  c.beginPath();c.arc(cxp,cy-R*.52,R*.055,0,7);const on=T.rpm>=T.shiftHi*.97;c.fillStyle=on?'#ff3b1f':'#2a1410';c.shadowColor='#ff3b1f';c.shadowBlur=on?20:0;c.fill();c.shadowBlur=0;
  // needle
  const a=ang(needle.p);c.save();c.translate(cxp,cy);c.rotate(a);
  c.beginPath();c.moveTo(-R*.14,-R*.025);c.lineTo(R*.9,-R*.006);c.lineTo(R*.9,R*.006);c.lineTo(-R*.14,R*.025);c.closePath();
  c.fillStyle='#ff9a1f';c.shadowColor='rgba(255,154,31,.7)';c.shadowBlur=12;c.fill();c.shadowBlur=0;c.restore();
  g=c.createRadialGradient(cxp-R*.02,cy-R*.02,1,cxp,cy,R*.08);g.addColorStop(0,'#777');g.addColorStop(1,'#111');c.beginPath();c.arc(cxp,cy,R*.075,0,7);c.fillStyle=g;c.fill();
}

// THEME 4 — PULSE: radial equaliser ring that breathes with the revs
function drawPulse(c,w,h,T){
  const R=Math.min(w*.44,h/2.4),cxp=w/2,cy=h*.5+R*.06,N=64,a0=.7*Math.PI,sweep=1.6*Math.PI;
  const breathe=.5+.5*Math.sin(T.now/1000*(4+12*T.frac)*Math.PI);
  // throttle halo
  const halo=c.createRadialGradient(cxp,cy,R*.2,cxp,cy,R*1.1);halo.addColorStop(0,'rgba(198,255,0,'+(.04+.16*T.thr)+')');halo.addColorStop(1,'rgba(0,0,0,0)');c.fillStyle=halo;c.fillRect(0,0,w,h);
  for(let i=0;i<N;i++){
    const f=i/(N-1),v=f*T.max,a=a0+sweep*f,lit=v<=T.rpm,inRed=v>=T.red;
    const hue=inRed?330:90-60*f;let len=R*(.12+(lit?.16+.1*breathe*(f/Math.max(.05,T.frac)):0));
    if(T.flash)len=R*(.3+.12*breathe);
    const r1=R*.72,r2=r1+len;
    c.beginPath();c.moveTo(cxp+Math.cos(a)*r1,cy+Math.sin(a)*r1);c.lineTo(cxp+Math.cos(a)*r2,cy+Math.sin(a)*r2);
    c.strokeStyle=T.flash?'#ff2d95':lit?'hsl('+hue+',100%,'+(55+10*breathe)+'%)':'rgba(255,255,255,.08)';
    c.lineWidth=Math.max(2,R*.035);c.lineCap='round';
    if(lit||T.flash){c.shadowColor=T.flash?'#ff2d95':'hsl('+hue+',100%,55%)';c.shadowBlur=10;}
    c.stroke();c.shadowBlur=0;
  }
  c.textAlign='center';c.textBaseline='middle';
  c.font='900 italic '+R*.62+'px '+SANS;c.fillStyle=T.flash?'#ff2d95':'#fff';c.fillText(T.gearTxt,cxp,cy-R*.08);
  c.font='800 '+R*.15+'px '+MONO;c.fillStyle='#c6ff00';c.fillText(fmt(T.rpm),cxp,cy+R*.36);
  c.font='800 '+Math.max(9,R*.065)+'px '+SANS;c.fillStyle='#777';c.fillText('RPM   ·   '+Math.round(T.speed)+' KM/H',cxp,cy+R*.52);
}

const DRAW={apex:drawApex,hyper:drawHyper,classic:drawClassic,pulse:drawPulse};
function draw(now,dt){
  const T=telemetry(now,dt);
  cx.setTransform(DPR,0,0,DPR,0,0);cx.clearRect(0,0,W,H);
  if(W>10&&H>10)DRAW[S.theme](cx,W,H,T,dt||.016);
  $('tpsBar').style.width=(100*T.thr)+'%';$('tpsTxt').textContent=Math.round(T.thr*100)+'%';
  ignState(now);
}

// ---------------- theme + profile pickers ----------------
function renderSeg(){
  $('profileSeg').innerHTML=Object.entries(PROFILES).map(([k,p])=>'<button data-k="'+k+'" class="'+(k===S.profile?'on':'')+'">'+p.name.toUpperCase()+'</button>').join('');
  $('themeSeg').innerHTML=Object.entries(THEMES).map(([k,t])=>'<button data-k="'+k+'" class="'+(k===S.theme?'on':'')+'"><i style="background:'+t.dot+'"></i>'+t.name+'</button>').join('');
  let grp='';$('startCards').innerHTML=Object.entries(PROFILES).map(([k,p])=>{const g=p.group||'Original sounds',h=g!==grp?'<h4>'+g+'</h4>':'';grp=g;return h+'<button class="card'+(k===S.profile?' on':'')+'" data-k="'+k+'"><span><b>'+p.name+'</b><small>'+p.sub+'</small></span><i></i></button>';}).join('');
  const on=$('profileSeg').querySelector('.on');if(on)on.scrollIntoView({block:'nearest',inline:'center'});
  $('startThemes').innerHTML=Object.entries(THEMES).map(([k,t])=>'<button data-k="'+k+'" class="'+(k===S.theme?'on':'')+'"><canvas data-k="'+k+'"></canvas>'+t.name+'</button>').join('');
  drawPreviews();
}
function setTheme(k){S.theme=k;save();document.body.dataset.theme=k;needle={p:needle.p,v:0};renderSeg();}
function drawPreviews(){
  document.querySelectorAll('#startThemes canvas').forEach(el=>{
    const r=el.getBoundingClientRect(),w=r.width||80,h=r.height||80,d=Math.min(3,devicePixelRatio||1);el.width=w*d;el.height=h*d;
    const c=el.getContext('2d');c.setTransform(d,0,0,d,0,0);const bg={apex:'#0b0b0d',hyper:'#050a18',classic:'#0f0d0a',pulse:'#070707'}[el.dataset.k];c.fillStyle=bg;c.fillRect(0,0,w,h);
    const T={rpm:7300,max:10000,red:8800,lim:9000,shiftLo:6480,shiftHi:8800,frac:.73,gearTxt:'3',speed:96,thr:.8,flash:false,now:0,live:false};
    const keep=needle;needle={p:7300,v:0};c.save();c.scale(w/320,h/320);DRAW[el.dataset.k](c,320,320,T,0);c.restore();needle=keep;
  });
}
$('profileSeg').onclick=e=>{const b=e.target.closest('button');if(b&&b.dataset.k!==S.profile||b&&status!=='ready')loadProfile(b.dataset.k);};
$('themeSeg').onclick=e=>{const b=e.target.closest('button');if(b)setTheme(b.dataset.k);};
$('startCards').onclick=e=>{const b=e.target.closest('button');if(b){S.profile=b.dataset.k;save();renderSeg();}};
$('startThemes').onclick=e=>{const b=e.target.closest('button');if(b)setTheme(b.dataset.k);};
$('startBtn').onclick=()=>{$('start').hidden=true;setIgn(true);loadProfile(S.profile);};
$('ignBtn').onclick=()=>setIgn(!ign);$('ignOff').onclick=()=>setIgn(true);
$('app').classList.add('off');
document.body.dataset.theme=S.theme;renderSeg();window.addEventListener('resize',()=>{if(!$('start').hidden)drawPreviews();});

// ---------------- input mode: MANUAL (touch / keyboard) or BIKE (R15 drives it) ----------------
$('demoFab').onclick=()=>setDemo(!demo);$('demoClose').onclick=()=>setDemo(false);

// ---------------- ignition button state + on-dash cues ----------------
// OFF (red) → ON, no bike (amber, pulsing) → BIKE READY, engine off (cyan) → RUNNING (green) / DEMO (purple)
let lastIgnState='',toastT=null;
function toast(title,sub,kind){const el=$('toast');el.className='toast show '+(kind||'');$('toastT').textContent=title;$('toastS').textContent=sub||'';clearTimeout(toastT);toastT=setTimeout(()=>el.className='toast '+(kind||''),2600);}
function ignState(now){
  const a=B.active(),run=a&&B.bike.rpm>=300;
  const st=!ign?'off':demo?'demo':cranking(now)?'sweep':run?'run':a?'ready':'wait';
  if(st===lastIgnState)return;
  const prev=lastIgnState;lastIgnState=st;
  const txt={off:'OFF',sweep:'ON',wait:'ON · NO BIKE',ready:'BIKE READY',run:'RUNNING',demo:'DEMO'}[st];
  const btn=$('ignBtn');btn.className='ign '+st;$('ignTxt').textContent=txt;btn.setAttribute('aria-pressed',ign?'true':'false');
  if(prev==='sweep'&&st==='wait')toast('Ignition on','connect your bike · or open DEMO','warn');
  else if((prev==='wait'||prev==='sweep')&&st==='ready')toast('R15 connected','start the engine to hear it','ok');
  else if((prev==='ready'||prev==='wait'||prev==='sweep')&&st==='run')toast('Engine running','sound is following your R15','run');
  else if(prev==='run'&&st==='ready')toast('Engine off','bike still connected','ok');
  else if((prev==='run'||prev==='ready')&&st==='wait')toast('Bike signal lost','reconnecting…','warn');
}

// ---------------- touch + keyboard controls ----------------
function hold(id,key){const el=$(id);
  const on=e=>{e.preventDefault();keys[key]=true;el.classList.add('down');try{el.setPointerCapture(e.pointerId);}catch(_){}};
  const off=()=>{keys[key]=false;el.classList.remove('down');};
  el.addEventListener('pointerdown',on);['pointerup','pointercancel','lostpointercapture'].forEach(t=>el.addEventListener(t,off));
  el.addEventListener('contextmenu',e=>e.preventDefault());}
hold('thrBtn','thr');hold('brkBtn','brk');
const shift=dir=>{if(status!=='ready'||!demo||!ign||cranking(performance.now()))return;dir>0?vehicle.drivetrain.nextGear():vehicle.drivetrain.prevGear();};
$('upBtn').addEventListener('pointerdown',e=>{e.preventDefault();shift(1);});
$('dnBtn').addEventListener('pointerdown',e=>{e.preventDefault();shift(-1);});
window.addEventListener('keydown',e=>{if(['Space','ArrowUp','ArrowDown'].includes(e.code))e.preventDefault();if(!demo)return;if(e.code==='KeyW')keys.thr=true;if(e.code==='KeyS')keys.brk=true;});
window.addEventListener('keyup',e=>{if(e.code==='KeyW')keys.thr=false;if(e.code==='KeyS')keys.brk=false;
  if(status!=='ready'||!demo)return;const d=vehicle.drivetrain;
  if(e.code.startsWith('Digit'))d.changeGear(+e.key);if(e.code==='ArrowUp')d.nextGear();if(e.code==='ArrowDown')d.prevGear();});

// ---------------- settings sheet ----------------
function openSheet(){$('sheet').hidden=false;}const closeSheet=()=>{$('sheet').hidden=true;};
$('setBtn').onclick=openSheet;$('bikeChip').onclick=openSheet;$('closeSheet').onclick=closeSheet;
$('sheet').onclick=e=>{if(e.target===$('sheet'))closeSheet();};
function bindNum(id,key){const el=$(id);el.value=S[key];el.onchange=()=>{const v=+el.value;if(isFinite(v)){S[key]=v;save();}};}
bindNum('bIdle','bikeIdle');bindNum('bRed','bikeRed');bindNum('tFull','thrFull');bindNum('smooth','smooth');
$('vol').value=S.vol;const volTxt=()=>{$('volO').textContent=(S.vol>0?'+':'')+S.vol+' dB';};volTxt();
$('vol').oninput=()=>{S.vol=+$('vol').value;volTxt();save();};
$('mode').value=S.mode;$('map').value=S.map;
const modeMsg=()=>{$('modeMsg').textContent=S.mode==='exact'
  ?'The car sound follows your R15\u2019s real revs, throttle and gear, so it always matches the engine.'
  :'Your throttle presses the car\u2019s accelerator and your gear picks its gear; the car\u2019s own physics does the revving, so it can drift from your real revs.';};
modeMsg();$('mode').onchange=()=>{S.mode=$('mode').value;save();modeMsg();lastBikeGear=-1;};
$('map').onchange=()=>{S.map=$('map').value;save();};

// QR
try{const q=localStorage.getItem('erev-qr');if(q){$('qr').value=q;$('remember').checked=true;}}catch(e){}
function checkQR(quiet){try{const c=B.descramble($('qr').value);$('qrMsg').innerHTML='<span class="ok">QR OK</span> · CCU '+c.ccuId+' · passkey hidden';
  try{if($('remember').checked)localStorage.setItem('erev-qr',$('qr').value.trim());else localStorage.removeItem('erev-qr');}catch(e){}return true;}
  catch(e){if(!quiet)$('qrMsg').innerHTML='<span class="er">'+e.message+'</span>';return false;}}
$('qr').oninput=()=>{if($('qr').value.trim().length>=24)checkQR();else $('qrMsg').textContent='';};
$('remember').onchange=()=>checkQR(true)||(()=>{try{localStorage.removeItem('erev-qr');}catch(e){}})();
if($('qr').value)checkQR(true);
if(!B.hasBluetooth())$('qrMsg').innerHTML='<span class="er">This browser can\u2019t use Bluetooth.</span> Open the page in BEACIO (iPhone) or Chrome (Android). Touch controls still work.';
$('connBtn').onclick=async()=>{
  if(!checkQR())return;
  try{await B.connect($('qr').value);}catch(e){$('qrMsg').innerHTML='<span class="er">'+(e&&e.message||'Connection cancelled.')+'</span>';}
};
$('discBtn').onclick=()=>B.disconnect();
let wasLive=false;
B.on(bk=>{
  const live=bk.state==='live';
  $('connBtn').disabled=bk.state!=='off';$('discBtn').disabled=bk.state==='off';
  if(live&&!wasLive){setTimeout(closeSheet,600);if(!ign)setIgn(true);}   // logged in → show the dash (ignition on)
  wasLive=live;
  $('log').innerHTML=bk.log.map(l=>'<span style="opacity:.6">'+l.t+'</span> <span class="'+(l.c||'')+'">'+l.m+'</span>').join('\n');$('log').scrollTop=1e9;
});
setInterval(()=>{
  const bk=B.bike,a=B.active(),st=bk.state;
  const led=document.querySelector('#bikeChip .led');
  led.className='led'+(a?' on':(st==='connecting'||st==='login'||st==='reconnecting')?' warn':'');
  $('bikeChipTxt').textContent=a?'BIKE LIVE':st==='connecting'?'CONNECTING':st==='login'?'LOGGING IN':st==='reconnecting'?'RECONNECTING':st==='live'?'WAITING':'BIKE';
  $('rRpm').textContent=a?fmt(bk.rpm):'–';$('rThr').textContent=a?Math.round(100*clamp(bk.thrRaw/S.thrFull,0,1))+'%':'–';
  $('rGear').textContent=a?(bk.gear?String(bk.gear):'N'):'–';
  $('rSpd').textContent=a?bk.speed:'–';$('rHz').textContent=a&&bk.hz?bk.hz.toFixed(1)+' readings per second from the bike':'';
},200);

requestAnimationFrame(tick);
window.__dash={vehicle,S,get status(){return status;}};
})();
