import test from "node:test";
import assert from "node:assert/strict";
import { JIRA_HELP, isIssueKey, parseJiraCommand } from "./parser.ts";
import { JiraOutputError, formatSearchResult, formatViewResult, parseViewResult } from "./jira-output.ts";
import { ModelOutputError, convertNaturalLanguageToJql } from "./inference.ts";
import jiti from "jiti";

const load = jiti(import.meta.url, { alias: { "@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"), "@earendil-works/pi-tui": import.meta.resolve("@earendil-works/pi-tui") } });
const { createJiraCommandHandler } = await load("./workflow.ts");
const { JiraIssueOverlay } = await load("./jira-overlay.ts");
const { visibleWidth } = await load("@earendil-works/pi-tui");

test("routes an issue key shorthand and supported verbs", () => {
	assert.deepEqual(parseJiraCommand("PROJ-123"), { action: "view", key: "PROJ-123" });
	assert.deepEqual(parseJiraCommand("view proj-7"), { action: "view", key: "PROJ-7" });
	assert.deepEqual(parseJiraCommand("search my open bugs"), { action: "search", text: "my open bugs" });
	assert.deepEqual(parseJiraCommand("irs-66465"), { action: "view", key: "IRS-66465" });
});

test("removed mutation verbs route to help", () => {
	assert.deepEqual(parseJiraCommand("create PROJ-123 add a field"), { action: "help" });
	assert.deepEqual(parseJiraCommand("update PROJ-123 fix summary"), { action: "help" });
	assert.deepEqual(parseJiraCommand("comment PROJ-123 nice work"), { action: "help" });
	assert.deepEqual(parseJiraCommand("view"), { action: "help" });
	assert.deepEqual(parseJiraCommand("search"), { action: "help" });
});

test("empty, help, unsupported, and malformed shorthand route to help", () => {
	for (const args of ["", "help", "transition PROJ-123", "link PROJ-123", "PROJ-"]) {
		assert.deepEqual(parseJiraCommand(args), { action: "help" });
	}
	assert.equal(isIssueKey("PROJ-123"), true);
	assert.equal(isIssueKey("PROJ-"), false);
	assert.match(JIRA_HELP, /\/jira search <natural-language request>/);
	assert.doesNotMatch(JIRA_HELP, /create|update|comment/);
});

const issue = {
	key: "PROJ-123", summary: "Ship Jira command", description: "A safe command.",
	priority: { name: "High" }, assignee: { displayName: "Ada" }, sprint: { name: "Sprint 42" },
	reporter: { displayName: "Lin" }, resolution: { name: "Done" }, labels: ["cli", "jira"],
	url: "https://example.atlassian.net/browse/PROJ-123",
};

test("renders selected compact view fields", () => {
	const text = formatViewResult({ data: { items: [issue] } });
	for (const expected of ["PROJ-123", "Ship Jira command", "Sprint 42", "Reporter: Lin", "Resolution: Done", "cli, jira"]) assert.match(text, new RegExp(expected));
});

test("removes non-renderable custom tags while preserving their text", () => {
	const view = parseViewResult({ data: [{
		key: "IRS-66734", summary: "Non-renderable tags",
		description: 'Hi <custom data-type="mention" data-id="id-0">@Chenxi Chen</custom>',
		comment: { comments: [{ author: { displayName: "Kiran Bankar" }, body: 'CC: <custom data-type="mention" data-id="id-1">@Ivan Pan</custom>' }] },
	}] });
	assert.equal(view.description, "Hi @Chenxi Chen");
	assert.equal(view.comments[0]?.body, "CC: @Ivan Pan");
	assert.doesNotMatch(`${view.description} ${view.comments[0]?.body}`, /<custom|<\/?[a-z]+\b/iu);
});

test("converts Jira mentions to plain @name text and preserves Markdown links", () => {
	const view = parseViewResult({ data: [{
		key: "PROJ-123", summary: "Mentions", description: { type: "doc", content: [{ type: "paragraph", content: [
			{ type: "text", text: "Hi " },
			{ type: "mention", attrs: { displayName: "Ada Lovelace", id: "account-id" } },
			{ type: "text", text: " see " },
			{ type: "text", text: "the issue", marks: [{ type: "link", attrs: { href: "https://example.com" } }] },
		] }] },
	}] });
	assert.equal(view.description, "Hi @Ada Lovelace see [the issue](https://example.com)");
	assert.doesNotMatch(view.description, /account-id/);
});

