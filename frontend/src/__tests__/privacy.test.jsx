import React from 'react';
import {readFileSync} from 'node:fs';
import {it,expect,vi,afterEach} from 'vitest';
import {render,screen,cleanup} from '@testing-library/react';
vi.mock('../Mascot',()=>({default:()=>null}));
vi.mock('../api',()=>({api:vi.fn(async()=>({}))}));
import Privacy,{isPrivacyPage} from '../Privacy';
import PhonePreview from '../PhonePreview';
import SignIn,{Waking} from '../SignIn';
afterEach(cleanup);
it('opens for /privacy only',()=>{
 for(const path of ['/privacy','/privacy/'])expect(isPrivacyPage(path)).toBe(true);
 for(const path of ['/','/privacy/x','/privacyx','/api/privacy'])expect(isPrivacyPage(path)).toBe(false);
});
it('is served by the app when opened directly on Vercel',()=>{
 const {rewrites}=JSON.parse(readFileSync('vercel.json','utf8')),app=rewrites.find(r=>r.destination==='/index.html');
 expect(new RegExp(`^${app.source}$`).test('/privacy')).toBe(true);
});
it('says how to ask for deletion',()=>{
 render(<Privacy/>);expect(document.title).toBe('Privacy · Commutr');
 expect(screen.getByRole('link',{name:'m.shahmeer.khan8@gmail.com'}).getAttribute('href')).toBe('mailto:m.shahmeer.khan8@gmail.com');
});
it('is linked from the desktop and phone homepages',()=>{
 const link=()=>screen.getByRole('link',{name:'Privacy'}).getAttribute('href');
 render(<PhonePreview/>);expect(link()).toBe('/privacy');cleanup();
 render(<SignIn session={{notice:null,setGoogle(){},startDemo(){}}}/>);expect(link()).toBe('/privacy');cleanup();
 render(<Waking session={{status:'waking'}}/>);expect(link()).toBe('/privacy');
});
