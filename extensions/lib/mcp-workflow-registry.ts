import { randomUUID } from "node:crypto";
import type { McpExecution } from "./mcp-execution.ts";

export type WorkflowHandle<T> = { enqueue(request: T): string };
type Workflow<T> = (request: T, execution: McpExecution) => Promise<void>;
export type TicketEvent = { id: string; phase: "enqueued" | "consumed" | "expired" | "cleared" };
export type RegistrationOptions = { onClear?: () => void; onTicketEvent?: (event: TicketEvent) => void };
type Ticket = { integration: string; request: unknown; expiresAt: number };
const TTL_MS = 5 * 60_000;
const MAX_PENDING = 32;

export class WorkflowRegistry {
	private readonly workflows = new Map<string, Workflow<unknown>>();
	private readonly pending = new Map<string, Ticket>();
	private readonly cleanup = new Map<string, () => void>();
	private readonly observers = new Map<string, (event: TicketEvent) => void>();
	private readonly now: () => number;
	private readonly id: () => string;

	constructor(options: { now?: () => number; id?: () => string } = {}) {
		this.now = options.now ?? Date.now;
		this.id = options.id ?? randomUUID;
	}

	register<T>(name: string, run: Workflow<T>, options: RegistrationOptions = {}): WorkflowHandle<T> {
		if (!name.trim()) throw new Error("Workflow name must not be empty.");
		if (this.workflows.has(name)) throw new Error(`Workflow '${name}' is already registered.`);
		this.workflows.set(name, run as Workflow<unknown>);
		if (options.onClear) this.cleanup.set(name, options.onClear);
		if (options.onTicketEvent) this.observers.set(name, options.onTicketEvent);
		return { enqueue: (request) => this.enqueue(name, request) };
	}

	hasPending(id: string, integration: string): boolean {
		this.pruneExpired();
		return this.pending.get(id)?.integration === integration;
	}

	async consume(id: string, execution: McpExecution): Promise<void> {
		this.pruneExpired();
		const ticket = this.pending.get(id);
		if (!ticket) throw new Error("Workflow request is unknown or expired.");
		this.pending.delete(id);
		this.observe(ticket.integration, { id, phase: "consumed" });
		const workflow = this.workflows.get(ticket.integration);
		if (!workflow) throw new Error("Workflow integration is no longer registered.");
		await workflow(ticket.request, execution);
	}

	clear(): void {
		const tickets = [...this.pending];
		this.pending.clear();
		for (const [id, ticket] of tickets) this.observe(ticket.integration, { id, phase: "cleared" });
		for (const reset of this.cleanup.values()) { try { reset(); } catch { /* Cleanup must not block other integrations. */ } }
	}

	private enqueue<T>(integration: string, request: T): string {
		this.pruneExpired();
		if (this.pending.size >= MAX_PENDING) throw new Error("Workflow request capacity is full; try again shortly.");
		const id = this.id();
		if (!id || this.pending.has(id)) throw new Error("Could not create a unique workflow request ID.");
		this.pending.set(id, { integration, request, expiresAt: this.now() + TTL_MS });
		this.observe(integration, { id, phase: "enqueued" });
		return id;
	}

	private pruneExpired(): void {
		const now = this.now();
		for (const [id, ticket] of this.pending) if (now >= ticket.expiresAt) {
			this.pending.delete(id);
			this.observe(ticket.integration, { id, phase: "expired" });
		}
	}

	private observe(integration: string, event: TicketEvent): void {
		try { this.observers.get(integration)?.(event); } catch { /* Diagnostics cannot affect ticket ownership. */ }
	}
}
