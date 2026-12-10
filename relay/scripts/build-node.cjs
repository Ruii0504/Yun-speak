'use strict';
const path = require('node:path');
require('esbuild').build({ entryPoints: [path.resolve(__dirname, '../src/node-relay.cjs')], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: path.resolve(__dirname, '../dist/server.cjs'), external: ['ws'], logLevel: 'info' }).catch(() => { process.exitCode = 1; });
