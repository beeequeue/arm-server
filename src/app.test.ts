import { initLogger, useLogger, type LoggerConfig, type WideEvent } from "evlog"
import { H3, HTTPError } from "h3"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { createApp } from "./app.ts"
import { db } from "./db/db.ts"
import { evlog, loggerOptions } from "./plugins/evlog.ts"

const etag = '"test"'

vi.mock(import("h3"), async () => {
	const h3 = await import("h3/generic")
	const handleCacheHeaders: typeof h3.handleCacheHeaders = (event, options) =>
		h3.handleCacheHeaders(event, { ...options, etag })
	return { ...h3, handleCacheHeaders }
})

const app = createApp().get("/broken", () => ({
	toJSON() {
		throw new Error("Unable to serialize")
	},
}))
const events: WideEvent[] = []
const captureLogs: LoggerConfig = {
	...loggerOptions,
	silent: true,
	redact: true,
	sampling: {},
	drain: ({ event }) => {
		events.push(event)
	},
}

const requestWithCacheValidator = (path: string) =>
	app.request(path, { headers: { "if-none-match": etag } })

beforeAll(() => {
	vi.stubEnv("HOMEPAGE", "https://example.com")
})

beforeEach(() => {
	events.length = 0
	initLogger(captureLogs)
})

afterAll(async () => {
	initLogger(loggerOptions)
	await db.destroy()
})

describe("request logging", () => {
	it("correlates concurrent requests without logging raw query strings or credentials", async () => {
		const [redirect, invalid, missing] = await Promise.all([
			app.request("/", { headers: { "x-request-id": "edge-123" } }),
			app.request("/api/ids?token=hidden-value", {
				headers: {
					"x-request-id": "invalid id",
					"user-agent": "Firefox/130 contact@example.org",
					authorization: "Bearer hidden-value",
				},
			}),
			app.request("/missing"),
		])

		expect(events).toHaveLength(3)
		expect(redirect.headers.get("x-request-id")).toBe("edge-123")
		expect(invalid.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/)
		for (const response of [redirect, invalid, missing]) {
			const event = events.find((entry) => entry.requestId === response.headers.get("x-request-id"))
			expect(event).toMatchObject({ status: response.status, level: "info", service: "arm-server" })
			expect(event).not.toHaveProperty("error")
		}
		expect(events.find((event) => event.status === 400)).toMatchObject({
			path: "/api/ids",
			errorCode: "FST_ERR_VALIDATION",
			userAgent: { browser: { name: "Firefox" } },
		})
		expect(JSON.stringify(events)).not.toMatch(/hidden-value|contact@example\.org|invalid id/)
	})

	it("logs malformed URLs rejected before onRequest", async () => {
		const response = await app.request("/%zz")
		expect(response.status).toBe(400)
		expect(events).toMatchObject([{ status: 400, requestId: response.headers.get("x-request-id") }])
	})

	it("emits one error for a serialization failure without a second H3 stack trace", async () => {
		const stderr = vi.spyOn(console, "error").mockImplementation(() => {})
		const response = await app.request("/broken")

		expect(response.status).toBe(500)
		expect(events).toMatchObject([
			{
				level: "error",
				status: 500,
				requestId: response.headers.get("x-request-id"),
				error: { message: "Unable to serialize" },
			},
		])
		expect(stderr).not.toHaveBeenCalled()
	})

	it("retains thrown server errors and keeps excluded routes usable", async () => {
		const server = new H3()
			.register(evlog({ ...captureLogs, exclude: ["/skip"] }))
			.get("/skip", (event) => {
				useLogger(event).set({ ignored: true })
				return "ok"
			})
			.get("/unavailable", () => {
				throw new HTTPError({ status: 503, message: "Unavailable" })
			})

		expect((await server.request("/skip")).status).toBe(200)
		expect((await server.request("/unavailable")).status).toBe(503)
		expect(events).toMatchObject([
			{ status: 503, level: "error", error: { message: "Unavailable" } },
		])
	})

	it.each(["/api/ids", "/api/v2/ids"])(
		"counts matches in %s without logging POST bodies",
		async (path) => {
			await db.insertInto("relations").values({ kitsu: 345678 }).execute()
			try {
				const response = await app.request(path, {
					method: "POST",
					headers: { "x-request-id": "batch-test" },
					body: JSON.stringify([{ kitsu: 345678 }, { anidb: 345678 }]),
				})

				expect(response.status).toBe(200)
				expect(events).toMatchObject([{ method: "POST", path }])
				expect(JSON.stringify(events)).not.toContain("345678")
			} finally {
				await db.deleteFrom("relations").where("kitsu", "=", 345678).execute()
			}
		},
	)
})

describe("cache matches", () => {
	it.each([
		"/",
		"/api/ids?source=kitsu&id=404",
		"/api/v2/ids?source=kitsu&id=404",
		"/api/v2/imdb?id=tt404",
		"/api/v2/themoviedb?id=404",
		"/api/v2/thetvdb?id=404",
		"/api/ids",
		"/docs",
	])("returns an empty 304 for %s", async (path) => {
		const responses = [await requestWithCacheValidator(path)]
		// Check the docs both before and after the HTML has been loaded.
		if (path === "/docs") responses.push(await requestWithCacheValidator(path))

		expect(events.map((event) => event.status)).toEqual(responses.map(() => 304))
		for (const response of responses) {
			expect(response.status).toBe(304)
			expect(response.body).toBeNull()
			expect(response.headers.get("content-length")).toBeNull()
			expect(response.headers.get("content-type")).toBeNull()
			expect(response.headers.get("etag")).toBe(etag)
			expect(response.headers.get("cache-control")).toContain("max-age=")
		}
	})
})
