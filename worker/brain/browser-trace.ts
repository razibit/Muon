declare const __MUON_BROWSER_TRACE__: boolean;

export type BrowserTrace = {event:string; taskId?:string; profileId?:string; driver?:string; phase?:string; reason?:string; durationMs?:number};

// The conditional require is eliminated from release bundles by esbuild.
export function traceBrowser(dataDir:string | undefined, event:BrowserTrace){
 if (__MUON_BROWSER_TRACE__) {
  const {writeBrowserTrace}=require('./browser-trace-dev') as typeof import('./browser-trace-dev');
  writeBrowserTrace(dataDir,event);
 }
}
