import React,{useCallback,useEffect,useRef,useState} from 'react';import L from 'leaflet';import 'leaflet/dist/leaflet.css';
import {Bike,Footprints,Bus,Navigation,Search,ChevronDown,ArrowRight,Play,CloudOff,LoaderCircle,MapPin,X} from 'lucide-react';
import {api} from './api';
import RouteSafetyCard from './RouteSafetyCard';
import TripEvidence from './TripEvidence';
import {places,downtown} from './demoTransit';
import {searchPlaces} from './placeSearch';
import {canSimulate} from './simulateTrip';
import {isGuest} from './tripResult';
import {currentPosition,haversineM,inKwArea,validPoint} from './geo';
import './live-trip.css';

const kwCentre=[43.453,-80.50],icons={Bike,Walk:Footprints,Transit:Bus},modeNames={walk:'Walk',bike:'Bike',transit:'Transit'};
const short=name=>name?.split(',')[0]||'';
const distance=km=>km<1?`${Math.max(0,Math.round(km*100)*10)} m`:`${km.toFixed(1)} km`;
const mins=m=>`${Math.max(1,Math.round(m))} min`;
const pin=()=>L.divIcon({className:'drawn-marker end-pin',html:'<span>⚑</span>',iconSize:[35,35]});
const still=()=>Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
const agentOrigin=route=>{const o=route?.map_origin;return validPoint(o)?{lat:o.lat,lng:o.lng,kind:route.origin==='given'?'gps':route.origin==='home'?'home':'named',name:route.origin_name||o.name}:null};

