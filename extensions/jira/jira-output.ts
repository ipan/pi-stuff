export class JiraOutputError extends Error {
	constructor(message: string) { super(message); this.name = "JiraOutputError"; }
}

type Item = Record<string, unknown>;
export type JiraComment = { author: string; body: string; created: string };
export type JiraViewModel = {
	key: string;
	summary: string;
	description: string;
	issueType: string;
	priority: string;
	url?: string;
	comments: JiraComment[];
	commentsTotal: number;
	additionalFields: Array<[label: string, value: string]>;
};
const record = (value: unknown): Item | null => value && typeof value === "object" && !Array.isArray(value) ? value as Item : null;
const field = (item: Item, key: string): string => {
	const value = item[key];
	if (typeof value === "string") return value;
	const nested = record(value);
	return typeof nested?.name === "string" ? nested.name : typeof nested?.displayName === "string" ? nested.displayName : "—";
};
function items(payload: unknown): Item[] {
	const root = record(payload); const rawData = root?.data; const data = record(rawData) ?? root;
	const value = Array.isArray(rawData) ? rawData : data?.items ?? data?.item ?? (typeof data?.key === "string" ? data : undefined);
	const list = Array.isArray(value) ? value : value ? [value] : null;
	if (!list) throw new JiraOutputError("Jira returned malformed JSON output.");
	return list.map(record).filter((x): x is Item => !!x);
}
function valid(item: Item): Item {
	if (!field(item, "key") || field(item, "key") === "—" || !field(item, "summary") || field(item, "summary") === "—") throw new JiraOutputError("Jira returned a work item without a key or summary.");
	return item;
}
function description(value: unknown): string {
	if (typeof value === "string") return value.replace(/<\/?[\w:-]+(?:\s[^<>]*?)?\s*\/?>/gu, "");
	const node = record(value);
	if (!node) return "";
	const type = typeof node.type === "string" ? node.type : "";
	const children = Array.isArray(node.content) ? node.content.map(description).filter(Boolean) : [];
	if (type === "mention") {
		const attrs = record(node.attrs);
		const name = typeof attrs?.displayName === "string" ? attrs.displayName : typeof node.text === "string" ? node.text : "";
		return name ? `@${name}` : "";
	}
	if (type === "hardBreak") return "  \n";
	if (type === "text") {
		let text = typeof node.text === "string" ? node.text : "";
		for (const mark of Array.isArray(node.marks) ? node.marks : []) {
			const markNode = record(mark);
			const name = markNode?.type;
			if (name === "strong") text = `**${text}**`;
			else if (name === "em") text = `*${text}*`;
			else if (name === "code") text = `\`${text}\``;
			else if (name === "link" && typeof record(markNode.attrs)?.href === "string") text = `[${text}](${record(markNode.attrs)!.href})`;
		}
		return text;
	}
	if (type === "heading") {
		const level = typeof record(node.attrs)?.level === "number" ? record(node.attrs)!.level as number : 1;
		return `${"#".repeat(Math.max(1, Math.min(6, level)))} ${children.join("")}`;
	}
	if (type === "bulletList") return children.map((child) => `- ${child.replace(/\n+/gu, " ").trim()}`).join("\n");
	if (type === "orderedList") return children.map((child, index) => `${index + 1}. ${child.replace(/\n+/gu, " ").trim()}`).join("\n");
	return children.join(type === "paragraph" || type === "listItem" ? "" : "\n\n");
}
function markdownDescription(value: unknown): string {
	const markdown = description(value).trim();
	return markdown.replace(/\n{3,}/gu, "\n\n");
}
function comments(item: Item): { values: JiraComment[]; total: number } {
	const container = record(item.comment) ?? record(item.comments);
	const raw = Array.isArray(container?.comments) ? container.comments : [];
	const values = raw.map(record).filter((comment): comment is Item => !!comment).map((comment) => ({
		author: field(comment, "author"),
		body: markdownDescription(comment.body) || "—",
		created: typeof comment.created === "string" ? comment.created : "",
	}));
	const total = typeof container?.total === "number" ? container.total : values.length;
	return { values, total };
}
export function parseViewResult(payload: unknown): JiraViewModel {
	const item = valid(items(payload)[0] ?? {});
	const labels = Array.isArray(item.labels) ? item.labels.filter((x): x is string => typeof x === "string").join(", ") : "";
	const commentData = comments(item);
	return {
		key: field(item, "key"), summary: field(item, "summary"), description: markdownDescription(item.description) || "—",
		issueType: field(item, "issuetype"), priority: field(item, "priority"),
		url: typeof item.url === "string" ? item.url : undefined,
		comments: commentData.values,
		commentsTotal: commentData.total,
		additionalFields: [["Assignee", field(item, "assignee")], ["Sprint", field(item, "sprint")], ["Reporter", field(item, "reporter")], ["Resolution", field(item, "resolution")], ["Labels", labels || "—"]],
	};
}
export function formatViewResult(payload: unknown): string {
	const view = parseViewResult(payload);
	const [assignee, sprint, reporter, resolution, labels] = view.additionalFields.map(([, value]) => value);
	return [`${view.key}: ${view.summary}`, `Priority: ${view.priority} · Assignee: ${assignee} · Sprint: ${sprint}`, `Reporter: ${reporter} · Resolution: ${resolution}`, `Labels: ${labels}`, view.description === "—" ? "Description: —" : view.description, view.url ?? ""].filter(Boolean).join("\n");
}
export function formatSearchResult(payload: unknown): string {
	const results = items(payload); if (!results.length) return "No Jira work items found.";
	return results.map((raw) => { const item = valid(raw); return `${field(item, "key")}: ${field(item, "summary")} · ${field(item, "status")} · ${field(item, "assignee")} · ${field(item, "updated")}`; }).join("\n");
}
export function formatMutationResult(action: "create" | "update" | "comment" | "assign", payload: unknown): string {
	const item = items(payload)[0]; const key = item ? field(item, "key") : "work item";
	return `${({ create: "Created", update: "Updated", comment: "Commented on", assign: "Assigned" } as const)[action]} ${key}.`;
}
