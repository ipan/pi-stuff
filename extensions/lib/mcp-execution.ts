import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";

export interface McpExecution {
	readonly context: ExtensionToolContext;
	assertActive(): void;
	hasTool(name: string): boolean;
	call(name: string, args: Record<string, unknown>): Promise<unknown>;
}
