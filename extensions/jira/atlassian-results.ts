import { JiraClientError } from "./client.ts";

type RecordValue = Record<string, any>;
const record = (value: unknown): RecordValue | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;

export function unwrapMcpResult(value: unknown): unknown {
	if (Array.isArray(value)) return value;
	const result = record(value);
	if (!result) throw new JiraClientError("Atlassian MCP returned malformed data.");
	if (result.isError === true) throw new JiraClientError("Atlassian MCP request failed. Check the connection and permissions.");
	if (Object.hasOwn(result, "structuredContent")) return result.structuredContent;
	if (Array.isArray(result.content)) {
		const text = result.content.find((part: unknown) => record(part)?.type === "text");
		const valueText = record(text)?.text;
		if (typeof valueText !== "string") throw new JiraClientError("Atlassian MCP returned no structured text data.");
		try { return JSON.parse(valueText); }
		catch { throw new JiraClientError("Atlassian MCP returned malformed JSON data."); }
	}
	return value;
}

export function normalizeIssue(value: unknown, siteUrl: string, fallbackKey?: string): RecordValue {
	const root = record(value);
	const issue = record(root?.data)?.item ?? record(root?.data)?.issue ?? record(root?.item) ?? record(root?.issue) ?? root;
	const issueRecord = record(issue);
	const fields = record(issueRecord?.fields) ?? issueRecord;
	const key = typeof issueRecord?.key === "string" ? issueRecord.key : fallbackKey;
	if (!fields || !key) throw new JiraClientError("Jira returned an issue without a key or fields.");
	return { ...fields, ...issueRecord, ...fields, key, url: `${siteUrl}/browse/${encodeURIComponent(key)}` };
}

export function normalizeSearch(value: unknown, siteUrl: string, limit = 20): { data: { items: RecordValue[] } } {
	const root = record(value);
	const source = record(root?.data) ?? root;
	const issues = Array.isArray(source?.issues) ? source.issues : Array.isArray(source?.items) ? source.items : undefined;
	if (!issues) throw new JiraClientError("Jira returned malformed search results.");
	return { data: { items: issues.slice(0, limit).map((issue: unknown) => normalizeIssue(issue, siteUrl)) } };
}
