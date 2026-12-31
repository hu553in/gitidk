import type { ElectrobunConfig } from 'electrobun';

import { version } from './package.json';

export default {
  app: { name: 'GitIDK', identifier: 'com.hu553in.gitidk', version },
  build: {
    bun: { entrypoint: 'src/main.ts' },
    copy: {
      LICENSE: 'LICENSE',
      '.hutch/THIRD_PARTY_LICENSES.txt': 'THIRD_PARTY_LICENSES.txt',
      dist: 'views/main',
      '.hutch/window.dylib': 'bun/window.dylib',
    },
    mac: { bundleMode: 'expanded', createDmg: false },
  },
  runtime: { exitOnLastWindowClosed: true, rpcTransport: 'native' },
} satisfies ElectrobunConfig;
