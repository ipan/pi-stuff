import type { McpExecution } from "../lib/mcp-execution.ts";
import type { CreateDraft, UpdateDraft } from "./types.ts";

export { type McpExecution };
export type JiraClient = {
	view(key: string): Promise<unknown>;
	search(jql: string): Promise<unknown>;
	create(draft: CreateDraft): Promise<unknown>;
	update(draft: UpdateDraft): Promise<unknown>;
	comment(key: string, body: string): Promise<unknown>;
};
export class JiraClientError extends Error {
	constructor(message: string) { super(message); this.name = "JiraClientError"; }
}
export type AtlassianSite = { id: string; url: string; name: string };
export type AtlassianSession = { selected?: AtlassianSite; clear(): void };
