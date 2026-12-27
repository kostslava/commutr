const base=(import.meta.env.VITE_API_URL||'').replace(/\/$/,'');
export const backendConfigured=true;
let shownAccount=null;
// The account this tab is showing. The server refuses requests meant for another one.
export const setApiAccount=account=>{shownAccount=account?.id??null};
function failure(message,code,extra){return Object.assign(new Error(message),{code},extra)}
export async function api(path,body,options={}){
 const form=body instanceof FormData,method=options.method||(body?'POST':'GET');
 let response;
 // X-Commutr is the server's CSRF guard: other sites can't add custom headers.
 try{response=await fetch(base+'/api'+path,{method,cache:'no-store',credentials:base?'include':'same-origin',headers:{...(body&&!form&&{'Content-Type':'application/json'}),'X-Commutr':'1',...(shownAccount!==null&&!path.startsWith('/auth/')&&{'X-Commutr-Account':String(shownAccount)})},body:form?body:body?JSON.stringify(body):undefined,signal:options.signal||AbortSignal.timeout(options.timeout||30000)})}
 catch(e){
  if(e.name==='AbortError')throw e;
  if(e.name==='TimeoutError')throw failure('The server is taking too long. Try again.','timeout');
  throw failure('Couldn’t reach Commutr. Check your connection and try again.','network');
 }
 if(response.status===204)return null;
 let data;
 // A sleeping or restarting host answers with an HTML page, not JSON.
 try{data=await response.json()}catch(e){if(e.name==='AbortError')throw e;throw failure('The server isn’t ready yet. Try again in a moment.','bad_response',{status:response.status})}
 if(!response.ok){
  const e=failure(data.error?.message||'Request failed',data.error?.code,{status:response.status,data});
  if((e.status===401&&e.code==='not_signed_in')||e.code==='account_changed')window.dispatchEvent(new Event('commutr:signed-out'));
  throw e;
 }
 return data;
}
