import {contextBridge,ipcRenderer} from 'electron';
contextBridge.exposeInMainWorld('agent',{call:(op:string,args?:any)=>ipcRenderer.invoke('agent:call',op,args),choose:(kind:string)=>ipcRenderer.invoke('agent:choose',kind),onEvent:(fn:(event:any)=>void)=>{const handler=(_e:any,e:any)=>fn(e);ipcRenderer.on('agent:event',handler);return ()=>ipcRenderer.removeListener('agent:event',handler);}});
