export interface McpExecution {
	hasTool(name: string): boolean;
	call(name: string, args: Record<string, unknown>): Promise<unknown>;
}
