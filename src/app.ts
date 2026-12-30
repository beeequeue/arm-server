import { H3, type H3Event, handleCacheHeaders, handleCors, type HTTPError, redirect } from "h3"

import { docsRoutes } from "./docs.ts"
import { evlog, loggerOptions } from "./plugins/evlog.ts"
import { v1Routes } from "./routes/v1/ids/handler.ts"
import { v2Routes } from "./routes/v2/ids/handler.ts"
import { specialRoutes } from "./routes/v2/special/handler.ts"
import { CacheTimes, createErrorJson } from "./utils.ts"

const handleError = (error: HTTPError, event: H3Event) => {
	/* c8 ignore next 4 */
	if (!error.unhandled && event.req.method === "GET") {
		if (handleCacheHeaders(event, { maxAge: CacheTimes.WEEK })) {
			return
		}
	}

	const body = createErrorJson(event, error)
	if (body.code) event.context.log.set({ errorCode: body.code })
	return body
}

export const createApp = () =>
	new H3({
		silent: true,
		// H3 uses the original error if the hook returns undefined.
		onError: (error, event) => handleError(error, event) ?? "",
		onResponse: (response) => {
			if (response.status === 304) response.headers.delete("content-length")
		},
	})

		.register(evlog(loggerOptions))

		.use(async (event, next) => {
			const response = handleCors(event, {
				origin: () => true,
				methods: "*",
				preflight: { statusCode: 204 },
			})
			if (response !== false) return response

			return next()
		})

		.mount("/api", v1Routes)
		.mount("/api/v2", v2Routes)
		.mount("/api/v2", specialRoutes)
		.mount("/docs", docsRoutes)

		.get("/", (event) => {
			if (handleCacheHeaders(event, { maxAge: CacheTimes.WEEK * 4 })) {
				return
			}

			return redirect(process.env.HOMEPAGE ?? "/docs", 303)
		})

		// This makes sure we return "null" instead of an empty response when trying to return a null body
		// for backwards compat with the fastify-based implementation
		.use(
			async (event, next) => {
				const body = await next()

				// oxlint-disable-next-line eqeqeq
				if (body === null) {
					event.res.headers.set("Content-Type", "application/json")
					return "null"
				}
			},
			{
				match: (e) =>
					(e.req.method === "GET" || e.req.method === "POST") && e.url.pathname.startsWith("/api"),
			},
		)
