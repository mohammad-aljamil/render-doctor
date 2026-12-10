// Serves ../demo-app with React 18 from this folder's node_modules, so the engine can be tested
// on React 18 without a second copy of the demo source. react-dom resolves `react` from its own
// location here, so both are 18.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  root: here('../demo-app'),
  cacheDir: here('node_modules/.vite'),
  resolve: {
    alias: [
      { find: /^react(\/.*)?$/, replacement: here('node_modules/react') + '$1' },
      { find: /^react-dom(\/.*)?$/, replacement: here('node_modules/react-dom') + '$1' },
    ],
  },
  server: { fs: { allow: [here('..')] } },
  plugins: [react()],
});
