import { initLogger, type AuditableLogger, type LoggerConfig } from "evlog"
import { createDefaultEnrichers } from "evlog/enrichers"
import {
	type BaseEvlogOptions,
	defineFrameworkIntegration,
	extractErrorStatus,
} from "evlog/toolkit"
import { definePlugin, type H3Event, HTTPResponse } from "h3"

import { config } from "../config.ts"

declare module "h3" {
	export interface H3EventContext {
		log: AuditableLogger
	}
}

export type EvlogOptions = LoggerConfig & BaseEvlogOptions

/**
 * Shared logger configuration, also used by the standalone update job in `bin/update.ts`,
 * which never creates an app and would otherwise fall back to evlog's defaults
 * (`service: "app"`, `environment: "development"` and no redaction).
 *
 * Note: the top-level `minLevel` is deliberately omitted — it only governs the global
 * `log` API, wide events are gated by `sampling.minLevel` instead.
 */
export const loggerOptions = {
	env: { service: "arm-server" },
	sampling: {
		// `sampling.minLevel` cannot express error/fatal; those levels are always kept.
		minLevel:
			config.LOG_LEVEL === "error" || config.LOG_LEVEL === "fatal" ? "warn" : config.LOG_LEVEL,
	},
} satisfies EvlogOptions

const integration = defineFrameworkIntegration<H3Event>({
	name: "h3",
	extractRequest: (event) => {
		const requestId = event.req.headers.get("x-request-id")

		return {
			method: event.req.method,
			path: event.url.pathname,
			headers: Object.fromEntries(event.req.headers),
			...(requestId ? { requestId } : {}),
		}
	},
	attachLogger: (event, logger) => {
		event.context.log = logger
	},
})

const defaultEnrichers = createDefaultEnrichers()

const kHTTPResponse = Symbol.for("h3.HTTPResponse")

// h3 v2 does not set `event.res.status` for handler results; the status lives on
// the returned `Response`/`HTTPResponse`, or is implied by the not-found symbol.
// h3 resolves it the same way: the returned response wins over `event.res.status`.
const resolveResponseStatus = (event: H3Event, body: unknown): number => {
	const fallback = event.res.status ?? 200

	if (body instanceof Response) return body.status
	if (body instanceof HTTPResponse) return body.status ?? fallback
	if (typeof body === "symbol") return body.description === "h3.notFound" ? 404 : fallback

	// Cross-realm `HTTPResponse` instances, mirroring h3's own check.
	if (typeof body === "object" && body != null && kHTTPResponse in body && "status" in body) {
		return typeof body.status === "number" ? body.status : fallback
	}

	return fallback
}

export const evlog = definePlugin<EvlogOptions>((app, options) => {
	const resolvedOptions = {
		...options,
		enrich: options.enrich ?? defaultEnrichers,
	}

	initLogger(resolvedOptions)

	app.use(async (event, next) => {
		const { skipped, logger, finish, runWith } = integration.start(event, resolvedOptions)
		if (skipped) {
			// Keep `useLogger(event)` safe on routes evlog does not log.
			event.context.log = logger
			return runWith(() => next())
		}

		try {
			const body = await runWith(() => next())
			await finish({ status: resolveResponseStatus(event, body) })
		} catch (error) {
			const status = extractErrorStatus(error)
			const normalizedError = error instanceof Error ? error : new Error(String(error))

			// 4xx responses are expected client errors, not failures worth an error event.
			if (status >= 500) {
				await finish({ error: normalizedError })
			} else {
				await finish({ status })
			}

			throw error
		}
	})
})
