export type JiraAction = "help" | "view" | "search";

export type ParsedJiraCommand =
	| { action: "help" }
	| { action: "view"; key: string }
	| { action: "search"; text: string };

export type ModelJson = (prompt: string) => Promise<string>;
export type JiraUi = { input(title: string, placeholder?: string): Promise<string | undefined>; editor(title: string, initialValue: string): Promise<string | undefined>; select(title: string, options: string[]): Promise<string | undefined>; confirm(title: string, message: string): Promise<boolean | undefined>; notify(message: string, level: "info" | "warning" | "error"): void };
