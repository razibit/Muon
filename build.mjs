import { build } from 'esbuild';
await Promise.all(['desktop/main','desktop/preload','desktop/settings','worker/index','worker/core','worker/voice'].map(entry => build({entryPoints:[`${entry}.ts`],outfile:`dist/${entry}.cjs`,bundle:true,platform:'node',format:'cjs',target:'node22',external:['electron','playwright','sql.js','ws']})));

