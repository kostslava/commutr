import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,LoaderCircle} from 'lucide-react';
import {api} from './api';
import Mascot from './Mascot';
import './signin.css';

const googleSrc='https://accounts.google.com/gsi/client';
const nonceLife=55*60000;
let googleScript=null;
function loadGoogle(){
 if(window.google?.accounts?.id)return Promise.resolve();
 googleScript??=new Promise((resolve,reject)=>{
  const script=document.createElement('script');
  const fail=()=>{clearTimeout(timer);script.remove();googleScript=null;reject(new Error('Google sign-in didn’t load.'))};
  const timer=setTimeout(fail,12000);
  script.src=googleSrc;script.async=true;script.onerror=fail;
  script.onload=()=>{clearTimeout(timer);if(window.google?.accounts?.id)resolve();else fail()};
  document.head.append(script);
 });
 return googleScript;
}
export const hasGoogle=config=>Boolean(config?.google_client_id||config?.fake_google);
export function signInError(e){
 if(e.status===429){
  const wait=e.data?.retry_after_sec??e.data?.error?.retry_after_sec;
  if(!(wait>0))return 'Too many tries. Wait a few minutes, then try again.';
  const minutes=Math.ceil(wait/60);
  return `Too many tries. Try again in ${wait<60?`${Math.ceil(wait)} seconds`:minutes===1?'a minute':`${minutes} minutes`}.`;
 }
 return e.message||'Couldn’t sign in. Try again.';
}

