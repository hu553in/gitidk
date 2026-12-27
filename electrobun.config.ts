import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "GitIDK", identifier: "com.hu553in.gitidk", version: "0.1.0" },
  build: {
    bun: { entrypoint: "src/main.ts" },
    copy: { dist: "views/main", ".hutch/window.dylib": "bun/window.dylib" },
    mac: { bundleMode: "expanded", createDmg: false },
  },
  runtime: { exitOnLastWindowClosed: true, rpcTransport: "native" },
} satisfies ElectrobunConfig;
