import {useEffect,useRef,useState} from 'react';
import {api} from './api';
import {completePhotoTrip,readPhotoTrips,samePhotoTrip} from './photoTrips';
import {currentPosition,followPath,haversineM,locationPermission,pathFrom,pathLengthM,validPoint} from './geo';
import {playbackMs,simulatePoints} from './simulateTrip';
import {isGuest} from './tripResult';

const reviewMs=2200,uploadEveryMs=3000,everyMs=4000,checkEveryMs=15000,quietGpsMs=25000,wakeOnceMs=1000,rerouteEveryMs=10000;
const offPathM=50,offPathFixes=3,alreadyThereM=60; // same radius as the server’s ARRIVAL_RADIUS_M
const showAccuracyM=100,followAccuracyM=60;
const routeMode=mode=>mode==='walk'?'walk':mode==='bike'||mode==='scooter'?'bike':null;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const clockSlackMs=5000,oldFixMs=30000;
const wrongClock='Your phone’s clock looks wrong, so these points can’t be counted. Set the time to automatic in your settings.';
const demoFull='This demo has all the trips it can hold. Reset it in Wallet to start again.';
const blocked='Location is blocked. Allow it in your browser settings, then resume.';

// Unsent points and the route survive an app kill. Keys belong to one account and one
// trip; accountStorage.js clears everything under commutr: on sign out.
const keyOf=(kind,account,trip)=>`commutr:${kind}:${account}:${trip}`;
const read=key=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}};
const write=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{/* full or blocked: keep going from memory */}};
const drop=key=>{try{localStorage.removeItem(key)}catch{/* blocked */}};

