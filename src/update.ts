import { createLogger, type RequestLogger } from "evlog"
import xior, { type XiorError } from "xior"
import errorRetryPlugin from "xior/plugins/error-retry"

import { config, Environment } from "./config.ts"
import { db, migrator, NonUniqueFields, type Relation, Source, type SourceValue } from "./db/db.ts"
import { updateBasedOnManualRules } from "./manual-rules.ts"

const http = xior.create({ responseType: "json" })
http.plugins.use(errorRetryPlugin({ retryTimes: 5 }))

const isXiorError = <T>(response: T | XiorError): response is XiorError =>
	"stack" in (response as XiorError)

type MaybeArray<T> = T | T[]

export type AnimeListsSchema = Array<{
	type?: string
	anidb_id?: number
	anilist_id?: number
	"anime-planet_id"?: string
	anisearch_id?: number
	imdb_id?: Array<`tt${string}` | "">
	kitsu_id?: number
	livechart_id?: number
	mal_id?: number
	animenewsnetwork_id?: number
	animecountdown_id?: number
	simkl_id?: number
	themoviedb_id?: { [Key in "tv" | "movie"]?: MaybeArray<number | "unknown"> }
	tvdb_id?: number
	season?: {
		tvdb?: number
		tmdb?: number
	}
}>

const fetchDatabase = async (log: RequestLogger): Promise<AnimeListsSchema | null> => {
	const response = await http
		.get<AnimeListsSchema>(
			"https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-mini.json",
		)
		.catch((error: XiorError) => error)

	if (isXiorError(response)) {
		log.error(
			new Error("Could not fetch updated database!!", {
				cause: response,
			}),
		)

		return null
	}

	return response.data
}

const badValues = ["", "unknown", "tv special"] as const

const handleBadValues = <T extends string | number | undefined>(
	value: T | (typeof badValues)[number],
): T | undefined => {
	if (typeof value === "string" && (badValues.includes(value as never) || value.includes(","))) {
		// oxlint-disable-next-line no-undefined
		return undefined
	}

	return value as T
}

// Removes duplicate source-id pairs from the list, except for thetvdb and themoviedb ids
export const removeDuplicates = (entries: Relation[]): Relation[] => {
	const sources = (Object.values(Source) as SourceValue[]).filter(
		(source) => !NonUniqueFields.includes(source),
	)
	const existing = new Map<SourceValue, Set<unknown>>(sources.map((name) => [name, new Set()]))

	const goodEntries = entries.filter((entry) => {
		for (const source of Object.keys(entry) as (keyof typeof entry)[]) {
			const id = entry[source]

			// Ignore nulls
			if (id == null) continue
			if (NonUniqueFields.includes(source)) continue

			if (existing.get(source)!.has(id)) return false

			existing.get(source)!.add(id)
		}

		return true
	})

	return goodEntries
}

export const formatEntry = (entry: AnimeListsSchema[number]): Relation => {
	let themoviedb = entry.themoviedb_id?.tv ?? entry.themoviedb_id?.movie
	if (themoviedb != null && Array.isArray(themoviedb)) {
		themoviedb = themoviedb[0]
	}

	return {
		anidb: handleBadValues(entry.anidb_id),
		anilist: handleBadValues(entry.anilist_id),
		"anime-planet": handleBadValues(entry["anime-planet_id"]),
		animecountdown: handleBadValues(entry.animecountdown_id),
		animenewsnetwork: handleBadValues(entry.animenewsnetwork_id),
		anisearch: handleBadValues(entry.anisearch_id),
		imdb: handleBadValues(entry.imdb_id?.[0]),
		kitsu: handleBadValues(entry.kitsu_id),
		livechart: handleBadValues(entry.livechart_id),
		media: handleBadValues(entry.type),
		myanimelist: handleBadValues(entry.mal_id),
		simkl: handleBadValues(entry.simkl_id),
		themoviedb: handleBadValues(themoviedb),
		"themoviedb-season": handleBadValues(entry.season?.tmdb),
		thetvdb: handleBadValues(entry.tvdb_id),
		"thetvdb-season": handleBadValues(entry.season?.tvdb),
	}
}

export const updateRelations = async () => {
	// A job, not a request: `createLogger` is the evlog idiom for non-HTTP work.
	const log = createLogger({ operation: "update" })

	try {
		log.debug(`Using ${config.NODE_ENV} database configuration...`)

		log.info("Fetching updated Database...")
		const data = await fetchDatabase(log)

		if (data == null) {
			log.warn("Got no data")
			return
		}

		log.info("Fetched updated Database.")

		log.info("Formatting entries...")
		const formattedEntries = data
			.map(formatEntry)
			// oxlint-disable-next-line typescript/no-unnecessary-condition - just to be safe
			.filter((entry) => Object.values(entry).some((value) => value != null))
		log.info(`Formatted entries. ${formattedEntries.length} remain.`)

		log.info("Removing duplicates.")
		const goodEntries = removeDuplicates(formattedEntries)
		log.info(`Removed duplicates. ${goodEntries.length} remain.`)

		log.set({
			entries: {
				fetched: data.length,
				formatted: formattedEntries.length,
				deduplicated: goodEntries.length,
			},
		})

		if (config.NODE_ENV !== Environment.Prod) {
			const { error } = await migrator.migrateToLatest()
			if (error != null) {
				throw new Error("Executing migrations failed.", { cause: error })
			}
		}

		log.info("Updating database...")
		await db.transaction().execute(async (trx) => {
			// Delete all existing relations
			await trx.deleteFrom("relations").execute()

			// Insert new relations in chunks of 100
			const chunkSize = 100
			for (let i = 0; i < goodEntries.length; i += chunkSize) {
				const chunk = goodEntries.slice(i, i + chunkSize)
				for (const entry of chunk) {
					try {
						// oxlint-disable-next-line no-await-in-loop
						await trx.insertInto("relations").values(entry).execute()
					} catch (error) {
						throw new Error(`Inserting row failed.\n${JSON.stringify(entry, null, 2)}`, {
							cause: error,
						})
					}
				}
			}
		})
		log.info("Updated database.")

		log.info("Executing manual rules...")
		await updateBasedOnManualRules()

		log.info("Done.")
	} catch (error) {
		log.error(error instanceof Error ? error : new Error(String(error)))
		throw error
	} finally {
		log.emit()

		if (process.argv.includes("--exit")) {
			await db.destroy()
		}
	}
}
