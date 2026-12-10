import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "RH_");
  // process.env wins so `RH_API_URL=http://localhost:8787 make web-dev` works.
  const target = process.env.RH_API_URL || env.RH_API_URL || "http://localhost:8787";
  const token = process.env.RH_READ_TOKEN || env.RH_READ_TOKEN || "";

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        // The browser only ever calls relative URLs. The Vite process adds the
        // read token here, so it never appears in browser JS or devtools.
        "/api": {
          target,
          changeOrigin: true,
          secure: true,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
  };
});
