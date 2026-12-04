import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig({
    plugins: [react(), tailwindcss()],
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "src")
        }
    },
    server: {
        host: true,  
        port: 5173,
        // Fail loudly on a port conflict instead of silently starting a second
        // dev server on 5174 (two Vite instances ≈ 800MB and you end up testing
        // the stale one).
        strictPort: true,
        proxy: {
            // No rewrite: Express strips /api itself (and flags apiPath so
            // apiOnly routes like /analysis know it's an API call, not a
            // browser navigation). Stripping here broke those in dev.
            "/api": {
                target: process.env.VITE_RELATIVITY_API || "http://127.0.0.1:8501",
                changeOrigin: true
            }
        }
    },
    build: {
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (id.includes('node_modules')) {
                        return id.toString().split('node_modules/')[1].split('/')[0].toString();
                    }
                }
            }
        }
    }
});
