import React from 'react';
import {it,expect,vi,beforeEach,afterEach,describe} from 'vitest';
import {render,screen,fireEvent,cleanup,act,waitFor} from '@testing-library/react';
vi.mock('../RouteMap',()=>({default:()=><p>map</p>}));
vi.mock('../Companion',()=>({default:()=>null}));
vi.mock('../Arrival',()=>({default:()=>null}));
vi.mock('../Mascot',()=>({default:()=>null}));
vi.mock('../useTripTracker',()=>({default:()=>({trip:null,recording:false,busy:false,reviewing:false,reset(){}})}));
import App from '../App';
import {api} from '../api';
import {getPhotoAccount} from '../photoTrips';

const guest=(n=1)=>({id:1000000000+n,kind:'guest',name:'Alex Demo',email:null}),user=(id,name)=>({id,kind:'user',name,email:`${name}@example.com`});
let account,config,server,calls;
const json=(status,body,headers)=>new Response(JSON.stringify(body),{status,headers});
const denied=()=>json(401,{error:{code:'not_signed_in',message:'Sign in first.'}});
const points={7:70,8:80};
beforeEach(()=>{
 localStorage.clear();sessionStorage.clear();history.replaceState(null,'','/');account=null;config={google_client_id:null,fake_google:false,nonce:'n1'};server={};calls=[];
 window.scrollTo=vi.fn();window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 globalThis.ResizeObserver=class{observe(){}disconnect(){}};
 vi.stubGlobal('fetch',vi.fn(async(url,options)=>{
  const path=String(url).replace('/api','');calls.push([options.method,path,options]);
  if(server[path])return server[path](options);
  if(path==='/auth/session')return json(200,{account});
  if(path==='/auth/config')return json(200,config);
  if(path==='/auth/guest'){account=guest(calls.length);return json(201,{account})}
  if(path==='/auth/google'){const [,sub,name]=JSON.parse(options.body).credential.split(':');account=user(sub==='ana'?7:8,name);return json(200,{account})}
  if(path==='/auth/logout'){account=null;return json(200,{ok:true})}
  if(!account)return denied();
  if(path==='/me')return json(200,{id:account.id,name:account.name,points:points[account.id]??3200,eco_score:90,points_today:0,saved_locations:[],account_kind:account.kind});
  return json(200,{rewards:[],redemptions:[],clubs:[],trips:[]});
 }));
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals()});
const count=path=>calls.filter(c=>c[1]===path).length;
const home=()=>screen.findByRole('heading',{name:'Where to?'});

describe('sign in',()=>{
 it('shows no sign-in form or data until the session is known',async()=>{
  let release;server['/auth/session']=()=>new Promise(resolve=>{release=()=>resolve(json(200,{account:null}))});
  render(<App/>);await act(async()=>{});expect(screen.queryByRole('button',{name:'Try the demo'})).toBeNull();expect(screen.queryByText('Where to?')).toBeNull();
  await act(async()=>{release()});expect(await screen.findByRole('button',{name:'Try the demo'})).toBeTruthy();expect(count('/me')).toBe(0);
 });
 it('starts one demo however fast the button is tapped',async()=>{
  render(<App/>);const button=await screen.findByRole('button',{name:'Try the demo'});
  fireEvent.click(button);fireEvent.click(button);await home();
  expect(count('/auth/guest')).toBe(1);expect(screen.getByRole('button',{name:/Demo account/})).toBeTruthy();
  expect(calls.find(c=>c[1]==='/auth/guest')[2].headers['X-Commutr']).toBe('1');expect(getPhotoAccount().kind).toBe('guest');
 });
 it('explains a rate limit and lets the visitor try again',async()=>{
  server['/auth/guest']=()=>json(429,{error:{code:'rate_limited',message:'x'},retry_after_sec:120});
  render(<App/>);fireEvent.click(await screen.findByRole('button',{name:'Try the demo'}));
  expect((await screen.findByRole('alert')).textContent).toContain('2 minutes');expect(screen.getByRole('button',{name:'Try the demo'}).disabled).toBe(false);
 });
 it('shows only the demo when Google sign-in is not set up',async()=>{
  render(<App/>);await screen.findByRole('button',{name:'Try the demo'});await act(async()=>{});expect(screen.queryByText(/Google/)).toBeNull();expect(screen.queryByText(/Test sign-in/)).toBeNull();expect(document.querySelector('script[src*="accounts.google"]')).toBeNull();
 });
 it('gives Google the client id and nonce, then signs in with the credential',async()=>{
  config={google_client_id:'client-1',fake_google:false,nonce:'abc'};const initialize=vi.fn(),renderButton=vi.fn();window.google={accounts:{id:{initialize,renderButton}}};
  render(<App/>);await waitFor(()=>expect(renderButton).toHaveBeenCalled());
  expect(initialize.mock.calls[0][0]).toMatchObject({client_id:'client-1',nonce:'abc'});
  await act(async()=>{initialize.mock.calls[0][0].callback({credential:'g:ana:Ana'})});await home();expect(screen.queryByRole('button',{name:/Demo account/})).toBeNull();delete window.google;
 });
 it('gets a new nonce after a failed Google sign-in',async()=>{
  config={google_client_id:'client-1',fake_google:false,nonce:'abc'};const initialize=vi.fn();window.google={accounts:{id:{initialize,renderButton:vi.fn()}}};
  server['/auth/google']=()=>json(401,{error:{code:'invalid_credential',message:'Google sign-in failed.'}});
  render(<App/>);await waitFor(()=>expect(initialize).toHaveBeenCalled());config={...config,nonce:'def'};
  await act(async()=>{initialize.mock.calls[0][0].callback({credential:'g:ana:Ana'})});
  expect(screen.getByRole('alert').textContent).toBe('Google sign-in failed.');await waitFor(()=>expect(initialize.mock.calls.at(-1)[0].nonce).toBe('def'));delete window.google;
 });
});

