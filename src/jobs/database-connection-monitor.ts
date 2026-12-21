import { MongoNetworkError, MongoServerSelectionError } from "mongodb";
import type { Logger } from "pino";
import { safeErrorDetails } from "../logging/safe-error.js";
import type { WorkerLeaseRepository } from "../repositories/mongo/worker-lease-repository.js";

/** Shared by all workers so that one MongoDB outage produces one "lost" and one "restored" line. */
export class DatabaseConnectionMonitor {
	private lost = false;

	constructor(private readonly logger: Logger) {}

	/** Call after any successful database call. */
	succeeded(): void {
		if (!this.lost) return;
		this.lost = false;
		// Same level as the "lost" line, so a LOG_LEVEL that shows one shows both.
		this.logger.warn("MongoDB connection restored; background workers resumed");
	}

	/** Returns true if the error is a lost connection and therefore needs no further logging. */
	handled(error: unknown): boolean {
		if (!(error instanceof MongoNetworkError || error instanceof MongoServerSelectionError)) return false;
		if (!this.lost) {
			this.lost = true;
			this.logger.warn({ error: safeErrorDetails(error) }, "MongoDB connection lost; background workers retry until it is back");
		}
		return true;
	}

	/** Never throws. A lease that cannot be released expires on its own. */
	async release(leases: WorkerLeaseRepository, name: string): Promise<void> {
		try {
			await leases.release(name);
		} catch (error) {
			if (!this.handled(error)) this.logger.error({ err: error, lease: name }, "Worker lease release failed");
		}
	}
}
