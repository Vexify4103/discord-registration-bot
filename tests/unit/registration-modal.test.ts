import { describe, expect, it, vi } from "vitest";
import { registrationModal, registrationModalValues } from "../../src/commands/registration-modal.js";
import { Localizer } from "../../src/localization/formatter.js";

describe("registration modal", () => {
	it("uses native radio and region select components with stored defaults", () => {
		const modal = registrationModal("profile:test", "Profil ändern", new Localizer(), {
			account: "Example#EUW",
			displayName: "Martin",
			visibility: "HIDDEN",
			platform: "NA1",
		}).toJSON();

		expect(modal.components).toHaveLength(4);
		expect(modal.components[0]).toMatchObject({ type: 18, component: { type: 4, custom_id: "riot-account", value: "Example#EUW" } });
		expect(modal.components[2]).toMatchObject({
			type: 18,
			component: {
				type: 21,
				custom_id: "visibility",
				options: expect.arrayContaining([expect.objectContaining({ value: "HIDDEN", default: true })]),
			},
		});
		expect(modal.components[3]).toMatchObject({
			type: 18,
			component: {
				type: 3,
				custom_id: "platform",
				options: expect.arrayContaining([expect.objectContaining({ value: "NA1", default: true })]),
			},
		});
	});

	it("reads structured modal values without parsing German free text", () => {
		const interaction = {
			fields: {
				getRadioGroup: vi.fn().mockReturnValue("VISIBLE"),
				getStringSelectValues: vi.fn().mockReturnValue(["EUW1"]),
				getTextInputValue: vi.fn().mockImplementation((id: string) => (id === "riot-account" ? " Example#EUW " : " Martin ")),
			},
		};

		expect(registrationModalValues(interaction as never)).toEqual({
			account: "Example#EUW",
			displayName: "Martin",
			visibility: "VISIBLE",
			platform: "EUW1",
		});
	});
});
