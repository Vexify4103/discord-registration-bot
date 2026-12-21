import type { Logger } from "pino";
import { AuditRepository } from "../repositories/mongo/audit-repository.js";
import { RegistrationRepository } from "../repositories/mongo/registration-repository.js";
import { WorkerLeaseRepository } from "../repositories/mongo/worker-lease-repository.js";
import { DatabaseConnectionMonitor } from "./database-connection-monitor.js";

export class RetentionWorker {
	private timer?: NodeJS.Timeout;
	private running = false;
	constructor(
		private readonly registrations: RegistrationRepository,
		private readonly audits: AuditRepository,
		private readonly leases: WorkerLeaseRepository,
		private readonly logger: Logger,
		private readonly connection = new DatabaseConnectionMonitor(logger)
	) {}
	start(): void {
		this.timer = setInterval(() => void this.tick(), 60 * 60_000);
		void this.tick();
	}
	stop(): void {
		if (this.timer) clearInterval(this.timer);
	}
	async tick(): Promise<void> {
		if (this.running) return;
		this.running = true;
		let leased = false;
		try {
			leased = await this.leases.acquire("retention", 60_000);
			this.connection.succeeded();
			if (!leased) return;
			const purged = await this.registrations.purgeRetained();
			const audits = await this.audits.deleteOlderThan(Date.now() - 180 * 86_400_000);
			if (purged || audits) this.logger.info({ retainedRowsPurged: purged, auditRowsPurged: audits }, "Retention cleanup completed");
		} catch (error) {
			if (!this.connection.handled(error)) this.logger.error({ err: error }, "Retention worker failed");
		} finally {
			if (leased) await this.connection.release(this.leases, "retention");
			this.running = false;
		}
	}
}
