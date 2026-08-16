import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors, EmbedBuilder, MessageFlags, PermissionFlagsBits, type ButtonInteraction, type Client } from "discord.js";
import type { Logger } from "pino";
import type { AppConfig } from "../config/schema.js";
import type { MemberReconciliationService } from "../integrations/discord/member-reconciliation-service.js";
import type { Localizer } from "../localization/formatter.js";
import type { AuditRepository } from "../repositories/mongo/audit-repository.js";
import type { DuplicateLinkRequestRepository } from "../repositories/mongo/duplicate-link-request-repository.js";
import type { RegistrationRepository } from "../repositories/mongo/registration-repository.js";
import type { RegistrationResult } from "../services/registration-service.js";
import { operationPriorities, type DuplicateLinkRequest } from "../types/domain.js";

const BUTTON_PREFIX = "duplicate-link";

export interface DuplicateReviewContext {
	client: Client;
	config: AppConfig;
	i18n: Localizer;
	logger: Logger;
	duplicateLinks: DuplicateLinkRequestRepository;
	registrations: RegistrationRepository;
	reconciliation: MemberReconciliationService;
	audits?: AuditRepository;
}

export async function requestDuplicateReview(
	ctx: DuplicateReviewContext,
	requesterUserId: string,
	result: Extract<RegistrationResult, { kind: "duplicate-puuid" }>,
	source: DuplicateLinkRequest["source"]
): Promise<"created" | "already-pending" | "unavailable"> {
	const channelId = ctx.config.REGISTRATION_REVIEW_CHANNEL_ID;
	const roleId = ctx.config.REGISTRATION_REVIEW_ROLE_ID;
	if (!channelId || !roleId) return "unavailable";
	const { request, created } = await ctx.duplicateLinks.createOrGet({
		guildId: ctx.config.DISCORD_GUILD_ID,
		requesterUserId,
		conflictingUserId: result.conflictingUserId,
		discordUsernameSnapshot: result.candidate.discordUsernameSnapshot,
		displayName: result.candidate.displayName,
		nameVisibility: result.candidate.nameVisibility,
		identity: result.candidate.identity,
		source,
	});
	if (!created && request.reviewMessageId) return "already-pending";
	try {
		const channel = await ctx.client.channels.fetch(channelId);
		if (!channel?.isSendable()) return "unavailable";
		const message = await channel.send({
			content: `<@&${roleId}>`,
			embeds: [reviewEmbed(request, ctx.i18n)],
			components: [reviewButtons(request.id, ctx.i18n)],
			allowedMentions: { roles: [roleId], users: [] },
		});
		await ctx.duplicateLinks.attachMessage(request.id, channel.id, message.id);
		await ctx.audits?.create({
			guildId: request.guildId,
			targetUserId: requesterUserId,
			action: "DUPLICATE_LINK_REQUESTED",
			result: "PENDING",
			metadata: { requestId: request.id, source },
		});
		return "created";
	} catch (error) {
		ctx.logger.error({ err: error, requestId: request.id, channelId }, "Duplicate registration review message could not be sent");
		return "unavailable";
	}
}

export function isDuplicateReviewButton(interaction: ButtonInteraction): boolean {
	return interaction.customId.startsWith(`${BUTTON_PREFIX}:`);
}

