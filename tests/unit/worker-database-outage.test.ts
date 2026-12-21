import { MongoNetworkError, MongoServerSelectionError } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config/schema.js";
import { CleanupWorker } from "../../src/jobs/cleanup-worker.js";
import { DatabaseConnectionMonitor } from "../../src/jobs/database-connection-monitor.js";
import { DiscordAuditLogWorker } from "../../src/jobs/discord-audit-log-worker.js";
import { DiscordOperationWorker } from "../../src/jobs/discord-operation-worker.js";
import { LeagueStatsWorker } from "../../src/jobs/league-stats-worker.js";
import { MigrationWorker } from "../../src/jobs/migration-worker.js";
import { RetentionWorker } from "../../src/jobs/retention-worker.js";
import { RiotSyncWorker } from "../../src/jobs/riot-sync-worker.js";

const LOST = "MongoDB connection lost; background workers retry until it is back";
const RESTORED = "MongoDB connection restored; background workers resumed";
const unreachable = () => new MongoServerSelectionError("connect ENETUNREACH", {} as never);

const config = {
	DISCORD_GUILD_ID: "guild-1",
	BOT_LOG_WEBHOOK_URL: `https://discord.com/api/webhooks/123456789012345678/${"x".repeat(68)}`,
	CLEANUP_ENABLED: true,
	REGISTRATION_EXPIRY_DAYS: 7,
} as AppConfig;

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const leases = { acquire: vi.fn(), release: vi.fn() };
const migrations = { running: vi.fn(), next: vi.fn(), finishIfDone: vi.fn() };
/** First database call of each job once its lease is held. */
const work = vi.fn();

function createWorkers() {
	const connection = new DatabaseConnectionMonitor(logger as never);
	const none = {} as never;
	const shared = [leases as never, logger as never, connection] as const;
	return {
		"discord-audit-log": new DiscordAuditLogWorker(config, { due: work } as never, none, ...shared),
		"discord-operations": new DiscordOperationWorker(config, { due: work } as never, none, none, ...shared),
		migration: new MigrationWorker(none, config, migrations as never, none, none, ...shared),
		cleanup: new CleanupWorker(none, config, { dueCleanup: work } as never, none, none, none, leases as never, none, logger as never, connection),
		"league-stats": new LeagueStatsWorker(config, { due: work } as never, none, none, ...shared),
		retention: new RetentionWorker({ purgeRetained: work } as never, { deleteOlderThan: vi.fn() } as never, ...shared),
		"riot-sync": new RiotSyncWorker(config, { dueRiotSync: work } as never, none, ...shared),
	};
}

type WorkerName = keyof ReturnType<typeof createWorkers>;
const names: WorkerName[] = ["discord-audit-log", "discord-operations", "migration", "cleanup", "league-stats", "retention", "riot-sync"];
const firstCall = (name: WorkerName) => (name === "migration" ? migrations.running : leases.acquire);
const warnings = () => logger.warn.mock.calls.map((call) => call.at(-1));

beforeEach(() => {
	vi.resetAllMocks();
	leases.acquire.mockResolvedValue(true);
	leases.release.mockResolvedValue(undefined);
	migrations.running.mockResolvedValue({ id: "job-1", guildId: "guild-1" });
	work.mockResolvedValue([]);
});