it('asks for the config once, and again only when the nonce is about to expire',async()=>{
 vi.useFakeTimers();render(<App/>);await act(async()=>{await vi.advanceTimersByTimeAsync(1)});await act(async()=>{await vi.advanceTimersByTimeAsync(10*60000)});expect(count('/auth/config')).toBe(1);
 await act(async()=>{await vi.advanceTimersByTimeAsync(50*60000)});expect(count('/auth/config')).toBe(2);
});

describe('server wake up',()=>{
 it('waits through failures and carries on by itself',async()=>{
  vi.useFakeTimers();let up=false;server['/auth/session']=()=>up?json(200,{account:null}):new Response('<html>502</html>',{status:502});
  render(<App/>);await act(async()=>{await vi.advanceTimersByTimeAsync(100)});expect(screen.getByRole('heading',{name:'Waking up the server'})).toBeTruthy();
  await act(async()=>{await vi.advanceTimersByTimeAsync(80000)});expect(screen.getByRole('button',{name:'Try now'})).toBeTruthy();
  up=true;await act(async()=>{await vi.advanceTimersByTimeAsync(3100)});expect(screen.getByRole('button',{name:'Try the demo'})).toBeTruthy();
 });
 it('shows the wake up message while a slow first answer is pending',async()=>{
  vi.useFakeTimers();server['/auth/session']=()=>new Promise(()=>{});render(<App/>);
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000)});expect(screen.queryByText('Waking up the server')).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000)});expect(screen.getByText('Waking up the server')).toBeTruthy();
 });
});

describe('changing accounts',()=>{
 it('returns an expired guest to a one-tap new demo and wipes the old one',async()=>{
  account=guest();render(<App/>);await home();localStorage.setItem('commutr:anything','1');sessionStorage.setItem('commutr:finished-demo:1','1');
  account=null;await act(async()=>{await api('/me').catch(()=>{})});
  const again=await screen.findByRole('button',{name:'Start a new demo'});expect(screen.getByRole('status').textContent).toContain('demo has ended');
  expect(localStorage.length).toBe(0);expect(sessionStorage.length).toBe(0);fireEvent.click(again);await home();
 });
 it('shows nothing of the previous account after switching',async()=>{
  config={google_client_id:null,fake_google:true,nonce:'n'};render(<App/>);
  const signIn=async name=>{fireEvent.change(await screen.findByLabelText('Test sign-in (development only)'),{target:{value:name}});fireEvent.click(screen.getByRole('button',{name:'Sign in'}));await home()};
  await signIn('Ana');await screen.findByRole('button',{name:/^70 points/});localStorage.setItem('commutr:secret','ana');
  fireEvent.click(screen.getByRole('button',{name:'Wallet'}));fireEvent.click(await screen.findByRole('button',{name:'Sign out'}));
  await signIn('Ben');expect(screen.queryByRole('button',{name:/^70 points/})).toBeNull();await screen.findByRole('button',{name:/^80 points/});
  expect(localStorage.getItem('commutr:secret')).toBeNull();
 });
 it('follows a sign out made in another tab',async()=>{
  account=user(7,'Ana');render(<App/>);await home();account=null;
  await act(async()=>{window.dispatchEvent(new StorageEvent('storage',{key:'commutr:account'}))});
  expect(await screen.findByText(/You’ve been signed out/)).toBeTruthy();
 });
 it('ignores a late 401 when the session is still good',async()=>{
  account=user(7,'Ana');render(<App/>);await home();await act(async()=>{window.dispatchEvent(new Event('commutr:signed-out'))});
  expect(screen.getByRole('heading',{name:'Where to?'})).toBeTruthy();
 });
 it('drops leftovers from before accounts and from whoever used the browser last',async()=>{
  localStorage.setItem('commutr:photo-trips:v1:user:1','[{"id":"a","points_awarded":200}]');localStorage.setItem('commutr:photo-trips:v2:999','[]');localStorage.setItem('commutr:account','999');
  account=guest();render(<App/>);await home();expect(Object.keys(localStorage).filter(k=>k.includes('photo-trips'))).toEqual([]);
 });
 it('lets a guest look at Google sign-in and come back without losing the demo',async()=>{
  config.fake_google=true;account=guest();render(<App/>);await home();fireEvent.click(screen.getByRole('button',{name:/Demo account/}));
  fireEvent.click(await screen.findByRole('button',{name:/Sign in with Google/}));fireEvent.click(await screen.findByRole('button',{name:'Back to the demo'}));await screen.findByRole('heading',{name:'Wallet'});expect(count('/auth/logout')).toBe(0);
 });
});

