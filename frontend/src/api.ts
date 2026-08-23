const base=import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api';
export const token=()=>sessionStorage.getItem('token');
export async function api<T>(path:string,init:RequestInit={}) : Promise<T> { const response=await fetch(`${base}${path}`,{...init,headers:{'Content-Type':'application/json',...(token()?{Authorization:`Bearer ${token()}`}:{ }),...(init.headers??{})}}); if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error??`Request failed (${response.status})`);} return response.status===204 ? undefined as T : response.json(); }
