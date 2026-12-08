import { expect, it, vi } from "vitest"

import { createApp } from "./app.ts"

it("should redirect / to /docs", async () => {
	const app = createApp()
	const response = await app.request("/", { redirect: "manual" })

	expect(response.status).toBe(303)
	expect(response.headers.get("location")).toBe("/docs")
})

it("should redirect / to HOMEPAGE if set", async () => {
	const homepage = "https://arm.haglund.dev/docs"
	vi.stubEnv("HOMEPAGE", homepage)

	const app = createApp()
	const response = await app.request("/", { redirect: "manual" })

	expect(response.status).toBe(303)
	expect(response.headers.get("location")).toBe(homepage)
})

it("/docs should return docs with the correct html content-type", async () => {
	const app = createApp()
	const response = await app.request("/docs")

	expect(response.status).toBe(200)
	expect(response.headers.get("content-type")).toMatchInlineSnapshot(`"text/html; charset=utf-8"`)
})
