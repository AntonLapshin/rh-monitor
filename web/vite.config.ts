import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const LOCAL_WORKER = "http://localhost:8787";

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, repoRoot, "RH_");
  // Precedence: shell environment > repo-root .env > local Worker.
  // `your-url` is the placeholder written by init-env.sh/.env.example; ignore
  // it so a first-time `make worker-dev` + `make web-dev` still works.
  const configured = (process.env.RH_API_URL || env.RH_API_URL || "").trim();
  const target =
    !configured || /^your-url$/i.test(configured) ? LOCAL_WORKER : configured;
  const token = process.env.RH_READ_TOKEN || env.RH_READ_TOKEN || "";

  if (command === "serve") {
    console.log(`[rh-monitor] proxying /api to ${target}`);
  }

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
