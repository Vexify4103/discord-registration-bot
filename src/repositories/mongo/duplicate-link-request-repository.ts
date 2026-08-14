import { mongoCollections, type MongoDatabaseContext } from "../../database/mongo-client.js";
import type { DuplicateLinkRequest, NameVisibility, RegistrationIdentity } from "../../types/domain.js";
import { isDuplicateKey, withoutMongoId } from "./helpers.js";

const REQUEST_LIFETIME_MS = 24 * 60 * 60_000;

export interface CreateDuplicateLinkRequestInput {
	guildId: string;
	requesterUserId: string;
	conflictingUserId: string | null;
	discordUsernameSnapshot: string;
	displayName: string | null;
	nameVisibility: NameVisibility;
	identity: RegistrationIdentity;
	source: DuplicateLinkRequest["source"];
}

export class DuplicateLinkRequestRepository {
	constructor(private readonly database: MongoDatabaseContext) {}

	async createOrGet(input: CreateDuplicateLinkRequestInput, now = Date.now()): Promise<{ request: DuplicateLinkRequest; created: boolean }> {
		const pendingKey = this.pendingKey(input.guildId, input.requesterUserId, input.identity.puuid);
		const collection = this.database.collection<DuplicateLinkRequest>(mongoCollections.duplicateLinkRequests);
		const existing = await collection.findOne({ pendingKey, status: "PENDING", expiresAt: { $gt: now } });
		if (existing) return { request: withoutMongoId(existing)!, created: false };
		await collection.updateMany({ pendingKey, $or: [{ status: { $ne: "PENDING" } }, { expiresAt: { $lte: now } }] }, { $set: { pendingKey: null, status: "FAILED" } });
		const expiresAt = now + REQUEST_LIFETIME_MS;
		const request: DuplicateLinkRequest = {
			id: crypto.randomUUID(),
			pendingKey,
			...input,
			status: "PENDING",
			reviewChannelId: null,
			reviewMessageId: null,
			reviewedByUserId: null,
			reviewedAt: null,
			createdAt: now,
			expiresAt,
			expiresAtDate: new Date(expiresAt),
		};
		try {
			await collection.insertOne(request);
			return { request, created: true };
		} catch (error) {
			if (!isDuplicateKey(error)) throw error;
			const concurrent = await collection.findOne({ pendingKey, status: "PENDING", expiresAt: { $gt: now } });
			if (!concurrent) throw error;
			return { request: withoutMongoId(concurrent)!, created: false };
		}
	}

	async get(id: string): Promise<DuplicateLinkRequest | undefined> {
		return withoutMongoId(await this.database.collection<DuplicateLinkRequest>(mongoCollections.duplicateLinkRequests).findOne({ id }));
	}

	async attachMessage(id: string, channelId: string, messageId: string): Promise<void> {
		await this.database
			.collection<DuplicateLinkRequest>(mongoCollections.duplicateLinkRequests)
			.updateOne({ id, status: "PENDING" }, { $set: { reviewChannelId: channelId, reviewMessageId: messageId } });
	}

	async claim(id: string, reviewerUserId: string, now = Date.now()): Promise<DuplicateLinkRequest | undefined> {
		const result = await this.database
			.collection<DuplicateLinkRequest>(mongoCollections.duplicateLinkRequests)
			.findOneAndUpdate(
				{ id, status: "PENDING", expiresAt: { $gt: now } },
				{ $set: { status: "PROCESSING", reviewedByUserId: reviewerUserId, reviewedAt: now, pendingKey: null } },
				{ returnDocument: "after" }
			);
		return withoutMongoId(result);
	}

	async finish(id: string, status: "APPROVED" | "DENIED" | "FAILED", reviewerUserId: string, now = Date.now()): Promise<void> {
		await this.database
			.collection<DuplicateLinkRequest>(mongoCollections.duplicateLinkRequests)
			.updateOne({ id, status: "PROCESSING", reviewedByUserId: reviewerUserId }, { $set: { status, reviewedAt: now, pendingKey: null } });
	}

	private pendingKey(guildId: string, userId: string, puuid: string): string {
		return `${guildId}:${userId}:${puuid}`;
	}
}
