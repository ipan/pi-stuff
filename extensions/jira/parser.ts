import type { ParsedJiraCommand } from "./types.ts";

export const JIRA_HELP = [
	"Jira work items through the configured Atlassian MCP server:",
	"The server must be connected in /mcp.",
	"/jira PROJ-123                 View a work item",
	"/jira search <natural-language request>",
].join("\n");

export function isIssueKey(value: string): boolean {
	return /^[A-Z][A-Z0-9]+-\d+$/iu.test(value);
}

function normalizedIssueKey(value: string): string | null {
	const normalized = value.toUpperCase();
	return isIssueKey(normalized) ? normalized : null;
}

export function parseJiraCommand(args: string): ParsedJiraCommand {
	const trimmed = args.trim();
	if (!trimmed || trimmed === "help") return { action: "help" };
	const shorthandKey = normalizedIssueKey(trimmed);
	if (shorthandKey) return { action: "view", key: shorthandKey };

	const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
	if (!match) return { action: "help" };
	const [, verb, remainder = ""] = match;
	const value = remainder.trim();
	switch (verb) {
		case "view": {
			const key = normalizedIssueKey(value);
			return key ? { action: "view", key } : { action: "help" };
		}
		case "search":
			return value ? { action: "search", text: value } : { action: "help" };
		default:
			return { action: "help" };
	}
}
