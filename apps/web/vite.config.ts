import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [react(), cloudflare({ inspectorPort: 9230 })],
	optimizeDeps: {
		include: ["@internationalized/date", "react-aria-components/DatePicker", "react-aria-components/Dialog", "react-aria-components/Heading"],
	},
	fmt: { useTabs: true },
	lint: {
		options: { typeAware: true, typeCheck: true },
	},
});
