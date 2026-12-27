import {describe,it,expect} from 'vitest';
import {haversineM,inKwArea,projectOnPath,followPath,remainingPath,pathLengthM} from '../geo';
import {simulatePoints} from '../simulateTrip';
// Metres north and east of a point downtown.
const base=[43.45,-80.49],at=(n,e)=>[base[0]+n/111195,base[1]+e/(111195*Math.cos(base[0]*Math.PI/180))],pos=(n,e)=>({lat:at(n,e)[0],lng:at(n,e)[1]});
const straight=[at(0,0),at(1000,0)],corner=[at(0,0),at(300,0),at(300,300)],loop=[at(0,0),at(400,0),at(400,60),at(0,60)];
const walk=(path,steps)=>{let along=0,last=null;return steps.map(([n,e,accuracy=8])=>{const p=pos(n,e),r=followPath(path,p,along,{movedM:last?haversineM(last,p):0,accuracy});last=p;if(!r.off)along=Math.max(along,r.alongM);return along})};
describe('path helpers',()=>{
 it('measures distances and the KW area',()=>{expect(pathLengthM(straight)).toBeCloseTo(1000,0);expect(haversineM(pos(0,0),at(0,100))).toBeCloseTo(100,0);expect(inKwArea(43.45,-80.49)).toBe(true);expect(inKwArea(43.65,-79.38)).toBe(false);expect(pathLengthM([])).toBe(0)});
 it('projects onto a straight line and around a corner',()=>{const p=projectOnPath(straight,pos(400,20));expect(p.index).toBe(0);expect(p.distM).toBeCloseTo(20,0);expect(p.alongM).toBeCloseTo(400,0);const c=projectOnPath(corner,pos(310,120));expect(c.index).toBe(1);expect(c.alongM).toBeCloseTo(420,0)});
 it('returns the rest of the path, starting at the projected spot',()=>{const rest=remainingPath(corner,pos(100,5),60);expect(rest).toHaveLength(3);expect(pathLengthM(rest)).toBeCloseTo(500,0);expect(rest.at(-1)).toEqual(corner.at(-1))});
 it('ends at the destination without running off the end',()=>{const rest=remainingPath(corner,pos(300,320),580);expect(pathLengthM(rest)).toBeLessThan(1);expect(remainingPath([],pos(0,0))).toEqual([])});
 it('never moves backwards on GPS noise',()=>{const seen=walk(straight,[[10,3],[40,-8],[25,6],[60,12],[52,-4],[90,0]]);for(let i=1;i<seen.length;i++)expect(seen[i]).toBeGreaterThanOrEqual(seen[i-1]);expect(seen.at(-1)).toBeCloseTo(90,0)});
 it('does not leap across a loop or onto a parallel street',()=>{const seen=walk(loop,[[10,0],[60,10],[110,35],[160,40],[210,5]]);expect(seen.at(-1)).toBeLessThan(260)});
 it('follows the loop back down the other side',()=>{const steps=[];for(let n=0;n<=400;n+=40)steps.push([n,2]);steps.push([400,40]);for(let n=380;n>=0;n-=40)steps.push([n,58]);expect(walk(loop,steps).at(-1)).toBeGreaterThan(800)});
 it('flags a far skip as a leap and off the path as off',()=>{expect(followPath(straight,pos(800,0),50,{movedM:10})).toMatchObject({leap:true});const away=followPath(straight,pos(300,120),290,{movedM:10});expect(away.off).toBe(true);expect(away.distM).toBeCloseTo(120,0)});
});
it('simulates a walk at a natural, uneven walking pace that ends at the door',()=>{
 const {points,durationSec}=simulatePoints(corner,'walk',4),speeds=[];
 for(let i=1;i<points.length-2;i++)speeds.push(haversineM(points[i-1],points[i])/(points[i].t-points[i-1].t)*3.6);
 const mean=speeds.reduce((a,b)=>a+b)/speeds.length,cv=Math.sqrt(speeds.reduce((a,b)=>a+(b-mean)**2,0)/speeds.length)/mean;
 expect(mean).toBeGreaterThan(3.8);expect(mean).toBeLessThan(6.5);expect(cv).toBeGreaterThan(.1);expect(Math.max(...speeds)).toBeLessThan(10);
 expect(haversineM(points.at(-1),corner.at(-1))).toBeLessThan(5);expect(points.at(-1).t).toBeLessThanOrEqual(durationSec);expect(points.every(p=>p.accuracy>=5&&p.accuracy<=12)).toBe(true);
 expect(simulatePoints(corner,'walk',4).points).toEqual(points);
});