describe('accounts that are not ready',()=>{
 it('still offers the demo while real accounts are unavailable, then opens the account by itself',async()=>{
  vi.useFakeTimers();let up=false;account=user(7,'Ana');server['/auth/session']=()=>up?json(200,{account}):json(503,{error:{code:'accounts_unavailable',message:'x'},retry_after_sec:5});
  render(<App/>);await act(async()=>{await vi.advanceTimersByTimeAsync(4000)});expect(screen.getByText('Accounts are waking up')).toBeTruthy();expect(screen.getByRole('button',{name:'Try the demo'})).toBeTruthy();
  up=true;await act(async()=>{await vi.advanceTimersByTimeAsync(5100)});expect(screen.getByRole('heading',{name:'Where to?'})).toBeTruthy();
 });
 it('does not sign anyone out because the account store is briefly down',async()=>{
  account=user(7,'Ana');render(<App/>);await home();server['/auth/session']=()=>json(503,{error:{code:'accounts_unavailable',message:'x'}});
  await act(async()=>{window.dispatchEvent(new Event('commutr:signed-out'))});expect(screen.getByRole('heading',{name:'Where to?'})).toBeTruthy();
 });
 it('asks again until Google sign-in is ready',async()=>{
  vi.useFakeTimers();config={google_client_id:null,fake_google:true,accounts_ready:false,nonce:'n'};render(<App/>);await act(async()=>{await vi.advanceTimersByTimeAsync(10)});
  expect(screen.getByText('Accounts are waking up')).toBeTruthy();config={...config,accounts_ready:true};await act(async()=>{await vi.advanceTimersByTimeAsync(8100)});expect(screen.getByLabelText(/Test sign-in/)).toBeTruthy();
 });
});

describe('addresses',()=>{
 const popped=()=>new Promise(resolve=>window.addEventListener('popstate',resolve,{once:true}));
 it('gives each tab an address, and Back returns to the previous tab',async()=>{
  account=guest();render(<App/>);await home();fireEvent.click(screen.getByRole('button',{name:'Rewards'}));expect(location.hash).toBe('#shop');
  await act(async()=>{const done=popped();history.back();await done});await home();expect(location.hash).toBe('');
 });
 it('opens a linked tab',async()=>{history.replaceState(null,'','/#wallet');account=guest();render(<App/>);await screen.findByRole('heading',{name:'Wallet'})});
 it('Back closes an open dialog and stays on the tab',async()=>{
  account=guest();render(<App/>);await home();fireEvent.click(screen.getByRole('button',{name:'Wallet'}));fireEvent.click(await screen.findByRole('button',{name:/Take Commutr with you/}));expect(screen.getByRole('dialog')).toBeTruthy();
  await act(async()=>{const done=popped();history.back();await done});expect(screen.queryByRole('dialog')).toBeNull();expect(location.hash).toBe('#wallet');
 });
});

describe('api',()=>{
 it('names the account this tab shows, and re-checks the session when it changed',async()=>{
  account=user(7,'Ana');render(<App/>);await home();expect(calls.find(c=>c[1]==='/me')[2].headers['X-Commutr-Account']).toBe('7');expect(calls[0][2].headers['X-Commutr-Account']).toBeUndefined();
  server['/rewards/1/redeem']=()=>json(409,{error:{code:'account_changed',message:'x'}});account=user(8,'Ben');await act(async()=>{await api('/rewards/1/redeem',{}).catch(()=>{})});await screen.findByRole('button',{name:/^80 points/});
 });
 it('handles an empty delete reply and reports network trouble plainly',async()=>{
  server['/locations/3']=options=>{expect(options.method).toBe('DELETE');return new Response(null,{status:204})};expect(await api('/locations/3',undefined,{method:'DELETE'})).toBeNull();
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));await expect(api('/me')).rejects.toMatchObject({code:'network'});
 });
});
