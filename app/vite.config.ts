import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiPort = process.env.PORT ?? "8787";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist" },
  server: {
    // Em dev, o Vite serve a interface e repassa /api para o servidor Node.
    proxy: { "/api": `http://localhost:${apiPort}` },
  },
});
