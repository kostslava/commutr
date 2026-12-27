import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {renderHook,act,cleanup} from '@testing-library/react';
import useTripTracker from '../useTripTracker';
import {pathLengthM} from '../geo';
import {api} from '../api';
vi.mock('../api',()=>({api:vi.fn()}));
const user={id:7,account_kind:'user'},guest={id:1000000001,account_kind:'guest'};
const base=[43.45,-80.49],at=(n,e=0)=>[base[0]+n/111195,base[1]+e/(111195*Math.cos(base[0]*Math.PI/180))];
const path=[at(0),at(600)],dest={name:'Kitchener Market',lat:at(600)[0],lng:at(600)[1]},route={path,km:.6,minutes:7,source:'street'};
const pointsKey='commutr:points:7:5',liveKey='commutr:live:7:5';
let server,watches,geo,visibility,permission;
const fix=(n,e=0,accuracy=8)=>({coords:{latitude:at(n,e)[0],longitude:at(n,e)[1],accuracy},timestamp:Date.now()});
const fail=(status,data)=>Object.assign(new Error(data?.error?.code||'network'),{status,data,code:data?.error?.code||'network'});
const calls=(path,body=true)=>api.mock.calls.filter(([p,b])=>p===path&&Boolean(b)===body);
const move=async(n,e,accuracy,ms=5000)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);watches.at(-1).cb(fix(n,e,accuracy));await vi.advanceTimersByTimeAsync(0)})};
const settle=(ms=0)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)});
const fire=(name,target=window)=>act(async()=>{target.dispatchEvent(new Event(name));await vi.advanceTimersByTimeAsync(0)});
beforeEach(()=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout','setInterval','clearInterval','Date']});vi.setSystemTime(new Date('2026-12-26T15:00:00Z'));localStorage.clear();sessionStorage.clear();watches=[];permission='granted';visibility='visible';
 Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
 geo={watchPosition:vi.fn(cb=>{watches.push({cb});return watches.length}),clearWatch:vi.fn(),getCurrentPosition:vi.fn()};
 Object.defineProperty(navigator,'geolocation',{value:geo,configurable:true});Object.defineProperty(navigator,'permissions',{value:{query:async()=>({state:permission})},configurable:true});
 server={trips:[],stored:[],online:true,finished:null,arriveWithinM:60,finishes:0};
 api.mockReset();api.mockImplementation(async(p,body)=>{
  if(!server.online)throw fail();
  if(p==='/trips'&&body){const trip={id:5,mode:body.mode,status:'active',started_at:new Date(Date.now()-(body.simulate?.duration_sec||0)*1000).toISOString(),destination:body.destination||null,simulated:Boolean(body.simulate)};server.trips=[trip];return trip}
  if(p==='/trips')return {trips:server.trips};
  if(p==='/trips/5/points'){if(server.finished)throw fail(409,{error:{code:'trip_not_active'}});server.stored.push(...body.points);const last=body.points.at(-1),left=pathLengthM([[last.lat,last.lng],[dest.lat,dest.lng]]);return {accepted:body.points.length,arrived:Boolean(server.trips[0].destination)&&left<=server.arriveWithinM,remaining_m:left}}
  if(p==='/trips/5/finish'){server.finishes++;if(server.finished)throw fail(409,{error:{code:'trip_not_active'},result:server.finished});server.finished={trip:{id:5,mode:'walk',arrived:true,points_awarded:6,distance_km:.6,flags:[],destination:dest},user:{points:106,eco_score:70}};server.trips=[];if(server.loseReply)throw fail();return server.finished}
  if(p==='/route')return {mode:body.mode,path:[[body.from.lat,body.from.lng],[body.to.lat,body.to.lng]],km:.7,minutes:8,source:'street'};
  return {};
 });
});
afterEach(()=>{cleanup();vi.useRealTimers();delete navigator.permissions;delete document.visibilityState});
async function begin(account=user,options={}){
 const refresh=vi.fn(),view=renderHook(()=>useTripTracker(refresh,account));await settle();geo.getCurrentPosition.mockClear();
 await act(async()=>{const started=view.result.current.start('Walk',{destination:dest,route,...options});await vi.advanceTimersByTimeAsync(5001);await started});geo.getCurrentPosition.mockClear();
 return {...view,refresh};
}

