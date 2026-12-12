import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typedRoutes: true,
  // pdf.js breaks when webpack bundles it ("Object.defineProperty called on
  // non-object"); load it with Node's own module loader instead.
  serverExternalPackages: ["pdfjs-dist"],
};

export default nextConfig;
