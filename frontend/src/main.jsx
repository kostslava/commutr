import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';import {startAppUpdates} from './appUpdates';import './style.css';import App from './App';import PhonePreview from './PhonePreview';
function Root(){const[desktop,setDesktop]=useState(()=>window.innerWidth>=700);React.useEffect(()=>{const media=window.matchMedia('(min-width:700px)');const change=()=>setDesktop(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change)},[]);return desktop&&!new URLSearchParams(window.location.search).has('phone')?<PhonePreview/>:<App/>}
startAppUpdates(window,registerSW);
// Pages cached before accounts existed.
window.caches?.delete('commutr-pages').catch(()=>{});
createRoot(document.getElementById('root')).render(<Root/>);