it('shortens the path as the walker moves and never lengthens it on noise',async()=>{
 const {result}=await begin();const left=[pathLengthM(result.current.live.path)];
 for(const [n,e] of [[20,4],[60,-6],[50,8],[110,3],[180,-5],[260,2]]){await move(n,e);left.push(pathLengthM(result.current.live.path))}
 for(let i=1;i<left.length;i++)expect(left[i]).toBeLessThanOrEqual(left[i-1]);
 expect(left.at(-1)).toBeCloseTo(340,0);expect(result.current.live.km).toBeCloseTo(.34,2);expect(result.current.live.minutes).toBeCloseTo(7*340/600,1);
 expect(result.current.position).toMatchObject({accuracy:8});expect(calls('/route')).toHaveLength(0);
});
it('ignores very inaccurate fixes on the map but tells the walker the signal is weak',async()=>{
 const {result}=await begin();await move(100);await move(400,0,300);
 expect(result.current.position.lat).toBeCloseTo(at(100)[0],5);expect(pathLengthM(result.current.live.path)).toBeCloseTo(500,0);expect(result.current.weakGps).toBe(true);
});
it('arrives once: finishes by itself, celebrates the server result and stops recording',async()=>{
 const {result,refresh}=await begin();await move(200);await move(400);await move(560);
 await settle(3000);expect(server.finishes).toBe(1);expect(result.current.arrival).toBe(server.finished);expect(result.current.trip).toBeNull();expect(result.current.recording).toBe(false);expect(refresh).toHaveBeenCalledOnce();
 await fire('visibilitychange',document);await fire('online');await settle(60000);expect(server.finishes).toBe(1);
 act(()=>result.current.clearArrival());expect(result.current.arrival).toBeNull();expect(localStorage.getItem(pointsKey)).toBeNull();expect(localStorage.getItem(liveKey)).toBeNull();
});
it('treats an already finished trip as success, with the stored result',async()=>{
 const {result}=await begin();await move(200);server.finished={trip:{id:5,mode:'walk',arrived:true,points_awarded:6,distance_km:.6,flags:[]}};
 await move(300);await settle(6000);expect(result.current.arrival).toBe(server.finished);expect(result.current.trip).toBeNull();
});
it('retries a finish whose reply was lost, without celebrating twice',async()=>{
 const {result}=await begin();await move(300);server.loseReply=true;await move(560);await settle(3000);
 expect(result.current.trip).not.toBeNull();expect(result.current.finishPending).toBe(true);expect(result.current.arrival).toBeNull();
 await fire('online');await settle(3000);expect(result.current.arrival).toBe(server.finished);expect(result.current.trip).toBeNull();
 act(()=>result.current.clearArrival());await fire('online');await settle(30000);expect(result.current.arrival).toBeNull();
});
it('shows the result after a reload when the app closed before the reply arrived',async()=>{
 const first=await begin();await move(300);server.loseReply=true;await move(560);await settle(3000);first.unmount();
 server.trips=[{id:5,mode:'walk',status:'finished'}];const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();expect(result.current.arrival).toBe(server.finished);expect(result.current.trip).toBeNull();
});
it('asks for one fresh fix on reopening, replaces the dead watch and updates at once',async()=>{
 const {result}=await begin();await move(50);const before=watches.length;visibility='hidden';await fire('visibilitychange',document);expect(geo.getCurrentPosition).not.toHaveBeenCalled();
 await settle(600000);visibility='visible';geo.getCurrentPosition.mockImplementation(cb=>cb(fix(300)));
 await fire('visibilitychange',document);await fire('pageshow');await fire('focus');
 expect(geo.getCurrentPosition).toHaveBeenCalledOnce();expect(geo.getCurrentPosition.mock.calls[0][2]).toMatchObject({maximumAge:0,enableHighAccuracy:true});
 expect(watches.length).toBe(before+1);expect(geo.clearWatch).toHaveBeenCalledWith(before);
 expect(result.current.position.lat).toBeCloseTo(at(300)[0],5);expect(pathLengthM(result.current.live.path)).toBeCloseTo(300,0);
 // The gap stays a gap: exactly one new point was recorded.
 await settle(4000);expect(server.stored).toHaveLength(2);
 // Late callbacks from the old watch are ignored.
 act(()=>watches[before-1].cb(fix(500)));expect(result.current.position.lat).toBeCloseTo(at(300)[0],5);
});
it('restarts a watch that goes quiet while the app is open',async()=>{await begin();await move(50);const before=watches.length;await settle(45000);expect(watches.length).toBeGreaterThan(before)});
it('keeps offline points through an app kill and resumes by itself when allowed',async()=>{
 const first=await begin();await move(50);server.online=false;await move(100);await move(150);expect(first.result.current.uploadPaused).toBe(true);expect(JSON.parse(localStorage.getItem(pointsKey))).toHaveLength(2);first.unmount();
 server.online=true;const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();await settle();
 expect(result.current.trip.id).toBe(5);expect(result.current.recording).toBe(true);expect(pathLengthM(result.current.live.path)).toBeCloseTo(450,0);
 await move(200);expect(server.stored).toHaveLength(4);expect(localStorage.getItem(pointsKey)).toBeNull();
});
it('waits for Resume after a reload when location would prompt',async()=>{
 const first=await begin();await move(50);first.unmount();permission='prompt';const before=watches.length;
 const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();expect(result.current.trip.id).toBe(5);expect(result.current.recording).toBe(false);expect(watches.length).toBe(before);
});
it('never loads another account’s saved points',async()=>{
 const first=await begin();server.online=false;await move(50);first.unmount();server.online=true;server.trips=[{id:5,mode:'walk',status:'active'}];
 renderHook(()=>useTripTracker(vi.fn(),{id:8,account_kind:'user'}));await settle();await settle(20000);expect(server.stored).toHaveLength(0);
});
it('gets a new route after three fixes off the path, not more than once in ten seconds',async()=>{
 const {result}=await begin();await move(100);await move(110,90);await move(115,95);expect(calls('/route')).toHaveLength(0);await move(120,100);
 expect(calls('/route')).toHaveLength(1);expect(calls('/route')[0][1]).toMatchObject({mode:'walk',to:{lat:dest.lat,lng:dest.lng}});expect(result.current.live.rerouted).toBe(true);expect(result.current.live.path[0][1]).toBeCloseTo(at(120,100)[1],5);
});
it('refuses to start when already at the destination, and opens a trip that is already running',async()=>{
 geo.getCurrentPosition.mockImplementation(cb=>cb(fix(590)));const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();
 await act(async()=>{expect(await result.current.start('Walk',{destination:dest,route})).toBeNull()});expect(result.current.error).toMatch(/already at Kitchener Market/);expect(calls('/trips')).toHaveLength(0);
 const normal=api.getMockImplementation();api.mockImplementation(async(p,b)=>{if(p==='/trips'&&b)throw fail(409,{error:{code:'trip_already_active'},active_trip_id:9});if(p==='/trips/9')return {id:9,mode:'bike',status:'active'};return normal(p,b)});
 await act(async()=>{await result.current.start('Walk')});expect(result.current.trip.id).toBe(9);expect(result.current.error).toMatch(/already have a trip/);
});
it('plays a guest’s simulated walk through the same path: shortens steadily, scored once, no GPS',async()=>{
 const view=renderHook(()=>useTripTracker(vi.fn(),guest));await settle();const left=[];
 await act(async()=>{await view.result.current.start('Walk',{destination:dest,route,simulate:true})});
 expect(calls('/trips')[0][1].simulate.duration_sec).toBeGreaterThan(400);
 for(let i=0;i<60&&view.result.current.trip;i++){if(view.result.current.live)left.push(pathLengthM(view.result.current.live.path));await settle(400)}
 for(let i=1;i<left.length;i++)expect(left[i]).toBeLessThanOrEqual(left[i-1]);expect(left[0]).toBeGreaterThan(560);expect(left.at(-1)).toBeLessThan(80);
 expect(server.finishes).toBe(1);expect(view.result.current.arrival).toBe(server.finished);expect(geo.watchPosition).not.toHaveBeenCalled();expect(geo.getCurrentPosition).not.toHaveBeenCalled();
 const times=server.stored.map(p=>Date.parse(p.timestamp));expect(Math.max(...times)).toBeLessThanOrEqual(Date.now());expect(times).toEqual([...times].sort((a,b)=>a-b));expect(server.stored.length).toBeGreaterThan(40);
});
it('catches up after a hidden tab froze the timers, and ignores simulate for real accounts',async()=>{
 const view=renderHook(()=>useTripTracker(vi.fn(),guest));await settle();await act(async()=>{await view.result.current.start('Walk',{destination:dest,route,simulate:true})});
 vi.setSystemTime(Date.now()+30000);await fire('visibilitychange',document);await settle(6000);expect(server.finishes).toBe(1);cleanup();
 server={...server,trips:[],finished:null};api.mockClear();await begin(user,{simulate:true});expect(calls('/trips')[0][1].simulate).toBeUndefined();expect(geo.watchPosition).toHaveBeenCalled();
});

