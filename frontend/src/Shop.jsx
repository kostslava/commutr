import React,{useState} from 'react';
import {ArrowUpRight,ChevronDown,Search,X} from 'lucide-react';
import {visitPlaces} from './rewards';
import MerchantLogo from './MerchantLogo';
const categoryMap={coffee:'Cafes',restaurant:'Restaurants',bakery:'Cafes',gift_card:'Gift cards'};
const number=value=>Number(value).toLocaleString();
// Several rewards from one merchant share a card. "$5 X card" and "$10 X card" become "X card".
function group(rewards){
 const groups=new Map();
 for(const r of rewards){const key=r.merchant.name;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r)}
 return [...groups.values()].map(list=>{
  const offers=[...list].sort((a,b)=>a.points_cost-b.points_cost),first=offers[0],rest=offers.map(r=>r.title.replace(/^\$\d+ /,'')),tiers=offers.length>1&&rest.every(t=>t===rest[0]);
  const name=offers.length===1?first.title:tiers?rest[0]:first.merchant.name;
  return {id:first.id,name:name[0].toUpperCase()+name.slice(1),place:first.merchant.name,category:first.merchant.category,offers:offers.map(r=>({...r,label:tiers?r.title.match(/^\$\d+/)[0]:r.title}))};
 });
}
function stateOf(r){return r.redeemed_today?'Redeemed today':r.locked?`${r.min_eco_score} eco needed`:!r.affordable?`${number(r.points_needed)} more pts`:null}
export default function Shop({rewards,me,onRedeem,busy}){
 const [query,setQuery]=useState(''),[focused,setFocused]=useState(false),[expanded,setExpanded]=useState(null);
 const cards=group(rewards),q=query.trim().toLowerCase(),has=(...values)=>values.some(v=>String(v).toLowerCase().includes(q));
 const visible=cards.filter(c=>has(c.name,c.place,categoryMap[c.category]||'Stores',...c.offers.flatMap(o=>[o.title,o.points_cost,number(o.points_cost)])));
 const places=visitPlaces.filter(p=>has(p.name,p.kind,p.kind==='Restaurant'?'Restaurants':'Cafes'));
 const choices=[...new Set([...cards.flatMap(c=>[categoryMap[c.category]||'Stores',c.place]),...visitPlaces.map(p=>p.name)])].filter(value=>has(value)).slice(0,6);
 return <>
  {me&&me.points===0&&<p className="shop-note">No points yet. Finish a trip to earn some.</p>}
  <div className="shop-search-wrap"><div className="shop-search"><Search size={19}/><input aria-label="Search rewards" placeholder="Search rewards and places" value={query} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)} onKeyDown={e=>{if(e.key==='Escape')setFocused(false);if(e.key==='Enter'){setFocused(false);e.currentTarget.blur()}}} onChange={e=>{setQuery(e.target.value);setFocused(true);setExpanded(null)}}/>{query&&<button aria-label="Clear reward search" onClick={()=>{setQuery('');setFocused(false)}}><X size={18}/></button>}</div>
  {focused&&choices.length>0&&<div className="shop-suggestions" aria-label="Reward search suggestions">{choices.map(value=><button key={value} onMouseDown={e=>e.preventDefault()} onClick={()=>{setQuery(value);setFocused(false);setExpanded(null)}}>{value}<Search size={15}/></button>)}</div>}</div>
  <div className="shop-grid compact-shop">{visible.map(card=>{
   const open=expanded===card.id,one=card.offers.length===1,first=card.offers[0];
   return <article className={'shop-card'+(open?' expanded':'')} key={card.id}>
    <button className="reward-summary" aria-expanded={open} aria-controls={'offer-'+card.id} onClick={()=>setExpanded(open?null:card.id)}>
     <span className="shop-art"><MerchantLogo category={card.category}/></span>
     <span className="reward-summary-copy"><strong>{card.name}</strong><span>{one?card.place:card.offers.map(o=>o.label).join(', ')}</span><small>{one?'':'From '}{number(first.points_cost)} pts · Demo reward</small></span><ChevronDown size={18}/>
    </button>
    {open&&<div className="offer-details" id={'offer-'+card.id}><p>{card.place} is a made-up shop. You get a demo code, not a real offer.</p>{card.offers.map(r=>{const blocked=stateOf(r);return <button key={r.id} className="primary" disabled={busy===r.id||Boolean(blocked)} onClick={()=>onRedeem(r)}>{busy===r.id?'Saving…':one?blocked||`${number(r.points_cost)} pts · Get it`:<><span>{r.label}</span><span>{blocked||`${number(r.points_cost)} pts`}</span></>}{one&&!blocked&&<ArrowUpRight size={18}/>}</button>})}</div>}
   </article>;
  })}{!visible.length&&!places.length&&<div className="empty"><h3>No matches.</h3><p>Try coffee, gift cards, or a place name.</p></div>}</div>
  {places.length>0&&<section className="visit-places"><h2>Places to visit</h2><p>Real local spots worth a trip. They aren’t partners, and points don’t work there.</p><ul>{places.map(p=><li key={p.name}><a href={p.url} target="_blank" rel="noreferrer"><span><strong>{p.name}</strong><small>{p.kind}</small></span><ArrowUpRight size={18} aria-hidden="true"/><span className="sr-only">(opens their website)</span></a></li>)}</ul></section>}
 </>;
}
