import { serve } from "h3"

import { createApp } from "./app.ts"
import { config, Environment } from "./config.ts"
import { migrator } from "./db/db.ts"
import { updateRelations } from "./update.ts"

const { NODE_ENV, PORT } = config

// Note: Migrations are handled separately and not through Kysely

const runUpdateScript = async () => {
	try {
		await updateRelations()
	} catch {
		// `updateRelations` already logged the failure and emitted it as an error wide event.
		// A failed job must not take the server down with it.
	}
}

// Create the app first so evlog is initialized before the update job logs.
const app = createApp()

if (NODE_ENV === Environment.Prod) {
	void runUpdateScript()

	// eslint-disable-next-line ts/no-misused-promises
	setInterval(runUpdateScript, 1000 * 60 * 60 * 24)
}

await migrator.migrateToLatest()

serve(app, { hostname: "0.0.0.0", port: PORT })