export default function SignIn({session,upgrade=false,accountsDown=false,onBack}){
 // Inside the desktop frame the page beside it already has the headline.
 const framed=window.top!==window&&!upgrade;
 const [config,setConfig]=useState(null),[attempt,setAttempt]=useState(0);
 const [busy,setBusy]=useState(null),[error,setError]=useState(''),[google,setGoogle]=useState('loading'),[name,setName]=useState('');
 const working=useRef(false),googleButton=useRef(null),title=useRef(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;title.current?.focus({preventScroll:true});return()=>{mounted.current=false}},[]);
 // One attempt at a time, however fast someone taps.
 async function run(kind,action){
  if(working.current)return;working.current=true;setBusy(kind);setError('');
  try{await action()}
  catch(e){if(mounted.current){setError(signInError(e));if(kind==='google')setAttempt(n=>n+1)/* a used or expired nonce needs a new one */}}
  finally{working.current=false;if(mounted.current)setBusy(null)}
 }
 const {setGoogle:setGoogleKnown}=session;
 const latest=useRef();latest.current=credential=>run('google',()=>session.signInWithGoogle(credential));
 useEffect(()=>{
  // One request per attempt: each reply replaces the nonce cookie, so two at once break sign-in.
  let live=true;const asked=Date.now();
  api('/auth/config').then(value=>{if(live){setConfig(value);setGoogleKnown(hasGoogle(value))}},()=>{/* the demo still works */});
  // The nonce expires. If this screen has been open that long, get a new one.
  const renew=()=>{if(live&&!working.current&&Date.now()-asked>nonceLife){live=false;setAttempt(n=>n+1)}};
  const timer=setInterval(renew,60000);document.addEventListener('visibilitychange',renew);
  return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',renew)};
 },[attempt]);
 useEffect(()=>{
  if(!config?.google_client_id||config.accounts_ready===false)return;
  let live=true;setGoogle('loading');
  loadGoogle().then(()=>{
   if(!live||!googleButton.current)return;
   window.google.accounts.id.initialize({client_id:config.google_client_id,nonce:config.nonce,callback:response=>latest.current(response.credential),auto_select:false,ux_mode:'popup'});
   googleButton.current.replaceChildren();
   window.google.accounts.id.renderButton(googleButton.current,{type:'standard',theme:'outline',size:'large',shape:'pill',text:'continue_with',logo_alignment:'center',width:Math.min(320,Math.floor(googleButton.current.clientWidth)||280)});
   setGoogle('ready');
  }).catch(()=>{if(live)setGoogle('failed')});
  return()=>{live=false};
 },[config]);
 // Real accounts are still loading on the server: ask again until they're ready.
 const waiting=accountsDown||(hasGoogle(config)&&config.accounts_ready===false);
 useEffect(()=>{if(!waiting||accountsDown)return;const timer=setTimeout(()=>{if(!working.current)setAttempt(n=>n+1)},8000);return()=>clearTimeout(timer)},[waiting,accountsDown,config]);
 function testSignIn(e){
  e.preventDefault();const clean=name.replace(/:/g,' ').trim();if(!clean)return;
  run('fake',()=>session.signInWithGoogle(`fake:${clean.toLowerCase().replace(/\s+/g,'-')}:${clean}`));
 }
 const demoEnded=session.notice==='guest',signedOut=session.notice==='user';
 const demo=!upgrade&&<button type="button" className="primary signin-demo" disabled={busy!==null} onClick={()=>run('demo',session.startDemo)}>
  {busy==='demo'?<><span>Setting up your demo…</span><LoaderCircle className="spinner" size={21}/></>:<><span>{demoEnded?'Start a new demo':'Try the demo'}</span><ArrowRight size={21}/></>}
 </button>;
 return <div className={'signin experience'+(framed?' is-framed':'')}><div className="scene-panorama" aria-hidden="true"/><main className="signin-main">
  {upgrade&&<button type="button" className="signin-back" disabled={busy!==null} onClick={onBack}><ArrowLeft size={18}/>Back to the demo</button>}
  <img className="signin-logo" src="/mockup-logo.png" width="530" height="122" alt="Commutr"/>
  <div className="signin-muta"><Mascot/></div>
  <h1 ref={title} tabIndex={-1}>{upgrade?'Make it yours':'Skip the car, earn rewards'}</h1>
  <p className="signin-lede">{upgrade?'Sign in to start your own account. Demo points and trips stay in the demo.':'Walk, bike or take transit around Kitchener-Waterloo and collect points for every trip.'}</p>
  {(demoEnded||signedOut)&&<p className="signin-notice" role="status">{demoEnded?'Your demo has ended. Demos are temporary. Start another any time.':'You’ve been signed out. Sign in again to see your points.'}</p>}
  <div className="signin-actions">
   {demo}
   {!upgrade&&<p className="signin-hint">No account needed. You get your own private demo.</p>}
   {error&&<p className="inline-error" role="alert">{error}</p>}
   {waiting?<p className="signin-waiting" role="status"><strong>Accounts are waking up</strong>{accountsDown?'If you were signed in, this page opens by itself.':'Google sign-in will be back in a moment.'}</p>:config?.google_client_id?<div className="signin-google" aria-busy={busy==='google'||google==='loading'}>
    <div ref={googleButton} className={'signin-google-button'+(busy!==null?' is-busy':'')} inert={busy!==null?'':undefined}/>
    {google==='loading'&&<p className="signin-quiet">Loading Google sign-in…</p>}
    {google==='failed'&&<p className="signin-quiet">Google sign-in didn’t load. <button type="button" onClick={()=>setAttempt(n=>n+1)}>Try again</button></p>}
    {busy==='google'&&<p className="signin-quiet" role="status">Signing you in…</p>}
   </div>:config?.fake_google?<form className="signin-test" onSubmit={testSignIn}>
    <label htmlFor="test-name">Test sign-in (development only)</label>
    <div><input id="test-name" autoComplete="off" maxLength={60} placeholder="Any name" value={name} onChange={e=>setName(e.target.value)}/><button disabled={busy!==null||!name.trim()}>{busy==='fake'?'Signing in…':'Sign in'}</button></div>
   </form>:null}
  </div>
  <p className="signin-small">Student project. Shops and rewards are made up. Your location is only used to plan routes, set your home and record trips. <a className="privacy-link" href="/privacy" target={framed?'_top':undefined}>Privacy</a></p>
 </main></div>;
}

export function Waking({session}){
 const offline=session.status==='offline',loading=session.status==='loading';
 return <div className="signin experience"><div className="scene-panorama" aria-hidden="true"/><main className="signin-main signin-waking" aria-busy="true">
  <img className="signin-logo" src="/mockup-logo.png" width="530" height="122" alt="Commutr"/>
  {!loading&&<><div className="signin-muta"><Mascot state={offline?'idle':'thinking'}/></div>
   <div role="status"><h1>{offline?'You’re offline':'Waking up the server'}</h1>
   <p className="signin-lede">{offline?'Commutr will carry on as soon as you’re back online.':session.slow?'This is taking longer than usual. Still trying, no need to refresh.':'It naps when nobody’s around. This can take up to a minute.'}</p></div>
   {!offline&&<div className="signin-progress" aria-hidden="true"><i/></div>}
   {(offline||session.slow)&&<button type="button" className="signin-retry" onClick={session.retry}>Try now</button>}
   <p className="signin-small"><a className="privacy-link" href="/privacy" target={window.top!==window?'_top':undefined}>Privacy</a></p></>}
 </main></div>;
}
