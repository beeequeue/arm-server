import { defineConfig } from "vitest/config"

export default defineConfig(async ({ command }) => ({
	test: {
		reporters: ["verbose"],

		experimental: { viteModuleRunner: false },
		setupFiles: ["./vitest.setup.ts"],

		restoreMocks: true,
		clearMocks: true,
		unstubEnvs: true,
		unstubGlobals: true,

		env: {
			NODE_ENV: "test",
		},

		coverage: {
			enabled: command === "build",
			exclude: ["config.ts"],

			lines: 90,
			functions: 85,
			branches: 85,
			statements: 90,
		},
	},
}))
