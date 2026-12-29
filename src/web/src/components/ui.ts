/** Button looks shared by the pages. A primary button is the one thing a screen asks for. */
export const BUTTON = "inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
export const PRIMARY = `${BUTTON} border-ink bg-ink text-bg hover:opacity-90`;
export const QUIET = `${BUTTON} border-line-strong bg-surface text-ink hover:bg-sunken`;
export const DANGER = `${BUTTON} border-error bg-surface text-error hover:bg-error-soft`;
export const DANGER_SOLID = `${BUTTON} border-error bg-error text-surface`;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const failure = (e: unknown): string => (e instanceof Error ? e.message : String(e));
