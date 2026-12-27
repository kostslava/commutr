import {useCallback,useEffect,useRef,useState} from 'react';
import {api,setApiAccount} from './api';
import {setPhotoAccount} from './photoTrips';
import {claimStorage,isAccountChange} from './accountStorage';

const same=(a,b)=>a?.id===b?.id&&a?.kind===b?.kind;
const wakingAfter=2500,retryEvery=3000,slowAfter=75000;

// status: 'loading' (first moments), 'waking' (server cold start), 'offline', 'accounts'
// (the server is up but can't read real accounts yet; the demo still works), 'ready'.
// `notice` is the kind of account whose session just ended, so the sign-in screen can say so.
export default function useSession(){
 const [state,setState]=useState({status:'loading',account:null,notice:null,slow:false}),[google,setGoogle]=useState(null);
 const current=useRef(null),version=useRef(0),retry=useRef(null),checking=useRef(null),ready=useRef(false),mounted=useRef(false);
 const adopt=useCallback((account,notice=null)=>{
  version.current++;clearTimeout(retry.current);
  claimStorage(account);setPhotoAccount(account);setApiAccount(account);
  current.current=account;ready.current=true;
  if(mounted.current)setState({status:'ready',account,notice,slow:false});
 },[]);
 const load=useCallback(function load(startedAt=Date.now()){
  clearTimeout(retry.current);
  const id=++version.current;
  const waiting=()=>{if(id===version.current&&mounted.current)setState(s=>s.status==='accounts'&&navigator.onLine!==false?s:({...s,status:navigator.onLine===false?'offline':'waking',slow:Date.now()-startedAt>slowAfter}))};
  const hint=setTimeout(waiting,Math.max(0,wakingAfter-(Date.now()-startedAt)));
  api('/auth/session').then(({account})=>{if(id===version.current)adopt(account||null)},error=>{
   if(id!==version.current)return;
   if(error.code==='accounts_unavailable'){if(mounted.current)setState(s=>({...s,status:'accounts'}))}else waiting();
   const wait=error?.data?.retry_after_sec;
   retry.current=setTimeout(()=>load(startedAt),Math.max(retryEvery,Number.isFinite(wait)?wait*1000:0));
  }).finally(()=>clearTimeout(hint));
 },[adopt]);
 // Quietly confirm who the cookie belongs to. Several callers share one request.
 const check=useCallback((signedOut=false)=>{
  if(!ready.current)return Promise.resolve();
  if(checking.current){if(signedOut)checking.current.signedOut=true;return checking.current.promise}
  const id=version.current,entry={signedOut};checking.current=entry;
  entry.promise=api('/auth/session').then(({account})=>account||null,e=>entry.signedOut&&e.code!=='accounts_unavailable'?null:current.current).then(account=>{
   checking.current=null;
   if(id!==version.current||same(account,current.current))return;
   adopt(account,account?null:current.current?.kind||null);
  });
  return entry.promise;
 },[adopt]);
 useEffect(()=>{
  mounted.current=true;load();
  const signedOut=()=>{if(current.current)check(true)},changed=()=>check(),visible=()=>{if(document.visibilityState==='visible')check()};
  const storage=e=>{if(isAccountChange(e))check()},online=()=>{if(!ready.current)load()},shown=e=>{if(e.persisted)check()};
  window.addEventListener('commutr:signed-out',signedOut);window.addEventListener('commutr:account-changed',changed);
  window.addEventListener('storage',storage);window.addEventListener('online',online);window.addEventListener('pageshow',shown);
  document.addEventListener('visibilitychange',visible);
  return()=>{
   mounted.current=false;version.current++;clearTimeout(retry.current);
   window.removeEventListener('commutr:signed-out',signedOut);window.removeEventListener('commutr:account-changed',changed);
   window.removeEventListener('storage',storage);window.removeEventListener('online',online);window.removeEventListener('pageshow',shown);
   document.removeEventListener('visibilitychange',visible);
  };
 },[load,check]);
 const startDemo=useCallback(async()=>{const {account}=await api('/auth/guest',{});adopt(account)},[adopt]);
 const signInWithGoogle=useCallback(async credential=>{const {account}=await api('/auth/google',{credential});adopt(account)},[adopt]);
 const signOut=useCallback(async()=>{
  try{await api('/auth/logout',{})}catch(e){if(e.status!==401)throw new Error('Couldn’t sign out. Check your connection and try again.')}
  adopt(null);
 },[adopt]);
 return {...state,google,setGoogle,retry:()=>load(),startDemo,signInWithGoogle,signOut};
}
