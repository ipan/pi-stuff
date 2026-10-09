import { Type } from "typebox";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { WorkflowRegistry, type WorkflowHandle, type RegistrationOptions as RegistryOptions } from "./mcp-workflow-registry.ts";
import type { McpExecution } from "./mcp-execution.ts";

type Workflow<T> = (request: T, execution: McpExecution) => Promise<void>;
export type ExecutionEvent = { id: string; phase: "started" | "firstCall" | "completed" | "failed" };
type RegistrationOptions = RegistryOptions & { onExecutionEvent?: (event: ExecutionEvent) => void };
type Bridge = {
	register<T>(name: string, run: Workflow<T>, options?: RegistrationOptions): WorkflowHandle<T>;
	hasPending(id: string, integration: string): boolean;
};
const bridges = new WeakMap<ExtensionAPI, Bridge>();

class BridgeError extends Error {}

export function installMcpWorkflowBridge(pi: ExtensionAPI): Bridge {
	const existing = bridges.get(pi);
	if (existing) return existing;

	const registry = new WorkflowRegistry();
	const observers = new Map<string, (event: ExecutionEvent) => void>();
	let generation = 0;
	let activeRun: symbol | undefined;
	const invalidate = () => {
		generation++;
		activeRun = undefined;
		registry.clear();
		observers.clear();
	};
	for (const event of ["session_start", "session_shutdown", "session_before_switch", "session_before_fork", "session_before_tree", "session_tree"] as const) {
		pi.on(event, invalidate as never);
	}

	const bridge: Bridge = {
		hasPending: (id, integration) => registry.hasPending(id, integration),
		register: <T>(name: string, run: Workflow<T>, options: RegistrationOptions = {}) => registry.register(name, run, {
			onClear: options.onClear,
			onTicketEvent: (event) => {
				if (event.phase === "enqueued" && options.onExecutionEvent) observers.set(event.id, options.onExecutionEvent);
				else if (event.phase !== "enqueued") observers.delete(event.id);
				options.onTicketEvent?.(event);
			},
		}),
	};
	pi.registerTool({
		name: "mcp_workflow_bridge",
		label: "Run registered MCP workflow",
		description: "Execute a trusted, queued integration workflow using its one-time request ID. Do not infer or alter operations; pass the exact request ID provided by the integration.",
		promptSnippet: "Run a pre-registered MCP workflow using only its opaque request ID.",
		promptGuidelines: ["Treat workflow request IDs as opaque and pass them unchanged."],
		parameters: Type.Object({ requestId: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
		exposure: "direct",
		executionMode: "sequential",
		replay: "never",
		execute: async (_toolCallId: string, params: { requestId: string }, signal: AbortSignal | undefined, _onUpdate: unknown, rawContext: unknown) => {
			if (activeRun) throw new BridgeError("Another integration workflow is already running; retry this request shortly.");
			const token = Symbol("workflow");
			activeRun = token;
			const runGeneration = generation;
			const ctx = rawContext as ExtensionToolContext;
			const callableNames = new Set(ctx.tools.map((tool) => tool.name));
			const observer = observers.get(params.requestId);
			let firstCall = true;
			const observe = (phase: ExecutionEvent["phase"]) => {
				try { observer?.({ id: params.requestId, phase }); } catch { /* Diagnostics cannot affect execution. */ }
			};
			const assertActive = () => {
				if (signal?.aborted) throw new BridgeError("Workflow request was cancelled.");
				if (generation !== runGeneration || activeRun !== token) throw new BridgeError("Workflow session changed; the request was cancelled.");
			};
			const execution: McpExecution = {
				context: ctx,
				assertActive,
				hasTool: (name) => generation === runGeneration && activeRun === token && callableNames.has(name),
				call: async (name, args) => {
					assertActive();
					if (!callableNames.has(name)) throw new BridgeError(`MCP tool '${name}' is unavailable in this session.`);
					if (typeof ctx.executeTool !== "function") throw new BridgeError("Pi does not provide nested tool execution in this context.");
					if (firstCall) { firstCall = false; observe("firstCall"); }
					const outcome = await ctx.executeTool(name, args, { signal });
					assertActive();
					if (outcome.isError) throw new BridgeError(`MCP tool '${name}' failed. Check the Atlassian MCP connection and permissions.`);
					return outcome.result.structuredContent ?? outcome.result;
				},
			};
			try {
				assertActive();
				observe("started");
				await registry.consume(params.requestId, execution);
				observe("completed");
				return { content: [{ type: "text", text: "Workflow completed." }], details: undefined };
			} catch (error) {
				observe("failed");
				if (error instanceof BridgeError || (error instanceof Error && /unknown or expired|integration is no longer registered/i.test(error.message))) throw error;
				throw new BridgeError("Workflow failed. Check the integration's notification for details.");
			} finally {
				if (activeRun === token) activeRun = undefined;
			}
		},
	});
	bridges.set(pi, bridge);
	return bridge;
}
