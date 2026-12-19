// e-Rev bike link for e-Rev Engine Sounds.
// Connects to the R15's CCU (same protocol as probe v8) and feeds the bike's
// RPM, throttle and gear into the engine-sound app in place of the keyboard.
(function(){
'use strict';
const clamp=(x,a,b)=>Math.min(Math.max(x,a),b);

// ---------------- settings ----------------
const S={mode:'exact',map:'scale',bikeIdle:1800,bikeRed:11000,thrFull:40,smooth:120,open:true};
try{Object.assign(S,JSON.parse(localStorage.getItem('erev-bike')||'{}'));}catch(e){}
const save=()=>{try{localStorage.setItem('erev-bike',JSON.stringify(S));}catch(e){}};

// ---------------- UI ----------------
const css=`
#eb-pill{position:fixed;z-index:9999;top:max(8px,env(safe-area-inset-top));right:8px;display:flex;align-items:center;gap:6px;
 font:700 12px/1 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:.08em;color:#e8e8ec;background:rgba(14,14,18,.92);
 border:1px solid #3a3a44;border-radius:999px;padding:8px 12px;cursor:pointer;-webkit-tap-highlight-color:transparent}
#eb-pill i{width:9px;height:9px;border-radius:50%;background:#555;display:inline-block}
#eb-pill i.on{background:#2eff5e;box-shadow:0 0 8px #2eff5e}#eb-pill i.warn{background:#ffb020}#eb-pill i.err{background:#ff3b30}
#eb-panel{position:fixed;z-index:9998;top:calc(max(8px,env(safe-area-inset-top)) + 42px);right:8px;width:min(360px,calc(100vw - 16px));
 max-height:calc(100vh - 70px);overflow:auto;background:rgba(14,14,18,.97);border:1px solid #3a3a44;border-radius:14px;padding:12px;
 color:#e8e8ec;font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.6)}
#eb-panel[hidden]{display:none}
#eb-panel h3{margin:0 0 8px;font:800 13px system-ui;letter-spacing:.14em;color:#8a8a93}
#eb-panel input[type=text],#eb-panel input[type=number],#eb-panel select{width:100%;box-sizing:border-box;background:#0b0b0e;color:#e8e8ec;border:1px solid #3a3a44;
 border-radius:9px;padding:9px 10px;font:15px ui-monospace,Menlo,monospace}
#eb-panel button{font:800 13px system-ui;letter-spacing:.08em;min-height:44px;padding:0 14px;border-radius:10px;border:1px solid #3a3a44;background:#1c1c22;color:#e8e8ec;margin:6px 6px 0 0;cursor:pointer}
#eb-panel button.go{background:#e10600;border-color:#ff2a24}
#eb-panel button:disabled{opacity:.4}
#eb-panel label{display:block;font-size:12px;color:#8a8a93;margin:8px 0 3px}
#eb-panel .row{display:flex;gap:8px}#eb-panel .row>*{flex:1}
#eb-panel .chk{display:flex;align-items:center;gap:6px;color:#bbb;font-size:13px;margin:6px 0 0}
#eb-panel .chk input{width:auto}
#eb-panel .read{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0 4px}
#eb-panel .read div{background:#0b0b0e;border:1px solid #2a2a32;border-radius:8px;padding:6px;text-align:center}
#eb-panel .read b{display:block;font:700 15px ui-monospace,monospace}
#eb-panel .read span{font-size:10px;color:#8a8a93;letter-spacing:.08em}
#eb-panel .hint{font-size:12px;color:#8a8a93;margin:6px 0 0}
#eb-panel .ok{color:#2eff5e}#eb-panel .er{color:#ff3b30}
#eb-panel details summary{cursor:pointer;color:#8a8a93;font-size:12px;letter-spacing:.1em;margin-top:10px}
#eb-log{font:11px/1.4 ui-monospace,monospace;background:#050507;border:1px solid #2a2a32;border-radius:8px;padding:8px;height:110px;overflow:auto;white-space:pre-wrap;margin-top:6px}
`;
const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
const pill=document.createElement('div');pill.id='eb-pill';pill.innerHTML='<i id="eb-dot"></i><span id="eb-pilltxt">BIKE</span>';
const panel=document.createElement('div');panel.id='eb-panel';
panel.innerHTML=`
<h3>BIKE INPUT · R15</h3>
<label>Bike QR (24 characters from the CCU sticker)</label>
<input id="eb-qr" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="24 characters">
<div class="chk"><input type="checkbox" id="eb-rem"><span>remember on this phone</span></div>
<div class="hint" id="eb-qrout"></div>
<div><button class="go" id="eb-conn">CONNECT BIKE</button><button id="eb-disc" disabled>DISCONNECT</button></div>
<div class="read">
 <div><b id="eb-rpm">–</b><span>BIKE RPM</span></div>
 <div><b id="eb-thr">–</b><span>THROTTLE</span></div>
 <div><b id="eb-gear">–</b><span>GEAR</span></div>
 <div><b id="eb-spd">–</b><span>KM/H</span></div>
</div>
<label>How the bike drives the sound</label>
<select id="eb-mode">
 <option value="exact">Bike RPM → sound (exact, follows your engine)</option>
 <option value="sim">Bike throttle + gear → car simulator</option>
</select>
<div class="hint" id="eb-modehint"></div>
<details><summary>TUNING</summary>
 <label>RPM mapping (exact mode)</label>
 <select id="eb-map"><option value="scale">Scale bike idle–redline to the car's idle–limiter</option><option value="direct">1 : 1 (bike RPM as is)</option></select>
 <div class="row"><div><label>Bike idle</label><input id="eb-idle" type="number" step="50"></div><div><label>Bike redline</label><input id="eb-red" type="number" step="100"></div></div>
 <div class="row"><div><label>Full throttle (raw)</label><input id="eb-tf" type="number" step="1"></div><div><label>RPM smoothing ms</label><input id="eb-sm" type="number" step="10"></div></div>
 <div class="hint">The bike sends a reading a few times a second; smoothing glides between them. Throttle raw reads ~44 on full blips on the stand.</div>
</details>
<details><summary>LOG</summary><div id="eb-log"></div></details>
<div class="hint">Keep the screen on. Close the Yamaha app first. Use BEACIO on iPhone, Chrome on Android.</div>`;
document.body.appendChild(pill);document.body.appendChild(panel);
const $=id=>document.getElementById(id);
panel.hidden=!S.open;
pill.onclick=()=>{panel.hidden=!panel.hidden;S.open=!panel.hidden;save();};

const logL=[];function log(m,c){logL.push('<span style="color:#666">'+new Date().toISOString().substr(11,8)+'</span> <span class="'+(c||'')+'">'+m+'</span>');if(logL.length>150)logL.shift();const el=$('eb-log');el.innerHTML=logL.join('\n');el.scrollTop=1e9;}

function bindNum(id,key){const el=$(id);el.value=S[key];el.onchange=()=>{const v=+el.value;if(isFinite(v)){S[key]=v;save();}};}
bindNum('eb-idle','bikeIdle');bindNum('eb-red','bikeRed');bindNum('eb-tf','thrFull');bindNum('eb-sm','smooth');
$('eb-mode').value=S.mode;$('eb-map').value=S.map;
const modeHint=()=>{$('eb-modehint').textContent=S.mode==='exact'
 ?'The car sound follows your bike\u2019s real RPM, throttle and gear, so it always matches the engine.'
 :'Your throttle presses the car\u2019s accelerator and your gear selects its gear; the car\u2019s own physics ramps the revs (it can drift from your real RPM).';};
$('eb-mode').onchange=()=>{S.mode=$('eb-mode').value;save();modeHint();lastGear=-1;};modeHint();
$('eb-map').onchange=()=>{S.map=$('eb-map').value;save();};

// ---------------- BLE (same as probe v8) ----------------
const SVC='6e400001-b5a3-f393-e0a9-e50e24dcca9e',TX='6e400002-b5a3-f393-e0a9-e50e24dcca9e',RX='6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const QRP=[7,14,20,0,12,17,6,22,2,13,10,1,16,19,8,21,23,5,15,3,9,18,4,11];
const START=new Set([0x55,0x56,0x59,0x5a,0x5b,0x60,0x61,0x62,0x6a,0x6b,0x6c,0x6e,0xa6,0xa9,0xaa]);
const enc=new TextEncoder();
const dot=s=>{$('eb-dot').className=s||'';};
let phoneId;try{phoneId=localStorage.getItem('erev-pid');}catch(e){}
if(!phoneId||phoneId.length!==32){phoneId=[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();try{localStorage.setItem('erev-pid',phoneId);}catch(e){}}

function descramble(s){s=s.trim().toUpperCase();if(s.length!==24)throw new Error('need 24 characters (got '+s.length+')');let o='';for(let i=0;i<24;i++)o+=s[QRP[i]];if(!/^[0-9A-F]{14}[0-9]{6}[0-9]{4}$/.test(o))throw new Error('that doesn\u2019t look like the CCU QR');return{ccuId:o.slice(0,14),passkey:o.slice(14,20)};}
let creds=null;
try{const q=localStorage.getItem('erev-qr');if(q){$('eb-qr').value=q;$('eb-rem').checked=true;}}catch(e){}
function readQR(){try{creds=descramble($('eb-qr').value);$('eb-qrout').innerHTML='<span class="ok">QR OK</span> · CCU '+creds.ccuId;try{if($('eb-rem').checked)localStorage.setItem('erev-qr',$('eb-qr').value.trim());else localStorage.removeItem('erev-qr');}catch(e){}return true;}
 catch(e){creds=null;$('eb-qrout').innerHTML='<span class="er">'+e.message+'</span>';return false;}}
$('eb-qr').oninput=()=>{if($('eb-qr').value.trim().length===24)readQR();};
$('eb-rem').onchange=()=>{try{if($('eb-rem').checked&&creds)localStorage.setItem('erev-qr',$('eb-qr').value.trim());if(!$('eb-rem').checked)localStorage.removeItem('erev-qr');}catch(e){}};
if($('eb-qr').value)readQR();

let counter=0;
const ck=b=>{let s=0;for(const x of b)s+=x&255;return(256-(s&255))&255;};
function frame(start,count,locals){const body=[start,count,...locals,(counter++)&255];return new Uint8Array([...body,ck(body)]);}
function authFrame(){const l=new Uint8Array(56);l[0]=0x7F;l[1]=0;l[2]=53;l.set(enc.encode(creds.ccuId),3);l.set(enc.encode(creds.passkey),17);l.set(enc.encode(phoneId),23);l[55]=1;return frame(0xAA,1,[...l]);}
let batt=100;try{if(navigator.getBattery)navigator.getBattery().then(b=>{const u=()=>batt=Math.round(b.level*100);u();b.addEventListener('levelchange',u);});}catch(e){}
function f058A(){const d=new Date(),y=d.getFullYear();return frame(0xA6,1,[5,0x8A,8,(y>>8)&255,y&255,d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds(),Math.min(100,batt)<<1]);}
function f058B(){return frame(0xA6,1,[5,0x8B,2,0,0]);}

let device=null,txc=null,userOut=false,reconn=false,hbT=null,hb2=null,authAt=0,q=Promise.resolve();
function send(b){q=q.then(async()=>{if(!txc)return;if(txc.properties.writeWithoutResponse){try{await txc.writeValueWithoutResponse(b);return;}catch(e){}}await txc.writeValue(b);}).catch(e=>log('send failed: '+(e&&e.message),'er'));return q;}
function hb(){if(!txc||!device||!device.gatt.connected)return;send(f058A());hb2=setTimeout(()=>send(f058B()),100);}
const startHB=()=>{stopHB();hb();hbT=setInterval(hb,1000);};
const stopHB=()=>{if(hbT)clearInterval(hbT);if(hb2)clearTimeout(hb2);hbT=hb2=null;};

async function link(){
  const srv=await device.gatt.connect();dot('warn');
  const s=await srv.getPrimaryService(SVC);txc=await s.getCharacteristic(TX);const rx=await s.getCharacteristic(RX);
  await rx.startNotifications();rx.addEventListener('characteristicvaluechanged',onRx);
  buf=new Uint8Array(0);await new Promise(r=>setTimeout(r,250));counter=0;await send(authFrame());log('login sent');
}
$('eb-conn').onclick=async()=>{
  if(!navigator.bluetooth){log('This browser can\u2019t do Web Bluetooth. iPhone: BEACIO. Android: Chrome.','er');$('eb-qrout').innerHTML='<span class="er">No Web Bluetooth here — use BEACIO (iPhone) or Chrome (Android).</span>';return;}
  if(!readQR())return;userOut=false;awake();
  try{device=await navigator.bluetooth.requestDevice({filters:[{namePrefix:'YSCCU'}],optionalServices:[SVC]});
    device.addEventListener('gattserverdisconnected',onDisc);log('bike chosen','ok');await link();
    $('eb-conn').disabled=true;$('eb-disc').disabled=false;
  }catch(e){log('connect failed: '+((e&&e.message)||'cancelled'),'er');dot('err');}
};
$('eb-disc').onclick=()=>{userOut=true;stopHB();if(device&&device.gatt.connected)device.gatt.disconnect();$('eb-conn').disabled=false;$('eb-disc').disabled=true;};
function onDisc(){stopHB();txc=null;bike.ok=false;dot('err');log('disconnected'+(authAt?' after '+((Date.now()-authAt)/1000).toFixed(1)+' s':''),'er');authAt=0;
  if(!userOut&&device)reconnect();else{$('eb-conn').disabled=false;$('eb-disc').disabled=true;}}
async function reconnect(){if(reconn)return;reconn=true;
  for(let i=1;i<=60&&!userOut;i++){dot('warn');try{await link();log('reconnected','ok');reconn=false;return;}catch(e){await new Promise(r=>setTimeout(r,700));}}
  reconn=false;log('gave up reconnecting — toggle ignition OFF→ON, then Connect','er');$('eb-conn').disabled=false;}

let buf=new Uint8Array(0);
function onRx(e){const v=new Uint8Array(e.target.value.buffer),m=new Uint8Array(buf.length+v.length);m.set(buf);m.set(v,buf.length);buf=m;parse();}
function parse(){let g=0;
  while(buf.length>=5&&g++<80){const s0=buf[0];if(!START.has(s0)){buf=buf.slice(1);continue;}
    const n=buf[1];let p=2,ok=true;const L=[];
    for(let i=0;i<n;i++){if(p+3>buf.length){ok=false;break;}const id=(buf[p]<<8)|buf[p+1],len=buf[p+2];if(p+3+len>buf.length){ok=false;break;}L.push({id,d:buf.slice(p+3,p+3+len)});p+=3+len;}
    if(!ok||p+2>buf.length)break;const end=p+2;let s=0;for(let i=0;i<end;i++)s+=buf[i];
    if((s&255)!==0){buf=buf.slice(1);continue;}
    onFrame(L);buf=buf.slice(end);}
  if(buf.length>600)buf=new Uint8Array(0);}

// live bike state
const bike={ok:false,rpm:0,thrRaw:0,gearCode:0x80,gear:0,speed:0,t:0};
function decodeGear(c){if(c===0x80)return 0;if(c>=0x81&&c<=0x86)return c-0x80;if(c>=1&&c<=6)return c;return null;}
function onFrame(L){for(const l of L){
  if(l.id===0x7F01){const ok=l.d[0]!==0&&l.d[0]!==0xff;log(ok?'logged in \u2713 \u2014 heartbeat on':'login refused (check the QR)',ok?'ok':'er');if(ok){authAt=Date.now();startHB();dot('on');panel.hidden=true;}else dot('err');}
  else if(l.id===0x0001&&l.d.length>=20){const d=l.d;bike.rpm=(d[0]<<8)|d[1];bike.speed=d[2];bike.thrRaw=d[8];bike.gearCode=d[19];
    const g=decodeGear(d[19]);if(g!==null)bike.gear=g;bike.t=performance.now();bike.ok=true;}
}}
let wl=null;async function awake(){try{wl=await navigator.wakeLock.request('screen');}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&device)awake();});

const active=()=>bike.ok&&performance.now()-bike.t<3000;
window.__erevBike={bike,S,active};

// ---------------- readout ----------------
setInterval(()=>{const a=active();
  $('eb-rpm').textContent=a?bike.rpm.toLocaleString():'–';
  $('eb-thr').textContent=a?Math.round(100*clamp(bike.thrRaw/S.thrFull,0,1))+'%':'–';
  $('eb-gear').textContent=a?((bike.gearCode===0x80?'N':decodeGear(bike.gearCode)!==null?String(decodeGear(bike.gearCode)):'?')+(bike.gearCode===0x80?'':' ·'+bike.gearCode.toString(16))):'–';
  $('eb-spd').textContent=a?bike.speed:'–';
  $('eb-pilltxt').textContent=a?'BIKE '+bike.rpm.toLocaleString():(device&&device.gatt&&device.gatt.connected?'BIKE …':'BIKE');
},150);

// ---------------- hook into the engine-sound app ----------------
let lastGear=-1;
function hook(){
  const app=window.__erevApp;if(!app||app.__bikeHooked)return!!app;
  app.__bikeHooked=true;
  const origTick=app.tick;
  app.tick=e=>{
    if(!active())return origTick(e);
    requestAnimationFrame(app.tick);
    const dt=Math.min((e-app.lastTime)/1000,.05);app.lastTime=e;
    if(dt===0||app.status!=='ready')return;
    const v=app.vehicle,n=v.engine,a=v.drivetrain;
    const thrT=clamp(bike.thrRaw/Math.max(1,S.thrFull),0,1);
    const running=bike.rpm>=300;
    // throttle follows the bike with the app's own ramp (0.2 per frame)
    n.throttle=n.throttle<thrT?Math.min(thrT,n.throttle+.2):Math.max(thrT,n.throttle-.2);
    if(S.mode==='exact'){
      if(a.gear!==bike.gear){a.gear=bike.gear;a.downShift=false;}
      let target=bike.rpm;
      if(S.map==='scale'){const lo=n.idle||1000,hi=n.limiter||9000,span=Math.max(500,S.bikeRed-S.bikeIdle);target=lo+(bike.rpm-S.bikeIdle)*(hi-lo)/span;}
      target=running?clamp(target,0,n.limiter||12000):0;
      const tau=Math.max(0,S.smooth)/1000,k=tau>0?1-Math.exp(-dt/tau):1;
      n.rpm+=(target-n.rpm)*k;n.omega=n.rpm*2*Math.PI/60;
      if(v.audio.ctx)n.applySounds(v.audio.samples,a.gear);
    }else{
      if(bike.gear!==lastGear){lastGear=bike.gear;if(a.gear!==bike.gear)a.changeGear(bike.gear);}
      v.update(e,dt);
    }
    // engine off -> silent
    if(v.audio&&v.audio.volume&&v.audio.ctx){const g=v.audio.volume.gain;g.setTargetAtTime(running?1:0,v.audio.ctx.currentTime,.08);}
    if(n.soft_limiter>0&&n.rpm>=n.soft_limiter*.985)app.limiterHoldUntil=e+200;
    app.emit();
  };
  const origSnap=app.buildSnapshot.bind(app);
  app.buildSnapshot=()=>{const s=origSnap();if(active()){s.velocityKmh=bike.speed;s.brake=0;}return s;};
  // when the bike goes quiet, give control (and volume) back to the keyboard
  setInterval(()=>{if(!active()){const v=app.vehicle;if(v&&v.audio&&v.audio.volume&&v.audio.ctx)v.audio.volume.gain.setTargetAtTime(1,v.audio.ctx.currentTime,.1);}},500);
  log('sound app linked','dim');return true;
}
const hk=setInterval(()=>{if(hook())clearInterval(hk);},100);
})();
