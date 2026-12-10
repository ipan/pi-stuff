export type JiraAction = "help" | "view" | "search";

export type ParsedJiraCommand =
	| { action: "help" }
	| { action: "view"; key: string }
	| { action: "search"; text: string };

export type ModelJson = (prompt: string) => Promise<string>;
