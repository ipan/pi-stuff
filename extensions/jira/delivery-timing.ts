type Phase = "started" | "firstCall" | "completed" | "failed";
type RecordTiming = { enqueued: number; busy: boolean; routed?: number; started?: number; firstCall?: number };
const LIMIT = 32;
const TTL_MS = 300000;

export class DeliveryTimings {
	private readonly pending = new Map<string, RecordTiming>();
	private readonly completed: RecordTiming[] = [];
	private failed = 0;
	private unexecuted = 0;
	private readonly now: () => number;
	constructor(now: () => number = () => performance.now()) { this.now = now; }

	enqueue(id: string, busy: boolean): void {
		this.prune();
		if (this.pending.has(id)) return;
		if (this.pending.size >= LIMIT) this.drop(this.pending.keys().next().value!);
		this.pending.set(id, { enqueued: this.now(), busy });
	}

	route(id: string): void {
		this.prune();
		const record = this.pending.get(id);
		if (record) record.routed ??= this.now();
	}

	mark(id: string, phase: Phase): void {
		this.prune();
		const record = this.pending.get(id);
		if (!record) return;
		if (phase === "started") { record.started ??= this.now(); return; }
		if (phase === "firstCall") { if (record.started !== undefined) record.firstCall ??= this.now(); return; }
		this.pending.delete(id);
		if (phase === "failed") { this.failed++; return; }
		if (record.firstCall === undefined) { this.unexecuted++; return; }
		// A bridge completion says nothing about a later Jira outcome or confirmed write.
		this.completed.push(record);
		if (this.completed.length > LIMIT) this.completed.shift();
	}

	drop(id: string): void {
		if (this.pending.delete(id)) this.unexecuted++;
	}

	clear(): void {
		this.pending.clear();
		this.completed.length = 0;
		this.failed = this.unexecuted = 0;
	}

	summary(): string {
		this.prune();
		const lines = [
			"Jira bridge completions reaching MCP (not Jira write outcomes)",
			`retained: ${this.completed.length}; pending/active: ${this.pending.size}; failed: ${this.failed}; unexecuted/no-call: ${this.unexecuted}`,
		];
		for (const busy of [false, true]) {
			const group = this.completed.filter((record) => record.busy === busy);
			lines.push(`initially ${busy ? "busy" : "idle"}: ${group.length} sample${group.length === 1 ? "" : "s"}`);
			for (const [name, from, to] of [
				["dispatch wait", "enqueued", "routed"],
				["delivery latency", "routed", "started"],
				["setup overhead", "started", "firstCall"],
			] as const) {
				const values = group.flatMap((record) => record[from] !== undefined && record[to] !== undefined ? [record[to]! - record[from]!] : []).sort((a, b) => a - b);
				if (!values.length) { lines.push(`  ${name}: unavailable (n=0)`); continue; }
				const middle = Math.floor(values.length / 2);
				const median = values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
				lines.push(`  ${name}: median ${median.toFixed(1)} ms (n=${values.length})`);
			}
		}
		return lines.join("\n");
	}

	private prune(): void {
		const now = this.now();
		for (const [id, record] of this.pending) if (record.started === undefined && now >= record.enqueued + TTL_MS) this.drop(id);
	}
}