// ---- phone clock, reopening, lost replies ----
const serverClock=ms=>{const normal=api.getMockImplementation();api.mockImplementation(async(p,b)=>{
 if(p==='/trips/5/points'){const now=Date.now()+ms,bad=b.points.filter(x=>Math.abs(Date.parse(x.timestamp)-now)>120000);if(bad.length===b.points.length)return {accepted:0,rejected:bad.length,server_now:new Date(now).toISOString()}}
 const out=await normal(p,b);return p.startsWith('/trips')&&b?{...out,server_now:new Date(Date.now()+ms).toISOString()}:out})};
it.each([600000,-600000])('corrects a phone clock that is off by %i ms',async ms=>{
 serverClock(ms);const {result}=await begin();await move(50);await move(100);await settle(4000);
 expect(server.stored).toHaveLength(2);expect(Math.abs(Date.parse(server.stored[1].timestamp)-Date.now()-ms)).toBeLessThan(10000);expect(server.stored[0].skew).toBeUndefined();expect(result.current.error).toBe('');expect(pathLengthM(result.current.live.path)).toBeCloseTo(500,0);
});
it('leaves small clock differences alone',async()=>{serverClock(2000);await begin();const now=Date.now()+5000;await move(50);expect(Date.parse(server.stored[0].timestamp)).toBe(now)});
it('resends once with the right time when the clock changed, and says so if nothing can be used',async()=>{
 const {result}=await begin();await move(50);serverClock(600000);await move(100);await settle(4000);expect(server.stored).toHaveLength(2);expect(result.current.error).toBe('');
 const normal=api.getMockImplementation();api.mockImplementation(async(p,b)=>p==='/trips/5/points'?{accepted:0,rejected:b.points.length,server_now:new Date(Date.now()+600000).toISOString()}:normal(p,b));
 await move(150);await settle(4000);expect(result.current.error).toMatch(/clock looks wrong/);
});
it('keeps the path moving when the phone clock steps back mid-trip',async()=>{
 const {result}=await begin();await move(50);vi.setSystemTime(Date.now()-300000);await move(120);expect(pathLengthM(result.current.live.path)).toBeCloseTo(480,0);
});
it('ignores a first position that is minutes old',async()=>{
 const {result}=await begin();await act(async()=>{watches.at(-1).cb({...fix(400),timestamp:Date.now()-120000})});expect(result.current.position).toBeNull();await move(20);expect(result.current.position.lat).toBeCloseTo(at(20)[0],5);
});
it('reroutes from the first good fix when reopened off the route',async()=>{
 const {result}=await begin();await move(50);await settle(600000);geo.getCurrentPosition.mockImplementation(cb=>cb(fix(200,300)));await fire('visibilitychange',document);
 expect(calls('/route')).toHaveLength(1);expect(result.current.live.path[0][1]).toBeCloseTo(at(200,300)[1],5);
});
it('still shows the arrival when the app is closed during the review',async()=>{
 const first=await begin();await move(300);await move(560);expect(server.finishes).toBe(1);expect(first.result.current.reviewing).toBe(true);first.unmount();
 server.trips=[{id:5,mode:'walk',status:'finished'}];const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();expect(result.current.arrival).toBe(server.finished);
});
it('offers to finish when the destination is inside a rough fix, without claiming they stopped early',async()=>{
 const {result}=await begin();await move(300);await move(530,0,90);expect(result.current.looksThere).toBe(true);
 const normal=api.getMockImplementation();api.mockImplementation(async(p,b)=>{const out=await normal(p,b);return p.endsWith('/finish')?{...out,trip:{...out.trip,arrived:false}}:out});
 await act(async()=>{const done=result.current.finish();await vi.advanceTimersByTimeAsync(3000);await done});expect(result.current.arrival.nearby).toBe(true);
});
it('keeps trying to load a running trip after a failed start-up',async()=>{
 server.trips=[{id:5,mode:'walk',status:'active'}];server.online=false;const {result}=renderHook(()=>useTripTracker(vi.fn(),user));await settle();expect(result.current.trip).toBeNull();server.online=true;await settle(16000);expect(result.current.trip.id).toBe(5);
});
it('holds exactly one wake lock when the app is hidden and shown while asking',async()=>{
 const locks=[];Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{request:async()=>{await new Promise(r=>setTimeout(r,500));const l={released:false,release:async()=>{l.released=true}};locks.push(l);return l}}});
 const {result}=await begin();visibility='hidden';await fire('visibilitychange',document);visibility='visible';await settle(2000);await fire('visibilitychange',document);await fire('pageshow');await settle(2000);
 expect(locks.filter(l=>!l.released)).toHaveLength(1);act(()=>result.current.reset());await settle(1000);expect(locks.filter(l=>!l.released)).toHaveLength(0);delete navigator.wakeLock;
});
it('sends unsent points before signing out, and gives up quickly when it cannot',async()=>{
 const {result}=await begin();server.online=false;await move(50);server.online=true;let sent;await act(async()=>{sent=await result.current.flushNow()});expect(sent).toBe(true);expect(server.stored).toHaveLength(1);
 api.mockImplementation(()=>new Promise(()=>{}));await move(100);await act(async()=>{const wait=result.current.flushNow();await vi.advanceTimersByTimeAsync(4100);sent=await wait});expect(sent).toBe(false);
});
it('stops and keeps nothing when the browser now belongs to another account',async()=>{
 const {result}=await begin();await move(50);const normal=api.getMockImplementation();api.mockImplementation(async(p,b)=>{if(b)throw fail(409,{error:{code:'account_changed'}});return normal(p,b)});await move(100);
 expect(result.current.trip).toBeNull();expect(result.current.recording).toBe(false);expect(Object.keys(localStorage).filter(k=>/commutr:(points|live)/.test(k))).toHaveLength(0);
});
it('waits as long as the server asks, keeping the points, and never says offline when online',async()=>{
 const {result}=await begin();await move(50);const normal=api.getMockImplementation();let tries=0;api.mockImplementation(async(p,b)=>{if(p==='/trips/5/points'){tries++;throw fail(503,{error:{code:'accounts_unavailable'},retry_after_sec:20})}return normal(p,b)});
 await move(100);await move(150);await move(200);expect(tries).toBe(1);expect(result.current.uploadPaused).toBe(true);expect(result.current.offline).toBe(false);
 api.mockImplementation(normal);await settle(30000);expect(server.stored).toHaveLength(4);expect(result.current.uploadPaused).toBe(false);
});
it.each([['demo_full',409,/Reset it in Wallet/],['rate_limited',429,/Try again in 40 seconds/]])('explains %s when a trip can’t start',async(code,status,words)=>{
 api.mockImplementation(async(p,b)=>{if(p==='/trips'&&b)throw fail(status,{error:{code},retry_after_sec:40});return {trips:[]}});const {result}=await begin(guest);expect(result.current.error).toMatch(words);expect(result.current.trip).toBeNull();
});
