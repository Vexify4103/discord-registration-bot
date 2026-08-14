import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	Colors,
	EmbedBuilder,
	ModalBuilder,
	TextInputBuilder,
	TextInputStyle,
	type ButtonInteraction,
	type Message,
	type ModalSubmitInteraction,
} from "discord.js";
import type { Logger } from "pino";
import type { InteractionContext } from "./interaction-handler.js";
import type { Localizer } from "../localization/formatter.js";
import type { RegistrationResult } from "../services/registration-service.js";
import { requestDuplicateReview } from "./duplicate-registration-review.js";

const START_BUTTON_PREFIX = "dm-register:start";
const MODAL_PREFIX = "dm-register:submit";

export function createRegistrationDmHandler(ctx: InteractionContext, logger: Logger) {
	return async (message: Message): Promise<void> => {
		if (message.author.bot || message.inGuild()) return;
		try {
			await message.reply(registrationDmPayload(ctx.i18n, message.author.id));
		} catch (error) {
			logger.info({ err: error, userId: message.author.id }, "Registration DM response could not be delivered");
		}
	};
}

export function registrationDmPayload(i18n: Localizer, userId: string, serverName?: string) {
	const embed = new EmbedBuilder()
		.setColor(Colors.Blurple)
		.setTitle(i18n.t("registration.dm.title"))
		.setDescription(i18n.t("registration.dm.description"))
		.addFields(
			{ name: i18n.t("registration.dm.stepsTitle"), value: i18n.t("registration.dm.steps") },
			{ name: i18n.t("registration.dm.privacyTitle"), value: i18n.t("registration.dm.privacy") }
		)
		.setFooter({ text: i18n.t("registration.dm.footer") });
	if (serverName) embed.setAuthor({ name: serverName.slice(0, 256) });
	const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder().setCustomId(`${START_BUTTON_PREFIX}:${userId}`).setLabel(i18n.t("registration.dm.startButton")).setStyle(ButtonStyle.Primary)
	);
	return { embeds: [embed], components: [row] };
}

export function isDmRegistrationButton(interaction: ButtonInteraction): boolean {
	return interaction.customId.startsWith(`${START_BUTTON_PREFIX}:`);
}

export async function showDmRegistrationModal(interaction: ButtonInteraction, ctx: InteractionContext): Promise<void> {
	const userId = interaction.customId.slice(`${START_BUTTON_PREFIX}:`.length);
	if (interaction.user.id !== userId) {
		await interaction.reply(ctx.i18n.t("permissions.denied"));
		return;
	}
	const modal = new ModalBuilder()
		.setCustomId(`${MODAL_PREFIX}:${userId}`)
		.setTitle(ctx.i18n.t("registration.dm.modalTitle"))
		.addComponents(
			row(
				new TextInputBuilder()
					.setCustomId("riot-account")
					.setLabel(ctx.i18n.t("modal.register.riotAccountLabel"))
					.setPlaceholder(ctx.i18n.t("modal.register.riotAccountPlaceholder"))
					.setStyle(TextInputStyle.Short)
					.setMaxLength(300)
					.setRequired(true)
			),
			row(
				new TextInputBuilder()
					.setCustomId("display-name")
					.setLabel(ctx.i18n.t("modal.register.nameLabel"))
					.setPlaceholder(ctx.i18n.t("modal.register.namePlaceholder"))
					.setStyle(TextInputStyle.Short)
					.setMaxLength(80)
					.setRequired(false)
			),
			row(
				new TextInputBuilder()
					.setCustomId("visibility")
					.setLabel(ctx.i18n.t("modal.register.visibilityLabel"))
					.setPlaceholder(ctx.i18n.t("modal.register.visibilityPlaceholder"))
					.setStyle(TextInputStyle.Short)
					.setValue(ctx.i18n.t("modal.register.visibilityDefault"))
					.setMaxLength(12)
					.setRequired(true)
			),
			row(
				new TextInputBuilder()
					.setCustomId("platform")
					.setLabel(ctx.i18n.t("modal.register.platformLabel"))
					.setPlaceholder(ctx.i18n.t("modal.register.platformPlaceholder"))
					.setStyle(TextInputStyle.Short)
					.setValue(ctx.config.DEFAULT_RIOT_PLATFORM_REGION)
					.setMaxLength(8)
					.setRequired(true)
			)
		);
	await interaction.showModal(modal);
}

