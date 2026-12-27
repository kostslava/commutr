import React,{useEffect,useState} from 'react';
import {ArrowUpRight,Trophy} from 'lucide-react';
const sizes={Small:[320,740],Standard:[390,844],Large:[430,932]},wide=1000;
export default function PhonePreview(){
 const [scale,setScale]=useState(1),[device,setDevice]=useState('Standard'),[width,height]=sizes[device];
 useEffect(()=>{function fit(){const room=window.innerWidth>=wide?window.innerWidth*.45:window.innerWidth-60;setScale(Math.min(1,(window.innerHeight-82)/(height+16),room/(width+16)))}fit();window.addEventListener('resize',fit);return()=>window.removeEventListener('resize',fit)},[width,height]);
 return <div className="preview-stage">
  <section className="preview-about"><img src="/mockup-logo.png" width="530" height="122" alt="Commutr"/>
   <h1>Leave the car at home</h1>
   <p>A phone app for Kitchener-Waterloo. Walk, bike or take transit, and trade the points for local treats.</p>
   <p className="preview-award"><Trophy size={20}/>2nd place at CommuniHacks</p>
   <h2>Try it in a minute</h2>
   <ol><li>Tap <strong>Try the demo</strong>. No account needed.</li><li>Open the map and pick a place.</li><li>Tap <strong>Simulate walk</strong> and watch the route shrink until you arrive.</li></ol>
   <a href="https://github.com/kostslava/commutr" target="_blank" rel="noreferrer">See the code on GitHub<ArrowUpRight size={18}/></a>
   <small>Merchants and rewards are demos, not real offers.</small></section>
  <div className="preview-phone"><div style={{width:(width+16)*scale,height:(height+16)*scale}}><div className="phone-frame" style={{width:width+16,height:height+16,transform:`scale(${scale})`}}><iframe style={{width,height}} allow="microphone; geolocation; identity-credentials-get; screen-wake-lock" title="Commutr phone preview" src="/?phone=1"/></div></div>
  <label className="preview-caption">Phone size <select aria-label="Phone preview size" value={device} onChange={e=>setDevice(e.target.value)}>{Object.entries(sizes).map(([name])=><option key={name}>{name}</option>)}</select></label></div>
 </div>;
}
