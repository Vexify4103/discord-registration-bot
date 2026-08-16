import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors, EmbedBuilder, type ButtonInteraction, type Message, type ModalSubmitInteraction } from "discord.js";
import type { Logger } from "pino";
import type { InteractionContext } from "./interaction-handler.js";
import type { Localizer } from "../localization/formatter.js";
import type { RegistrationResult } from "../services/registration-service.js";
import { requestDuplicateReview } from "./duplicate-registration-review.js";
import { registrationModal, registrationModalValues } from "./registration-modal.js";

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
	const current = await ctx.registrations.get(ctx.config.DISCORD_GUILD_ID, userId);
	const modal = registrationModal(`${MODAL_PREFIX}:${userId}`, ctx.i18n.t("registration.dm.modalTitle"), ctx.i18n, {
		account: current?.riotId,
		displayName: current?.displayName,
		visibility: current?.nameVisibility,
		platform: current?.platformRegion ?? ctx.config.DEFAULT_RIOT_PLATFORM_REGION,
	});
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
	const values = registrationModalValues(interaction);
	if (!values) {
		await interaction.editReply(ctx.i18n.t("registration.invalidVisibility"));
		return;
	}
	const common = {
		guildId: guild.id,
		userId,
		actorUserId: userId,
		discordUsername: member.user.username,
		name: values.displayName,
		hideName: values.visibility === "HIDDEN",
	};
	const result = /^https?:\/\//i.test(values.account)
		? await ctx.registrationService.register({ ...common, opgg: values.account })
		: await ctx.registrationService.registerRiotId({
				...common,
				riotId: values.account,
				platform: values.platform,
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
