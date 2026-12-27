import React,{useState} from 'react';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {render,screen,fireEvent,cleanup,act} from '@testing-library/react';
import L from 'leaflet';
import RouteMap from '../RouteMap';
import {api} from '../api';
vi.mock('../api',()=>({api:vi.fn()}));
vi.mock('leaflet',()=>{
 const layer=()=>{const l={};for(const name of ['addTo','bindPopup','remove','clearLayers'])l[name]=()=>l;return l};
 const map=()=>{const m={createPane:()=>({style:{}}),getZoom:()=>14,getSize:()=>({x:360,y:600}),project:()=>({add:()=>({})}),unproject:()=>({})};for(const name of ['setView','remove','invalidateSize','fitBounds','on','zoomIn','zoomOut'])m[name]=()=>m;return m};
 return {default:{map,tileLayer:layer,layerGroup:layer,circleMarker:layer,circle:layer,marker:layer,polyline:vi.fn(layer),latLngBounds:()=>({}),divIcon:()=>({})}};
});
const line=n=>[[43.4507,-80.4923],[43.4507+n/1000,-80.486]];
const option=(mode,n=1,extra={})=>({mode,minutes:9,km:.8,points_estimate:8,steps:['Head north.'],path:line(n),source:'street',...extra});
const home={kind:'home',label:'Home',lat:43.450696,lng:-80.492268};
let geo,plans;
beforeEach(()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});L.polyline.mockClear();
 geo={getCurrentPosition:vi.fn(ok=>ok({coords:{latitude:43.4512,longitude:-80.4931,accuracy:9},timestamp:Date.now()}))};Object.defineProperty(navigator,'geolocation',{value:geo,configurable:true});
 plans=async()=>({options:[option('walk'),option('bike',2)],attribution:[]});
 api.mockReset();api.mockImplementation(async(path,body)=>path==='/plan'?plans(body):path==='/buses/live'?{vehicles:[]}:path==='/route'?{mode:body.mode,path:line(5),km:.9,minutes:4,source:'street'}:{});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
function Screen({tracker,mode='Walk',...props}){const[m,setMode]=useState(mode),[d,setD]=useState('');return <RouteMap mode={m} setMode={setMode} destination={d} setDestination={setD} me={{account_kind:'user',saved_locations:[]}} tracker={{trip:null,start:vi.fn(),guest:false,...tracker}} {...props}/>}
const guestProps={me:{account_kind:'guest',saved_locations:[home]}};
async function pick(name='Kitchener Market'){fireEvent.focus(screen.getByLabelText('Where to?'));await act(async()=>{fireEvent.click(screen.getByRole('button',{name}))})}
const planBodies=()=>api.mock.calls.filter(([p])=>p==='/plan').map(([,b])=>b);
const drawn=()=>L.polyline.mock.calls.map(([path])=>path);

