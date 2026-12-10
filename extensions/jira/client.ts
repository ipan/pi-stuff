import type { McpExecution } from "../lib/mcp-execution.ts";

export { type McpExecution };
export type JiraClient = {
	view(key: string): Promise<unknown>;
	search(jql: string): Promise<unknown>;
};
export class JiraClientError extends Error {
	constructor(message: string) { super(message); this.name = "JiraClientError"; }
}
export type AtlassianSite = { id: string; url: string; name: string };
export type AtlassianSession = { selected?: AtlassianSite; clear(): void };