test("renders a normalized Atlassian Jira view envelope and Markdown description", () => {
	const text = formatViewResult({ data: [{ key: "THB-8149", summary: "GenMax Sprint Build", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Generate the build." }] }] }, priority: { name: "Medium" }, assignee: { displayName: "Ivan Pan" }, reporter: { displayName: "Ada" }, resolution: { name: "Done" }, labels: [] }] });
	assert.match(text, /THB-8149: GenMax Sprint Build/);
	assert.match(text, /Generate the build\./);
});

test("parses structured Jira view data for the issue overlay", () => {
	const view = parseViewResult({ data: [{
		key: "IRS-66465", summary: "A very long summary",
		issuetype: { name: "Task" }, priority: { name: "High" },
		description: { type: "doc", content: [
			{ type: "heading", content: [{ type: "text", text: "Context" }] },
			{ type: "paragraph", content: [{ type: "text", text: "Details", marks: [{ type: "code" }] }] },
			{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "One" }] }] }] },
		] },
		assignee: { displayName: "Ada" }, sprint: { name: "Sprint 1" }, reporter: { displayName: "Lin" },
		resolution: { name: "Done" }, labels: ["one", "two"],
		url: "https://example.atlassian.net/browse/IRS-66465",
	}] });
	assert.deepEqual(view, {
		key: "IRS-66465", summary: "A very long summary", description: "# Context\n\n`Details`\n\n- One",
		issueType: "Task", priority: "High", url: "https://example.atlassian.net/browse/IRS-66465",
		comments: [], commentsTotal: 0,
		additionalFields: [["Assignee", "Ada"], ["Sprint", "Sprint 1"], ["Reporter", "Lin"], ["Resolution", "Done"], ["Labels", "one, two"]],
	});
	assert.deepEqual(parseViewResult({ data: [{ key: "IRS-66465", summary: "Summary" }] }).additionalFields, [["Assignee", "—"], ["Sprint", "—"], ["Reporter", "—"], ["Resolution", "—"], ["Labels", "—"]]);
	assert.equal(parseViewResult({ data: [{ key: "IRS-66465", summary: "Summary" }] }).url, undefined);
	assert.throws(() => parseViewResult({ data: {} }), JiraOutputError);
});

test("renders and controls the Jira issue overlay", () => {
	const view = parseViewResult({ data: [{ key: "IRS-66465", summary: "A very long summary that should wrap across lines", issuetype: { name: "Task" }, priority: { name: "High" }, description: Array.from({ length: 12 }, (_, index) => `Description line ${index + 1}`).join("\n"), assignee: { displayName: "Ada" }, sprint: { name: "Sprint 1" }, reporter: { displayName: "Lin" }, resolution: { name: "Done" }, labels: ["one", "two"], url: "https://example.atlassian.net/browse/IRS-66465" }] });
	const tui = { requestRender: () => {}, terminal: { rows: 30 } } as any;
	const theme = { fg: (_name: string, text: string) => text, bold: (text: string) => text } as any;
	let closed = false;
	const overlay = new JiraIssueOverlay(view, theme, tui, () => { closed = true; });
	const initial = overlay.render(50);
	assert.match(initial.join("\n"), /A very long summary/);
	assert.match(initial.join("\n"), /Description line 1/);
	assert.match(initial.join("\n"), /Issue type: Task · Priority: High/);
	assert.match(initial.join("\n"), /https:\/\/example\.atlassian\.net\/browse\/IRS-66465/);
	assert.doesNotMatch(initial.join("\n"), /Assignee: Ada/);
	assert.ok(initial.every((line) => visibleWidth(line) <= 50));
	assert.equal(initial.length, 18);
	overlay.handleInput("\t");
	const expanded = overlay.render(50);
	assert.equal(expanded.length, 18);
	assert.match(expanded.join("\n"), /Assignee: Ada/);
	assert.match(overlay.render(50).join("\n"), /Labels: one, two/);
	const beforeScroll = overlay.render(50).join("\n");
	overlay.handleInput("\x1b[B");
	const afterScroll = overlay.render(50).join("\n");
	assert.notEqual(afterScroll, beforeScroll);
	assert.match(afterScroll, /A very long summary/);
	const beforeWheel = overlay.render(50).join("\n");
	overlay.handleMouse({ type: "wheel", button: "none", x: 0, y: 0, screenX: 0, screenY: 0, width: 50, height: 20, shift: false, alt: false, ctrl: false, wheelDelta: 1 });
	assert.notEqual(overlay.render(50).join("\n"), beforeWheel);
	assert.match(afterScroll, /Issue type: Task · Priority: High/);
	overlay.handleInput("\x1b");
	assert.equal(closed, true);
});

