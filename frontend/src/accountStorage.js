// Everything Commutr keeps in the browser belongs to one account. When the
// account changes, all of it goes, including keys written by older versions.
const marker='commutr:account';
const ours=key=>key.startsWith('commutr:')||key.startsWith('commutr-');
function each(run){for(const name of ['localStorage','sessionStorage']){try{run(window[name])}catch{/* storage is blocked */}}}
function clear(storage){Object.keys(storage).filter(ours).forEach(key=>storage.removeItem(key))}
export function clearAccountStorage(){each(clear)}
export function claimStorage(account){
 if(!account){clearAccountStorage();return}
 const id=String(account.id);
 each(storage=>{
  if(storage.getItem(marker)!==id)clear(storage);
  // The pre-accounts ledger had no owner, so it is never credited to anyone.
  storage.removeItem('commutr:photo-trips:v1:user:1');storage.removeItem('commutr-preview-clubs');
  storage.setItem(marker,id);
 });
}
// Other tabs notice a switch or sign out through this key.
export const isAccountChange=event=>event.key===marker||event.key===null;
