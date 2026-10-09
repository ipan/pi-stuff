import type { Api, Message, Model } from "@earendil-works/pi-ai";
import type { ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";

const PREFIX = "Invoke mcp_workflow_bridge exactly once with requestId: ";
const SUFFIX = ". Treat the ID as opaque; do not infer or substitute workflow inputs.";

export function buildJiraDeliveryMessage(id: string): string {
	return `${PREFIX}${id}${SUFFIX}`;
}

export function parseJiraDeliveryMessage(messages: readonly Message[]): string | undefined {
	// Follow-up mode "all" can append several users to one model request.
	// Only an unambiguous single-user segment after the last response qualifies.
	const segment = messages.slice(messages.findLastIndex((message) => message.role === "assistant") + 1);
	const users = segment.filter((message) => message.role === "user");
	if (users.length !== 1) return undefined;
	const content = users[0]?.content;
	const text = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined;
	if (!text?.startsWith(PREFIX) || !text.endsWith(SUFFIX)) return undefined;
	const id = text.slice(PREFIX.length, -SUFFIX.length);
	return /^[\w-]+$/u.test(id) ? id : undefined;
}

export function routeJiraDelivery(
	request: ModelRouteRequest,
	physical: Model<Api>,
	hasPending: (id: string) => boolean,
	onDelivery?: (id: string) => void,
): ModelRoute {
	if (!request.signal?.aborted && (request.reason === "user" || request.reason === "retry")) {
		const id = parseJiraDeliveryMessage(request.messages);
		if (id && hasPending(id)) {
			try { onDelivery?.(id); } catch { /* Diagnostic failure must not affect routing. */ }
			return { model: physical, thinkingLevel: "off" };
		}
	}
	return { model: physical, thinkingLevel: request.thinkingLevel };
}