test("shows the two newest comment previews and expands the full comment timeline", () => {
	const view = parseViewResult({ data: [{
		key: "IO-781", summary: "Comment prototype", description: "Details", issuetype: { name: "Task" }, priority: { name: "High" },
		comment: {
			total: 3,
			comments: [
				{ author: { displayName: "Ada" }, created: "2026-01-01T10:00:00.000+0000", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "First discussion." }] }] } },
				{ author: { displayName: "Lin" }, created: "2026-01-02T10:00:00.000+0000", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Second discussion." }] }] } },
				{ author: { displayName: "Bob" }, created: "2026-01-03T10:00:00.000+0000", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Latest discussion." }] }] } },
			],
		},
	}] });
	const tui = { requestRender: () => {}, terminal: { rows: 30 } } as any;
	const theme = { fg: (_name: string, text: string) => text, bold: (text: string) => text } as any;
	const overlay = new JiraIssueOverlay(view, theme, tui, () => {});
	const collapsed = overlay.render(60).join("\n");
	assert.match(collapsed, /Comments \(3\).*\[c: expand\]/);
	assert.match(collapsed, /Lin.*Second discussion/);
	assert.match(collapsed, /Bob.*Latest discussion/);
	assert.doesNotMatch(collapsed, /Ada.*First discussion/);
	assert.match(collapsed, /\+1 older comment/);
	assert.deepEqual(view.comments.map(({ author, body }) => [author, body]), [["Ada", "First discussion."], ["Lin", "Second discussion."], ["Bob", "Latest discussion."]]);
	overlay.handleInput("c");
	const expanded = overlay.render(60).join("\n");
	assert.match(expanded, /Comments \(3\).*\[c: collapse\]/);
	for (const expected of ["Ada", "First discussion", "Lin", "Second discussion", "Bob", "Latest discussion"]) assert.match(expanded, new RegExp(expected));
});

test("renders compact search rows and rejects unknown envelopes", () => {
	assert.match(formatSearchResult({ data: { items: [{ ...issue, status: { name: "Open" }, updated: "2026-09-19" }] } }), /Open/);
	assert.throws(() => formatSearchResult({ data: {} }), JiraOutputError);
});

test("does not expose legacy assign syntax", () => {
	assert.equal(parseJiraCommand("assign PROJ-123").action, "help");
});

test("requires exact JSON JQL output", async () => {
	await assert.rejects(() => convertNaturalLanguageToJql("my bugs", async () => "```json\n{}\n```"), ModelOutputError);
	await assert.rejects(() => convertNaturalLanguageToJql("my bugs", async () => "{\"jql\":\"\"}"), ModelOutputError);
});

const scriptedUi = (answers: Array<string | boolean | undefined>) => ({ input: async () => answers.shift() as string | undefined, editor: async () => answers.shift() as string | undefined, select: async () => answers.shift() as string | undefined, confirm: async () => answers.shift() as boolean | undefined, notify: () => {} });

test("removed mutation actions notify help and never call Jira", async () => {
	let touched = false;
	const notes: string[] = [];
	const handler = createJiraCommandHandler({ jira: { view: async () => { touched = true; return {}; }, search: async () => { touched = true; return {}; } } } as any);
	for (const args of ["create PROJ", "update PROJ-1 fix", "comment PROJ-1 note"])
		await handler(args, { hasUI: true, ui: { notify: (message: string) => notes.push(message) } } as any);
	assert.equal(touched, false);
	assert.equal(notes.length, 3);
	assert.match(notes[0]!, /\/jira PROJ-123/);
});

test("opens Jira views in TUI overlays and keeps notification fallback elsewhere", async () => {
	const payload = { data: [{ key: "IRS-66465", summary: "Build issue", issuetype: { name: "Task" }, priority: { name: "High" }, description: "Details", url: "https://example.atlassian.net/browse/IRS-66465" }] };
	let customOptions: any;
	let rendered = "";
	const handler = createJiraCommandHandler({ jira: { view: async () => payload } } as any);
	await handler("irs-66465", { hasUI: true, mode: "tui", ui: { custom: async (factory: any, options: any) => { customOptions = options; rendered = factory({ requestRender: () => {} }, { fg: (_name: string, text: string) => text }, {}, () => {}).render(50).join("\n"); } } } as any);
	assert.equal(customOptions.overlay, true);
	assert.equal(customOptions.overlayOptions.anchor, "center");
	assert.equal(customOptions.overlayOptions.minWidth, 60);
	assert.equal(customOptions.overlayOptions.maxHeight, "60%");
	assert.match(rendered, /IRS-66465|Build issue/);

	const notes: string[] = [];
	await handler("irs-66465", { hasUI: true, mode: "print", ui: { notify: (message: string) => notes.push(message) } } as any);
	assert.match(notes.join("\n"), /IRS-66465: Build issue/);
});

test("shows JQL and does not query when search confirmation is declined", async () => {
	let queried = false; const notes: string[] = [];
	const handler = createJiraCommandHandler({ convertJql: async () => ({ jql: "status = Open", interpretation: "Open issues" }), jira: { search: async () => { queried = true; return {}; } } } as any);
	await handler("search open issues", { hasUI: true, ui: { ...scriptedUi([false]), notify: (message: string) => notes.push(message) } } as any);
	assert.equal(queried, false); assert.match(notes.join("\n"), /status = Open/);
});
