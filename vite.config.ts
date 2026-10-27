import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import {resolve} from 'node:path';
export default defineConfig({plugins:[react()],base:'./',build:{outDir:'dist/ui',emptyOutDir:true,rollupOptions:{input:{main:resolve(__dirname,'index.html'),mascot:resolve(__dirname,'mascot.html'),audio:resolve(__dirname,'audio.html')}}}});
