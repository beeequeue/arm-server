import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { createApp } from "./app.ts"
import { db } from "./db/db.ts"

const etag = '"test"'

vi.mock(import("h3"), async () => {
	const h3 = await import("h3/generic")
	const handleCacheHeaders: typeof h3.handleCacheHeaders = (event, options) =>
		h3.handleCacheHeaders(event, { ...options, etag })
	return { ...h3, handleCacheHeaders }
})

const app = createApp()
const requestWithCacheValidator = (path: string) =>
	app.request(path, { headers: { "if-none-match": etag } })

beforeAll(() => {
	vi.stubEnv("HOMEPAGE", "https://example.com")
})

afterAll(async () => {
	vi.unstubAllEnvs()
	await db.destroy()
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
