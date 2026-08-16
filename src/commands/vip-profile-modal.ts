import { ApplicationCommandType, ContextMenuCommandBuilder, MessageFlags, type ModalSubmitInteraction, type UserContextMenuCommandInteraction } from "discord.js";
import type { InteractionContext } from "./interaction-handler.js";
import type { Localizer } from "../localization/formatter.js";
import type { RegistrationResult } from "../services/registration-service.js";
import { operationPriorities } from "../types/domain.js";
import { requestDuplicateReview } from "./duplicate-registration-review.js";
import { registrationModal, registrationModalValues } from "./registration-modal.js";

const COMMAND_NAME_KEY = "command.contextSelfProfile.name" as const;
const MODAL_PREFIX = "vip-profile";

export function vipProfileContextCommand(i18n: Localizer): ContextMenuCommandBuilder {
	return new ContextMenuCommandBuilder().setName(i18n.t(COMMAND_NAME_KEY)).setType(ApplicationCommandType.User);
}

export function isVipProfileContextCommand(interaction: UserContextMenuCommandInteraction, i18n: Localizer): boolean {
	return interaction.commandName === i18n.t(COMMAND_NAME_KEY);
}

export async function showVipProfileModal(interaction: UserContextMenuCommandInteraction, ctx: InteractionContext): Promise<void> {
	if (interaction.guildId !== ctx.config.DISCORD_GUILD_ID || !interaction.guild) {
		await interaction.reply({ content: ctx.i18n.t("registration.notInGuild"), flags: MessageFlags.Ephemeral });
		return;
	}
	if (interaction.targetId !== interaction.user.id) {
		await interaction.reply({ content: ctx.i18n.t("registration.selfOnly"), flags: MessageFlags.Ephemeral });
		return;
	}
	const member = await interaction.guild.members.fetch(interaction.user.id);
	if (!member.roles.cache.has(ctx.config.VIP_PROFILE_EDITOR_ROLE_ID)) {
		await interaction.reply({ content: ctx.i18n.t("permissions.vipRoleRequired"), flags: MessageFlags.Ephemeral });
		return;
	}
	if (!member.manageable) {
		await interaction.reply({ content: ctx.i18n.t("permissions.memberNotManageable"), flags: MessageFlags.Ephemeral });
		return;
	}
	const current = await ctx.registrations.get(interaction.guildId, member.id);
	await interaction.showModal(
		registrationModal(`${MODAL_PREFIX}:${interaction.guildId}:${member.id}`, ctx.i18n.t("modal.selfProfile.title"), ctx.i18n, {
			account: current?.riotId,
			displayName: current?.displayName,
			visibility: current?.nameVisibility,
			platform: current?.platformRegion ?? ctx.config.DEFAULT_RIOT_PLATFORM_REGION,
		})
	);
}

export function isVipProfileModal(interaction: ModalSubmitInteraction): boolean {
	return interaction.customId.startsWith(`${MODAL_PREFIX}:`);
}

export async function handleVipProfileModal(interaction: ModalSubmitInteraction, ctx: InteractionContext): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const [, guildId, userId] = interaction.customId.split(":");
	if (!guildId || !userId || guildId !== interaction.guildId || userId !== interaction.user.id || guildId !== ctx.config.DISCORD_GUILD_ID || !interaction.guild) {
		await interaction.editReply(ctx.i18n.t("registration.selfOnly"));
		return;
	}
	const member = await interaction.guild.members.fetch(userId);
	if (!member.roles.cache.has(ctx.config.VIP_PROFILE_EDITOR_ROLE_ID)) {
		await interaction.editReply(ctx.i18n.t("permissions.vipRoleRequired"));
		return;
	}
	if (!member.manageable) {
		await interaction.editReply(ctx.i18n.t("permissions.memberNotManageable"));
		return;
	}
	const values = registrationModalValues(interaction);
	if (!values) {
		await interaction.editReply(ctx.i18n.t("registration.invalidVisibility"));
		return;
	}
	const common = {
		guildId,
		userId,
		actorUserId: userId,
		discordUsername: member.user.username,
		name: values.displayName,
		hideName: values.visibility === "HIDDEN",
		priority: operationPriorities.REGISTRATION,
	};
	const result = /^https?:\/\//i.test(values.account)
		? await ctx.registrationService.register({ ...common, opgg: values.account })
		: await ctx.registrationService.registerRiotId({ ...common, riotId: values.account, platform: values.platform });
	await replyWithResult(interaction, result, userId, ctx);
}

async function replyWithResult(interaction: ModalSubmitInteraction, result: RegistrationResult, userId: string, ctx: InteractionContext): Promise<void> {
	if (result.kind === "duplicate-puuid") {
		const review = await requestDuplicateReview(ctx, userId, result, "VIP_CONTEXT_MENU");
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
	await interaction.editReply(ctx.i18n.t(sync.kind === "success" || sync.kind === "no-op" ? "registration.selfProfileSuccess" : "registration.discordSyncPending"));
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
