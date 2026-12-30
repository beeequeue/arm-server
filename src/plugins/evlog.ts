import { initLogger, type AuditableLogger, type EnrichContext, type LoggerConfig } from "evlog"
import { createDefaultEnrichers } from "evlog/enrichers"
import {
	type BaseEvlogOptions,
	defineFrameworkIntegration,
	type FrameworkRequestHandle,
	getRedactConfig,
	redactEvent,
} from "evlog/toolkit"
import { definePlugin, type H3Event, type HTTPError } from "h3"

import { config } from "../config.ts"

declare module "h3" {
	export interface H3EventContext {
		log: AuditableLogger
	}
}

export type EvlogOptions = LoggerConfig & BaseEvlogOptions

const samplingByLevel = {
	trace: { minLevel: "trace", rates: { trace: 100 } },
	debug: { minLevel: "debug" },
	info: { minLevel: "info" },
	warn: { minLevel: "warn" },
	error: { minLevel: "warn", rates: { warn: 0 } },
	fatal: { minLevel: "warn", rates: { warn: 0, error: 0 } },
} as const

export const loggerOptions = {
	env: { service: "arm-server", environment: config.NODE_ENV },
	minLevel: config.LOG_LEVEL,
	sampling: samplingByLevel[config.LOG_LEVEL],
} satisfies EvlogOptions

const resolveRequestId = (requestId: string | null) => {
	if (!requestId || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) return crypto.randomUUID()
	const redact = getRedactConfig()
	if (redact && redactEvent({ requestId }, redact).requestId !== requestId)
		return crypto.randomUUID()
	return requestId
}

const integration = defineFrameworkIntegration<H3Event>({
	name: "h3",
	extractRequest: (event) => ({
		method: event.req.method,
		path: event.url.pathname,
		headers: Object.fromEntries(event.req.headers),
		requestId: resolveRequestId(event.req.headers.get("x-request-id")),
	}),
	attachLogger: (event, logger) => {
		event.context.log = logger
	},
})

const defaultEnrichers = createDefaultEnrichers()

const enrich = async (context: EnrichContext) => {
	const redact = getRedactConfig()
	if (redact && context.headers) {
		context.headers = redactEvent(context.headers, redact) as Record<string, string>
	}
	await defaultEnrichers(context)
}

type PendingRequest = FrameworkRequestHandle & { error?: HTTPError }

export const evlog = definePlugin<EvlogOptions>((app, options) => {
	const resolvedOptions = {
		...options,
		enrich: options.enrich ?? enrich,
	}

	initLogger(resolvedOptions)

	const { onRequest, onError, onResponse } = app.config
	const pending = new WeakMap<H3Event, PendingRequest>()

	const prepareRequest = (event: H3Event) => {
		let request = pending.get(event)
		if (!request) {
			request = integration.start(event, resolvedOptions)
			if (request.skipped) event.context.log = request.logger
			pending.set(event, request)
		}

		const { requestId } = request.middlewareOptions
		if (requestId) {
			event.res.headers.set("x-request-id", requestId)
			event.res.errHeaders.set("x-request-id", requestId)
		}
		return request
	}

	app.config.onRequest = (event) => {
		prepareRequest(event)
		return onRequest?.(event)
	}

	app.config.onError = (error, event) => {
		const request = prepareRequest(event)
		if (error.status >= 500) request.error = error
		return onError?.(error, event)
	}

	app.config.onResponse = async (response, event) => {
		const request = pending.get(event)
		if (!request) return onResponse?.(response, event)
		pending.delete(event)

		const { error, finish } = request
		try {
			await onResponse?.(response, event)
		} finally {
			await finish(error?.status === response.status ? { error } : { status: response.status })
		}
	}
})
