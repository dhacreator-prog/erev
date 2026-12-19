// Engine sound simulator — a faithful plain-JS port of markeasting/engine-audio
// (MIT licence, Mark Oosting — see LICENSE-engine-audio.txt). Physics, crossfades,
// pitch and the three sound profiles are unchanged from the original.
'use strict';
const clamp=(v,a,b)=>Math.min(Math.max(v,a),b);
const ratio=(v,a,b)=>clamp((v-a)/(b-a),0,1);

class DynamicAudioNode{constructor(gain,audio,rpm=1000,volume=1){this.gain=gain;this.audio=audio;this.rpm=rpm;this.volume=volume;}}

class AudioManager{
  constructor(){this.ctx=null;this.volume=null;this.samples={};}
  async init(sources,onProgress){
    if(this.ctx)return;
    const AC=window.AudioContext||window.webkitAudioContext;
    this.ctx=new AC();
    try{if(navigator.audioSession)navigator.audioSession.type='playback';}catch(e){}
    this.ctx.resume&&this.ctx.resume().catch(()=>{});          // unlock inside the tap (iOS)
    this.volume=this.ctx.createGain();
    this.out=this.ctx.createGain();                             // e-Rev: master (engine-off mute + volume)
    this.volume.connect(this.out).connect(this.ctx.destination);
    const keys=Object.keys(sources);let done=0;
    const bufs=await Promise.all(keys.map(async k=>{const b=await this.load(sources[k].source);onProgress&&onProgress(++done,keys.length);return b;}));
    keys.forEach((k,i)=>{this.samples[k]=this.add(sources[k],bufs[i]);});
    if(this.ctx.state==='suspended')this.ctx.resume().catch(()=>{});
  }
  async load(url){
    const ab=await fetch(url).then(r=>{if(!r.ok)throw new Error('could not load '+url);return r.arrayBuffer();});
    return await new Promise((res,rej)=>{const p=this.ctx.decodeAudioData(ab,res,rej);if(p&&p.then)p.then(res,rej);});
  }
  add(source,buffer){
    const audio=this.ctx.createBufferSource();audio.buffer=buffer;audio.loop=true;
    const gain=this.ctx.createGain();gain.gain.value=0;
    audio.connect(gain).connect(this.volume);audio.start();
    return new DynamicAudioNode(gain,audio,source.rpm,source.volume??1);
  }
  static crossFade(value,start,end){const x=clamp((value-start)/(end-start),0,1);return{gain1:Math.cos((1-x)*.5*Math.PI),gain2:Math.cos(x*.5*Math.PI)};}
  dispose(){if(this.ctx)this.ctx.close().catch(()=>{});}
}

