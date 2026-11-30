import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["better-sqlite3"],
  // Dev is opened as http://127.0.0.1:3000 as well as localhost. Next 16 blocks
  // cross-origin requests to dev resources by default, and a blocked /_next/hmr
  // means the page never hydrates: the HTML is there, the shortcut bar is there,
  // and not one key or button works. Without this line the keyboard shell looks
  // completely broken while the code is fine.
  allowedDevOrigins: ["127.0.0.1"],
  // The repo tree above this app has its own package-lock.json; pin the root
  // so Turbopack file-watching and lockfile inference stay inside the app.
  turbopack: { root: path.join(__dirname) },
};

export default nextConfig;
