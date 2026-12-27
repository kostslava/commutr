import React,{useMemo,useState} from 'react';import {ArrowRight,Check,X,CircleAlert,Wallet as WalletIcon,MessageCircle,Home,Map,ShoppingBag,LoaderCircle} from 'lucide-react';
import TripReview from './TripReview';import Companion from './Companion';import companionActions from './useCompanionActions';import Header from './Header';import RouteMap from './RouteMap';import Community from './Community';import Wallet from './Wallet';import Shop from './Shop';import Arrival from './Arrival';import SignIn,{Waking,hasGoogle} from './SignIn';import useDialog,{closeTopDialog} from './useDialog';import {tabFromAddress,pushTab,clearTab} from './routes';import useSession from './useSession';import useBackend from './useBackend';import useTripTracker from './useTripTracker';import {api} from './api';
const tabs=['Wallet','Community','Home','Explore','Rewards'],icons=[WalletIcon,MessageCircle,Home,Map,ShoppingBag];
function Commutr({account,session,onSignIn}){const guest=account.kind==='guest';const[agentRoute,setAgentRoute]=useState(null),[tab,setTab]=useState(tabFromAddress),[mode,setMode]=useState('Walk'),[destination,setDestination]=useState(''),[focusSearch,setFocusSearch]=useState(false),[modal,setModal]=useState(null),[busy,setBusy]=useState(null),[direction,setDirection]=useState(1);const backend=useBackend(account);const profile=useMemo(()=>({...backend.serverMe,...account}),[backend.serverMe,account]);const tracker=useTripTracker(backend.refresh,profile);
 React.useEffect(()=>{document.documentElement.dataset.tripRecording=tracker.recording||tracker.busy?'active':'';if(!tracker.recording&&!tracker.busy)window.top.dispatchEvent(new Event('commutr:idle'));return()=>{delete document.documentElement.dataset.tripRecording}},[tracker.recording,tracker.busy]);
 const mapRoute=React.useRef(null),[routeSafety,setRouteSafety]=useState(null);
 const updateMapRoute=React.useCallback(route=>{mapRoute.current=route;setRouteSafety(null)},[]);
 function setCompanionRoute(route){updateMapRoute(route);setAgentRoute(route)}
 const {me,rewards,redemptions,clubs,trips,error,loading,refresh}=backend;
 const shown=React.useRef(tab);shown.current=tab;
 function show(t){if(t===shown.current)return;if(t==='Wallet'||t==='Rewards')refresh();setDirection(tabs.indexOf(t)>tabs.indexOf(shown.current)?1:-1);shown.current=t;setTab(t);window.scrollTo({top:0,behavior:'instant'})}
 function navigate(t){if(t===shown.current)return;pushTab(t);show(t)}
 const back=React.useRef();back.current=()=>{if(closeTopDialog())pushTab(shown.current);/* Back closed a dialog: stay on this tab */else show(tabFromAddress())};
 React.useEffect(()=>{const pop=()=>back.current();window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop)},[]);
 const main=React.useRef(null);
 // The button that was focused may have left with the old screen. Children focus first.
 React.useEffect(()=>{if(document.activeElement===document.body)main.current?.focus({preventScroll:true})},[tab]);
 // Send the last GPS points before the session that owns them ends.
 async function signOut(){if(tracker.flushNow)await Promise.race([Promise.resolve().then(tracker.flushNow).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,4000))]);return session.signOut()}
 const googleKnown=session.google!==null,{setGoogle}=session;
 React.useEffect(()=>{if(guest&&!googleKnown)api('/auth/config').then(c=>setGoogle(hasGoogle(c)),()=>{})},[guest,googleKnown,setGoogle]);
 async function redeem(r){if(busy!==null)return;setBusy(r.id);try{const result=await api(`/rewards/${r.id}/redeem`,{});await refresh();setModal({title:'It’s yours.',body:result.redemption.title,code:result.redemption.code})}catch(e){setModal({title:'Couldn’t redeem',body:e.message,failed:true});await refresh()}finally{setBusy(null)}}
 async function resetWallet(){const result=await backend.resetWallet();tracker.reset();updateMapRoute(null);setAgentRoute(null);setDestination('');return result}
 const closeModal=()=>setModal(null),dialog=useDialog(Boolean(modal),closeModal);
 const ready=Boolean(me);
 const homeDeals=rewards.filter(r=>!r.locked&&r.affordable).slice(0,2);
 return <div className={'app experience '+(tab==='Home'?'is-home':tab==='Explore'?'is-explore':'')} style={{'--scene':tabs.indexOf(tab),'--direction':direction}}><div className="scene-panorama"/><Header guest={guest} tab={tab} eco={me?.eco_score} points={me?.points} navigate={navigate}/><main ref={main} tabIndex={-1} className="screen-transition" key={tab}>
 {error&&<div className="connection-error" role="alert"><span>Couldn’t reach Commutr. {ready?'This may be out of date.':'Your data will load once it’s back.'}</span><button onClick={refresh}>Retry</button></div>}{!ready&&!['Home','Explore'].includes(tab)&&loading&&<div className="loading-state" role="status"><LoaderCircle className="spinner"/>Loading…</div>}
 {tab==='Home'?<div className="mockup-home"><section className="home-destination"><h1>Where to?</h1><button className="home-map-search map-search" onClick={()=>{setFocusSearch(true);navigate('Explore')}}><span className="map-search-dot"/><span><strong>Find a place in KW</strong></span><ArrowRight size={22}/></button>{guest&&!tracker.trip&&<p className="home-tip">Trying the demo? Pick a place, then tap Simulate walk.</p>}</section><section className="home-deals"><h2>Rewards in reach</h2><div className="tonight-list">{homeDeals.map(r=><button className="tonight-deal" key={r.id} onClick={()=>navigate('Rewards')}><span className="deal-initial">{r.merchant.name.slice(0,1)}</span><span className="tonight-copy"><strong>{r.title}</strong><small>{r.merchant.name}</small></span><span className="tonight-cost">{r.points_cost.toLocaleString()}<small>pts</small></span></button>)}{!ready&&loading&&[0,1].map(i=><div key={i} className="tonight-deal deal-skeleton" aria-hidden="true"><i/><span><b/><b/></span></div>)}{ready&&!homeDeals.length&&<p className="home-empty">{me.points>0?'Nothing in reach yet. A few more trips will do it.':'No points yet. Take your first trip and rewards you can afford show up here.'}</p>}</div><button className="tonight-all" onClick={()=>navigate('Rewards')}>See all rewards <ArrowRight size={17}/></button></section>{tracker.trip&&<button className="active-trip-shortcut" onClick={()=>navigate('Explore')}>Trip in progress <ArrowRight size={18}/></button>}</div>:
 tab==='Explore'?<RouteMap safety={routeSafety} onMapRoute={updateMapRoute} agentRoute={agentRoute} clearAgentRoute={()=>setAgentRoute(null)} mode={mode} setMode={setMode} destination={destination} setDestination={setDestination} autoFocus={focusSearch} onFocused={()=>setFocusSearch(false)} me={me} account={profile} navigate={navigate} tracker={tracker}/>:
 !ready?null:tab==='Rewards'?<Shop rewards={rewards} me={me} onRedeem={redeem} busy={busy}/>:
 tab==='Wallet'?<Wallet me={me} redemptions={redemptions} trips={trips} navigate={navigate} account={profile} refresh={refresh} tripActive={Boolean(tracker.trip)} onSignOut={signOut} onSignIn={guest&&session.google?onSignIn:undefined} onReset={guest?resetWallet:undefined} resetDisabled={tracker.busy||busy!==null}/>:<Community account={account} clubs={clubs} refresh={refresh}/>}
 </main><nav className="bottom-nav glass-nav" aria-label="Main navigation" style={{'--active-tab':tabs.indexOf(tab)}}><span className="glass-selection"/>{tabs.map((t,i)=>{const Icon=icons[i];return <button key={t} aria-label={t} aria-current={tab===t?'page':undefined} className={tab===t?'active':''} onClick={()=>navigate(t)}><Icon strokeWidth={tab===t?2.5:1.8}/><span>{t==='Explore'?'Map':t==='Rewards'?'Shop':t}</span></button>})}</nav>
 <Companion account={profile} execute={companionActions({navigate,setRoute:setCompanionRoute,setMode,tracker,backend,account:profile,getMapRoute:()=>mapRoute.current,setSafety:setRouteSafety})} context={{page:tab,activeTrip:tracker.trip?.mode||null,activeTripId:tracker.trip?.id||null}}/>
 <TripReview active={tracker.reviewing}/>
 <Arrival tracker={tracker} navigate={navigate}/>
 {modal&&<div className="modal-backdrop" onClick={closeModal}><section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={modal.title} className="modal" onClick={e=>e.stopPropagation()}><button className="close" aria-label="Close" onClick={closeModal}><X/></button>{modal.failed?<CircleAlert size={32}/>:<Check size={32}/>}<h2>{modal.title}</h2><p>{modal.body}</p>{modal.code&&<><code className="redemption-code">{modal.code}</code><p className="modal-note">Demo code, saved in your wallet.</p></>}<button className="primary" data-autofocus onClick={closeModal}>Done <Check size={18}/></button></section></div>}</div>
}
// Decides what to show for the current session. The key throws away every bit of
// the previous account's state when the account changes.
export default function App(){
 const session=useSession(),{status,account}=session,[upgrade,setUpgrade]=useState(false);
 React.useEffect(()=>setUpgrade(false),[account?.id]);
 // A signed-out address shouldn't open the last person's tab for the next one.
 const had=React.useRef(false);React.useEffect(()=>{if(account)had.current=true;else if(had.current){had.current=false;clearTab()}},[account]);
 React.useEffect(()=>{if(!upgrade)return;const pop=()=>setUpgrade(false);window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop)},[upgrade]);
 const openUpgrade=()=>{history.pushState(null,'',location.href);setUpgrade(true)};
 if(status==='accounts')return <SignIn session={session} accountsDown/>;
 if(status!=='ready')return <Waking session={session}/>;
 if(!account)return <SignIn session={session}/>;
 if(upgrade&&account.kind==='guest')return <SignIn session={session} upgrade onBack={()=>history.back()}/>;
 return <Commutr key={`${account.kind}:${account.id}`} account={account} session={session} onSignIn={openUpgrade}/>;
}
