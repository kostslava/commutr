// Demo playback for guests: turns the drawn route into GPS-like points at a human pace.
// They go through the same tracker and the same server checks as a real walk.
import {haversineM,pathFrom,pathLengthM} from './geo';
export const playbackMs=20000,maxSimulatedSec=7200;
const stepSec=5,kmh={walk:5,bike:15};
function seeded(seed){let a=(Number(seed)||1)>>>0;return()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}

/** Rough length of the simulated trip, enough to hide the button on very short or long routes. */
export const canSimulate=(path,mode)=>Boolean(kmh[mode])&&path?.length>1&&pathLengthM(path)>=300&&pathLengthM(path)/(kmh[mode]/3.6)<maxSimulatedSec*.85;

/** Points as {lat,lng,accuracy,t}, t in seconds from the start. Same seed, same walk. */
export function simulatePoints(path,mode,seed=1){
 const random=seeded(seed),total=pathLengthM(path),base=kmh[mode]/3.6,phase=random()*6,points=[];
 let along=0,t=0,side=0;
 const accuracy=()=>Math.round((5+random()*7)*10)/10;
 function push(at,drift){
  const rest=pathFrom(path,at),here=rest[0],next=rest[1]||here,len=haversineM(here,next)||1,cos=Math.cos(here[0]*Math.PI/180);
  // Drift sideways: turn the direction of travel by 90 degrees.
  const north=(next[0]-here[0])*111195/len,east=(next[1]-here[1])*111195*cos/len;
  points.push({lat:here[0]-east*drift/111195,lng:here[1]+north*drift/(111195*cos),accuracy:accuracy(),t:Math.round(t*10)/10});
 }
 push(0,0);
 while(along<total){
  // People speed up, slow down and wait at crossings.
  const wait=random()<.03?.2:1,speed=base*wait*(1+.2*Math.sin(t/41+phase)+(random()-.5)*.4),step=Math.min(speed*stepSec,total-along);
  along+=step;t+=Math.max(1,step/speed);side=side*.7+(random()-.5)*3.5;
  push(along,along<total?side:0);
 }
 // A few seconds standing at the door.
 do{t+=stepSec;const end=path[path.length-1];points.push({lat:end[0]+(random()-.5)*2e-5,lng:end[1]+(random()-.5)*2e-5,accuracy:accuracy(),t:Math.round(t*10)/10})}while(points.length<8||t<30);
 return {points,durationSec:Math.ceil(t)};
}
