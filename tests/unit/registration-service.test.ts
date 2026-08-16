import { describe, expect, it, vi } from "vitest";
import { OpggParser } from "../../src/parsers/opgg-parser.js";
import { RegistrationService } from "../../src/services/registration-service.js";
import { DuplicatePuuidError } from "../../src/repositories/mongo/registration-repository.js";

const base = {
	guildId: "guild-1",
	userId: "user-2",
	actorUserId: "admin-1",
	discordUsername: "second-account",
	name: "Alex",
	hideName: false,
	riotId: "RUS Yasuicide#777",
	platform: "EUW",
	overrideDuplicate: true,
	overrideAuthorized: true,
};

describe("RegistrationService Riot-ID registration", () => {
	it("registers a second Discord account from a Riot ID without requiring OP.GG", async () => {
		const repository = repositoryMock();
		const service = new RegistrationService(
			repository as never,
			new OpggParser(),
			{ byRiotId: vi.fn().mockResolvedValue({ kind: "success", account: { puuid: "shared-puuid", gameName: "RUS Yasuicide", tagLine: "777" } }) } as never,
			{ error: vi.fn() } as never
		);

		expect(await service.registerRiotId(base)).toEqual({ kind: "success", visibility: "VISIBLE" });
		expect(repository.saveRegistered).toHaveBeenCalledWith(
			expect.objectContaining({
				displayName: "Alex",
				overrideDuplicate: true,
				overrideAuthorized: true,
				identity: expect.objectContaining({ platformRegion: "EUW1", riotId: "RUS Yasuicide#777" }),
			})
		);
	});

	it("rejects an unknown platform before calling Riot", async () => {
		const repository = repositoryMock();
		const byRiotId = vi.fn();
		const service = new RegistrationService(repository as never, new OpggParser(), { byRiotId } as never, { error: vi.fn() } as never);

		expect(await service.registerRiotId({ ...base, platform: "UNKNOWN" })).toEqual({ kind: "invalid-platform" });
		expect(byRiotId).not.toHaveBeenCalled();
	});

	it("returns the verified canonical identity for an administrative duplicate review", async () => {
		const repository = repositoryMock();
		repository.saveRegistered.mockRejectedValue(new DuplicatePuuidError("first-discord-account"));
		const service = new RegistrationService(
			repository as never,
			new OpggParser(),
			{ byRiotId: vi.fn().mockResolvedValue({ kind: "success", account: { puuid: "shared-puuid", gameName: "Canonical Name", tagLine: "EUW" } }) } as never,
			{ error: vi.fn() } as never
		);

		const result = await service.registerRiotId({ ...base, overrideDuplicate: false, overrideAuthorized: false });

		expect(result).toEqual({
			kind: "duplicate-puuid",
			conflictingUserId: "first-discord-account",
			candidate: {
				discordUsernameSnapshot: "second-account",
				displayName: "Alex",
				nameVisibility: "VISIBLE",
				identity: expect.objectContaining({
					puuid: "shared-puuid",
					riotId: "Canonical Name#EUW",
					platformRegion: "EUW1",
				}),
			},
		});
	});

	it("preserves a previously approved duplicate link for later profile edits", async () => {
		const repository = repositoryMock();
		repository.saveRegistered.mockRejectedValueOnce(new DuplicatePuuidError("first-discord-account")).mockResolvedValueOnce(undefined);
		repository.get.mockResolvedValue({ duplicatePuuidOverride: true, puuid: "shared-puuid" });
		const service = new RegistrationService(
			repository as never,
			new OpggParser(),
			{ byRiotId: vi.fn().mockResolvedValue({ kind: "success", account: { puuid: "shared-puuid", gameName: "RUS Yasuicide", tagLine: "777" } }) } as never,
			{ error: vi.fn() } as never
		);

		expect(await service.registerRiotId({ ...base, name: "Neuer Name", overrideDuplicate: false, overrideAuthorized: false })).toEqual({
			kind: "success",
			visibility: "VISIBLE",
		});
		expect(repository.saveRegistered).toHaveBeenLastCalledWith(
			expect.objectContaining({
				displayName: "Neuer Name",
				overrideDuplicate: true,
				overrideAuthorized: true,
			})
		);
	});
});

function repositoryMock() {
	return {
		get: vi.fn().mockResolvedValue(undefined),
		findRegisteredByRiotId: vi.fn().mockResolvedValue(undefined),
		createAttempt: vi.fn().mockResolvedValue("attempt-1"),
		removeAttempt: vi.fn().mockResolvedValue(undefined),
		saveRegistered: vi.fn().mockResolvedValue(undefined),
	};
}
