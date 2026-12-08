import { initLogger } from "evlog"

import { loggerOptions } from "../src/plugins/evlog.ts"
import { updateRelations } from "../src/update.ts"

// The job runs without an app, so evlog has to be initialized here to get the same
// service, environment and redaction as the server.
initLogger(loggerOptions)

await updateRelations()