export async function handleDuplicateReviewButton(interaction: ButtonInteraction, ctx: DuplicateReviewContext): Promise<void> {
	const [, action, requestId] = interaction.customId.split(":");
	if (!requestId || (action !== "approve" && action !== "deny")) {
		await interaction.reply({ content: ctx.i18n.t("common.unexpectedError"), flags: MessageFlags.Ephemeral });
		return;
	}
	const guild = await ctx.client.guilds.fetch(ctx.config.DISCORD_GUILD_ID);
	const reviewer = await guild.members.fetch(interaction.user.id);
	const allowed = reviewer.permissions.has(PermissionFlagsBits.Administrator) || reviewer.roles.cache.has(ctx.config.REGISTRATION_REVIEW_ROLE_ID ?? "");
	if (!allowed) {
		await interaction.reply({ content: ctx.i18n.t("permissions.denied"), flags: MessageFlags.Ephemeral });
		return;
	}
	await interaction.deferUpdate();
	const request = await ctx.duplicateLinks.claim(requestId, reviewer.id);
	if (!request) {
		await interaction.editReply({
			content: null,
			embeds: [stateEmbed("expired", ctx.i18n)],
			components: [],
		});
		return;
	}
	if (action === "deny") {
		await ctx.duplicateLinks.finish(request.id, "DENIED", reviewer.id);
		await ctx.audits?.create({
			guildId: request.guildId,
			targetUserId: request.requesterUserId,
			actorUserId: reviewer.id,
			action: "DUPLICATE_LINK_DENIED",
			result: "SUCCESS",
			metadata: { requestId: request.id },
		});
		await interaction.editReply({ content: null, embeds: [stateEmbed("denied", ctx.i18n, reviewer.id)], components: [] });
		await notifyRequester(ctx, request.requesterUserId, "registration.duplicateReviewDeniedUser");
		return;
	}
	try {
		const requester = await guild.members.fetch(request.requesterUserId);
		await ctx.registrations.saveRegistered({
			guildId: request.guildId,
			userId: request.requesterUserId,
			actorUserId: reviewer.id,
			discordUsername: requester.user.username,
			displayName: request.displayName,
			nameVisibility: request.nameVisibility,
			identity: request.identity,
			overrideDuplicate: true,
			overrideAuthorized: true,
			priority: operationPriorities.REGISTRATION,
		});
		const sync = await ctx.reconciliation.reconcile(request.guildId, request.requesterUserId);
		await ctx.duplicateLinks.finish(request.id, "APPROVED", reviewer.id);
		await ctx.audits?.create({
			guildId: request.guildId,
			targetUserId: request.requesterUserId,
			actorUserId: reviewer.id,
			action: "DUPLICATE_LINK_APPROVED",
			result: sync.kind === "success" || sync.kind === "no-op" ? "SUCCESS" : "PENDING",
			metadata: { requestId: request.id },
		});
		await interaction.editReply({ content: null, embeds: [stateEmbed("approved", ctx.i18n, reviewer.id)], components: [] });
		await notifyRequester(
			ctx,
			request.requesterUserId,
			sync.kind === "success" || sync.kind === "no-op" ? "registration.duplicateReviewApprovedUser" : "registration.discordSyncPending"
		);
	} catch (error) {
		await ctx.duplicateLinks.finish(request.id, "FAILED", reviewer.id);
		ctx.logger.error({ err: error, requestId: request.id, userId: request.requesterUserId }, "Duplicate registration approval failed");
		await interaction.editReply({ content: null, embeds: [stateEmbed("failed", ctx.i18n)], components: [] });
	}
}

function reviewEmbed(request: DuplicateLinkRequest, i18n: Localizer): EmbedBuilder {
	return new EmbedBuilder()
		.setColor(Colors.Orange)
		.setTitle(i18n.t("registration.review.title"))
		.setDescription(i18n.t("registration.review.description"))
		.addFields(
			{ name: i18n.t("registration.review.requester"), value: `<@${request.requesterUserId}>`, inline: true },
			{
				name: i18n.t("registration.review.currentOwner"),
				value: request.conflictingUserId ? `<@${request.conflictingUserId}>` : i18n.t("registration.review.unknownOwner"),
				inline: true,
			},
			{ name: i18n.t("registration.review.riotId"), value: escapeMarkdown(request.identity.riotId), inline: false },
			{ name: i18n.t("registration.review.visibility"), value: i18n.t(request.nameVisibility === "HIDDEN" ? "visibility.hidden" : "visibility.visible"), inline: true },
			{
				name: i18n.t("registration.review.source"),
				value: i18n.t(
					request.source === "DIRECT_MESSAGE"
						? "registration.review.sourceDm"
						: request.source === "VIP_CONTEXT_MENU"
							? "registration.review.sourceVip"
							: "registration.review.sourceGuild"
				),
				inline: true,
			}
		)
		.setFooter({ text: i18n.t("registration.review.footer") })
		.setTimestamp(request.createdAt);
}

function reviewButtons(requestId: string, i18n: Localizer): ActionRowBuilder<ButtonBuilder> {
	return new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}:approve:${requestId}`).setLabel(i18n.t("registration.review.approveButton")).setStyle(ButtonStyle.Success),
		new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}:deny:${requestId}`).setLabel(i18n.t("registration.review.denyButton")).setStyle(ButtonStyle.Danger)
	);
}

function stateEmbed(state: "approved" | "denied" | "expired" | "failed", i18n: Localizer, reviewerId?: string): EmbedBuilder {
	const color = state === "approved" ? Colors.Green : state === "denied" ? Colors.Red : Colors.Grey;
	const key = `registration.review.${state}` as const;
	const embed = new EmbedBuilder().setColor(color).setTitle(i18n.t(key));
	if (reviewerId) embed.setDescription(i18n.t("registration.review.reviewedBy", { reviewer: reviewerId }).replace(reviewerId, `<@${reviewerId}>`));
	return embed.setTimestamp();
}

async function notifyRequester(ctx: DuplicateReviewContext, userId: string, key: Parameters<Localizer["t"]>[0]): Promise<void> {
	try {
		const user = await ctx.client.users.fetch(userId);
		await user.send({ embeds: [new EmbedBuilder().setColor(Colors.Blurple).setTitle(ctx.i18n.t(key)).setTimestamp()] });
	} catch (error) {
		ctx.logger.info({ err: error, userId }, "Duplicate registration result DM could not be delivered");
	}
}

function escapeMarkdown(value: string): string {
	return value.replace(/([\\`*_{}\[\]()<>#+\-.!|])/g, "\\$1").slice(0, 1024);
}
