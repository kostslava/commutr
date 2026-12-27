// Place search inside Kitchener-Waterloo (OpenStreetMap Nominatim).
import {KW_AREA,inKwArea} from './geo';
const noise=p=>p.type==='bus_stop'||p.type==='construction'||p.category==='landuse';
/** Nominatim rows as {name, street, lat, lng}: a short name first, then the street. */
export function readPlaces(rows,query=''){
 const number=/^\s*(\d+[a-z]?)\b/i.exec(query)?.[1]?.toLowerCase(),seen=new Set(),out=[];
 const useful=rows.filter(p=>!noise(p)||(number&&String(p.address?.house_number||'').toLowerCase()===number));
 for(const p of useful.length?useful:rows){
  const a=p.address||{},lat=Number(p.lat),lng=Number(p.lon);if(!inKwArea(lat,lng))continue;
  const road=[a.house_number,a.road].filter(Boolean).join(' '),town=a.city||a.town||a.village||a.township||'';
  // Someone typing a street number wants that address, not a shop inside it.
  const address=number&&String(a.house_number||'').toLowerCase()===number&&road,name=(address||p.name||road||String(p.display_name||'').split(',')[0]).trim();
  const street=[...new Set([address?'':road,town])].filter(s=>s&&s!==name).join(', '),key=`${name}|${street}`.toLowerCase();
  if(!name||seen.has(key))continue;seen.add(key);out.push({name:name.slice(0,120),street,lat,lng});
 }
 return out.slice(0,5);
}
export async function searchPlaces(query){
 const {west,north,east,south}=KW_AREA;
 const params=new URLSearchParams({q:query,format:'jsonv2',addressdetails:'1',limit:'8',viewbox:`${west},${north},${east},${south}`,bounded:'1'});
 const response=await fetch('https://nominatim.openstreetmap.org/search?'+params,{signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw new Error('search unavailable');
 return readPlaces(await response.json(),query);
}
