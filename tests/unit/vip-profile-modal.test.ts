import { describe, expect, it, vi } from "vitest";
import { showVipProfileModal } from "../../src/commands/vip-profile-modal.js";
import { Localizer } from "../../src/localization/formatter.js";

describe("VIP profile context menu", () => {
	it("rejects attempts to edit another member", async () => {
		const reply = vi.fn();
		await showVipProfileModal(
			{
				guildId: "guild",
				guild: {},
				targetId: "other-user",
				user: { id: "vip-user" },
				reply,
			} as never,
			context() as never
		);

		expect(reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("nur auf deinem eigenen") }));
	});

	it("opens the structured modal only for the configured VIP role", async () => {
		const showModal = vi.fn();
		const ctx = context();
		ctx.registrations.get = vi.fn().mockResolvedValue({ riotId: "Example#EUW", displayName: "Martin", nameVisibility: "VISIBLE", platformRegion: "EUW1" });
		await showVipProfileModal(
			{
				guildId: "guild",
				guild: {
					members: {
						fetch: vi.fn().mockResolvedValue({
							id: "vip-user",
							manageable: true,
							roles: { cache: { has: (id: string) => id === "vip-role" } },
						}),
					},
				},
				targetId: "vip-user",
				user: { id: "vip-user" },
				showModal,
			} as never,
			ctx as never
		);

		const modal = showModal.mock.calls[0]![0].toJSON();
		expect(modal.title).toBe("Eigenes League-Profil ändern");
		expect(modal.components[2]).toMatchObject({ component: { type: 21 } });
		expect(modal.components[3]).toMatchObject({ component: { type: 3 } });
	});
});

function context() {
	return {
		config: {
			DISCORD_GUILD_ID: "guild",
			VIP_PROFILE_EDITOR_ROLE_ID: "vip-role",
			DEFAULT_RIOT_PLATFORM_REGION: "EUW1",
		},
		i18n: new Localizer(),
		registrations: { get: vi.fn().mockResolvedValue(undefined) },
	} as never as {
		config: { DISCORD_GUILD_ID: string; VIP_PROFILE_EDITOR_ROLE_ID: string; DEFAULT_RIOT_PLATFORM_REGION: string };
		i18n: Localizer;
		registrations: { get: ReturnType<typeof vi.fn> };
	};
}