export default function useTripTracker(refresh,account){
 const accountId=account?.id??null,guest=isGuest(account);
 const [trip,setTripState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[reviewing,setReviewing]=useState(false),[samples,setSamples]=useState(0),[recording,setRecording]=useState(false),[waitingForLocation,setWaitingForLocation]=useState(false);
 const [position,setPosition]=useState(null),[live,setLive]=useState(null),[connection,setConnection]=useState('ok'),[looksThere,setLooksThere]=useState(false),[weakGps,setWeakGps]=useState(false),[arrived,setArrived]=useState(false),[arrival,setArrival]=useState(null),[finishPending,setFinishPending]=useState(false);
 const tripRef=useRef(null),accountRef=useRef(accountId),guestRef=useRef(guest),refreshRef=useRef(refresh),accountData=useRef(account),memory=useRef({});
 const watch=useRef(null),watchRun=useRef(0),wakeLock=useRef(null),sim=useRef(null);
 const pending=useRef([]),uploading=useRef(null),uploadTimer=useRef(null),lastUpload=useRef(0);
 const lastFix=useRef(null),lastSent=useRef(null),lastFixAt=useRef(0),route=useRef(null),along=useRef(0),offCount=useRef(0),leaps=useRef(0),rerouting=useRef(false),lastReroute=useRef(0);
 const starting=useRef(false),finishing=useRef(false),finishLater=useRef(false),celebrated=useRef(null),lastWake=useRef(-Infinity),restored=useRef(false),restoring=useRef(false),wakeRef=useRef();
 const skew=useRef(0),clockOrigin=useRef(null),oldFixes=useRef(0),urgent=useRef(false),nearby=useRef(false),locking=useRef(false),holdUntil=useRef(0);
 accountRef.current=accountId;guestRef.current=guest;refreshRef.current=refresh;accountData.current=account;

 function setTrip(next){tripRef.current=next;setTripState(next)}
 const current=id=>tripRef.current?.id===id;
 const local=t=>Boolean(t?.demo);

 // ---- storage ----
 function savePoints(){const t=tripRef.current;if(!t||local(t)||sim.current||accountRef.current===null)return;const key=keyOf('points',accountRef.current,t.id);pending.current.length?write(key,pending.current):drop(key)}
 function saveLive(){const t=tripRef.current;if(!t||local(t)||accountRef.current===null)return;write(keyOf('live',accountRef.current,t.id),{route:route.current,along:along.current,destination:t.destination||null,finish:finishLater.current||finishing.current,skew:skew.current,nearby:nearby.current})}
 function forget(id){drop(keyOf('points',accountRef.current,id));drop(keyOf('live',accountRef.current,id))}

 // ---- phone clock ----
 // `skew` is server time minus phone time. Points keep raw phone time for ordering and
 // carry the skew of the moment they were recorded; it is applied when they are sent.
 function learnClock(result,sentAt){
  const server=Date.parse(result?.server_now);if(!Number.isFinite(server))return;
  noteClock();skew.current=server-(sentAt+Date.now())/2;
 }
 // Wall time only falls behind the running timer when someone sets the clock back.
 function noteClock(){
  const origin=Date.now()-performance.now(),back=clockOrigin.current===null?0:clockOrigin.current-origin;clockOrigin.current=origin;
  if(back<2000)return;
  skew.current+=back;
  for(const fix of new Set([lastFix.current,lastSent.current]))if(fix)fix.t-=back;
  for(const at of [lastFixAt,lastUpload,lastReroute,lastWake,holdUntil])at.current-=back;
 }
 const corrected=({skew:off,...p})=>Math.abs(off||0)>clockSlackMs?{...p,timestamp:new Date(Date.parse(p.timestamp)+off).toISOString()}:p;

 // ---- route progress ----
 function showRoute(){
  const r=route.current;if(!r){setLive(null);return}
  const left=r.lengthM?Math.max(0,1-along.current/r.lengthM):0;
  setLive({path:pathFrom(r.path,along.current),km:r.km*left,minutes:r.minutes*left,source:r.source,rerouted:Boolean(r.rerouted)});
 }
 function setRoute(next){
  route.current=next?.path?.length>1?{path:next.path,km:Number(next.km)||pathLengthM(next.path)/1000,minutes:Number(next.minutes)||0,source:next.source||'street',rerouted:next.rerouted,lengthM:pathLengthM(next.path)}:null;
  along.current=0;offCount.current=0;leaps.current=0;showRoute();
 }
 async function reroute(from,now=false){
  const t=tripRef.current,mode=routeMode(t?.mode);
  if(!mode||!validPoint(t.destination)||rerouting.current||(!now&&Date.now()-lastReroute.current<rerouteEveryMs))return;
  rerouting.current=true;lastReroute.current=Date.now();
  try{
   const next=await api('/route',{mode,from:{lat:from.lat,lng:from.lng},to:{lat:t.destination.lat,lng:t.destination.lng}});
   if(!current(t.id)||!next.path?.length)return;
   setRoute({...next,rerouted:Boolean(route.current)});
   // They kept moving while the request ran.
   if(lastFix.current)follow(lastFix.current,0);
   saveLive();
  }catch{/* keep the old line; the next fix tries again */}
  finally{rerouting.current=false}
 }
 function follow(fix,movedM,gapMs=0){
  const r=route.current;
  if(!r){if(tripRef.current?.destination)reroute(fix);return}
  if(fix.accuracy>followAccuracyM)return;
  // After reopening, one good fix is enough: they may be standing still somewhere new.
  const now=urgent.current&&!(fix.accuracy>50);if(now)urgent.current=false;
  const at=followPath(r.path,fix,along.current,{movedM,accuracy:fix.accuracy||10,first:gapMs===Infinity});
  if(at.off){if(at.distM>Math.max(offPathM,fix.accuracy||0)&&(++offCount.current>=offPathFixes||now))reroute(fix,now);return}
  offCount.current=0;
  // A far skip along the route needs a second fix, unless there was a real gap.
  if(at.leap&&gapMs<checkEveryMs&&++leaps.current<2)return;
  leaps.current=0;
  if(at.alongM>along.current){along.current=at.alongM;showRoute()}
 }

 // ---- every position, real or simulated, comes through here ----
 function add(p){
  const t=tripRef.current;if(!t||finishing.current)return;
  noteClock();
  let taken=p.timestamp;const wall=Date.now();
  if(!sim.current){
   // Some phones stamp fixes with satellite time even when their own clock is off.
   if(Math.abs(skew.current)>clockSlackMs&&(wall-taken>oldFixMs||taken-wall>clockSlackMs)&&Math.abs(wall+skew.current-taken)<oldFixMs)taken-=skew.current;
   // The first answer can be a cached position from somewhere else.
   if(!lastFix.current&&wall-taken>oldFixMs&&++oldFixes.current<=3)return;
  }
  const time=Math.min(taken,wall),fix={lat:p.coords.latitude,lng:p.coords.longitude,accuracy:p.coords.accuracy,t:time},last=lastFix.current;
  lastFixAt.current=Date.now();setWaitingForLocation(false);
  if(last&&time<=last.t)return; // the watch and a one-off request can deliver the same fix
  const to=t.destination,away=validPoint(to)?haversineM(fix,to):Infinity,near=!sim.current&&away<80,previous=lastSent.current;
  // The server skips points closer than 4 s apart, so don't store or send them,
  // unless this one is much better or could be the arrival.
  if(!previous||time-previous.t>=everyMs||near||(previous.accuracy>50&&fix.accuracy<=50)){
   pending.current.push({lat:fix.lat,lng:fix.lng,accuracy:fix.accuracy,timestamp:new Date(time).toISOString(),...(!sim.current&&skew.current&&{skew:Math.round(skew.current)})});
   lastSent.current={...fix};savePoints();
  }
  const usable=!(fix.accuracy>showAccuracyM);setWeakGps(fix.accuracy>followAccuracyM);
  if(usable){
   // Too rough for the server to call it an arrival, but the walker can.
   const there=!sim.current&&fix.accuracy>50&&away<=fix.accuracy;nearby.current=there;setLooksThere(there);
   setPosition({lat:fix.lat,lng:fix.lng,accuracy:fix.accuracy});
   follow(fix,last?haversineM(last,fix):0,last?time-last.t:Infinity);
   lastFix.current=fix;if(!sim.current)saveLive();
  }
  upload(near);
 }

 // ---- uploads ----
 function upload(now=false){
  const since=Date.now()-lastUpload.current;
  if(now||since>=uploadEveryMs){flush();return}
  if(!uploadTimer.current)uploadTimer.current=setTimeout(()=>{uploadTimer.current=null;flush()},uploadEveryMs-since);
 }
 // One request at a time. Resolves to true once nothing is left to send.
 function flush(){
  if(uploading.current)return uploading.current;
  const t=tripRef.current;if(!t||local(t))return Promise.resolve(true);
  if(!pending.current.length){setConnection('ok');return Promise.resolve(true)}
  if(Date.now()<holdUntil.current)return Promise.resolve(false);
  const run=(async()=>{
   let retimed=false;
   while(pending.current.length&&current(t.id)){
    const batch=pending.current.slice(0,500);lastUpload.current=Date.now();
    const sentAt=Date.now(),used=skew.current;let result;
    try{result=await api(`/trips/${t.id}/points`,{points:batch.map(corrected)},{timeout:15000});learnClock(result,sentAt)}
    catch(e){
     if(!current(t.id))return false;
     if(e.code==='account_changed'){leave(t.id);return false}
     if(e.code==='trip_not_active'){pending.current=[];savePoints();queueFinish();return true} // finished on another screen: fetch that result
     if(e.code==='not_found'){lose(t.id);return false}
     if((e.status!==400||e.code==='bad_response')&&e.code!=='demo_full'){lostTouch(e);return false}
     if(e.code==='demo_full')setError(demoFull);
     result={accepted:0}; // refused for good; keeping them would block every later point
    }
    if(!current(t.id))return false;
    if(!result.accepted&&result.rejected===batch.length){
     // All refused: the clock was off when these were recorded. Now the offset is known.
     if(!retimed&&Math.abs(skew.current-used)>clockSlackMs){retimed=true;for(const p of batch)p.skew=Math.round(skew.current);savePoints();continue}
     setError(wrongClock);
    }else if(result.accepted)setError(e=>e===wrongClock?'':e);
    pending.current.splice(0,batch.length);savePoints();setConnection('ok');setSamples(n=>n+(result.accepted||0));
    if(result.arrived){setArrived(true);queueFinish()}
   }
   return true;
  })().finally(()=>{if(uploading.current===run)uploading.current=null});
  uploading.current=run;return run;
 }
 // The server can say when to come back (waking up, rate limited).
 function lostTouch(e){const after=e?.data?.retry_after_sec;if(after>0)holdUntil.current=Date.now()+Math.min(after,120)*1000;setConnection(navigator.onLine===false?'offline':'server')}
 // This browser now belongs to someone else: stop, and leave nothing of this trip behind.
 function leave(id){forget(id);clearTrip()}
 // For sign out: send what is left, but never hold the person up for long.
 const flushNow=(ms=4000)=>Promise.race([flush(),wait(ms).then(()=>false)]);
 const queueFinish=(ms=0)=>setTimeout(()=>{if(!tripRef.current)return;if(starting.current)queueFinish(200);else finish()},ms);

 // ---- GPS ----
 function stopWatch(){watchRun.current++;if(watch.current!==null){navigator.geolocation?.clearWatch(watch.current);watch.current=null}}
 function gpsError(e){
  if(e.code===1){stopRecording();setError(blocked)}
  else setWaitingForLocation(true);
 }
 function startWatch(){
  stopWatch();const run=watchRun.current;
  const id=navigator.geolocation.watchPosition(p=>{if(run===watchRun.current)add(p)},e=>{if(run===watchRun.current)gpsError(e)},{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  if(run===watchRun.current)watch.current=id;else navigator.geolocation.clearWatch(id);
 }
 // One request at a time; asked again if the lock was lost while it was being granted.
 async function holdScreen(){
  const held=()=>wakeLock.current&&!wakeLock.current.released;
  if(locking.current||!navigator.wakeLock)return;
  locking.current=true;
  try{
   for(let i=0;i<3&&watch.current!==null&&!held()&&document.visibilityState!=='hidden';i++){
    const lock=await navigator.wakeLock.request('screen').catch(()=>null);if(!lock)continue;
    if(watch.current===null){lock.release?.()?.catch?.(()=>{});return}
    wakeLock.current=lock;
   }
  }finally{locking.current=false}
 }
 function record(){lastFixAt.current=Date.now();oldFixes.current=0;urgent.current=true;setError('');setRecording(true);setWaitingForLocation(true);startWatch();holdScreen()}
 function stopRecording(){stopWatch();stopSimulation();wakeLock.current?.release?.()?.catch?.(()=>{});wakeLock.current=null;setRecording(false);setWaitingForLocation(false)}

 // ---- simulated walk (guests) ----
 function stopSimulation(){if(sim.current){clearInterval(sim.current.timer);sim.current=null}}
 function simulate(active){
  const {points,durationSec}=simulatePoints(route.current.path,active.mode,active.id);
  // The server backdates started_at, so every timestamp stays in the past.
  const base=Math.min(Date.parse(active.started_at),Date.now()-durationSec*1000),begun=Date.now();
  let next=0;
  lastFix.current=null;lastSent.current=null;setError('');setRecording(true);setWaitingForLocation(false);
  // Position depends on elapsed time, so a throttled hidden tab catches up.
  const tick=()=>{
   const due=Math.min(points.length,1+Math.floor((Date.now()-begun)/playbackMs*(points.length-1)));
   while(next<due&&sim.current){const p=points[next++];add({coords:{latitude:p.lat,longitude:p.lng,accuracy:p.accuracy},timestamp:base+p.t*1000})}
   if(next>=points.length&&sim.current){clearInterval(sim.current.timer);sim.current=null;flush().then(done=>{if(current(active.id)&&!finishing.current){setRecording(false);if(!done)setError('Connection lost. Finish the trip when you’re back online.')}})}
  };
  sim.current={timer:setInterval(tick,150),tick};tick();
 }

 // ---- start ----
 async function start(mode,options={}){
  if(starting.current||finishing.current||watch.current!==null||sim.current)return null;
  starting.current=true;setBusy(true);setError('');
  try{
   if(guestRef.current&&(local(tripRef.current)||options.demo)){
    // Demo photo trips stay in the browser; no server trip is needed.
    if(tripRef.current)return tripRef.current;
    const name=typeof options.destination==='string'?options.destination:options.destination?.name;
    const active={id:`demo-${crypto.randomUUID()}`,mode:mode.toLowerCase(),status:'active',demo:true,local_demo:true,demo_destination:name,distance_km:options.distance_km||0,evidence_status:'missing'};
    clearTrip();setTrip(active);return active;
   }
   const pretend=Boolean(options.simulate)&&guestRef.current;
   if(!pretend){
    if(!navigator.geolocation)throw new Error('Location is unavailable in this browser.');
    const permission=await locationPermission();
    if(permission==='denied')throw new Error(blocked);
    if(!tripRef.current&&validPoint(options.destination)){
     // Only ask again when it can't open a second permission prompt.
     const here=permission==='granted'?await Promise.race([currentPosition({timeout:4000,maximumAge:5000}),wait(5000)]).catch(()=>null)||options.from:options.from;
     if(validPoint(here)&&!(here.accuracy>followAccuracyM)&&haversineM(here,options.destination)<=alreadyThereM)throw new Error(`You’re already at ${options.destination.name.split(',')[0]}. Pick somewhere else to go.`);
    }
   }
   if(!tripRef.current){
    const destination=validPoint(options.destination)?{name:String(options.destination.name).slice(0,120),lat:options.destination.lat,lng:options.destination.lng}:null;
    let plan=null;if(pretend)plan=simulatePoints(options.route.path,mode.toLowerCase(),1);
    let active;
    const sentAt=Date.now();
    try{active=await api('/trips',{mode:mode.toLowerCase(),...(destination&&{destination}),...(plan&&{simulate:{duration_sec:Math.min(7200,Math.ceil(plan.durationSec*1.2)+30)}})});learnClock(active,sentAt)}
    catch(e){
     if(e.code==='demo_full')throw new Error(demoFull);
     if(e.status===429){const s=Math.ceil(e.data?.retry_after_sec||0);throw new Error(`Too many trips started in a short time. Try again ${s?s>90?`in ${Math.ceil(s/60)} minutes`:`in ${s} seconds`:'in a moment'}.`)}
     if(e.code!=='trip_already_active')throw e;
     await restore(e.data?.active_trip_id);if(!tripRef.current)throw e;
     setError('You already have a trip in progress, so we opened that one.');return tripRef.current;
    }
    clearTrip();setTrip({...active,destination:active.destination||destination,simulated:Boolean(active.simulated||pretend)});
    setRoute(options.route);saveLive();
   }
   setLater(false);
   if(tripRef.current.simulated){if(!route.current)throw new Error('This simulated trip can’t continue. Finish it, then start a new one.');simulate(tripRef.current)}
   else record();
   return tripRef.current;
  }catch(e){setError(e.message);return null}
  finally{starting.current=false;setBusy(false)}
 }

 // ---- finish ----
 function setLater(on){finishLater.current=on;setFinishPending(on)}
 function clearTrip(){
  stopRecording();clearTimeout(uploadTimer.current);uploadTimer.current=null;uploading.current=null;
  pending.current=[];lastFix.current=null;lastSent.current=null;lastUpload.current=0;lastReroute.current=0;route.current=null;along.current=0;offCount.current=0;leaps.current=0;urgent.current=false;nearby.current=false;holdUntil.current=0;setLooksThere(false);
  setTrip(null);setSamples(0);setPosition(null);setLive(null);setConnection('ok');setWeakGps(false);setArrived(false);setLater(false);
 }
 function lose(id){forget(id);clearTrip();setError('That trip is no longer on the server, so it was closed.')}
 function celebrate(id,result,close=false){
  forget(id);if(celebrated.current===id)return;
  celebrated.current=id;memory.current={};setArrival(close&&!result.trip.arrived?{...result,nearby:true}:result);
 }
 // A trip the server already closed returns the result it stored the first time.
 async function requestFinish(id){try{return await api(`/trips/${id}/finish`,{})}catch(e){if(e.code==='trip_not_active')return e.data?.result||null;throw e}}
 async function finishPhoto(t){
  if(t.evidence_status!=='submitted')throw new Error('Add a photo before finishing.');
  const distance=t.photo_distance_km||t.distance_km||0;
  if(distance<=0)throw new Error('Choose a destination on the map so we can calculate your points.');
  setReviewing(true);await wait(reviewMs);
  const result={trip:completePhotoTrip({...t,distance_km:distance},accountData.current?.points_today||0)};
  try{sessionStorage.setItem(`commutr:finished-demo:${t.id}`,'1')}catch{/* blocked */}
  clearTrip();celebrate(t.id,result);return result;
 }
 async function finish({quiet=false}={}){
  const t=tripRef.current;
  if(!t||starting.current||finishing.current)return;
  finishing.current=true;setBusy(true);setError('');stopRecording();
  try{
   if(local(t))return await finishPhoto(t);
   saveLive(); // marked as finishing, so closing the app now can't lose the result
   // A quiet retry only shows the review once the server has answered.
   if(!quiet)setReviewing(true);
   const reviewed=quiet?null:wait(reviewMs);
   if(!await flush()&&current(t.id))await flush();
   if(!current(t.id))return;
   if(pending.current.length)throw Object.assign(new Error('offline'),{code:'network'});
   const result=await requestFinish(t.id);
   if(!current(t.id))return;
   if(quiet)setReviewing(true);
   await (reviewed||wait(reviewMs));
   if(!current(t.id))return;
   const close=nearby.current;forget(t.id);clearTrip();
   if(result)celebrate(t.id,result,close);
   await refreshRef.current?.();
   return result||undefined;
  }catch(e){
   if(!current(t.id))return;
   if(local(t))setError(e.message);
   else if(e.code==='not_found')lose(t.id);
   else if(e.code==='account_changed')leave(t.id);
   else if(!e.status||e.code==='bad_response'||e.status>=500||e.status===429||e.status===401){setLater(true);lostTouch(e);saveLive()}
   else {finishing.current=false;saveLive();setError(e.message)}
  }finally{finishing.current=false;setReviewing(false);setBusy(false)}
 }

 async function uploadEvidence(photo,options={}){
  const t=tripRef.current;if(!t||busy)return;
  if(!guestRef.current||!local(t)){setError('Photo trips are only available in the demo.');return}
  setBusy(true);setError('');
  try{await wait(1400);const result={evidence_status:'submitted',evidence_local:true,photo_distance_km:options.distance_km||t.distance_km||0};if(current(t.id))setTrip({...tripRef.current,...result});return result}
  finally{setBusy(false)}
 }

 // ---- reopening ----
 // A locked phone can leave the old watch dead, so replace it and ask for a fix now.
 function wake(event){
  if(document.visibilityState==='hidden')return;
  if(!restored.current&&accountRef.current!==null)restore();
  const t=tripRef.current;if(!t||local(t))return;
  if(finishLater.current){if(event?.type==='online')holdUntil.current=0;finish({quiet:true});return}
  if(sim.current){sim.current.tick();return}
  if(event?.type==='online')flush();
  if(watch.current===null||finishing.current)return;
  // Focus also fires on ordinary clicks and while the permission prompt closes.
  const now=Date.now();if(event?.type==='focus'&&(!lastFix.current||now-lastFixAt.current<5000))return;
  if(now-lastWake.current<wakeOnceMs)return;lastWake.current=now;
  urgent.current=true;setWaitingForLocation(true);startWatch();holdScreen();
  const run=watchRun.current;
  currentPosition({timeout:15000}).then(p=>{if(run===watchRun.current)add({coords:{latitude:p.lat,longitude:p.lng,accuracy:p.accuracy},timestamp:p.timestamp})},e=>{if(run===watchRun.current&&e.code===1)gpsError(e)});
  flush();
 }
 function check(){
  if(document.visibilityState!=='hidden'&&!restored.current&&accountRef.current!==null)restore();
  const t=tripRef.current;if(!t||local(t)||document.visibilityState==='hidden'||finishing.current)return;
  if(finishLater.current){if(Date.now()>=holdUntil.current)finish({quiet:true});return}
  if(pending.current.length)flush();
  if(watch.current!==null&&Date.now()-lastFixAt.current>quietGpsMs){lastFixAt.current=Date.now();setWaitingForLocation(true);startWatch()}
 }
 wakeRef.current={wake,check};
 useEffect(()=>{
  const wakeUp=e=>wakeRef.current.wake(e),timer=setInterval(()=>wakeRef.current.check(),checkEveryMs);
  document.addEventListener('visibilitychange',wakeUp);for(const name of ['pageshow','focus','online'])window.addEventListener(name,wakeUp);
  return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',wakeUp);for(const name of ['pageshow','focus','online'])window.removeEventListener(name,wakeUp)};
 },[]);

 // ---- after a reload ----
 // `runningId` is the trip the server says is already running when a start is refused.
 async function restore(runningId=null){
  if(restoring.current&&!runningId)return;
  const id=accountRef.current;restoring.current=true;
  try{
   const {trips=[]}=await api('/trips');
   if(accountRef.current!==id)return;
   restored.current=true;
   if(tripRef.current)return;
   let active=trips.find(t=>t.status==='active'&&!(t.demo&&(!guestRef.current||sessionStorage.getItem(`commutr:finished-demo:${t.id}`)))&&!readPhotoTrips().some(saved=>samePhotoTrip(saved,t)));
   if(!active&&runningId){const one=await api(`/trips/${runningId}`);if(accountRef.current!==id)return;if(one.status==='active')active=one}
   const prefix=keyOf('live',id,''),stored=Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length));
   for(const old of stored)if(old!==String(active?.id)){
    // The app closed between finishing and showing the result: the server still has it.
    const unfinished=read(prefix+old)?.finish&&trips.find(t=>String(t.id)===old);
    if(!unfinished){forget(old);continue}
    try{const result=await requestFinish(unfinished.id);if(accountRef.current!==id)return;if(result)celebrate(unfinished.id,result,read(prefix+old)?.nearby);else forget(old)}catch{/* kept for next time */}
   }
   if(!active||tripRef.current)return;
   const saved=read(prefix+active.id);
   clearTrip();skew.current=saved?.skew||0;pending.current=read(keyOf('points',id,active.id))||[];
   setTrip({...active,destination:active.destination||saved?.destination||null});
   if(local(active))return;
   if(saved?.route?.path?.length>1){setRoute(saved.route);along.current=active.simulated?0:Math.min(saved.along||0,route.current.lengthM);showRoute()}
   nearby.current=Boolean(saved?.nearby);
   if(saved?.finish){setLater(true);if(!runningId)finish({quiet:true});return}
   if(active.simulated){if(route.current)simulate(tripRef.current);return}
   // Resume by itself only when that can't open a permission prompt.
   if(navigator.geolocation&&await locationPermission()==='granted'&&current(active.id)&&watch.current===null){lastWake.current=Date.now();record()}
   else if(pending.current.length)flush();
  }catch{/* retried on the next wake */}
  finally{restoring.current=false}
 }
 useEffect(()=>{
  restored.current=false;restoring.current=false;celebrated.current=null;finishing.current=false;memory.current={};setArrival(null);setReviewing(false);
  if(accountId!==null)restore();
  return()=>{clearTrip();setError('')};
 },[accountId]);

 function reset(){const t=tripRef.current;if(t)forget(t.id);clearTrip();setArrival(null);setError('');memory.current={}}
 return {memory,trip,error,busy,reviewing,samples,recording,waitingForLocation,position,destination:trip?.destination||null,live,offline:connection==='offline',uploadPaused:connection!=='ok',looksThere,weakGps,arrived,arrival,finishPending,guest,clearArrival:()=>setArrival(null),start,finish,flushNow,uploadEvidence,reset};
}
