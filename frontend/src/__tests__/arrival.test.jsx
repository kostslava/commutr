import React from 'react';
import {it,expect,vi,afterEach,beforeEach} from 'vitest';
import {render,screen,cleanup,fireEvent} from '@testing-library/react';
import Arrival from '../Arrival';
beforeEach(()=>vi.stubGlobal('matchMedia',()=>({matches:true})));
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
const show=(trip,extra={})=>{const tracker={arrival:{trip:{id:1,mode:'walk',arrived:true,points_awarded:12,distance_km:1.24,flags:[],destination:{name:'Kitchener Market, Kitchener'},...trip},user:{points:200,eco_score:71},streak:{current_days:3},...extra},clearArrival:vi.fn()},navigate=vi.fn();render(<Arrival tracker={tracker} navigate={navigate}/>);return {tracker,navigate}};
it('celebrates an arrival with points, distance, eco score and streak, and moves focus in',()=>{
 const {tracker,navigate}=show();expect(screen.getByRole('dialog',{name:'You made it!'})).toBeTruthy();expect(screen.getByText('You earned 12 points.')).toBeTruthy();expect(screen.getByText('1.24 km')).toBeTruthy();expect(screen.getByText('3 days')).toBeTruthy();expect(screen.getByText('71')).toBeTruthy();
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'Nice'}));fireEvent.keyDown(document,{key:'Escape'});expect(tracker.clearArrival).toHaveBeenCalledOnce();
 fireEvent.click(screen.getByRole('button',{name:'See what you can get'}));expect(navigate).toHaveBeenCalledWith('Rewards');
});
it.each([['gap_not_counted',/missing/],['fast_part_not_counted',/faster/],['speed_too_high',/too fast/],['car_like_burst',/car speed/],['impossible_jump',/jumped/],['too_few_points',/enough location/]])('explains zero points for %s and still shows the arrival',(flag,words)=>{
 show({points_awarded:0,flags:[flag]});expect(screen.getByText('You made it!')).toBeTruthy();expect(screen.getByText('No points this time.')).toBeTruthy();expect(screen.getByText(words)).toBeTruthy();expect(screen.queryByText('See what you can get')).toBeNull();
});
it('explains the daily limit',()=>{show({points_awarded:0,capped:true});expect(screen.getByText(/already reached today’s points limit/)).toBeTruthy()});
it('does not claim an arrival for a trip ended early, and labels simulated trips',()=>{show({arrived:false,simulated:true});expect(screen.getByRole('dialog',{name:'Trip finished'})).toBeTruthy();expect(screen.queryByText('You made it!')).toBeNull();expect(screen.getByText('You stopped before Kitchener Market')).toBeTruthy();expect(screen.getByText('Simulated walk')).toBeTruthy()});
it('renders nothing without a result',()=>{const {container}=render(<Arrival tracker={{arrival:null}}/>);expect(container.innerHTML).toBe('')});
