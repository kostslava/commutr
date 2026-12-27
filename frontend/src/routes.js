// Each tab has its own address, so Back, refresh and shared links work.
const hashes={Home:'',Wallet:'#wallet',Community:'#community',Explore:'#map',Rewards:'#shop'};
const url=tab=>location.pathname+location.search+hashes[tab];
export const tabFromAddress=()=>Object.keys(hashes).find(tab=>hashes[tab]&&hashes[tab]===location.hash.toLowerCase())||'Home';
export const pushTab=tab=>history.pushState(null,'',url(tab));
export const clearTab=()=>history.replaceState(null,'',url('Home'));
