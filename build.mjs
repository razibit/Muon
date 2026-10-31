import { build } from 'esbuild';
const entries=['desktop/main','desktop/preload','desktop/settings','worker/index','worker/core','worker/voice','worker/speech','worker/tts','worker/brain/graph','worker/brain/runtime','worker/brain/store','worker/brain/tools','worker/brain/model','worker/brain/retrieval','worker/brain/browser','worker/brain/browser-coordinator','worker/brain/browser-devtools','worker/brain/browser-bridge','worker/brain/native-browser-host'];
await Promise.all(entries.map(entry => build({entryPoints:[`${entry}.ts`],outfile:`dist/${entry}.cjs`,bundle:true,platform:'node',format:'cjs',target:'node22',packages:'external'})));
await Promise.all(['storage-worker','embedding-worker'].map(name=>build({entryPoints:[`worker/brain/${name}.ts`],outfile:`dist/worker/${name}.cjs`,bundle:true,platform:'node',format:'cjs',target:'node22',packages:'external'})));

