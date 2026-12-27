import { defineConfig } from 'vite';

// base './' is required: the .ehpk is served from a local file root inside the Even app.
export default defineConfig({ base: './', build: { target: 'es2020' } });
