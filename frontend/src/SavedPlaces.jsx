import React,{useRef,useState} from 'react';
import {Home,LocateFixed,MapPin,Trash2} from 'lucide-react';
import {api} from './api';
import {places} from './demoTransit';
import {inKwArea} from './geo';
function locate(){return new Promise((resolve,reject)=>{
 if(!navigator.geolocation){reject(new Error('Location isn’t available in this browser. Pick a place instead.'));return}
 navigator.geolocation.getCurrentPosition(p=>resolve({lat:p.coords.latitude,lng:p.coords.longitude}),e=>reject(new Error(e.code===1?'Location is blocked. Allow it in your browser, or pick a place instead.':'Couldn’t find your location. Try again, or pick a place instead.')),{enableHighAccuracy:true,timeout:15000,maximumAge:60000});
})}
export default function SavedPlaces({locations,refresh}){
 const [busy,setBusy]=useState(null),[notice,setNotice]=useState(null),working=useRef(false);
 const home=locations.find(l=>l.kind==='home');
 async function run(kind,action,done){
  if(working.current)return;working.current=true;setBusy(kind);setNotice(null);
  try{await action();await refresh();setNotice({ok:true,text:done})}catch(e){setNotice({ok:false,text:e.message})}finally{working.current=false;setBusy(null)}
 }
 const save=(point,label)=>api('/locations',{kind:'home',label,...point});
 const useCurrent=()=>run('locate',async()=>{const point=await locate();if(!inKwArea(point.lat,point.lng))throw new Error('Commutr only covers Kitchener-Waterloo, and you look further away. Pick a place in KW to try it.');await save(point,'Home')},'Home saved.');
 function pick(e){const place=places.find(p=>p.name===e.target.value);e.target.value='';if(place)run('pick',()=>save({lat:place.lat,lng:place.lng},place.name),`Home set to ${place.name}.`)}
 return <section className="saved-places"><h2>Saved places</h2>
  {!home&&<p className="wallet-empty">Set a home so routes know where you usually start.</p>}
  {locations.length>0&&<ul>{locations.map(l=><li key={l.id}>{l.kind==='home'?<Home size={19}/>:<MapPin size={19}/>}<span><strong>{l.label}</strong>{l.kind==='home'&&l.label!=='Home'&&<small>Home</small>}</span><button type="button" aria-label={`Remove ${l.label}`} disabled={busy!==null} onClick={()=>run(l.id,()=>api('/locations/'+l.id,undefined,{method:'DELETE'}),`${l.label} removed.`)}><Trash2 size={17}/></button></li>)}</ul>}
  <div className="set-home"><button type="button" disabled={busy!==null} onClick={useCurrent}><LocateFixed size={17}/>{busy==='locate'?'Finding you…':home?'Move home here':'Use my location'}</button>
   <select aria-label="Set home to a place in KW" defaultValue="" disabled={busy!==null} onChange={pick}><option value="" disabled>Or pick a place</option>{places.map(p=><option key={p.name}>{p.name}</option>)}</select></div>
  {notice&&<p className={notice.ok?'wallet-note':'inline-error'} role={notice.ok?'status':'alert'}>{notice.text}</p>}
 </section>;
}
