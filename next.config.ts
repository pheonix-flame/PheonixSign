import { readFileSync } from "node:fs";

import type { NextConfig } from "next";

// The version this deployment runs, compared with the latest release by
// "Check for updates" in Settings (src/lib/software-update.ts).
const { version } = JSON.parse(readFileSync("./package.json", "utf8")) as {
  version: string;
};

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SIGNUDOC_VERSION: version,
    // Whether Vercel BotID is on, decided once at build time so the browser
    // code that adds its proof and the server code that checks it cannot
    // disagree. It only works on Vercel, and is opt-in with BOTID=1. See
    // src/lib/security/botid.ts.
    NEXT_PUBLIC_BOTID:
      process.env.VERCEL === "1" && process.env.BOTID === "1" ? "1" : "",
  },
  images: {
    unoptimized: true,
  },
  // Finished PDFs are drawn with fonts read from disk at runtime, cut down
  // by a WebAssembly subsetter (src/lib/services/pdf-fonts.ts). Listing the
  // files here makes sure they are copied into the deployed functions.
  outputFileTracingIncludes: {
    "/api/**": [
      "./src/assets/fonts/*.ttf",
      "./node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm",
    ],
    // Word documents are drawn by a headless Chromium and printed to PDF
    // (src/lib/services/docx-to-pdf.ts). Only this route carries the
    // browser, the scripts it runs and the fonts it draws with.
    "/api/uploads/convert": [
      "./node_modules/@sparticuz/chromium/bin/**",
      "./node_modules/jszip/dist/jszip.min.js",
      "./node_modules/docx-preview/dist/docx-preview.min.js",
      "./src/assets/docx/render-docx.js",
      "./node_modules/@fontsource/{carlito,caladea,arimo,tinos,cousine}/*.css",
      "./node_modules/@fontsource/{carlito,caladea,arimo,tinos,cousine}/files/*.woff2",
    ],
  },
  // Loaded as they are at runtime, not bundled: the browser package finds
  // its compressed Chromium next to its own code.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
};

export default nextConfig;