class Engine{
  constructor(){
    this.idle=1000;this.limiter=0;this.soft_limiter=0;this.rpm=this.idle;
    this.inertia=.2+.8;this.limiter_ms=0;this.limiter_delay=100;this._last_limiter=0;
    this.torque=400;this.engine_braking=200;this.throttle=0;
    this.theta=0;this.alpha=0;this.omega=0;this.prevTheta=0;this.prevOmega=0;this.dTheta=0;this.omega_max=0;
    this.init();
  }
  init(config){
    if(config)Object.assign(this,config);
    this.omega_max=2*Math.PI*this.limiter/60;
    this.soft_limiter=config?.soft_limiter??this.limiter*.99;
    this.theta=0;this.alpha=0;this.omega=0;this.prevTheta=0;this.prevOmega=0;this.dTheta=0;this.rpm=0;
  }
  integrate(load_inertia=0,time,dt){
    if(this.rpm>=this.soft_limiter){const r2=ratio(this.rpm,this.soft_limiter,this.limiter);this.throttle*=Math.pow(1-r2,.05);}
    if(this.rpm>=this.limiter)this._last_limiter=time;
    if(time-this._last_limiter>=this.limiter_ms){const t=time-this._last_limiter;this.throttle*=ratio(t,0,this.limiter_delay);}
    else this.throttle=0;
    let idleTorque=0;
    if(this.throttle<.1&&this.rpm<this.idle*1.5){const rIdle=ratio(this.rpm,this.idle*.9,this.idle);idleTorque=(1-rIdle)*this.engine_braking*10;}
    const t1=Math.pow(this.throttle,1.2)*this.torque,t2=Math.pow(1-this.throttle,1.2)*this.engine_braking;
    const torque=t1-t2+idleTorque,I=load_inertia+this.inertia,dAlpha=torque/I;
    this.prevTheta=this.theta;this.omega+=dAlpha*dt;this.theta+=this.omega*dt;this.dTheta=this.omega*dt;
    this.rpm=(60*this.omega)/2*Math.PI;
  }
  update(h){this.prevOmega=this.omega;this.omega=(this.theta-this.prevTheta)/h;}
  solvePos(dt_,h){if(dt_.gear===0)return;const compliance=Math.max(.0006-.00015*dt_.gear,.00007),c=dt_.theta-this.theta;this.theta+=this.getCorrection(c,h,compliance)*Math.sign(c);}
  solveVel(dt_,h){let damping=12;if(dt_.gear>3)damping=9;this.omega+=(dt_.omega-this.omega)*damping*h;}
  getCorrection(corr,h,compliance=0){const w=corr*corr*1/this.inertia;const dl=-corr/(w+compliance/h/h);return corr*-dl;}
  applySounds(samples,gearRatio=0,rpmPitchFactor=.2){
    if(samples&&samples.__bank)return samples.__bank.apply(this,gearRatio);   // e-Rev bike banks (banks.js)
    const{gain1:high,gain2:low}=AudioManager.crossFade(this.rpm,3000,6500);
    const{gain1:on,gain2:off}=AudioManager.crossFade(this.throttle,0,1);
    const limiterGain=ratio(this.rpm,this.soft_limiter*.93,this.limiter);
    const apply=(key,gain,pitch=true)=>{const s=samples[key];if(!s)return;if(pitch)s.audio.detune.value=this.getRPMPitch(s.rpm,rpmPitchFactor);s.gain.gain.value=gain*s.volume;};
    apply('on_low',on*low);apply('off_low',off*low);apply('on_high',on*high);apply('off_high',off*high);apply('limiter',limiterGain,false);
    if(samples.tranny_on&&samples.tranny_off){
      samples.tranny_on.audio.detune.value=this.rpm*gearRatio*.05-100;
      samples.tranny_on.gain.gain.value=gearRatio>0?on*samples.tranny_on.volume:0;
      samples.tranny_off.audio.detune.value=this.rpm*gearRatio*.035-800;
      samples.tranny_off.gain.gain.value=gearRatio>0?off*samples.tranny_off.volume:0;
    }
  }
  getRPMPitch(sampleRPM,f){return(this.rpm-sampleRPM)*f;}
}

class Drivetrain{
  constructor(){
    this.gear=0;this.clutch=1;this.downShift=false;
    this.gears=[3.4,2.36,1.85,1.47,1.24,1.07];this.final_drive=3.44;
    this.theta=0;this.omega=0;this.prevTheta=0;this.prevOmega=0;this.theta_wheel=0;this.omega_wheel=0;
    this.inertia=.1+.05;this.damping=12;this.compliance=.01;this.shiftTime=50;this._shiftT=null;
    this.init();
  }
  init(config){if(config)Object.assign(this,config);this.theta=0;this.omega=0;this.prevTheta=0;this.prevOmega=0;this.theta_wheel=0;this.omega_wheel=0;this.gear=0;this.downShift=false;}
  integrate(dt){this.clutch=clamp(this.clutch,0,1);this.prevTheta=this.theta;this.theta+=this.omega*dt;}
  update(h){this.prevOmega=this.omega;this.omega=(this.theta-this.prevTheta)/h;}
  solvePos(engine,h){const c=engine.theta-this.theta;this.theta+=this.getCorrection(c,h,this.compliance)*Math.sign(c);}
  solveVel(engine,h){let d=this.damping;if(this.gear>3)d=this.damping*.75;this.omega+=(engine.omega-this.omega)*d*h;}
  getCorrection(corr,h,compliance=0){const w=corr*corr*1/this.inertia;const dl=-corr/(w+compliance/h/h);return corr*-dl;}
  getFinalDriveRatio(){return this.final_drive;}
  getGearRatio(gear){gear=gear??this.gear;gear=clamp(gear,0,this.gears.length);return gear>0?this.gears[gear-1]:0;}
  getTotalGearRatio(){return this.getGearRatio()*this.getFinalDriveRatio();}
  changeGear(gear){
    const prev=this.getGearRatio(this.gear),next=this.getGearRatio(gear),rr=prev>0?next/prev:0;
    if(rr===1)return;
    this.gear=0;if(rr>1)this.downShift=true;
    clearTimeout(this._shiftT);
    this._shiftT=setTimeout(()=>{this.omega=this.omega*rr;this.gear=clamp(gear,0,this.gears.length);this.downShift=false;},this.shiftTime);
  }
  nextGear(){this.changeGear(this.gear+1);}
  prevGear(){this.changeGear(this.gear-1);}
}