describe.each(names)("%s worker during a MongoDB outage", (name) => {
	it("logs one line for repeated failures of the first database call and one on recovery", async () => {
		const worker = createWorkers()[name];
		firstCall(name).mockRejectedValue(unreachable());

		for (let i = 0; i < 3; i++) await expect(worker.tick()).resolves.toBeUndefined();

		expect(firstCall(name)).toHaveBeenCalledTimes(3);
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ error: { type: "MongoServerSelectionError" } }, LOST);
		expect(logger.error).not.toHaveBeenCalled();
		expect(leases.release).not.toHaveBeenCalled();

		firstCall(name).mockResolvedValue(name === "migration" ? { id: "job-1", guildId: "guild-1" } : true);
		await worker.tick();
		await worker.tick();

		expect(warnings()).toEqual([LOST, RESTORED]);
		expect(leases.release).toHaveBeenCalledTimes(2);
		expect(leases.release).toHaveBeenCalledWith(name);
	});

	it("does not start a tick while the first database call is pending", async () => {
		const worker = createWorkers()[name];
		let fail!: (error: Error) => void;
		firstCall(name).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));

		const pending = worker.tick();
		await worker.tick();
		expect(firstCall(name)).toHaveBeenCalledTimes(1);

		fail(unreachable());
		await pending;
		await worker.tick();
		expect(firstCall(name)).toHaveBeenCalledTimes(2);
	});

	it("does not start a tick while the lease release is pending", async () => {
		const worker = createWorkers()[name];
		let finish!: () => void;
		leases.release.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));

		const pending = worker.tick();
		await vi.waitFor(() => expect(leases.release).toHaveBeenCalledTimes(1));
		await worker.tick();
		expect(leases.acquire).toHaveBeenCalledTimes(1);

		finish();
		await pending;
		await worker.tick();
		expect(leases.acquire).toHaveBeenCalledTimes(2);
	});

	it("neither works nor releases when the lease is held elsewhere", async () => {
		const worker = createWorkers()[name];
		leases.acquire.mockResolvedValue(false);

		await worker.tick();
		await worker.tick();

		expect(leases.acquire).toHaveBeenCalledTimes(2);
		expect(work).not.toHaveBeenCalled();
		expect(migrations.next).not.toHaveBeenCalled();
		expect(leases.release).not.toHaveBeenCalled();
	});

	it("survives a failing lease release", async () => {
		const worker = createWorkers()[name];
		const failure = new Error("release failed");
		leases.release.mockRejectedValueOnce(failure).mockRejectedValueOnce(new MongoNetworkError("connection closed"));

		await expect(worker.tick()).resolves.toBeUndefined();
		expect(logger.error).toHaveBeenCalledExactlyOnceWith({ err: failure, lease: name }, "Worker lease release failed");

		await expect(worker.tick()).resolves.toBeUndefined();
		await worker.tick();
		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(warnings()).toEqual([LOST, RESTORED]);
	});

	it("still logs every other error", async () => {
		const worker = createWorkers()[name];
		firstCall(name).mockRejectedValue(new Error("not authorized"));

		await worker.tick();
		await worker.tick();

		expect(logger.error).toHaveBeenCalledTimes(2);
		expect(logger.warn).not.toHaveBeenCalled();
	});
});

describe("shared outage logging", () => {
	it("logs one lost and one restored line for all workers together", async () => {
		const workers = Object.values(createWorkers());
		leases.acquire.mockRejectedValue(unreachable());
		migrations.running.mockRejectedValue(unreachable());
		await Promise.all(workers.map((worker) => worker.tick()));
		expect(warnings()).toEqual([LOST]);

		leases.acquire.mockResolvedValue(true);
		migrations.running.mockResolvedValue(undefined);
		await Promise.all(workers.map((worker) => worker.tick()));
		expect(warnings()).toEqual([LOST, RESTORED]);
	});

	it("treats an unavailable lease or a missing migration job as a working connection", async () => {
		const workers = createWorkers();
		leases.acquire.mockRejectedValueOnce(unreachable()).mockResolvedValue(false);
		await workers["discord-operations"].tick();
		await workers["discord-operations"].tick();
		expect(warnings()).toEqual([LOST, RESTORED]);

		migrations.running.mockRejectedValueOnce(unreachable()).mockResolvedValue(undefined);
		await workers.migration.tick();
		await workers.migration.tick();
		expect(warnings()).toEqual([LOST, RESTORED, LOST, RESTORED]);
	});

	it("logs one line when the connection drops in the middle of a job", async () => {
		const worker = createWorkers()["discord-operations"];
		work.mockRejectedValueOnce(new MongoNetworkError("connection closed"));
		leases.release.mockRejectedValueOnce(unreachable());

		await worker.tick();

		expect(warnings()).toEqual([LOST]);
		expect(logger.error).not.toHaveBeenCalled();
	});
});
