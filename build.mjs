import { build } from 'esbuild';
const entries=['desktop/main','desktop/preload','desktop/settings','worker/index','worker/core','worker/voice','worker/speech','worker/tts','worker/brain/graph','worker/brain/contracts','worker/brain/resources','worker/brain/verification','worker/brain/tool-contracts','worker/brain/runtime','worker/brain/store','worker/brain/tools','worker/brain/model','worker/brain/retrieval','worker/brain/browser','worker/brain/browser-coordinator','worker/brain/browser-devtools','worker/brain/browser-bridge','worker/brain/native-browser-host'];
const release=process.argv.includes('--release');
await Promise.all(entries.map(entry => build({entryPoints:[`${entry}.ts`],outfile:`dist/${entry}.cjs`,bundle:true,platform:'node',format:'cjs',target:'node22',packages:'external',minifySyntax:release,define:{__MUON_BROWSER_TRACE__:String(!release)}})));
await Promise.all(['storage-worker','embedding-worker'].map(name=>build({entryPoints:[`worker/brain/${name}.ts`],outfile:`dist/worker/${name}.cjs`,bundle:true,platform:'node',format:'cjs',target:'node22',packages:'external'})));

