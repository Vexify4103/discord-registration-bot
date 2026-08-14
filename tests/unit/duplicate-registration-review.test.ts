import { describe, expect, it, vi } from "vitest";
import { Localizer } from "../../src/localization/formatter.js";
import { handleDuplicateReviewButton, requestDuplicateReview } from "../../src/commands/duplicate-registration-review.js";

const request = {
	id: "review-1",
	pendingKey: "guild:user:puuid",
	guildId: "100000000000000001",
	requesterUserId: "100000000000000002",
	conflictingUserId: "100000000000000003",
	discordUsernameSnapshot: "alex-second",
	displayName: "Alex",
	nameVisibility: "VISIBLE" as const,
	identity: {
		puuid: "puuid",
		gameName: "RUS Yasuicide",
		tagLine: "777",
		riotId: "RUS Yasuicide#777",
		platformRegion: "EUW1",
		accountRoutingGroup: "europe",
		opggUrl: "https://www.op.gg/summoners/euw/RUS%20Yasuicide-777",
	},
	source: "GUILD_COMMAND" as const,
	status: "PENDING" as const,
	reviewChannelId: null,
	reviewMessageId: null,
	reviewedByUserId: null,
	reviewedAt: null,
	createdAt: Date.now(),
	expiresAt: Date.now() + 86_400_000,
	expiresAtDate: new Date(Date.now() + 86_400_000),
};

describe("duplicate registration review", () => {
	it("pings the configured review role with approve and deny buttons", async () => {
		const send = vi.fn().mockResolvedValue({ id: "message-1" });
		const attachMessage = vi.fn();
		const result = await requestDuplicateReview(
			{
				client: { channels: { fetch: vi.fn().mockResolvedValue({ id: "100000000000000004", isSendable: () => true, send }) } } as never,
				config: {
					DISCORD_GUILD_ID: request.guildId,
					REGISTRATION_REVIEW_CHANNEL_ID: "100000000000000004",
					REGISTRATION_REVIEW_ROLE_ID: "100000000000000005",
				} as never,
				i18n: new Localizer(),
				logger: { error: vi.fn() } as never,
				duplicateLinks: { createOrGet: vi.fn().mockResolvedValue({ request, created: true }), attachMessage } as never,
				registrations: {} as never,
				reconciliation: {} as never,
				audits: { create: vi.fn() } as never,
			},
			request.requesterUserId,
			{
				kind: "duplicate-puuid",
				conflictingUserId: request.conflictingUserId,
				candidate: {
					discordUsernameSnapshot: request.discordUsernameSnapshot,
					displayName: request.displayName,
					nameVisibility: request.nameVisibility,
					identity: request.identity,
				},
			},
			"GUILD_COMMAND"
		);

		expect(result).toBe("created");
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				content: "<@&100000000000000005>",
				allowedMentions: { roles: ["100000000000000005"], users: [] },
			})
		);
		const sent = send.mock.calls[0]![0];
		expect(sent.embeds[0].data.title).toBe("Doppelte Riot-Kontoverknüpfung");
		expect(sent.components[0].components.map((button: { data: { label: string } }) => button.data.label)).toEqual(["Verknüpfung bestätigen", "Anfrage ablehnen"]);
		expect(attachMessage).toHaveBeenCalledWith("review-1", "100000000000000004", "message-1");
	});

	it("persists an approved duplicate only after an authorized button click", async () => {
		const saveRegistered = vi.fn().mockResolvedValue(undefined);
		const finish = vi.fn().mockResolvedValue(undefined);
		const editReply = vi.fn().mockResolvedValue(undefined);
		const context = {
			client: {
				guilds: {
					fetch: vi.fn().mockResolvedValue({
						members: {
							fetch: vi.fn().mockImplementation((id: string) =>
								id === "reviewer"
									? Promise.resolve({
											id,
											permissions: { has: () => false },
											roles: { cache: { has: (roleId: string) => roleId === "100000000000000005" } },
										})
									: Promise.resolve({ id, user: { username: "alex-second" } })
							),
						},
					}),
				},
				users: { fetch: vi.fn().mockResolvedValue({ send: vi.fn() }) },
			} as never,
			config: {
				DISCORD_GUILD_ID: request.guildId,
				REGISTRATION_REVIEW_ROLE_ID: "100000000000000005",
			} as never,
			i18n: new Localizer(),
			logger: { error: vi.fn(), info: vi.fn() } as never,
			duplicateLinks: { claim: vi.fn().mockResolvedValue(request), finish } as never,
			registrations: { saveRegistered } as never,
			reconciliation: { reconcile: vi.fn().mockResolvedValue({ kind: "success" }) } as never,
			audits: { create: vi.fn() } as never,
		};
		await handleDuplicateReviewButton(
			{
				customId: "duplicate-link:approve:review-1",
				user: { id: "reviewer" },
				deferUpdate: vi.fn(),
				editReply,
				reply: vi.fn(),
			} as never,
			context
		);

		expect(saveRegistered).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: request.requesterUserId,
				actorUserId: "reviewer",
				overrideDuplicate: true,
				overrideAuthorized: true,
				identity: request.identity,
			})
		);
		expect(finish).toHaveBeenCalledWith("review-1", "APPROVED", "reviewer");
		expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
	});
});
