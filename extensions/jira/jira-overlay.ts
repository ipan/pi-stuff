import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, Markdown, matchesKey, truncateToWidth, wrapTextWithAnsi, type TUI } from "@earendil-works/pi-tui";
import type { JiraViewModel } from "./jira-output.ts";

const BODY_LINES = 8;
const hyperlink = (url: string) => `\x1b]8;;${url}\x07${url}\x1b]8;;\x07`;

export class JiraIssueOverlay {
	private scrollTop = 0;
	private showAdditional = false;
	private showComments = false;
	private bodyViewport = BODY_LINES;
	private renderedBody: string[] = [];

	constructor(
		view: JiraViewModel,
		theme: Theme,
		tui: TUI,
		done: () => void,
	) {
		this.view = view;
		this.theme = theme;
		this.tui = tui;
		this.done = done;
	}

	private readonly view: JiraViewModel;
	private readonly theme: Theme;
	private readonly tui: TUI;
	private readonly done: () => void;

	private bodyLineCount(): number {
		return this.renderedBody.length || this.view.description.split("\n").length;
	}

	private relativeTime(value: string): string {
		const timestamp = Date.parse(value);
		if (Number.isNaN(timestamp)) return "unknown time";
		const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
		if (minutes < 1) return "now";
		if (minutes < 60) return `${minutes}m ago`;
		if (minutes < 1_440) return `${Math.floor(minutes / 60)}h ago`;
		return `${Math.floor(minutes / 1_440)}d ago`;
	}

	private commentLines(): string[] {
		return this.view.comments.flatMap((comment, index) => [
			`${comment.author} · ${this.relativeTime(comment.created)}`,
			...new Markdown(comment.body, 0, 0, getMarkdownTheme()).render(Math.max(1, (this.tui.terminal?.columns ?? 80) - 4)),
			...(index < this.view.comments.length - 1 ? ["────────────────────────────────────────"] : []),
		]);
	}

	private footerLines(): string[] {
		if (this.showComments) return [`Comments (${this.view.commentsTotal})  [c: collapse]`];
		const fields = this.showAdditional ? this.view.additionalFields.map(([label, value]) => `${label}: ${value}`) : [];
		const recent = this.view.comments.slice(-2).map((comment) => `• ${comment.author} · ${this.relativeTime(comment.created)}  ${comment.body.replace(/\s+/gu, " ")}`);
		const older = this.view.commentsTotal - recent.length;
		return [
			...fields,
			`Comments (${this.view.commentsTotal})  [c: expand]`,
			...recent,
			...(older > 0 ? [`+${older} older comment${older === 1 ? "" : "s"}`] : []),
			`Issue type: ${this.view.issueType} · Priority: ${this.view.priority}`,
			this.view.url ? hyperlink(this.view.url) : "Jira URL: —",
		];
	}

	private clampScroll(): void {
		this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, this.bodyLineCount() - this.bodyViewport)));
	}

	handleMouse(event: { type: string; wheelDelta?: number }): { handled: boolean; render: boolean } | undefined {
		if (event.type !== "wheel" || event.wheelDelta === undefined) return undefined;
		const previous = this.scrollTop;
		this.scrollTop += event.wheelDelta;
		this.clampScroll();
		if (this.scrollTop !== previous) {
			this.invalidate();
			this.tui.requestRender();
		}
		return { handled: true, render: this.scrollTop !== previous };
	}

	handleInput(data: string): void {
		const oldScroll = this.scrollTop;
		const oldAdditional = this.showAdditional;
		const oldComments = this.showComments;
		if (matchesKey(data, Key.escape)) {
			this.done();
			return;
		}
		if (data === "c") {
			this.showComments = !this.showComments;
			this.scrollTop = 0;
		} else if (matchesKey(data, Key.tab)) {
			this.showAdditional = !this.showAdditional;
		} else if (matchesKey(data, Key.up)) {
			this.scrollTop--;
		} else if (matchesKey(data, Key.down)) {
			this.scrollTop++;
		} else if (matchesKey(data, Key.pageUp)) {
			this.scrollTop -= this.bodyViewport;
		} else if (matchesKey(data, Key.pageDown)) {
			this.scrollTop += this.bodyViewport;
		} else if (matchesKey(data, Key.home)) {
			this.scrollTop = 0;
		} else if (matchesKey(data, Key.end)) {
			this.scrollTop = this.bodyLineCount();
		} else {
			return;
		}
		this.clampScroll();
		if (oldScroll !== this.scrollTop || oldAdditional !== this.showAdditional || oldComments !== this.showComments) {
			this.invalidate();
			this.tui.requestRender();
		}
	}

	render(width: number): string[] {
		const innerWidth = Math.max(1, width - 4);
		const border = this.theme.fg("borderMuted", "│");
		const horizontal = this.theme.fg("borderMuted", "─".repeat(innerWidth + 2));
		const line = (value: string) => `${border} ${truncateToWidth(value, innerWidth, "", true)} ${border}`;
		const header = wrapTextWithAnsi(this.theme.fg("accent", this.view.summary), innerWidth);
		const footer = this.footerLines();
		this.renderedBody = this.showComments
			? this.commentLines()
			: new Markdown(this.view.description, 0, 0, getMarkdownTheme()).render(innerWidth);
		const maxHeight = Math.floor((this.tui.terminal?.rows ?? (BODY_LINES + header.length + footer.length + 4)) * 0.6);
		this.bodyViewport = Math.max(1, maxHeight - header.length - footer.length - 4);
		this.clampScroll();
		const body = this.renderedBody.slice(this.scrollTop, this.scrollTop + this.bodyViewport);
		while (body.length < this.bodyViewport) body.push("");
		return [
			this.theme.fg("borderMuted", `╭${horizontal}╮`),
			...header.map(line),
			this.theme.fg("borderMuted", `├${horizontal}┤`),
			...body.map(line),
			this.theme.fg("borderMuted", `├${horizontal}┤`),
			...footer.map(line),
			this.theme.fg("borderMuted", `╰${horizontal}╯`),
		].map((value) => truncateToWidth(value, width, ""));
	}

	invalidate(): void {}
}
