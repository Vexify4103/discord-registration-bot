import { describe, expect, it } from "vitest";
import { Localizer } from "../../src/localization/formatter.js";
import { registrationDmPayload } from "../../src/commands/dm-registration.js";

describe("registration DM", () => {
	it("uses a German embed and an interactive registration button", () => {
		const payload = registrationDmPayload(new Localizer(), "100000000000000001", "Gaming Community");
		const embed = payload.embeds[0]!.toJSON();
		const button = payload.components[0]!.components[0]!.toJSON();

		expect(embed.title).toBe("Willkommen bei der Riot-Registrierung");
		expect(embed.description).toContain("nicht auf deinem Discord-Konto installieren");
		expect(embed.fields).toHaveLength(2);
		expect(embed.author?.name).toBe("Gaming Community");
		expect(button).toMatchObject({
			label: "Registrierung starten",
			custom_id: "dm-register:start:100000000000000001",
		});
	});
});