export function isDmRegistrationModal(interaction: ModalSubmitInteraction): boolean {
	return interaction.customId.startsWith(`${MODAL_PREFIX}:`);
}

export async function handleDmRegistrationModal(interaction: ModalSubmitInteraction, ctx: InteractionContext): Promise<void> {
	await interaction.deferReply();
	const userId = interaction.customId.slice(`${MODAL_PREFIX}:`.length);
	if (interaction.user.id !== userId) {
		await interaction.editReply(ctx.i18n.t("permissions.denied"));
		return;
	}
	const guild = await ctx.client.guilds.fetch(ctx.config.DISCORD_GUILD_ID);
	const member = await guild.members.fetch(userId).catch(() => null);
	if (!member || member.user.bot) {
		await interaction.editReply(ctx.i18n.t(member?.user.bot ? "registration.botNotAllowed" : "registration.dm.guildMissing"));
		return;
	}
	const visibility = parseVisibility(interaction.fields.getTextInputValue("visibility"));
	if (!visibility) {
		await interaction.editReply(ctx.i18n.t("registration.invalidVisibility"));
		return;
	}
	const account = interaction.fields.getTextInputValue("riot-account").trim();
	const name = interaction.fields.getTextInputValue("display-name").trim() || null;
	const common = {
		guildId: guild.id,
		userId,
		actorUserId: userId,
		discordUsername: member.user.username,
		name,
		hideName: visibility === "HIDDEN",
	};
	const result = /^https?:\/\//i.test(account)
		? await ctx.registrationService.register({ ...common, opgg: account })
		: await ctx.registrationService.registerRiotId({
				...common,
				riotId: account,
				platform: interaction.fields.getTextInputValue("platform"),
			});
	await replyWithResult(interaction, result, userId, ctx);
}

async function replyWithResult(interaction: ModalSubmitInteraction, result: RegistrationResult, userId: string, ctx: InteractionContext): Promise<void> {
	if (result.kind === "duplicate-puuid") {
		const review = await requestDuplicateReview(ctx, userId, result, "DIRECT_MESSAGE");
		await interaction.editReply(
			ctx.i18n.t(
				review === "created"
					? "registration.duplicateReviewPending"
					: review === "already-pending"
						? "registration.duplicateReviewAlreadyPending"
						: "registration.duplicateReviewUnavailable"
			)
		);
		return;
	}
	if (result.kind !== "success") {
		await interaction.editReply(ctx.i18n.t(resultKey(result)));
		return;
	}
	const sync = await ctx.reconciliation.reconcile(ctx.config.DISCORD_GUILD_ID, userId);
	await interaction.editReply(
		ctx.i18n.t(
			sync.kind === "success" || sync.kind === "no-op"
				? result.visibility === "HIDDEN"
					? "registration.hiddenSuccess"
					: "registration.success"
				: "registration.discordSyncPending"
		)
	);
}

function row(input: TextInputBuilder): ActionRowBuilder<TextInputBuilder> {
	return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
}

function parseVisibility(value: string): "VISIBLE" | "HIDDEN" | null {
	const normalized = value.trim().toLocaleLowerCase("de-DE");
	if (["sichtbar", "visible", "öffentlich", "oeffentlich"].includes(normalized)) return "VISIBLE";
	if (["privat", "verborgen", "hidden"].includes(normalized)) return "HIDDEN";
	return null;
}

function resultKey(result: Exclude<RegistrationResult, { kind: "success" } | { kind: "duplicate-puuid" }>): Parameters<Localizer["t"]>[0] {
	return {
		"invalid-opgg": "registration.invalidOpggUrl",
		"invalid-riot-id": "registration.invalidRiotId",
		"invalid-platform": "registration.invalidPlatform",
		"name-required": "registration.nameRequired",
		"name-not-allowed": "registration.nameNotAllowedWhenHidden",
		"riot-not-found": "registration.riotAccountNotFound",
		"riot-unavailable": "registration.riotUnavailable",
	}[result.kind] as Parameters<Localizer["t"]>[0];
}
