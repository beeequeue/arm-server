import { safeParse } from "valibot"
import { describe, expect, it } from "vitest"

import type { Relation } from "../../../../db/db.ts"
import type { JsonValue } from "../../../../types.ts"

import { bodyInputSchema } from "./json-body.ts"

type Case<V> = [V, boolean]
type Cases<V = JsonValue> = Array<Case<V>>

const okCases = [
	[{ anilist: 1337 }, true],
	[{ anidb: 1337 }, true],
	[{ anidb: 1337, anilist: 1337 }, true],
	[{ anidb: 1337, anilist: 1337, myanimelist: 1337, kitsu: 1337 }, true],
	[
		{
			anidb: 1337,
			anilist: 1337,
			"anime-planet": "1337",
			animecountdown: 1337,
			animenewsnetwork: 1337,
			anisearch: 1337,
			kitsu: 1337,
			livechart: 1337,
			myanimelist: 1337,
		},
		true,
	],
] satisfies Cases<Relation>

const badCases = [
	// No source
	[{}, false],
	// Invalid ID (negative)
	[{ anilist: -1 }, false],
	// Invalid ID (not integer)
	[{ anilist: 1.5 }, false],
	[{ anidb: 1.5 }, false],
	// Invalid source
	[{ aniDb: 1337 }, false],
	[{ aniList: 1337 }, false],
	[{ anidb: 1337, test: 123 }, false],
	// Invalid IMDB IDs
	[{ imdb: "1337" }, false],
	// No filtering by special dbs in this endpoint
	[{ imdb: 1337 }, false],
	[{ themoviedb: 1337 }, false],
	[{ thetvdb: 1337 }, false],
	[{ simkl: 1337 }, false],
] satisfies Cases

const mapToSingularArrayInput = (cases: Cases): Cases =>
	cases.map(([input, expected]) => [[input], expected])

describe("schema", () => {
	const inputs = [
		[[], false],
		...okCases,
		...badCases,
		...mapToSingularArrayInput(okCases),
		...mapToSingularArrayInput(badCases),
	] satisfies Cases

	it.each(inputs)("%o = %s", (input, expected) => {
		const result = safeParse(bodyInputSchema, input)

		// oxlint-disable vitest/no-conditional-expect
		if (expected) {
			expect(result.issues?.[0]).not.toBeDefined()
		} else {
			expect(result.issues?.length ?? 0).toBeGreaterThanOrEqual(1)
		}
		// oxlint-enable vitest/no-conditional-expect
	})
})
