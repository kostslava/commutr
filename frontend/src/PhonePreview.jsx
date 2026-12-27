import React,{useEffect,useState} from 'react';
import {ArrowUpRight,Trophy} from 'lucide-react';
const sizes={Small:[320,740],Standard:[390,844],Large:[430,932]};
export default function PhonePreview(){
 const [scale,setScale]=useState(1),[wide,setWide]=useState(true),[device,setDevice]=useState('Standard'),[width,height]=sizes[device];
 useEffect(()=>{function fit(){const beside=window.innerWidth>=1000;setWide(beside);setScale(Math.max(.4,Math.min(1.25,(window.innerHeight-82)/(height+16),(beside?window.innerWidth*.45:window.innerWidth-40)/(width+16))))}fit();window.addEventListener('resize',fit);return()=>window.removeEventListener('resize',fit)},[width,height]);
 return <div className="preview-stage">
  {wide&&<section className="preview-about">
   <h1>Skip the car, earn rewards</h1>
   <p>A phone app for Kitchener-Waterloo. Walk, bike or take transit, collect points for every trip, and trade them for treats.</p>
   <p className="preview-award"><Trophy size={22}/>2nd place at CommuniHacks</p>
   <h2>Try it in a minute</h2>
   <ol><li>Tap <strong>Try the demo</strong>. No account needed.</li><li>Open the map and pick a place.</li><li>Tap <strong>Simulate walk</strong> and watch the route shrink until you arrive.</li></ol>
   <a href="https://github.com/kostslava/commutr" target="_blank" rel="noreferrer">See the code on GitHub<ArrowUpRight size={18}/></a>
   <small>Shops and rewards in the app are made up. <a className="privacy-link" href="/privacy">Privacy</a></small></section>}
  <div className="preview-phone"><div style={{width:(width+16)*scale,height:(height+16)*scale}}><div className="phone-frame" style={{width:width+16,height:height+16,transform:`scale(${scale})`}}><iframe style={{width,height}} allow="microphone; geolocation; identity-credentials-get; screen-wake-lock" title="Commutr phone preview" src={'/?phone=1'+window.location.hash}/></div></div>
  <label className="preview-caption">Phone size <select aria-label="Phone preview size" value={device} onChange={e=>setDevice(e.target.value)}>{Object.keys(sizes).map(name=><option key={name}>{name}</option>)}</select></label></div>
 </div>;
}
