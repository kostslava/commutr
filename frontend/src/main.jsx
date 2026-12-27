import React from 'react';import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';import {startAppUpdates} from './appUpdates';import './style.css';import App from './App';import PhonePreview from './PhonePreview';import Privacy,{isPrivacyPage} from './Privacy';
// Decided once: rotating a phone or resizing a window must never unmount a running trip.
const framed=!new URLSearchParams(window.location.search).has('phone')&&window.matchMedia('(min-width:1000px) and (min-height:600px) and (pointer:fine)').matches;
startAppUpdates(window,registerSW);
// Pages cached before accounts existed.
window.caches?.delete('commutr-pages').catch(()=>{});
createRoot(document.getElementById('root')).render(isPrivacyPage(window.location.pathname)?<Privacy/>:framed?<PhonePreview/>:<App/>);
