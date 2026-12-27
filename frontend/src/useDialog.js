import {useEffect,useRef} from 'react';
// Keeps keyboard focus inside an open dialog, closes on Escape, then puts focus back.
const stack=[];
// The browser's Back button closes the top dialog first.
export function closeTopDialog(){const top=stack.at(-1);if(!top)return false;top();return true}
export default function useDialog(open,onClose){
 const panel=useRef(null),close=useRef(onClose);close.current=onClose;
 useEffect(()=>{
  if(!open)return;
  const before=document.activeElement;
  const items=()=>[...panel.current.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select')];
  (panel.current.querySelector('[data-autofocus]')||items()[0]||panel.current).focus();
  function key(e){
   if(e.key==='Escape'){close.current();return}
   if(e.key!=='Tab'||!panel.current)return;
   const all=items(),first=all[0],last=all.at(-1),outside=!panel.current.contains(document.activeElement);
   if(e.shiftKey&&(document.activeElement===first||outside)){e.preventDefault();last?.focus()}
   else if(!e.shiftKey&&(document.activeElement===last||outside)){e.preventDefault();first?.focus()}
  }
  const entry=()=>close.current();stack.push(entry);
  document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('keydown',key);stack.splice(stack.indexOf(entry),1);if(before?.isConnected&&before!==document.body)before.focus();else document.querySelector('main')?.focus({preventScroll:true})};
 },[open]);
 return panel;
}
