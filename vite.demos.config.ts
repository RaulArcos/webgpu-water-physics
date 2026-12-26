import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Every folder in demos/ that has an index.html becomes a page. */
const pages = readdirSync(path('./demos'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('index.html'))
  .map((file) => path(`./demos/${file}`));

export default defineConfig({
  root: path('./demos'),
  base: './',
  resolve: {
    // Demos import the package by name, exactly as a consumer would.
    alias: [
      { find: 'webgpu-water-physics/element', replacement: path('./src/element.ts') },
      { find: 'webgpu-water-physics', replacement: path('./src/index.ts') },
    ],
  },
  build: {
    outDir: path('./dist-demos'),
    emptyOutDir: true,
    rollupOptions: { input: pages },
  },
  server: { port: 5199, strictPort: true },
});
