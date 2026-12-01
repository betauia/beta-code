// @ts-check
import { defineConfig } from 'astro/config';

import node from '@astrojs/node';

// https://astro.build/config
// A production build must not read .env: Vite would bake DATABASE_URL, ADMIN_PASSWORD, etc. into the
// bundle, where they beat the real environment at runtime and leak into the build output.
// `astro dev` still reads frontend/.env as before.
const building = process.argv.includes("build");

export default defineConfig({
  vite: { envDir: building ? "./.no-env" : undefined },

  output: 'server',

  server: {
     host: true,
     port:4321
  },

  adapter: node({
    mode: 'standalone'
  }),
  devToolbar: {
    enabled: false,
  },
});