class Vehicle{
  constructor(){this.audio=new AudioManager();this.engine=new Engine();this.drivetrain=new Drivetrain();this.mass=500;this.wheel_radius=.25;}
  async init(cfg,onProgress){
    if(this.audio)this.audio.dispose();
    this.engine=new Engine();this.drivetrain=new Drivetrain();     // fresh state per profile (no leaking settings)
    this.engine.init(cfg.engine);this.drivetrain.init(cfg.drivetrain);
    this.audio=new(cfg.Audio||AudioManager)();                  // e-Rev: bike banks bring their own player
    await this.audio.init(cfg.sounds,onProgress);
  }
  getVelocityKmh(){const tr=this.drivetrain.getTotalGearRatio();if(this.drivetrain.gear===0||tr===0)return 0;return this.engine.rpm/tr*(2*Math.PI*this.wheel_radius)/60*3.6;}
  update(time,dt){
    const sub=20,h=dt/sub,I=this.getLoadInertia()*0;
    for(let i=0;i<sub;i++){
      this.engine.integrate(I,time+dt*i,h);this.drivetrain.integrate(h);
      this.engine.solvePos(this.drivetrain,h);this.drivetrain.solvePos(this.engine,h);
      this.engine.update(h);this.drivetrain.update(h);
      this.engine.solveVel(this.drivetrain,h);this.drivetrain.solveVel(this.engine,h);
    }
    if(this.audio.ctx)this.engine.applySounds(this.audio.samples,this.drivetrain.gear);
  }
  getLoadInertia(){
    if(this.drivetrain.gear==0)return 0;
    const gr=this.drivetrain.getGearRatio(),tgr=this.drivetrain.getTotalGearRatio();
    const Iv=this.mass*this.wheel_radius**2,Iw=4*12*this.wheel_radius**2;
    return Iv/tgr**2+Iw/tgr**2+this.drivetrain.inertia/gr**2;
  }
}

// ---- the three sound profiles (values unchanged from the original) ----
const TRANNY={tranny_on:{source:'audio/trany_on.wav',rpm:0,volume:.4},tranny_off:{source:'audio/trany_off.wav',rpm:0,volume:.2}};
const PROFILES={
  s1:{name:'Sound 1',sub:'Raw and light · revs hard',
    engine:{limiter:9000,soft_limiter:8950,limiter_ms:0,inertia:1},drivetrain:{shiftTime:50,damping:16},
    sounds:{...TRANNY,on_high:{source:'audio/s1_on_high.wav',rpm:1000,volume:.5},on_low:{source:'audio/s1_on_low.wav',rpm:1000,volume:.5},
      off_high:{source:'audio/s1_off_high.wav',rpm:1000,volume:.5},off_low:{source:'audio/s1_off_low.wav',rpm:1000,volume:.5},limiter:{source:'audio/limiter.wav',volume:.4,rpm:8000}}},
  s2:{name:'Sound 2',sub:'Deep and smooth · big scream up top',
    engine:{limiter:8900,soft_limiter:8800,limiter_ms:0,inertia:.8},drivetrain:{shiftTime:10,damping:6},
    sounds:{...TRANNY,on_high:{source:'audio/s2_on_high.wav',rpm:7700,volume:2.5},on_low:{source:'audio/s2_on_low.wav',rpm:5300,volume:1.5},
      off_high:{source:'audio/s2_off_high.wav',rpm:7900,volume:1.6},off_low:{source:'audio/s2_off_low.wav',rpm:6900,volume:1.4},limiter:{source:'audio/s2_limiter.wav',volume:1.8,rpm:0}}},
  s3:{name:'Sound 3',sub:'Race-tuned · hard-cut rev limiter',
    engine:{limiter:9000,soft_limiter:9000,limiter_ms:150},drivetrain:{shiftTime:100,damping:12},
    sounds:{on_high:{source:'audio/s3_on_high.wav',rpm:8000},on_low:{source:'audio/s3_on_low.wav',rpm:3200},
      off_high:{source:'audio/s3_off_high.wav',rpm:8430,volume:1.3},off_low:{source:'audio/s3_off_low.wav',rpm:3400,volume:1.3},limiter:{source:'audio/limiter.wav',volume:.5,rpm:8000}}},
};
window.EREV={Vehicle,AudioManager,PROFILES,clamp,ratio};
