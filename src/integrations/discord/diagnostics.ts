import { DiscordAPIError, GatewayIntentBits, PermissionFlagsBits, type Client, type Guild } from "discord.js";
import type { AppConfig } from "../../config/schema.js";
import { Localizer } from "../../localization/formatter.js";
import { parseDiscordWebhookUrl } from "../../utils/discord-webhook.js";

export interface DiagnosticResult {
	errors: string[];
	warnings: string[];
}

export async function diagnoseGuild(client: Client, guild: Guild, config: AppConfig, i18n: Localizer): Promise<DiagnosticResult> {
	const errors: string[] = [];
	const warnings: string[] = [];
	if (config.BOT_LOG_WEBHOOK_URL) {
		const credentials = parseDiscordWebhookUrl(config.BOT_LOG_WEBHOOK_URL);
		if (!credentials) errors.push(i18n.t("permissions.logWebhookInvalid"));
		else
			try {
				const webhook = await client.fetchWebhook(credentials.id, credentials.token);
				if (webhook.guildId !== guild.id) errors.push(i18n.t("permissions.logWebhookInvalid"));
			} catch (error) {
				if (error instanceof DiscordAPIError && [401, 403, 404].includes(error.status)) errors.push(i18n.t("permissions.logWebhookInvalid"));
				else warnings.push(i18n.t("permissions.logWebhookUnavailable"));
			}
	}
	const named = guild.roles.cache.get(config.VERIFIED_NAMED_ROLE_ID);
	const privateRole = guild.roles.cache.get(config.VERIFIED_PRIVATE_ROLE_ID);
	const unregistered = guild.roles.cache.get(config.UNREGISTERED_ROLE_ID);
	for (const [label, role] of [
		["Verifiziert", named],
		["Verifiziert | Privat", privateRole],
		["Unregistriert", unregistered],
	] as const) {
		if (!role) errors.push(i18n.t("permissions.roleMissing", { role: label }));
	}
	const me = guild.members.me ?? (await guild.members.fetchMe());
	const vipProfileRole = guild.roles.cache.get(config.VIP_PROFILE_EDITOR_ROLE_ID);
	if (!vipProfileRole) errors.push(i18n.t("permissions.vipProfileRoleMissing"));
	else if (me.roles.highest.comparePositionTo(vipProfileRole) <= 0) errors.push(i18n.t("permissions.vipProfileRoleOrder", { role: vipProfileRole.name }));
	if (!config.REGISTRATION_REVIEW_CHANNEL_ID || !config.REGISTRATION_REVIEW_ROLE_ID) warnings.push(i18n.t("permissions.reviewNotConfigured"));
	else {
		const reviewRole = guild.roles.cache.get(config.REGISTRATION_REVIEW_ROLE_ID);
		if (!reviewRole) errors.push(i18n.t("permissions.reviewRoleMissing"));
		const reviewChannel = await guild.channels.fetch(config.REGISTRATION_REVIEW_CHANNEL_ID).catch(() => null);
		if (!reviewChannel) errors.push(i18n.t("permissions.reviewChannelMissing"));
		else if (!reviewChannel.isSendable() || !reviewChannel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
			errors.push(i18n.t("permissions.reviewChannelUnavailable"));
		if (reviewRole && !reviewRole.mentionable && !reviewChannel?.permissionsFor(me)?.has(PermissionFlagsBits.MentionEveryone))
			warnings.push(i18n.t("permissions.reviewRoleNotMentionable"));
	}
	if (!client.options.intents.has(GatewayIntentBits.GuildMembers)) errors.push(i18n.t("permissions.intentMissing"));
	const required = [
		PermissionFlagsBits.ViewChannel,
		PermissionFlagsBits.SendMessages,
		PermissionFlagsBits.ManageNicknames,
		PermissionFlagsBits.ManageRoles,
		PermissionFlagsBits.KickMembers,
	];
	if (!me.permissions.has(required)) errors.push(i18n.t("permissions.denied"));
	if (!me.permissions.has(PermissionFlagsBits.ViewAuditLog)) errors.push(i18n.t("permissions.missingViewAuditLog"));
	if (named && privateRole && unregistered) {
		if (me.roles.highest.comparePositionTo(named) <= 0 || me.roles.highest.comparePositionTo(privateRole) <= 0 || me.roles.highest.comparePositionTo(unregistered) <= 0)
			errors.push(
				i18n.t("permissions.roleOrder", {
					detail: "Die Bot-Rolle muss über allen Registrierungsrollen liegen.",
				})
			);
		if (!(named.position > privateRole.position && privateRole.position > unregistered.position))
			errors.push(
				i18n.t("permissions.roleOrder", {
					detail: "Verifiziert muss über Verifiziert | Privat und diese Rolle über Unregistriert liegen.",
				})
			);
		if (!named.hoist) warnings.push(i18n.t("permissions.roleHoist", { role: named.name }));
		if (!privateRole.hoist) warnings.push(i18n.t("permissions.roleHoist", { role: privateRole.name }));
		if (unregistered.hoist) warnings.push(i18n.t("permissions.roleHoist", { role: unregistered.name }));
		for (const role of [named, privateRole])
			if (role.mentionable !== config.VERIFIED_ROLES_MENTIONABLE) warnings.push(i18n.t("permissions.roleMentionable", { role: role.name }));
		for (const role of [named, privateRole, unregistered])
			if (role.permissions.has(PermissionFlagsBits.Administrator)) errors.push(i18n.t("permissions.roleAdministrator", { role: role.name }));
		for (const staffRoleId of config.STAFF_ROLE_IDS) {
			const staffRole = guild.roles.cache.get(staffRoleId);
			if (!staffRole) {
				errors.push(i18n.t("permissions.roleMissing", { role: `Staff (${staffRoleId})` }));
				continue;
			}
			if (staffRole.position <= named.position)
				warnings.push(
					i18n.t("permissions.roleOrder", {
						detail: `Die Staff-Rolle „${staffRole.name}“ sollte über „${named.name}“ liegen.`,
					})
				);
			if (me.roles.highest.comparePositionTo(staffRole) <= 0)
				warnings.push(
					i18n.t("permissions.roleOrder", {
						detail: `Mitglieder der Staff-Rolle „${staffRole.name}“ sind für den Bot möglicherweise nicht verwaltbar.`,
					})
				);
		}
	}
	if (config.RANK_ROLE_SYNC_ENABLED) {
		for (const [tier, roleId] of Object.entries({
			Unranked: config.RANK_ROLE_UNRANKED_ID,
			Eisen: config.RANK_ROLE_IRON_ID,
			Bronze: config.RANK_ROLE_BRONZE_ID,
			Silber: config.RANK_ROLE_SILVER_ID,
			Gold: config.RANK_ROLE_GOLD_ID,
			Platin: config.RANK_ROLE_PLATINUM_ID,
			Smaragd: config.RANK_ROLE_EMERALD_ID,
			Diamant: config.RANK_ROLE_DIAMOND_ID,
			Meister: config.RANK_ROLE_MASTER_ID,
			Großmeister: config.RANK_ROLE_GRANDMASTER_ID,
			Herausforderer: config.RANK_ROLE_CHALLENGER_ID,
		})) {
			const role = roleId ? guild.roles.cache.get(roleId) : undefined;
			if (!role) {
				errors.push(i18n.t("permissions.roleMissing", { role: `Rangrolle ${tier}` }));
				continue;
			}
			if (me.roles.highest.comparePositionTo(role) <= 0)
				errors.push(i18n.t("permissions.roleOrder", { detail: `Die Bot-Rolle muss über der Rangrolle „${role.name}“ liegen.` }));
			if (role.permissions.has(PermissionFlagsBits.Administrator)) errors.push(i18n.t("permissions.roleAdministrator", { role: role.name }));
		}
	}
	return { errors, warnings };
}
