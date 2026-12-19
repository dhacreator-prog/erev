// e-Rev bike link: Yamaha R15 CCU over Web Bluetooth (Nordic UART).
// Protocol as proven by probe v8: 0xAA login with the QR's CCU id + passkey,
// then the once-a-second 058A/058B phone heartbeat Yamaha's app sends.
'use strict';
(function(){
const SVC='6e400001-b5a3-f393-e0a9-e50e24dcca9e',TX='6e400002-b5a3-f393-e0a9-e50e24dcca9e',RX='6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const QRP=[7,14,20,0,12,17,6,22,2,13,10,1,16,19,8,21,23,5,15,3,9,18,4,11];
const START=new Set([0x55,0x56,0x59,0x5a,0x5b,0x60,0x61,0x62,0x6a,0x6b,0x6c,0x6e,0xa6,0xa9,0xaa]);
const enc=new TextEncoder();

let phoneId;try{phoneId=localStorage.getItem('erev-pid');}catch(e){}
if(!phoneId||phoneId.length!==32){phoneId=[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();try{localStorage.setItem('erev-pid',phoneId);}catch(e){}}

const listeners=new Set();
const hzT=[];
const bike={hz:0,state:'off',ok:false,rpm:0,thrRaw:0,gearCode:0x80,gear:0,speed:0,cool:null,batt:null,t:0,log:[]};
const emit=()=>listeners.forEach(f=>f(bike));
function log(m,c){bike.log.push({t:new Date().toISOString().substr(11,8),m,c});if(bike.log.length>150)bike.log.shift();emit();}
function setState(s){bike.state=s;emit();}

function descramble(s){s=(s||'').trim().toUpperCase();if(s.length!==24)throw new Error('The QR code has 24 characters (you entered '+s.length+').');let o='';for(let i=0;i<24;i++)o+=s[QRP[i]];if(!/^[0-9A-F]{14}[0-9]{6}[0-9]{4}$/.test(o))throw new Error('That doesn\u2019t look like the CCU QR code.');return{ccuId:o.slice(0,14),passkey:o.slice(14,20)};}

let creds=null,device=null,txc=null,userOut=false,reconn=false,hbT=null,hb2=null,authAt=0,q=Promise.resolve(),counter=0,buf=new Uint8Array(0);
const ck=b=>{let s=0;for(const x of b)s+=x&255;return(256-(s&255))&255;};
function frame(start,count,locals){const body=[start,count,...locals,(counter++)&255];return new Uint8Array([...body,ck(body)]);}
function authFrame(){const l=new Uint8Array(56);l[0]=0x7F;l[1]=0;l[2]=53;l.set(enc.encode(creds.ccuId),3);l.set(enc.encode(creds.passkey),17);l.set(enc.encode(phoneId),23);l[55]=1;return frame(0xAA,1,[...l]);}
let batt=100;try{if(navigator.getBattery)navigator.getBattery().then(b=>{const u=()=>batt=Math.round(b.level*100);u();b.addEventListener('levelchange',u);});}catch(e){}
function f058A(){const d=new Date(),y=d.getFullYear();return frame(0xA6,1,[5,0x8A,8,(y>>8)&255,y&255,d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds(),Math.min(100,batt)<<1]);}
function f058B(){return frame(0xA6,1,[5,0x8B,2,0,0]);}
function send(b){q=q.then(async()=>{if(!txc)return;if(txc.properties.writeWithoutResponse){try{await txc.writeValueWithoutResponse(b);return;}catch(e){}}await txc.writeValue(b);}).catch(e=>log('send failed: '+(e&&e.message),'er'));return q;}
function hb(){if(!txc||!device||!device.gatt.connected)return;send(f058A());hb2=setTimeout(()=>send(f058B()),100);}
const startHB=()=>{stopHB();hb();hbT=setInterval(hb,1000);};
const stopHB=()=>{if(hbT)clearInterval(hbT);if(hb2)clearTimeout(hb2);hbT=hb2=null;};

async function link(){
  setState('connecting');
  const srv=await device.gatt.connect();
  const s=await srv.getPrimaryService(SVC);txc=await s.getCharacteristic(TX);const rx=await s.getCharacteristic(RX);
  await rx.startNotifications();rx.addEventListener('characteristicvaluechanged',onRx);
  buf=new Uint8Array(0);await new Promise(r=>setTimeout(r,250));counter=0;await send(authFrame());
  setState('login');log('login sent');
}
async function connect(qr){
  if(!navigator.bluetooth)throw new Error('This browser can\u2019t use Bluetooth. Open the page in BEACIO (iPhone) or Chrome (Android).');
  creds=descramble(qr);userOut=false;awake();
  device=await navigator.bluetooth.requestDevice({filters:[{namePrefix:'YSCCU'}],optionalServices:[SVC]});
  device.addEventListener('gattserverdisconnected',onDisc);log('bike chosen','ok');
  await link();
}
function disconnect(){userOut=true;stopHB();if(device&&device.gatt.connected)device.gatt.disconnect();setState('off');}
function onDisc(){stopHB();txc=null;bike.ok=false;log('disconnected'+(authAt?' after '+((Date.now()-authAt)/1000).toFixed(1)+' s':''),'er');authAt=0;
  if(!userOut&&device)reconnect();else setState('off');}
async function reconnect(){if(reconn)return;reconn=true;setState('reconnecting');
  for(let i=1;i<=60&&!userOut;i++){try{await link();log('reconnected','ok');reconn=false;return;}catch(e){await new Promise(r=>setTimeout(r,700));}}
  reconn=false;log('gave up — switch the ignition off and on, then connect again','er');setState('off');}

function onRx(e){const v=new Uint8Array(e.target.value.buffer),m=new Uint8Array(buf.length+v.length);m.set(buf);m.set(v,buf.length);buf=m;parse();}
function parse(){let g=0;
  while(buf.length>=5&&g++<80){const s0=buf[0];if(!START.has(s0)){buf=buf.slice(1);continue;}
    const n=buf[1];let p=2,ok=true;const L=[];
    for(let i=0;i<n;i++){if(p+3>buf.length){ok=false;break;}const id=(buf[p]<<8)|buf[p+1],len=buf[p+2];if(p+3+len>buf.length){ok=false;break;}L.push({id,d:buf.slice(p+3,p+3+len)});p+=3+len;}
    if(!ok||p+2>buf.length)break;const end=p+2;let s=0;for(let i=0;i<end;i++)s+=buf[i];
    if((s&255)!==0){buf=buf.slice(1);continue;}
    onFrame(L);buf=buf.slice(end);}
  if(buf.length>600)buf=new Uint8Array(0);}
// gear byte: 0x80 = neutral (confirmed). Gears are a guess until a ride log confirms them.
function decodeGear(c){if(c===0x80)return 0;if(c>=0x81&&c<=0x86)return c-0x80;if(c>=1&&c<=6)return c;return null;}
function onFrame(L){for(const l of L){
  if(l.id===0x7F01){const ok=l.d[0]!==0&&l.d[0]!==0xff;log(ok?'logged in \u2713':'login refused \u2014 check the QR code',ok?'ok':'er');if(ok){authAt=Date.now();startHB();setState('live');}else setState('off');}
  else if(l.id===0x0001&&l.d.length>=20){const d=l.d;bike.rpm=(d[0]<<8)|d[1];bike.speed=d[2];bike.thrRaw=d[8];bike.gearCode=d[19];
    const gg=decodeGear(d[19]);if(gg!==null)bike.gear=gg;bike.batt=d[6]*18.75/256;bike.cool=d[14]-30;bike.t=performance.now();bike.ok=true;hzT.push(bike.t);while(hzT.length&&bike.t-hzT[0]>3000)hzT.shift();bike.hz=hzT.length>2?(hzT.length-1)*1000/(hzT[hzT.length-1]-hzT[0]):0;}
}}
let wl=null;async function awake(){try{wl=await navigator.wakeLock.request('screen');}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&device)awake();});

window.BIKE={bike,connect,disconnect,descramble,decodeGear,on:f=>{listeners.add(f);return()=>listeners.delete(f);},
  active:()=>bike.ok&&performance.now()-bike.t<3000,hasBluetooth:()=>!!navigator.bluetooth};
})();
