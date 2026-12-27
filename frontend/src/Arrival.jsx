import React,{useEffect,useMemo,useState} from 'react';
import {ArrowRight,Flame,Leaf,MapPin,Route} from 'lucide-react';
import Mascot from './Mascot';
import useDialog from './useDialog';
import {modeWord,pointsReason} from './tripResult';
import './live-trip.css';
const colors=['#b7d96c','#306d48','#e3f0b9','#76a743','#fff3c4','#063c28'];
const calm=()=>Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

function useCountUp(target){
 const [value,setValue]=useState(()=>calm()?target:0);
 useEffect(()=>{
  if(calm()||!target){setValue(target);return}
  let frame,begun=null;
  const step=now=>{begun??=now;const part=Math.min(1,Math.max(0,now-begun-450)/900);setValue(Math.round(target*(1-(1-part)**3)));if(part<1)frame=requestAnimationFrame(step)};
  frame=requestAnimationFrame(step);return()=>cancelAnimationFrame(frame);
 },[target]);
 return value;
}
function Confetti({count}){
 const pieces=useMemo(()=>Array.from({length:count},(_,i)=>({left:`${(i*37+11)%100}%`,background:colors[i%colors.length],'--drift':`${(i*53)%90-45}px`,'--turn':`${(i*97)%540+180}deg`,animationDelay:`${(i*71)%900}ms`,animationDuration:`${2100+(i*131)%1300}ms`})),[count]);
 return <div className="arrival-confetti" aria-hidden="true">{pieces.map((style,i)=><i key={i} className={i%3?'':'round'} style={style}/>)}</div>;
}
export default function Arrival({tracker,navigate}){
 return tracker?.arrival?.trip?<Card key={tracker.arrival.trip.id} result={tracker.arrival} close={tracker.clearArrival} navigate={navigate}/>:null;
}
function Card({result,close,navigate}){
 const {trip,user,streak}=result,points=trip.points_awarded||0,shown=useCountUp(points),panel=useDialog(true,close);
 const there=trip.arrived===true,place=trip.destination?.name?.split(',')[0],reason=pointsReason(trip),days=streak?.current_days||0;
 const km=Number(trip.distance_km)||0,distance=km>0&&km<1?`${Math.round(km*1000)} m`:`${Number(km.toFixed(2))} km`;
 const kind=trip.simulated?`Simulated ${modeWord(trip.mode)}`:trip.local_demo?'Demo photo trip':null;
 return <div className="modal-backdrop arrival-backdrop"><section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="arrival-title" className={'modal arrival'+(there?' arrival-there':'')}>
  {there&&<Confetti count={points?34:14}/>}
  <div className="arrival-hero"><div className="arrival-mascot"><Mascot state={there?'speaking':'idle'}/></div></div>
  <div className="arrival-body">
   {kind&&<span className="arrival-kind">{kind}</span>}
   <h2 id="arrival-title">{there?'You made it!':'Trip finished'}</h2>
   {place&&<p className="arrival-place"><MapPin size={15} aria-hidden="true"/><span>{there?place:result.nearby?`Near ${place}`:`You stopped before ${place}`}</span></p>}
   <p className="arrival-points"><span aria-hidden="true"><strong>{points?'+':''}{shown}</strong> {points===1?'point':'points'}</span><span className="sr-only" role="status">{points?`You earned ${points} ${points===1?'point':'points'}.`:'No points this time.'}</span></p>
   {reason&&<p className="arrival-reason">{reason}</p>}
   <ul className="arrival-facts"><li><Route size={17} aria-hidden="true"/><span><strong>{distance}</strong>{trip.local_demo?'estimated':'counted'}</span></li>{Number.isFinite(user?.eco_score)&&<li><Leaf size={17} aria-hidden="true"/><span><strong>{user.eco_score}</strong>eco score</span></li>}{streak&&<li><Flame size={17} aria-hidden="true"/><span><strong>{days} {days===1?'day':'days'}</strong>streak</span></li>}</ul>
   <button className="primary" data-autofocus onClick={close}>{there&&points?'Nice':'Done'}<ArrowRight size={18} aria-hidden="true"/></button>
   {points>0&&navigate&&<button className="arrival-more" onClick={()=>{close();navigate('Rewards')}}>See what you can get</button>}
  </div>
 </section></div>;
}
