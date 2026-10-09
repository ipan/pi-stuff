import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type { Api, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { routeJiraDelivery } from "./delivery-routing.ts";

export const DELIVERY_PROVIDER = "jira-delivery";
export const DELIVERY_MODEL_ID = "same-model";
const MAX_SETTINGS_BYTES = 8192;
const LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type DeliverySettings = {
	version: 1;
	target: { provider: string; id: string };
	capabilities: { name: string; thinkingLevels: ModelThinkingLevel[]; contextWindow: number; maxTokens: number; input: ("text" | "image")[] };
};

function validSettings(value: unknown): value is DeliverySettings {
	if (!value || typeof value !== "object") return false;
	const row = value as DeliverySettings;
	const text = (x: unknown) => typeof x === "string" && x.trim().length > 0 && x.length <= 256;
	const list = (x: unknown, valid: (item: unknown) => boolean) => Array.isArray(x) && x.length > 0 && x.length <= 8 && x.every(valid) && new Set(x).size === x.length;
	const positive = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
	return row.version === 1 && !!row.target && !!row.capabilities
		&& Object.keys(row).every((key) => ["version", "target", "capabilities"].includes(key))
		&& Object.keys(row.target).every((key) => ["provider", "id"].includes(key))
		&& Object.keys(row.capabilities).every((key) => ["name", "thinkingLevels", "contextWindow", "maxTokens", "input"].includes(key))
		&& text(row.target.provider) && text(row.target.id) && row.target.provider !== DELIVERY_PROVIDER
		&& text(row.capabilities.name) && positive(row.capabilities.contextWindow) && positive(row.capabilities.maxTokens)
		&& list(row.capabilities.thinkingLevels, (item) => typeof item === "string" && LEVELS.has(item))
		&& list(row.capabilities.input, (item) => item === "text" || item === "image");
}

export async function readDeliverySettings(path: string): Promise<DeliverySettings | undefined> {
	let file;
	try {
		file = await open(path, "r");
		const buffer = Buffer.alloc(MAX_SETTINGS_BYTES + 1);
		const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
		if (bytesRead > MAX_SETTINGS_BYTES) throw new Error("oversized");
		const value: unknown = JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"));
		if (!validSettings(value)) throw new Error("invalid");
		return value;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Error("Jira delivery settings could not be read. Fix or remove jira-delivery.json, then reload.");
	} finally { await file?.close(); }
}

export async function writeDeliverySettings(path: string, settings: DeliverySettings): Promise<void> {
	if (!validSettings(settings)) throw new Error("Invalid Jira delivery settings.");
	const content = JSON.stringify(settings, null, 2) + "\n";
	if (Buffer.byteLength(content) > MAX_SETTINGS_BYTES) throw new Error("Invalid Jira delivery settings.");
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		const file = await open(temporary, "wx", 0o600);
		try { await file.writeFile(content, "utf8"); } finally { await file.close(); }
		await rename(temporary, path);
	} finally { await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; }); }
}

export function registerJiraDeliveryModel(
	pi: ExtensionAPI,
	settings: DeliverySettings,
	dependencies: { hasPending(id: string): boolean; onDelivery(id: string): void },
): void {
	if (!validSettings(settings)) throw new Error("Invalid Jira delivery settings.");
	pi.registerVirtualModel({
		provider: DELIVERY_PROVIDER, id: DELIVERY_MODEL_ID,
		name: `Jira delivery · ${settings.capabilities.name}`,
		thinkingLevels: settings.capabilities.thinkingLevels,
		contextWindow: settings.capabilities.contextWindow, maxTokens: settings.capabilities.maxTokens, input: settings.capabilities.input,
		route: (request, ctx) => {
			const physical = ctx.modelRegistry.find(settings.target.provider, settings.target.id);
			if (!physical) throw new Error("The Jira delivery physical model is unavailable. Select a physical model and run /jira-delivery enable again.");
			if (physical.api === ("pi-virtual" as Api)) throw new Error("Jira delivery requires a physical model, not another virtual model.");
			return routeJiraDelivery(request, physical, dependencies.hasPending, dependencies.onDelivery);
		},
	});
}
