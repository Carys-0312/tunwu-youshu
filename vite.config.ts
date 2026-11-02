import { defineConfig } from "vite";
import uni from "@dcloudio/vite-plugin-uni";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [uni()],
  server: {
    // 允许手机在同一局域网访问 H5 预览
    host: '0.0.0.0',
    port: 5173,
  },
});
