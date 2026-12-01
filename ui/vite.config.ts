import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Studio's interface is built once, before publishing, into `dist/`, which the crate embeds. An
// application that installs Studio needs neither Node nor Vite.
export default defineConfig({
    base: '/vendor/studio/',
    publicDir: false,
    plugins: [react(), tailwindcss()],
    build: {
        outDir: '../dist',
        emptyOutDir: true,
        cssCodeSplit: false,
        rolldownOptions: {
            input: 'src/main.tsx',
            output: {
                entryFileNames: 'app.js',
                assetFileNames: '[name][extname]',
                codeSplitting: false,
            },
        },
    },
});