it.each(['Walk','Bike','Transit'])('lets users start %s without a destination, and asks for no location on load',async(mode)=>{
 const start=vi.fn();render(<Screen mode={mode} tracker={{start}}/>);await act(async()=>{});expect(geo.getCurrentPosition).not.toHaveBeenCalled();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Start trip'}))});expect(start).toHaveBeenCalledWith(mode,{});
});
it('plans from the real position, labels it, draws the returned path and starts with it',async()=>{
 const start=vi.fn();render(<Screen tracker={{start}} me={{account_kind:'user',saved_locations:[home]}}/>);await pick();
 expect(planBodies()).toEqual([expect.objectContaining({origin_lat:43.4512,origin_lng:-80.4931})]);expect(screen.getByText('From your location')).toBeTruthy();expect(screen.getByText('9 min · 800 m')).toBeTruthy();expect(drawn()).toContainEqual(line(1));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Start trip'}))});expect(start).toHaveBeenCalledWith('Walk',expect.objectContaining({destination:expect.objectContaining({name:'Kitchener Market'}),route:{path:line(1),km:.8,minutes:9,source:'street'}}));
 expect(screen.queryByRole('button',{name:/Simulate/})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Trip details'}));expect(screen.queryByLabelText(/photo/i)).toBeNull();
});
it('uses the saved home and says so when location is blocked, else asks for location',async()=>{
 geo.getCurrentPosition.mockImplementation((_,no)=>no({code:1}));const view=render(<Screen me={{account_kind:'user',saved_locations:[home]}}/>);await pick();
 expect(planBodies()[0]).toMatchObject({origin_lat:home.lat});expect(screen.getByText('From your saved home')).toBeTruthy();expect(screen.getByText(/Location is off/)).toBeTruthy();view.unmount();
 api.mockClear();render(<Screen/>);await pick();expect(planBodies()).toHaveLength(0);expect(screen.getByRole('alert').textContent).toMatch(/Allow location/);expect(screen.getByRole('button',{name:'Try again'})).toBeTruthy();
});
it('starts guests downtown when they are outside KW, and tells real users plainly',async()=>{
 geo.getCurrentPosition.mockImplementation(ok=>ok({coords:{latitude:43.65,longitude:-79.38,accuracy:9},timestamp:Date.now()}));
 const start=vi.fn(),view=render(<Screen {...guestProps} tracker={{guest:true,start}}/>);await pick();expect(planBodies()[0]).toMatchObject({origin_lat:home.lat});expect(screen.getByText('You’re outside Kitchener-Waterloo, so this starts downtown.')).toBeTruthy();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/Simulate walk/}))});expect(start).toHaveBeenCalledWith('Walk',expect.objectContaining({simulate:true,route:expect.objectContaining({path:line(1)})}));view.unmount();
 api.mockClear();render(<Screen me={{account_kind:'user',saved_locations:[home]}}/>);await pick();expect(planBodies()).toHaveLength(0);expect(screen.getByRole('alert').textContent).toMatch(/only plans trips there/);
});
it('ignores a slow plan for a place that is no longer selected',async()=>{
 const waiting=[];plans=body=>new Promise(resolve=>waiting.push({name:body.destination.name,resolve}));render(<Screen/>);await pick('Kitchener Market');
 fireEvent.change(screen.getByLabelText('Where to?'),{target:{value:''}});await pick('University of Waterloo');
 await act(async()=>{waiting[1].resolve({options:[option('walk',7,{minutes:50,km:4.1})]})});await act(async()=>{waiting[0].resolve({options:[option('walk',3)]})});
 expect(screen.getByText('50 min · 4.1 km')).toBeTruthy();expect(drawn()).toContainEqual(line(7));expect(drawn()).not.toContainEqual(line(3));
});
it('draws the path of the chosen mode, and asks for a street route when the plan has none',async()=>{
 plans=async()=>({options:[option('walk')]});render(<Screen/>);await pick();L.polyline.mockClear();await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^Bike/}))});
 expect(api).toHaveBeenCalledWith('/route',expect.objectContaining({mode:'bike'}));expect(drawn()).toContainEqual(line(5));expect(drawn()).not.toContainEqual(line(1));expect(screen.getByText('4 min · 900 m')).toBeTruthy();
});
it('never asks for a photo or a Start that cannot work: blocked users get a downtown preview',async()=>{
 geo.getCurrentPosition.mockImplementation((_,no)=>no({code:1}));const start=vi.fn();render(<Screen tracker={{start}}/>);await pick();
 expect(screen.getAllByRole('alert')).toHaveLength(1);expect(screen.queryByRole('button',{name:'Start trip'})).toBeNull();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Preview from downtown Kitchener'}))});
 expect(planBodies()[0]).toMatchObject({origin_lat:43.450696,origin_lng:-80.492268});expect(screen.getByText('From downtown Kitchener')).toBeTruthy();expect(screen.getByText(/Preview only/)).toBeTruthy();expect(screen.queryByRole('button',{name:'Start trip'})).toBeNull();expect(screen.queryByRole('alert')).toBeNull();
});
it('labels points as an upper bound when the route is only an estimate',async()=>{plans=async()=>({options:[option('walk',1,{source:'estimate'})]});render(<Screen/>);await pick();expect(screen.getByText('up to')).toBeTruthy()});
it('searches KW for exactly what was typed and shows a short name with its street',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>[{name:'W Print',lat:'43.47',lon:'-80.54',address:{house_number:'200',road:'University Avenue West',city:'Waterloo'}},{name:'Bus stop',type:'bus_stop',lat:'43.47',lon:'-80.54',address:{house_number:'200',road:'University Avenue West',city:'Waterloo'}}]})));
 render(<Screen/>);const box=screen.getByLabelText('Where to?');fireEvent.focus(box);fireEvent.change(box,{target:{value:'200 University Ave W'}});await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Search KW for “200 University Ave W”'}))});
 expect(new URL(fetch.mock.calls[0][0]).searchParams.get('q')).toBe('200 University Ave W');expect(screen.getAllByText('200 University Avenue West')).toHaveLength(1);
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/200 University Avenue West/}))});expect(box.value).toBe('200 University Avenue West');expect(document.activeElement).toBe(screen.getByRole('group',{name:'Trip plan'}));
 fireEvent.click(box);expect(screen.getByRole('button',{name:'University of Waterloo'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Clear'}));expect(box.value).toBe('');
});
it('does not end the trip on the second tap of a double tap, but Finish works right after',async()=>{
 const finish=vi.fn(),start=vi.fn(async()=>true),trip={id:4,mode:'walk',status:'active'};const {rerender}=render(<Screen tracker={{start,finish}}/>);await pick();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Start trip'}))});rerender(<Screen tracker={{start,finish,trip,recording:true}}/>);
 fireEvent.click(screen.getByRole('button',{name:'Finish trip'}));expect(finish).not.toHaveBeenCalled();
 const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now+1500);fireEvent.click(screen.getByRole('button',{name:'Finish trip'}));expect(finish).toHaveBeenCalledTimes(1);Date.now.mockRestore();
});
it('keeps start available when there is no direct bus',async()=>{render(<Screen mode="Transit"/>);await pick();expect(screen.getByText('No direct bus from here')).toBeTruthy();expect(screen.getByRole('button',{name:'Start trip'}).disabled).toBe(false)});
it('draws the live remaining path during a trip and offers Resume when paused',async()=>{
 const trip={id:4,mode:'walk',status:'active',destination:{name:'City Hall',lat:43.4516,lng:-80.4923}},live={path:line(4),km:.42,minutes:5},start=vi.fn(),finish=vi.fn();
 const view=render(<Screen tracker={{trip,live,recording:true,position:{lat:43.4507,lng:-80.4923,accuracy:12}}}/>);await act(async()=>{});expect(screen.getByText('420 m left')).toBeTruthy();expect(drawn()).toContainEqual(line(4));expect(screen.getByText(/pauses while your screen is locked/)).toBeTruthy();view.unmount();
 render(<Screen tracker={{trip,live,recording:false,start,finish}}/>);await act(async()=>{});fireEvent.click(screen.getByRole('button',{name:'Resume recording'}));expect(start).toHaveBeenCalledWith('walk');fireEvent.click(screen.getByRole('button',{name:'Finish trip'}));expect(finish).toHaveBeenCalled();
});
it('shows Muta’s route with the start it was planned from',async()=>{
 render(<Screen agentRoute={{id:1,origin:'home',origin_name:'your saved home',destination:{name:'Victoria Park'},options:[option('walk')],map_origin:home,map_destination:{name:'Victoria Park',lat:43.446,lng:-80.498}}}/>);await act(async()=>{});expect(screen.getByText('From your saved home')).toBeTruthy();expect(drawn()).toContainEqual(line(1));
});
