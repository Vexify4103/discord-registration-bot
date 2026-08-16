import { LabelBuilder, ModalBuilder, RadioGroupBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type ModalSubmitInteraction } from "discord.js";
import type { Localizer } from "../localization/formatter.js";
import type { NameVisibility } from "../types/domain.js";

const platforms = [
	["EUW", "EUW1"],
	["EUNE", "EUN1"],
	["TR", "TR1"],
	["RU", "RU"],
	["NA", "NA1"],
	["BR", "BR1"],
	["LAN", "LA1"],
	["LAS", "LA2"],
	["OCE", "OC1"],
	["KR", "KR"],
	["JP", "JP1"],
	["SG", "SG2"],
	["PH", "PH2"],
	["TW", "TW2"],
	["TH", "TH2"],
	["VN", "VN2"],
] as const;

export interface RegistrationModalDefaults {
	account?: string | null | undefined;
	displayName?: string | null | undefined;
	visibility?: NameVisibility | null | undefined;
	platform?: string | null | undefined;
}

export interface RegistrationModalValues {
	account: string;
	displayName: string | null;
	visibility: NameVisibility;
	platform: string;
}

export function registrationModal(customId: string, title: string, i18n: Localizer, defaults: RegistrationModalDefaults = {}): ModalBuilder {
	const visibility = defaults.visibility ?? "VISIBLE";
	const platform = normalizePlatform(defaults.platform) ?? "EUW1";
	const account = new TextInputBuilder()
		.setCustomId("riot-account")
		.setPlaceholder(i18n.t("modal.register.riotAccountPlaceholder"))
		.setStyle(TextInputStyle.Short)
		.setMaxLength(300)
		.setRequired(true);
	if (defaults.account?.trim()) account.setValue(defaults.account.trim().slice(0, 300));
	const displayName = new TextInputBuilder()
		.setCustomId("display-name")
		.setPlaceholder(i18n.t("modal.register.namePlaceholder"))
		.setStyle(TextInputStyle.Short)
		.setMaxLength(80)
		.setRequired(false);
	if (defaults.displayName?.trim()) displayName.setValue(defaults.displayName.trim().slice(0, 80));

	return new ModalBuilder()
		.setCustomId(customId)
		.setTitle(title)
		.addLabelComponents(
			new LabelBuilder().setLabel(i18n.t("modal.register.riotAccountLabel")).setDescription(i18n.t("modal.register.riotAccountDescription")).setTextInputComponent(account),
			new LabelBuilder().setLabel(i18n.t("modal.register.nameLabel")).setDescription(i18n.t("modal.register.nameDescription")).setTextInputComponent(displayName),
			new LabelBuilder()
				.setLabel(i18n.t("modal.register.visibilityLabel"))
				.setDescription(i18n.t("modal.register.visibilityDescription"))
				.setRadioGroupComponent(
					new RadioGroupBuilder()
						.setCustomId("visibility")
						.setRequired(true)
						.setOptions(
							{
								label: i18n.t("modal.register.visibilityVisible"),
								value: "VISIBLE",
								description: i18n.t("modal.register.visibilityVisibleDescription"),
								default: visibility === "VISIBLE",
							},
							{
								label: i18n.t("modal.register.visibilityHidden"),
								value: "HIDDEN",
								description: i18n.t("modal.register.visibilityHiddenDescription"),
								default: visibility === "HIDDEN",
							}
						)
				),
			new LabelBuilder()
				.setLabel(i18n.t("modal.register.platformLabel"))
				.setDescription(i18n.t("modal.register.platformDescription"))
				.setStringSelectMenuComponent(
					new StringSelectMenuBuilder()
						.setCustomId("platform")
						.setPlaceholder(i18n.t("modal.register.platformPlaceholder"))
						.setRequired(true)
						.setMinValues(1)
						.setMaxValues(1)
						.setOptions(platforms.map(([label, value]) => ({ label, value, default: value === platform })))
				)
		);
}

export function registrationModalValues(interaction: ModalSubmitInteraction): RegistrationModalValues | null {
	const visibility = interaction.fields.getRadioGroup("visibility", true);
	const platform = interaction.fields.getStringSelectValues("platform")[0];
	if ((visibility !== "VISIBLE" && visibility !== "HIDDEN") || !platform) return null;
	return {
		account: interaction.fields.getTextInputValue("riot-account").trim(),
		displayName: interaction.fields.getTextInputValue("display-name").trim() || null,
		visibility,
		platform,
	};
}

function normalizePlatform(value: string | null | undefined): string | null {
	if (!value) return null;
	const normalized = value.trim().toUpperCase();
	const match = platforms.find(([label, platform]) => label === normalized || platform === normalized);
	return match?.[1] ?? null;
}
