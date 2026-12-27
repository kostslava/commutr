import React from 'react';
import {it,expect,vi,afterEach} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup,act} from '@testing-library/react';
import Wallet from '../Wallet';
vi.mock('../InstallApp',()=>({default:()=>null}));
afterEach(cleanup);
const props={me:{points:1300,eco_score:98},redemptions:[{id:1,title:'Coffee',merchant_name:'Cafe',code:'REWARD'}],trips:[],navigate:vi.fn()};
it('runs the reset once, shows progress, then announces the restored balance',async()=>{
 let resolve;const onReset=vi.fn(()=>new Promise(r=>{resolve=r}));const {rerender}=render(<Wallet {...props} onReset={onReset}/>);
 fireEvent.click(screen.getByRole('button',{name:'Reset wallet'}));expect(onReset).toHaveBeenCalledOnce();expect(screen.getByRole('button',{name:'Resetting…'}).disabled).toBe(true);
 await act(async()=>{resolve({ok:true})});rerender(<Wallet {...props} me={{points:3200,eco_score:98}} redemptions={[]} onReset={onReset}/>);
 expect(screen.getByRole('status').textContent).toContain('3,200');expect(screen.queryByText('REWARD')).toBeNull();expect(screen.getByText('No rewards yet.')).toBeTruthy();
});
it('shows failure without hiding existing rewards and allows retry',async()=>{
 render(<Wallet {...props} onReset={vi.fn().mockRejectedValue(new Error('Reset unavailable'))}/>);fireEvent.click(screen.getByRole('button',{name:'Reset wallet'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Reset unavailable'));expect(screen.getByText('REWARD')).toBeTruthy();expect(screen.getByRole('button',{name:'Reset wallet'}).disabled).toBe(false);
});
const guest={id:1000000001,kind:'guest',name:'Alex Demo'},user={id:7,kind:'user',name:'Priya',email:'priya@example.com'};
it('asks a guest once more before ending the demo',async()=>{
 const onSignOut=vi.fn().mockResolvedValue();render(<Wallet {...props} account={guest} onSignOut={onSignOut} onSignIn={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'Sign out'}));expect(onSignOut).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Stay'}));fireEvent.click(screen.getByRole('button',{name:'Sign out'}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Sign out'}))});expect(onSignOut).toHaveBeenCalledOnce();
});
it('signs a real user out in one tap, has no reset, and reports a failed sign out',async()=>{
 render(<Wallet {...props} account={user} onSignOut={vi.fn().mockRejectedValue(new Error('Couldn’t sign out.'))}/>);
 expect(screen.getByText('priya@example.com')).toBeTruthy();expect(screen.queryByRole('button',{name:'Reset wallet'})).toBeNull();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Sign out'}))});expect(screen.getByRole('alert').textContent).toContain('sign out');expect(screen.getByRole('button',{name:'Sign out'}).disabled).toBe(false);
});
it('shows useful empty states for a brand new account',()=>{
 const navigate=vi.fn();render(<Wallet {...props} me={{points:0,eco_score:100,saved_locations:[]}} redemptions={[]} account={user} onSignOut={vi.fn()} refresh={vi.fn()} navigate={navigate}/>);
 fireEvent.click(screen.getByRole('button',{name:'Plan a trip'}));expect(navigate).toHaveBeenCalledWith('Explore');
 expect(screen.getByText(/Set a home/)).toBeTruthy();expect(screen.getByText('Finish a trip to unlock perks')).toBeTruthy();expect(document.body.textContent).not.toContain('GO Transit');
});
