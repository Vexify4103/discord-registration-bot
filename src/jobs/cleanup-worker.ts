import type { Client } from "discord.js";
import type { Logger } from "pino";
import type { AppConfig } from "../config/schema.js";
import { DiscordMemberMutationQueue } from "../queues/discord-member-mutation-queue.js";
import { RegistrationRepository } from "../repositories/mongo/registration-repository.js";
import { PermissionService } from "../services/permission-service.js";
import { Localizer } from "../localization/formatter.js";
import { WorkerLeaseRepository } from "../repositories/mongo/worker-lease-repository.js";
import { AuditRepository } from "../repositories/mongo/audit-repository.js";
import { DatabaseConnectionMonitor } from "./database-connection-monitor.js";

export class CleanupWorker {
	private timer?: NodeJS.Timeout;
	private running = false;
	constructor(
		private readonly client: Client,
		private readonly config: AppConfig,
		private readonly registrations: RegistrationRepository,
		private readonly permissions: PermissionService,
		private readonly queue: DiscordMemberMutationQueue,
		private readonly i18n: Localizer,
		private readonly leases: WorkerLeaseRepository,
		private readonly audits: AuditRepository,
		private readonly logger: Logger,
		private readonly connection = new DatabaseConnectionMonitor(logger)
	) {}
	start(): void {
		if (!this.config.CLEANUP_ENABLED) {
			this.logger.info("Automatic unregistered-member cleanup is disabled");
			return;
		}
		this.timer = setInterval(() => void this.tick(), this.config.REGISTRATION_CLEANUP_INTERVAL_MINUTES * 60_000);
		void this.tick();
	}
	stop(): void {
		if (this.timer) clearInterval(this.timer);
	}
	async tick(): Promise<void> {
		if (!this.config.CLEANUP_ENABLED || this.running) return;
		this.running = true;
		let leased = false;
		try {
			leased = await this.leases.acquire("cleanup", 10 * 60_000);
			this.connection.succeeded();
			if (!leased) return;
			const cutoff = Date.now() - this.config.REGISTRATION_EXPIRY_DAYS * 86_400_000;
			for (const row of await this.registrations.dueCleanup(cutoff))
				await this.queue.run(`${row.guildId}:${row.userId}`, 70, async () => {
					const current = await this.registrations.get(row.guildId, row.userId);
					if (!current || current.status !== "UNREGISTERED" || current.stateVersion !== row.stateVersion || (await this.registrations.hasActiveAttempt(row.guildId, row.userId)))
						return;
					const guild = await this.client.guilds.fetch(row.guildId);
					let member;
					try {
						member = await guild.members.fetch(row.userId);
					} catch {
						return;
					}
					if (member.user.bot || member.id === guild.ownerId || this.permissions.isExempt(member) || !member.manageable) return;
					const final = await this.registrations.get(row.guildId, row.userId);
					if (!final || final.status !== "UNREGISTERED" || final.stateVersion !== row.stateVersion || (await this.registrations.hasActiveAttempt(row.guildId, row.userId)))
						return;
					await this.audits.create({
						guildId: row.guildId,
						targetUserId: row.userId,
						action: "CLEANUP_KICK_ATTEMPTED",
						result: "STARTED",
					});
					if (this.config.SEND_DM_BEFORE_KICK)
						try {
							await member.send(this.i18n.t("cleanup.removalDm"));
						} catch (error) {
							this.logger.info({ err: error, userId: row.userId }, "Cleanup DM failed");
						}
					const afterDm = await this.registrations.get(row.guildId, row.userId);
					if (!afterDm || afterDm.status !== "UNREGISTERED" || afterDm.stateVersion !== row.stateVersion || (await this.registrations.hasActiveAttempt(row.guildId, row.userId)))
						return;
					try {
						await member.kick(this.i18n.t("cleanup.removalReason"));
						await this.registrations.markLeft(row.guildId, row.userId);
						await this.audits.create({
							guildId: row.guildId,
							targetUserId: row.userId,
							action: "CLEANUP_KICK_SUCCEEDED",
							result: "SUCCESS",
						});
					} catch (error) {
						await this.audits.create({
							guildId: row.guildId,
							targetUserId: row.userId,
							action: "CLEANUP_KICK_FAILED",
							result: "FAILED",
							metadata: { errorCode: "DISCORD_KICK_FAILED" },
						});
						throw error;
					}
				});
		} catch (error) {
			if (!this.connection.handled(error)) this.logger.error({ err: error }, "Cleanup worker failed");
		} finally {
			if (leased) await this.connection.release(this.leases, "cleanup");
			this.running = false;
		}
	}
}