export default function RouteMap({safety,onMapRoute,agentRoute,clearAgentRoute,mode,setMode,destination,setDestination,autoFocus,onFocused,me,tracker}){
 const el=useRef(),input=useRef(),card=useRef(),top=useRef(),mapRef=useRef(),markers=useRef(),routeLayer=useRef(),youLayer=useRef(),vehicles=useRef(),lastSearch=useRef(0),panned=useRef(false),focusCard=useRef(false),shownAt=useRef(0),begun=useRef(false),request=useRef(0),skipLocation=useRef(null),fitted=useRef(null);
 // The plan survives a visit to another tab; the tracker outlives this screen.
 const kept=tracker.memory?.current?.selected?.name===destination&&destination?tracker.memory.current:{};
 const[open,setOpen]=useState(false),[found,setFound]=useState(null),[phase,setPhase]=useState('idle'),[message,setMessage]=useState(''),[canRetry,setCanRetry]=useState(false),[selected,setSelected]=useState(kept.selected||null),[plan,setPlan]=useState(kept.plan||null),[origin,setOrigin]=useState(kept.origin||null),[note,setNote]=useState(kept.note||''),[why,setWhy]=useState(kept.why||''),[details,setDetails]=useState(false),[vehicleData,setVehicleData]=useState(null),[street,setStreet]=useState(null),[photo,setPhoto]=useState(false),[following,setFollowing]=useState(true);
 const trip=tracker.trip,guest=tracker.guest??isGuest(me),home=me?.saved_locations?.find(l=>l.kind==='home'&&validPoint(l)),live=tracker.live,position=tracker.position;
 const option=plan?.options?.find(o=>o.mode===mode.toLowerCase());
 // Path and numbers always come from the same answer.
 const route=option?.path?.length>1?option:street&&street.mode===mode.toLowerCase()?{...option,...street}:null;
 const path=trip?(trip.demo?null:live?.path):route?.path;
 const latest=useRef({});latest.current={path,position,trip,following,open};

 useEffect(()=>{if(tracker.memory)tracker.memory.current={selected,plan,origin,note,why}},[selected,plan,origin,note,why]);
 useEffect(()=>{onMapRoute?.(selected&&plan?{...plan,origin:origin?.kind==='gps'?'given':origin?.kind||plan.origin,map_origin:origin?{name:origin.name,lat:origin.lat,lng:origin.lng}:plan.map_origin,map_destination:plan.map_destination||selected}:null)},[plan,selected,origin,onMapRoute]);

 // ---- map ----
 // Keep things inside the part of the map the search bar and the card leave free.
 // On a sideways phone the card sits beside the map instead of over it.
 const room=()=>{const c=card.current,wide=(el.current?.offsetWidth||0),beside=wide>0&&(c?.offsetWidth||0)<wide*.6;return {above:(top.current?.offsetHeight||0)+22,below:beside?26:(c?.offsetHeight||0)+26,side:beside?c.offsetWidth+16:0}};
 function centre(point,zoom){
  const map=mapRef.current,z=zoom??map.getZoom(),{above,below,side}=room();
  const at=map.project([point.lat,point.lng],z).add([side/2,(below-above)/2]);
  map.setView(map.unproject(at,z),z,{animate:!still()});
 }
 function fit(line){
  const {above,below,side}=room();panned.current=false;
  mapRef.current.fitBounds(L.latLngBounds(line),{paddingTopLeft:[66,above+20],paddingBottomRight:[side+50,below+8],maxZoom:17,animate:!still()});
 }
 useEffect(()=>{
  const map=L.map(el.current,{zoomControl:false,scrollWheelZoom:false}).setView(kwCentre,14);mapRef.current=map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>'}).addTo(map);
  map.createPane('youPane').style.zIndex=450; // above the line, below the flag
  for(const layer of [vehicles,routeLayer,markers,youLayer])layer.current=L.layerGroup().addTo(map);
  map.on('dragstart',()=>{panned.current=true;setFollowing(false);setOpen(false)});map.on('click',()=>setOpen(false));
  const resize=new ResizeObserver(()=>{
   map.invalidateSize();
   const root=document.documentElement.style;root.setProperty('--map-card',`${card.current?.offsetHeight||0}px`);root.setProperty('--map-top',`${top.current?.offsetHeight||0}px`);
   // The card changed height: keep the whole route in the part still visible.
   const now=latest.current;if(!now.trip&&!now.open&&!panned.current&&now.path?.length>1)fit(now.path);
  });for(const part of [el,card,top])resize.observe(part.current);
  // Leaflet finishes a zoom on a timer and throws if the map is gone by then.
  return()=>{request.current++;resize.disconnect();map._animatingZoom=false;map.remove()};
 },[]);
 // Destination flag.
 const target=trip&&!trip.demo?trip.destination:selected;
 useEffect(()=>{markers.current?.clearLayers();if(validPoint(target))L.marker([target.lat,target.lng],{icon:pin(),alt:target.name||'Destination'}).addTo(markers.current)},[target?.lat,target?.lng]);
 // You: a live dot with its accuracy, or the planned start.
 const you=trip&&!trip.demo?position:origin;
 useEffect(()=>{
  youLayer.current?.clearLayers();if(!validPoint(you))return;
  const here=Boolean(trip)||origin?.kind==='gps';
  if(here&&you.accuracy>8)L.circle([you.lat,you.lng],{radius:Math.min(you.accuracy,150),stroke:false,fillColor:'#2f6fb5',fillOpacity:.16,interactive:false,pane:'youPane'}).addTo(youLayer.current);
  L.circleMarker([you.lat,you.lng],{radius:here?8:7,color:here?'#fffdf1':'#063c28',weight:3,fillColor:here?'#2f6fb5':'#b9d76c',fillOpacity:1,className:here?'you-dot':'',pane:'youPane'}).addTo(youLayer.current).bindPopup(here?'You are here':origin?.kind==='home'?'Your saved home':origin?.name||'Start');
 },[you?.lat,you?.lng,you?.accuracy,Boolean(trip),origin?.kind]);
 useEffect(()=>{if(trip&&position&&following)centre(position,Math.max(mapRef.current.getZoom(),16))},[position?.lat,position?.lng,following]);
 useEffect(()=>{setFollowing(true)},[trip?.id]);
 // The line. It is redrawn from the current spot, so it gets shorter as you move.
 const estimated=(trip?live?.source:route?.source)==='estimate';
 useEffect(()=>{
  routeLayer.current?.clearLayers();if(!(path?.length>1))return;
  const style={lineCap:'round',lineJoin:'round',interactive:false},transit=mode==='Transit';
  L.polyline(path,{...style,color:'#fffdf1',weight:11}).addTo(routeLayer.current);
  L.polyline(path,{...style,color:transit?'#2f6fb5':'#205f39',weight:6,...(estimated&&{dashArray:'2 11'})}).addTo(routeLayer.current);
  // Streets end at the kerb; dots cover the last steps to the door and from the start.
  const gaps=[[path[path.length-1],target],...(trip?[]:[[path[0],origin]])];
  for(const [a,b] of gaps)if(validPoint(b)&&haversineM(a,b)>12)L.polyline([a,[b.lat,b.lng]],{...style,color:'#205f39',weight:4,dashArray:'1 9'}).addTo(routeLayer.current);
 },[path,mode,estimated,target?.lat,target?.lng]);
 useEffect(()=>{if(!trip&&route?.path&&fitted.current!==route.path){fitted.current=route.path;fit(route.path)}},[route?.path,Boolean(trip)]);
 // A restored trip shows its whole route until the first fix arrives.
 useEffect(()=>{if(trip&&!position&&path?.length>1)fit(path)},[trip?.id,Boolean(position),Boolean(path)]);

 // ---- Muta's routes, running trips, search focus ----
 useEffect(()=>{
  if(!agentRoute||trip)return;
  request.current++;setOpen(false);setPhase('idle');setMessage('');setCanRetry(false);setNote('');setWhy('');setDetails(false);setStreet(null);
  setDestination(agentRoute.destination.name);setPlan(agentRoute);setOrigin(agentOrigin(agentRoute));
  const point=agentRoute.map_destination;setSelected(validPoint(point)?{name:agentRoute.destination.name,lat:point.lat,lng:point.lng}:{name:agentRoute.destination.name});
  if(validPoint(point))centre(point,14);
 },[agentRoute?.id]);
 useEffect(()=>{
  const active=modeNames[trip?.mode];if(active)setMode(active);
  if(trip){request.current++;setPhase('idle');setMessage('');setOpen(false)}
  if(validPoint(trip?.destination)){setDestination(trip.destination.name);setSelected(trip.destination)}
 },[trip?.id]);
 // A finished trip leaves a clean map, not the old plan from the old spot.
 const lastTrip=useRef(trip);
 useEffect(()=>{const ended=lastTrip.current&&!trip;lastTrip.current=trip;if(ended)edit('',false)},[trip?.id]);
 useEffect(()=>{if(destination&&!selected&&!trip&&!agentRoute)setDestination('')},[]);
 useEffect(()=>{if(autoFocus){input.current?.focus();setOpen(true);onFocused?.()}},[autoFocus]);
 useEffect(()=>{
  if(mode!=='Transit'){setVehicleData(null);return}
  let cancelled=false;
  async function load(){
   if(document.visibilityState==='hidden')return;
   try{
    const data=await api('/buses/live');if(cancelled)return;setVehicleData(data);
   }catch{/* live buses are an extra; planning still works */}
  }
  load();const timer=setInterval(load,30000);return()=>{cancelled=true;clearInterval(timer)};
 },[mode]);
 // With a plan on screen only its own route's buses matter.
 const busRoute=selected||trip?String(option?.next_bus?.route??''):null;
 useEffect(()=>{
  vehicles.current?.clearLayers();
  vehicleData?.vehicles.filter(v=>busRoute===null||(busRoute&&String(v.route_short_name||v.route_id)===busRoute)).forEach(v=>{const text=document.createElement('span');text.textContent=`${v.route_short_name||v.route_id||'GRT'} · ${v.headsign||'In service'}`;L.marker([v.lat,v.lng],{icon:L.divIcon({className:'bus-marker',html:'<span>▣</span>',iconSize:[27,27]})}).bindPopup(text).addTo(vehicles.current)});
 },[vehicleData,busRoute]);
 // A walk or ride the planner didn't draw still gets a street route.
 useEffect(()=>{
  setStreet(null);const m=mode.toLowerCase();
  if(trip||!plan||option?.path?.length>1||!['walk','bike'].includes(m)||!validPoint(selected)||!origin)return;
  let stale=false;
  api('/route',{mode:m,from:{lat:origin.lat,lng:origin.lng},to:{lat:selected.lat,lng:selected.lng}}).then(r=>{if(!stale)setStreet({mode:m,path:r.path,km:r.km,minutes:r.minutes,source:r.source})}).catch(()=>{});
  return()=>{stale=true};
 },[plan,mode,selected?.lat,selected?.lng,origin?.lat,origin?.lng,Boolean(trip)]);

 useEffect(()=>{if(trip?.id&&begun.current)shownAt.current=Date.now();begun.current=false},[trip?.id]);
 // After picking a place, keyboard and screen reader users land on the plan.
 useEffect(()=>{if(focusCard.current&&!open){focusCard.current=false;card.current?.focus({preventScroll:true})}});
 // ---- planning ----
 // `why` says when a real trip can't start from here: 'denied', 'outside' or 'preview'.
 async function whereFrom(){
  let here,failed;
  try{here=await Promise.race([currentPosition({timeout:12000,maximumAge:10000}),new Promise((_,reject)=>{skipLocation.current=()=>reject({code:'skipped'})})])}catch(e){failed=e}
  const saved=home&&{lat:home.lat,lng:home.lng,kind:'home',name:'your saved home'};
  if(here){
   if(inKwArea(here.lat,here.lng))return {from:{...here,kind:'gps'}};
   if(guest&&saved)return {from:saved,why:'outside',note:'You’re outside Kitchener-Waterloo, so this starts downtown.'};
   return {why:'outside',problem:'You’re outside Kitchener-Waterloo. Commutr only plans trips there for now.'};
  }
  const denied=failed.code===1?'denied':'';
  if(saved)return {from:saved,why:denied,note:failed.code==='skipped'?'':denied?`Location is off, so this starts from ${guest?'downtown Kitchener':'your saved home'}.`:`We couldn’t find you, so this starts from ${guest?'downtown Kitchener':'your saved home'}.`};
  return {why:denied||'lost',problem:denied?'Allow location in your browser so we can plan from where you are.':'We couldn’t find your location. Check that GPS is on.',retry:true};
 }
 async function choose(p,preview=false){
  clearAgentRoute?.();const id=++request.current;
  setSelected(p);setDestination(p.name);setOpen(false);setFound(null);setMessage('');setCanRetry(false);setNote('');setWhy('');setPlan(null);setOrigin(null);setStreet(null);setDetails(false);
  focusCard.current=true;centre(p,15);
  // Picking a place is when we ask for location, never on page load.
  setPhase('locating');
  const answer=preview?{from:{...downtown,kind:'named',name:'downtown Kitchener'},why:'preview',note:'Preview only. To earn points, start a trip from where you are in Kitchener-Waterloo.'}:await whereFrom();if(id!==request.current)return;
  const {from,note:about='',problem,retry}=answer;setWhy(answer.why||'');
  if(problem){setMessage(problem);setCanRetry(Boolean(retry));setPhase('idle');return}
  setOrigin(from);setNote(about);setPhase('planning');
  try{const data=await api('/plan',{destination:{name:p.name.slice(0,120),lat:p.lat,lng:p.lng},origin_lat:from.lat,origin_lng:from.lng});if(id===request.current)setPlan(data)}
  catch(e){if(id===request.current){setMessage(e.message);setCanRetry(true)}}
  finally{if(id===request.current)setPhase('idle')}
 }
 const typed=destination.trim(),fresh=!typed||typed===selected?.name,matches=fresh?places:places.filter(p=>p.name.toLowerCase().includes(typed.toLowerCase()));
 async function search(e){
  e?.preventDefault();if(!typed)return;
  if(fresh){setOpen(true);return}
  if(phase==='searching'||Date.now()-lastSearch.current<1100)return;lastSearch.current=Date.now();
  const id=++request.current;setPhase('searching');setMessage('');setCanRetry(false);
  try{const list=await searchPlaces(typed);if(id!==request.current)return;setFound(list);setOpen(true)}
  catch{if(id===request.current)setMessage('Place search isn’t available right now. Try a suggested place.')}
  finally{if(id===request.current)setPhase('idle')}
 }
 function edit(value,show=true){
  clearAgentRoute?.();request.current++;setPhase('idle');setDestination(value);setSelected(null);setPlan(null);setOrigin(null);setNote('');setWhy('');setStreet(null);setMessage('');setCanRetry(false);setFound(null);setOpen(show);
 }
 const locate=useCallback(()=>{
  const now=latest.current;setFollowing(true);
  if(now.trip&&now.position)centre(now.position,17);
  else if(now.path?.length>1)fit(now.path);
  else mapRef.current.setView(kwCentre,14);
 },[]);
 async function begin(kind){begun.current=true;
  const target=validPoint(selected)?{name:selected.name,lat:selected.lat,lng:selected.lng}:null;
  // From a saved home the drawn line isn't where they stand, so the trip fetches its own.
  const drawn=route?.path&&{path:route.path,km:route.km,minutes:route.minutes,source:route.source};
  const started=kind==='photo'?await tracker.start(mode,{demo:true,destination:selected?.name,distance_km:route?.km??option?.km})
   :await tracker.start(mode,{...(target&&{destination:target}),...(target&&drawn&&(kind==='simulate'||origin?.kind==='gps'||mode==='Transit')&&{route:drawn}),...(origin?.kind==='gps'&&{from:origin}),...(kind==='simulate'&&{simulate:true})});
  if(started)setDetails(false);
 }

 // ---- what the card says ----
 const Icon=icons[mode]||Bus,working=phase==='locating'||phase==='planning',gps=trip&&!trip.demo,paused=gps&&!tracker.recording&&!tracker.finishPending&&!tracker.busy,simulated=Boolean(trip?.simulated),goal=short(trip?.destination?.name),verb=mode==='Bike'?'ride':'walk';
 let title,text,state='';
 if(trip?.demo){title='Trip in progress';text=trip.evidence_status==='submitted'?'Photo uploaded · ready to finish':'Add a photo to finish'}
 else if(tracker.finishPending){title=tracker.arrived?'You made it!':'Almost done';text=tracker.offline?'You’re offline. We’ll add your points when you reconnect.':'The server isn’t answering yet. We’ll keep trying.';state='offline'}
 else if(gps){
  title=live?`${distance(live.km)} left`:simulated?`Simulated ${verb}`:'Recording your trip';
  const eta=live?`${mins(live.minutes)}${goal?` to ${goal}`:''}`:'Points are counted when you finish.';
  if(paused){title='Recording paused';text=simulated?'The simulation ended. Finish to see the result.':'Resume so the rest of your trip counts.';state='paused'}
  else if(tracker.waitingForLocation){text='Finding your location…';state='waiting'}
  else if(tracker.looksThere){title='Looks like you’re there';text='GPS is too rough to be sure. Finish when you’ve arrived.';state='waiting'}
  else if(tracker.offline){text='Offline. Your route is saved on this phone.';state='offline'}
  else if(tracker.uploadPaused){text='Can’t reach the server. Your route is saved on this phone.';state='offline'}
  else if(tracker.weakGps){text='Weak GPS signal. It’s better in the open.';state='waiting'}
  else {text=live?.rerouted?`New route · ${eta}`:eta;state='recording'}
 }
 else if(phase==='locating'){title='Finding where you are…';text=`To ${short(selected?.name)}`}
 else if(phase==='planning'){title='Planning your trip…';text=`To ${short(selected?.name)}`}
 else if(selected){
  const shown=route||option,start=origin?.kind==='gps'?'From your location':origin?.kind==='home'?guest?'From downtown Kitchener':'From your saved home':origin?`From ${origin.name}`:'';
  title=shown?`${mins(shown.minutes)} · ${distance(shown.km)}`:message?short(selected.name):mode==='Transit'?'No direct bus from here':'No route found';
  text=shown?`${start}${option?.next_bus?` · ${option.next_bus.route} in ${option.next_bus.minutes} min`:''}`:message?'Not planned yet':'Try another way to travel.';
 }
 else {title=mode==='Transit'?'GRT around you':'Ready when you are';text=mode==='Transit'&&vehicleData?`${vehicleData.vehicles.length} buses on the map`:'Pick a place to see your options.'}
 const points=!trip&&option?option.points_estimate:null,rough=(route||option)?.source==='estimate';
 const simulatable=guest&&!trip&&!photo&&Boolean(route)&&canSimulate(route.path,mode.toLowerCase());
 // Never offer a Start that can't work.
 const startable=!selected||!['denied','outside','preview','lost'].includes(why),stuck=!guest&&!trip&&selected&&message&&(why==='denied'||why==='outside'||why==='lost');
 const hint=guest&&route&&!startable&&!simulatable&&!photo?mode==='Transit'?' Switch to Walk or Bike to simulate it.':' It’s too close to simulate, so pick somewhere farther.':'';
 const line=note?note+hint:(estimated?'Street routing isn’t available, so this is a straight-line estimate.':simulatable?`Demo ${verb} · plays in about 20 seconds`:'');
 const problem=!trip&&message||tracker.error;
 const toggle=!trip&&option&&!working;
 // Finish appears where Start was, so the second tap of a double tap must not end the trip.
 const endTrip=()=>{if(Date.now()-shownAt.current>1200)tracker.finish()};
 const startButton=(first)=><button className={first?'primary':'trip-second'} disabled={tracker.busy||working} onClick={()=>begin(photo&&guest?'photo':'gps')}>{tracker.busy&&first?'One moment…':'Start trip'}{first&&<ArrowRight size={18} aria-hidden="true"/>}</button>;

 return <section className={'route-map'+(trip?' on-trip':'')+(selected&&!trip?' planned':'')} aria-label="Interactive Kitchener Waterloo map"><div ref={el} className="leaflet-map"/>
  <div className="map-top" ref={top}>
   {trip?<div className={'trip-banner '+state}><Icon size={19} aria-hidden="true"/><span><strong>{goal||short(trip.demo_destination)||`${modeNames[trip.mode]||'Your'} trip`}</strong><small>{simulated?`Simulated ${verb} · demo`:trip.demo?'Demo photo trip':state==='recording'?'Recording':state==='paused'?'Paused':state==='offline'?tracker.offline?'Offline':'Reconnecting':state==='waiting'?'Waiting for GPS':'Trip'}</small></span><i aria-hidden="true"/></div>:<>
    <form className="map-search" role="search" onSubmit={search}><Search size={19} aria-hidden="true"/><div><label className="sr-only" htmlFor="map-destination">Where to?</label><input ref={input} id="map-destination" autoComplete="off" enterKeyHint="search" placeholder="Where to?" value={destination} onFocus={()=>setOpen(true)} onClick={()=>setOpen(true)} onKeyDown={e=>{if(e.key==='Escape')setOpen(false)}} onChange={e=>edit(e.target.value)}/></div>{destination&&<button type="button" aria-label="Clear" onClick={()=>{edit('');input.current?.focus()}}><X size={19}/></button>}</form>
    {open?<div className="place-results">
     {(found||matches).map(p=><button key={`${p.name}${p.lat}`} onClick={()=>choose(p)}><span>{p.name}{p.street&&<small>{p.street}</small>}</span><ArrowRight size={16} aria-hidden="true"/></button>)}
     {found&&!found.length&&<p role="status">No places found in Kitchener-Waterloo.</p>}
     {!fresh&&!found&&typed.length>1&&<button className="search-row" disabled={phase==='searching'} onClick={()=>search()}><span>{phase==='searching'?'Searching KW…':`Search KW for “${typed}”`}</span>{phase==='searching'?<LoaderCircle size={16} className="spinner" aria-hidden="true"/>:<Search size={16} aria-hidden="true"/>}</button>}
     <small>{found?'Search by OpenStreetMap':'Suggestions in Kitchener-Waterloo'}</small></div>
    :<div className="map-modes" role="group" aria-label="How you’re travelling">{[[Bike,'Bike'],[Footprints,'Walk'],[Bus,'Transit']].map(([I,m])=>{const o=plan?.options?.find(o=>o.mode===m.toLowerCase());return <button key={m} aria-pressed={mode===m} className={mode===m?'selected':''} onClick={()=>{setMode(m);setDetails(false)}}><I size={18} aria-hidden="true"/><span>{m}{o&&<small>+{o.points_estimate} pts</small>}</span></button>})}</div>}
   </>}
  </div>
  <div className="map-controls"><button aria-label="Zoom in" onClick={()=>mapRef.current.zoomIn()}>+</button><button aria-label="Zoom out" onClick={()=>mapRef.current.zoomOut()}>−</button><button aria-label={trip?'Follow my location':'Recenter map'} className={trip&&!following?'nudge':''} onClick={locate}><Navigation size={20}/></button></div>
  <div ref={card} tabIndex={-1} role="group" aria-label={trip?'Your trip':'Trip plan'} className={'map-trip'+(trip?' recording':'')}>
   <div className="trip-body">
    <div className="trip-title">{working?<LoaderCircle size={22} className="spinner" aria-hidden="true"/>:state==='offline'?<CloudOff size={22} aria-hidden="true"/>:points===null&&<Icon size={22} aria-hidden="true"/>}<div><h2>{title}</h2><p role="status">{text}</p></div>{points!==null&&<span className="trip-points">{rough&&<small>up to</small>}+{points}<small>{rough?'pts':'est. pts'}</small></span>}{toggle&&<button className="trip-details-toggle" aria-label="Trip details" aria-expanded={details} onClick={()=>setDetails(!details)}><ChevronDown size={18}/></button>}</div>
    {line&&!trip&&!working&&<p className="trip-line">{line}</p>}
    {problem&&<p className="trip-problem" role="alert">{problem}</p>}
    {gps&&!simulated&&tracker.recording&&<p className="trip-line">Keep Commutr open. Recording pauses while your screen is locked.</p>}
    {trip&&<TripEvidence key={trip.id} tracker={tracker} distanceKm={route?.km??option?.km}/>}
    <RouteSafetyCard safety={safety}/>
    {details&&!trip&&<div className="trip-description">{option?.steps?.map((step,i)=><p key={i}>{step}</p>)}{guest&&<label className="demo-trip-toggle"><input type="checkbox" checked={photo} onChange={e=>setPhoto(e.target.checked)}/>Demo photo trip · no GPS</label>}{option?.points_capped&&<small>Daily points cap applied.</small>}{plan?.attribution?.length>0&&<small>{plan.attribution.join(' · ')}</small>}</div>}
   </div>
   {trip?<div className="trip-actions">{paused&&!simulated?<><button className="primary" aria-label="Resume recording" disabled={tracker.busy} onClick={()=>tracker.start(trip.mode)}>Resume<Navigation size={17} aria-hidden="true"/></button><button className="trip-second" disabled={tracker.busy} onClick={endTrip}>Finish trip</button></>
     :<button className="primary" disabled={tracker.busy} onClick={endTrip}>{tracker.busy?'One moment…':tracker.finishPending?'Try again now':'Finish trip'}<ArrowRight size={18} aria-hidden="true"/></button>}</div>
   :stuck?<div className="trip-actions stacked"><button className="primary" onClick={()=>choose(selected,true)}>Preview from downtown Kitchener<MapPin size={17} aria-hidden="true"/></button>{canRetry&&<button className="trip-second" onClick={()=>choose(selected)}>Try again</button>}</div>
   :message&&canRetry&&selected?<div className="trip-actions"><button className="primary" onClick={()=>choose(selected)}>Try again<ArrowRight size={18} aria-hidden="true"/></button></div>
   :phase==='locating'&&home?<div className="trip-actions"><button className="trip-second" onClick={()=>skipLocation.current?.()}>Start from {guest?'downtown':'my saved home'} instead</button></div>
   :simulatable?<div className="trip-actions"><button className="primary" disabled={tracker.busy||working} onClick={()=>begin('simulate')}>{tracker.busy?'One moment…':`Simulate ${verb}`}<Play size={16} aria-hidden="true"/></button>{startable&&startButton(false)}</div>
   :photo&&guest&&selected||startable?<div className="trip-actions">{startButton(true)}</div>
   :why==='preview'||why==='denied'||why==='outside'?<div className="trip-actions"><button className="trip-second" onClick={()=>choose(selected)}>Use my location</button></div>:null}
  </div></section>;
}
