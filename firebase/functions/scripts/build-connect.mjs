import { build } from 'esbuild';
const options = { bundle: true, minify: true, format: 'esm', platform: 'browser', target: ['safari16', 'chrome110'] };
await build({ ...options, entryPoints: ['../../web/connect.ts'], outfile: '../hosting/connect.js' });
await build({ ...options, entryPoints: ['../../web/android.ts'], outfile: '../hosting/android.js' });
await build({ ...options, entryPoints: ['../../web/site.ts'], outfile: '../hosting/site.js' });
