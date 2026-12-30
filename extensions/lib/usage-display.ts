const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const creditAmount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
export const usedCreditAmount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function planLabel(plan: string | undefined): string | undefined {
	if (!plan) return;
	if (/^(business|team|enterprise)([_ -].*)?$/i.test(plan)) return "Business";
	if (/^(personal|individual|free|plus|pro|go)([_ -].*)?$/i.test(plan)) return "Personal";
	return plan;
}

export function resetsAt(millis: number, now = Date.now()): string | undefined {
	const remaining = millis - now;
	const date = new Date(millis);
	if (!(remaining > 0) || !Number.isFinite(date.getTime())) return;
	const hours = Math.floor(remaining / HOUR);
	const countdown = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h` : "<1h";
	if (remaining > 5 * DAY) return `resets in ${countdown}`;
	// Construct on demand so the process's current local time zone is used.
	const local = new Intl.DateTimeFormat("en-US", {
		month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
	}).format(date);
	return `resets in ${countdown} (${local})`;
}

export function resetsOn(value: string | undefined, now = Date.now()): string | undefined {
	if (!value) return;
	if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return resetsAt(Date.parse(value), now);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
	const day = new Date(`${value}T00:00:00Z`);
	if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) return;
	const today = new Date(now);
	const days = (day.getTime() - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / DAY;
	if (days > 0) return `resets in ${days}d`;
	if (days === 0) return "resets today";
}
