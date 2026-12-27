// Map maths shared by the live trip, the map and the tests. Points are [lat,lng] in
// paths and {lat,lng} everywhere else; every helper accepts both.
const lat=p=>Array.isArray(p)?p[0]:p.lat,lng=p=>Array.isArray(p)?p[1]:p.lng;
const R=6371008.8,rad=d=>d*Math.PI/180;
export const validPoint=p=>Boolean(p)&&Number.isFinite(lat(p))&&Number.isFinite(lng(p));

export function haversineM(a,b){
 const dLat=rad(lat(b)-lat(a)),dLng=rad(lng(b)-lng(a));
 const h=Math.sin(dLat/2)**2+Math.cos(rad(lat(a)))*Math.cos(rad(lat(b)))*Math.sin(dLng/2)**2;
 return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));
}

// Same box as backend/src/planner/config.ts KW_VIEWBOX.
export const KW_AREA={west:-80.62,north:43.53,east:-80.37,south:43.37};
export const inKwArea=(la,ln)=>la>=KW_AREA.south&&la<=KW_AREA.north&&ln>=KW_AREA.west&&ln<=KW_AREA.east;

export function pathLengthM(path){
 let total=0;for(let i=1;i<(path?.length||0);i++)total+=haversineM(path[i-1],path[i]);return total;
}

// Nearest point on every segment between two distances along the path.
function projections(path,pos,fromM,toM){
 const out=[],kx=rad(1)*R*Math.cos(rad(lat(pos))),ky=rad(1)*R;
 let start=0;
 for(let i=0;i<path.length-1;i++){
  const a=path[i],b=path[i+1],len=haversineM(a,b),end=start+len;
  if(end>=fromM&&start<=toM){
   const ax=(lng(a)-lng(pos))*kx,ay=(lat(a)-lat(pos))*ky,dx=(lng(b)-lng(a))*kx,dy=(lat(b)-lat(a))*ky,d2=dx*dx+dy*dy;
   const low=len?Math.max(0,(fromM-start)/len):0,high=len?Math.min(1,(toM-start)/len):1;
   const t=Math.min(high,Math.max(low,d2?-(ax*dx+ay*dy)/d2:0));
   const point=[lat(a)+(lat(b)-lat(a))*t,lng(a)+(lng(b)-lng(a))*t];
   out.push({index:i,point,distM:haversineM(pos,point),alongM:start+len*t});
  }
  start=end;
 }
 return out;
}
const best=(list,score)=>list.reduce((a,b)=>!a||score(b)<score(a)?b:a,null);

/** Closest point on the path: which segment, where, how far away and how far along. */
export function projectOnPath(path,pos,{fromM=0,toM=Infinity}={}){
 if(!path?.length||!validPoint(pos))return null;
 if(path.length===1)return {index:0,point:[lat(path[0]),lng(path[0])],distM:haversineM(pos,path[0]),alongM:0};
 return best(projections(path,pos,fromM,toM),p=>p.distM);
}

/**
 * Where a traveller who had already done `prevM` metres of the path is now.
 * Progress never goes back. It looks just ahead first, so noise can't leap across a
 * loop or onto a parallel street; only when nothing nearby fits does it look at the
 * rest of the path, and then says so with `leap`. The `first` fix of a trip has no
 * earlier spot to stay near, so the whole path counts, earlier parts first.
 */
export function followPath(path,pos,prevM=0,{movedM=0,accuracy=10,first=false}={}){
 if(!path?.length||path.length<2)return projectOnPath(path,pos);
 const near=Math.max(50,Math.min(80,accuracy)),ahead=first?Infinity:prevM+Math.max(60,movedM*2+40);
 const local=best(projections(path,pos,prevM,ahead),p=>p.distM+(first?.02:.1)*Math.max(0,p.alongM-prevM-movedM));
 if(local&&local.distM<=near)return {...local,leap:false};
 const later=best(projections(path,pos,prevM,Infinity),p=>p.distM);
 if(later&&later.distM<=Math.max(30,Math.min(50,accuracy)))return {...later,leap:later.alongM>ahead};
 // Nothing fits: stay where we were and report how far the path is.
 const held=projectOnPath(path,pos,{fromM:prevM,toM:prevM});
 return {...(held||local||later),distM:(later||local||held).distM,leap:false,off:true};
}

/** The rest of the path from a distance along it. The first point is that exact spot. */
export function pathFrom(path,alongM){
 if(!path?.length)return [];
 let start=0;
 for(let i=0;i<path.length-1;i++){
  const len=haversineM(path[i],path[i+1]);
  if(alongM<start+len){
   const t=Math.max(0,(alongM-start)/len),a=path[i],b=path[i+1];
   return [[lat(a)+(lat(b)-lat(a))*t,lng(a)+(lng(b)-lng(a))*t],...path.slice(i+1)];
  }
  start+=len;
 }
 return [path[path.length-1]];
}

/** The path still ahead of `pos`, given the metres already covered. */
export function remainingPath(path,pos,minAlongM=0,options){
 if(!path?.length)return [];
 const at=followPath(path,pos,minAlongM,options);
 return pathFrom(path,Math.max(minAlongM,at?.alongM||0));
}

/** One fresh position from the browser. maximumAge 0 means never a cached one. */
export function currentPosition({timeout=12000,maximumAge=0}={}){
 return new Promise((resolve,reject)=>{
  if(!navigator.geolocation)return reject(Object.assign(new Error('Location is unavailable in this browser.'),{code:2}));
  navigator.geolocation.getCurrentPosition(p=>resolve({lat:p.coords.latitude,lng:p.coords.longitude,accuracy:p.coords.accuracy,timestamp:p.timestamp}),reject,{enableHighAccuracy:true,maximumAge,timeout});
 });
}
export async function locationPermission(){
 try{return (await navigator.permissions.query({name:'geolocation'})).state}catch{return 'unknown'}
}
