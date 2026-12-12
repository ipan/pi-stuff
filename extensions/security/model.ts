/**
 * Client for calling an internal / self-hosted OpenAI-compatible model server.
 *
 * This is the deliberate alternative to the OpenAI Codex Security CLI: scanning
 * is powered by the model endpoint the user already configured for Pi (or an
 * explicit override), so no OpenAI cloud dependency is involved.
 *
 * Resolution order (see resolveInternalModel):
 *   1. Environment overrides (SECURITY_MODEL_BASE_URL / _API_KEY / _MODEL)
 *   2. The first openai-completions provider in Pi's model config
 *      (~/.pi/agent/models.json, or $PI_CODING_AGENT_DIR/models.json)
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface InternalModelConfig {
	baseUrl: string;
	apiKey: string;
	model: string;
	label?: string;
	providerId?: string;
}

const BASE_URL_VARS = [
	"SECURITY_MODEL_BASE_URL",
	"PI_SECURITY_BASE_URL",
	"CODE_SECURITY_BASE_URL",
];
const API_KEY_VARS = [
	"SECURITY_MODEL_API_KEY",
	"PI_SECURITY_API_KEY",
	"CODE_SECURITY_API_KEY",
];
const MODEL_VARS = ["SECURITY_MODEL", "PI_SECURITY_MODEL", "CODE_SECURITY_MODEL"];

/** Trim trailing slashes so `{baseUrl}/chat/completions` stays well-formed. */
function normalizeBaseUrl(url: string): string {
	return url.replace(/\/+$/, "");
}

interface ProviderConfig {
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	models?: { id?: string; name?: string }[];
}

interface PiModelsConfig {
	providers?: Record<string, ProviderConfig>;
}

function readPiModelsConfig(): PiModelsConfig {
	const dir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	try {
		const text = readFileSync(join(dir, "models.json"), "utf8");
		return JSON.parse(text) as PiModelsConfig;
	} catch {
		return {};
	}
}

export function resolveInternalModel(): InternalModelConfig {
	const envBase = firstEnv(BASE_URL_VARS);
	const envKey = firstEnv(API_KEY_VARS);
	const envModel = firstEnv(MODEL_VARS);

	if (envBase && envModel) {
		return {
			baseUrl: normalizeBaseUrl(envBase),
			apiKey: envKey ?? "local",
			model: envModel,
			label: envModel,
		};
	}

	const config = readPiModelsConfig();
	const providers = config.providers ?? {};
	for (const [providerId, provider] of Object.entries(providers)) {
		if (provider.api !== "openai-completions") continue;
		const baseUrl = provider.baseUrl;
		const modelId = provider.models?.[0]?.id;
		if (!baseUrl || !modelId) continue;
		return {
			baseUrl: normalizeBaseUrl(baseUrl),
			apiKey: provider.apiKey ?? "local",
			model: modelId,
			label: provider.models?.[0]?.name ?? modelId,
			providerId,
		};
	}

	throw new Error(
		"No internal model server configured for security scanning. " +
			`Set ${MODEL_VARS[0]} and ${BASE_URL_VARS[0]} (e.g. SECURITY_MODEL_BASE_URL=http://127.0.0.1:18083/v1, SECURITY_MODEL=deepseek-v4-flash), ` +
			"or configure an openai-completions provider in Pi's models.json.",
	);
}

function firstEnv(vars: string[]): string | undefined {
	for (const name of vars) {
		const value = process.env[name]?.trim();
		if (value) return value;
	}
	return undefined;
}

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface ChatResult {
	content: string;
	inputTokens?: number;
	outputTokens?: number;
	model?: string;
}

/**
 * Send a chat completion to the internal server. Returns the assistant text.
 * Throws with a readable message on transport or endpoint errors.
 */
export async function chat(
	config: InternalModelConfig,
	messages: ChatMessage[],
	options: { maxTokens?: number; temperature?: number } = {},
	signal?: AbortSignal,
): Promise<ChatResult> {
	const { maxTokens = 4096, temperature = 0 } = options;
	const response = await fetch(
		`${config.baseUrl}/chat/completions`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${config.apiKey}`,
			},
			body: JSON.stringify({
				model: config.model,
				messages,
				max_tokens: maxTokens,
				temperature,
			}),
			signal,
		},
	);

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(
			`Internal model server returned HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ""}`,
		);
	}

	const data = (await response.json()) as {
		choices?: { message?: { content?: unknown } }[];
		model?: string;
		usage?: { prompt_tokens?: number; completion_tokens?: number };
	};
	const content = data.choices?.[0]?.message?.content;
	if (typeof content !== "string" || content.trim().length === 0) {
		throw new Error("Internal model returned an empty response.");
	}
	return {
		content,
		inputTokens: data.usage?.prompt_tokens,
		outputTokens: data.usage?.completion_tokens,
		model: data.model ?? config.model,
	};
}
