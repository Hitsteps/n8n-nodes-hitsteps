import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeProperties,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { readReportResponse, reportRequestOptions, TRANSPORT_ERROR } from './ReportsEndpoint';

export const CREDENTIAL_NAME = 'hitstepsReportApi';
export const DAY = 86400;
/** Server default: one request may cover at most 31 complete account-local days. */
export const MAX_RANGE_DAYS = 31;

export const outputProperties: INodeProperties[] = [
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		options: [
			{
				name: 'One Item per Row',
				value: 'rows',
				description: 'Each report row becomes one item. No item is returned when the report has no rows.',
			},
			{
				name: 'Whole Report',
				value: 'report',
				description: 'One item with rows, totals, comparison and warnings',
			},
		],
		default: 'rows',
	},
	{
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		default: true,
		description:
			'Whether to flatten breakdown cells into dimension_1, dimension_1_field and dimension_1_state fields. Metric values always stay exact strings.',
		displayOptions: { show: { output: ['rows'] } },
	},
];

export type ApiContext = IExecuteFunctions | IPollFunctions;

export interface ApiResponse {
	statusCode: number;
	body: IDataObject;
	retryAfter: number | null;
}

/**
 * Parses the account's fixed UTC offset ("+02:00", "-05:30", "5.5", "UTC+1", "0") into seconds.
 * Hitsteps report days start at the account's local midnight, so every request boundary depends on it.
 */
export function parseUtcOffset(raw: unknown): number {
	const text = String(raw ?? '')
		.trim()
		.replace(/^(utc|gmt)\s*/i, '');
	if (text === '' || text === 'Z' || text === 'z') return 0;
	let seconds: number | null = null;
	const clock = /^([+-])?(\d{1,2}):(\d{2})$/.exec(text);
	if (clock) {
		const minutes = Number(clock[3]);
		if (minutes < 60) {
			seconds = (Number(clock[2]) * 3600 + minutes * 60) * (clock[1] === '-' ? -1 : 1);
		}
	} else if (/^[+-]?\d{1,2}(\.\d{1,2})?$/.test(text)) {
		seconds = Math.round(Number(text) * 3600);
	}
	if (seconds === null || seconds < -12 * 3600 || seconds > 14 * 3600 || seconds % 900 !== 0) {
		throw new Error(
			'Invalid account UTC offset. Use the offset shown in your Hitsteps account settings, for example +02:00, -05:00 or +05:30.',
		);
	}
	return seconds;
}

export function formatUtcOffset(seconds: number): string {
	const sign = seconds < 0 ? '-' : '+';
	const abs = Math.abs(seconds);
	const hours = Math.floor(abs / 3600);
	const minutes = Math.floor((abs % 3600) / 60);
	return `${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Unix second of the account-local midnight that starts the day containing `now`. */
export function localDayStart(nowSeconds: number, offsetSeconds: number): number {
	return Math.floor((nowSeconds + offsetSeconds) / DAY) * DAY - offsetSeconds;
}

/** Account-local calendar date (YYYY-MM-DD) of a local-midnight timestamp. */
export function localDateLabel(dayStart: number, offsetSeconds: number): string {
	return new Date((dayStart + offsetSeconds) * 1000).toISOString().slice(0, 10);
}

/** Account-local midnight (Unix seconds) for a YYYY-MM-DD date, or an ISO date-time whose date part is used. */
export function localDateToStart(value: unknown, offsetSeconds: number): number {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? '').trim());
	if (!match) throw new Error(`Invalid date "${String(value)}". Use YYYY-MM-DD.`);
	const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== match.slice(1, 4).join('-')) {
		throw new Error(`Invalid date "${String(value)}". Use YYYY-MM-DD.`);
	}
	return ms / 1000 - offsetSeconds;
}

export interface DayRange {
	from: number;
	until: number;
	firstDay: string;
	lastDay: string;
	days: number;
}

/**
 * Resolves a date preset into complete account-local days. `until` is exclusive and never later than the
 * start of the current local day, because the API only serves complete days.
 */
export function resolveRange(
	preset: string,
	offsetSeconds: number,
	nowSeconds: number,
	custom: { startDate?: unknown; endDate?: unknown } = {},
): DayRange {
	const todayStart = localDayStart(nowSeconds, offsetSeconds);
	let from: number;
	let until: number;
	switch (preset) {
		case 'lastDay':
			until = todayStart;
			from = until - DAY;
			break;
		case 'last7Days':
			until = todayStart;
			from = until - 7 * DAY;
			break;
		case 'last30Days':
			until = todayStart;
			from = until - 30 * DAY;
			break;
		case 'custom': {
			from = localDateToStart(custom.startDate, offsetSeconds);
			until = localDateToStart(custom.endDate, offsetSeconds) + DAY;
			if (until <= from) throw new Error('The end date must be on or after the start date.');
			if (until > todayStart) {
				throw new Error(
					`The end date must be a complete day: ${localDateLabel(todayStart - DAY, offsetSeconds)} or earlier in the account's time zone.`,
				);
			}
			break;
		}
		default:
			throw new Error(`Unknown date range "${preset}".`);
	}
	const days = Math.round((until - from) / DAY);
	if (days > MAX_RANGE_DAYS) {
		throw new Error(`A request can cover at most ${MAX_RANGE_DAYS} days; this range has ${days}.`);
	}
	return {
		from,
		until,
		firstDay: localDateLabel(from, offsetSeconds),
		lastDay: localDateLabel(until - DAY, offsetSeconds),
		days,
	};
}

function headerValue(headers: unknown, name: string): string | undefined {
	if (!headers || typeof headers !== 'object') return undefined;
	for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
		if (key.toLowerCase() === name) return Array.isArray(value) ? String(value[0]) : String(value);
	}
	return undefined;
}

export function parseRetryAfter(value: string | undefined): number | null {
	if (value === undefined) return null;
	const seconds = Number(value.trim());
	if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
	const date = Date.parse(value);
	if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
	return null;
}

/** One POST to the Reports API. HTTP error statuses are returned, not thrown, so callers can map them. */
export async function reportRequest(
	context: ApiContext,
	from: number,
	until: number,
): Promise<ApiResponse> {
	const credentials = await context.getCredentials(CREDENTIAL_NAME);
	let options;
	try {
		options = reportRequestOptions(credentials.baseUrl, from, until);
	} catch (error) {
		throw new NodeOperationError(context.getNode(), (error as Error).message);
	}

	let rawResponse: unknown;
	try {
		rawResponse = await context.helpers.httpRequestWithAuthentication.call(context, CREDENTIAL_NAME, options);
	} catch {
		throw new NodeOperationError(context.getNode(), TRANSPORT_ERROR);
	}
	const { statusCode, body, headers } = readReportResponse(rawResponse);
	return { statusCode, body, retryAfter: parseRetryAfter(headerValue(headers, 'retry-after')) };
}

const ERROR_GUIDANCE: Record<string, { status: number; message: string; description: string }> = {
	invalid_request: {
		status: 400,
		message: 'Hitsteps rejected the request dates',
		description: 'The node sends integer Unix-second boundaries; check the date range and account UTC offset.',
	},
	unauthorized: {
		status: 401,
		message: 'The Hitsteps report API key is not valid any more',
		description:
			'The key may have expired or been revoked, or the saved report was edited (editing a report invalidates its keys). Open the saved report in Hitsteps, create a new API key under "Reports API" and update the credential.',
	},
	not_available: {
		status: 403,
		message: 'This report is not available through the Reports API',
		description:
			'Open the saved report in Hitsteps and check that its Reports API section is shown. On most accounts only saved Pages and Referrers reports can have API keys. A very large report or range can also be refused: shorten the range.',
	},
	not_found: {
		status: 404,
		message: 'The Hitsteps Reports API was not found at this address',
		description: 'Try again later or contact Hitsteps support if this continues.',
	},
	report_unavailable: {
		status: 422,
		message: 'Hitsteps has no complete data for these days yet',
		description:
			'Recent days can still be processing; try again later. If this keeps happening, check that the credential\'s account UTC offset matches the time zone in your Hitsteps account settings, and that the range is within your plan\'s data history (at most 31 days per request). Unavailable data is not an empty report.',
	},
	custom_comparison_not_supported: {
		status: 422,
		message: 'Reports with a custom comparison period cannot be read through the API',
		description: 'Save the report with no comparison, previous period or previous year, then create a new API key.',
	},
	report_calendar_changed: {
		status: 422,
		message: 'The Hitsteps account time zone changed during the request',
		description: 'Update the account UTC offset in the credential to the new value and try again.',
	},
	rate_limited: {
		status: 429,
		message: 'Hitsteps Reports API rate limit reached',
		description:
			'Each key allows 6 requests per minute and 60 per hour, and each website 240 per hour across all keys. Results are cached for up to an hour, so poll less often.',
	},
	temporarily_unavailable: {
		status: 503,
		message: 'Hitsteps Reports API is temporarily busy',
		description: 'Try again after a few minutes.',
	},
};

export function apiErrorCode(response: ApiResponse): string {
	const code = response.body.error;
	return typeof code === 'string' && response.body.ok === false &&
		Object.prototype.hasOwnProperty.call(ERROR_GUIDANCE, code) && ERROR_GUIDANCE[code].status === response.statusCode
		? code
		: `http_${response.statusCode}`;
}

export function toApiError(node: INode, response: ApiResponse, itemIndex?: number): NodeApiError {
	const code = apiErrorCode(response);
	const guidance = response.statusCode >= 300 && response.statusCode < 400
		? { message: 'Hitsteps Reports API returned a redirect', description: 'Try again later or contact Hitsteps support.' }
		: ERROR_GUIDANCE[code] ?? {
			message: `Hitsteps Reports API returned HTTP ${response.statusCode}`,
			description: 'See the Hitsteps Reports API guide for this error.',
		};
	const retry = response.retryAfter !== null ? ` Retry after ${response.retryAfter} seconds.` : '';
	return new NodeApiError(node, {}, {
		message: guidance.message,
		description: `${guidance.description}${retry} (error: ${code})`,
		httpCode: String(response.statusCode),
		itemIndex,
	});
}

export function isSuccess(response: ApiResponse): boolean {
	const { result } = response.body;
	return response.statusCode === 200 && response.body.ok === true &&
		result !== null && typeof result === 'object' && !Array.isArray(result);
}

export function invalidResponseError(node: INode, itemIndex?: number): NodeOperationError {
	return new NodeOperationError(node, 'Hitsteps returned an unexpected response', {
		description: 'Try again later or contact Hitsteps support if this continues.',
		itemIndex,
	});
}

type JsonValue = IDataObject[string];

export interface ReportMeta extends IDataObject {
	report_id: JsonValue;
	report_revision: JsonValue;
	dataset: JsonValue;
	period_start: string;
	period_end: string;
	timezone_offset: JsonValue;
}

export function reportMeta(body: IDataObject, range: { firstDay: string; lastDay: string }): ReportMeta {
	const result = (body.result ?? {}) as IDataObject;
	return {
		report_id: body.report_id ?? null,
		report_revision: body.report_revision ?? null,
		dataset: result.dataset ?? null,
		period_start: range.firstDay,
		period_end: range.lastDay,
		timezone_offset: result.timezone_offset ?? null,
	};
}

/**
 * Flattens breakdown cells ({id, value, state}) into dimension_N, dimension_N_field and dimension_N_state.
 * Metric values stay exactly as sent: decimal strings or null, never converted to numbers.
 */
export function simplifyRow(row: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [key, value] of Object.entries(row)) {
		if (
			/^dimension_\d+$/.test(key) &&
			value !== null &&
			typeof value === 'object' &&
			!Array.isArray(value)
		) {
			const cell = value as IDataObject;
			out[key] = cell.value === undefined ? null : cell.value;
			out[`${key}_field`] = cell.id === undefined ? null : cell.id;
			out[`${key}_state`] = cell.state === undefined ? null : cell.state;
		} else {
			out[key] = value;
		}
	}
	return out;
}

export function reportRows(body: IDataObject): IDataObject[] {
	const rows = ((body.result ?? {}) as IDataObject).rows;
	return Array.isArray(rows) ? (rows as IDataObject[]) : [];
}

export function rowItems(
	body: IDataObject,
	meta: ReportMeta,
	simplify: boolean,
): IDataObject[] {
	return reportRows(body).map((row, index) => ({
		...meta,
		row_index: index,
		...(simplify ? simplifyRow(row) : { row }),
	}));
}

export function reportItem(body: IDataObject, meta: ReportMeta): IDataObject {
	const result = (body.result ?? {}) as IDataObject;
	return {
		...meta,
		row_count: reportRows(body).length,
		has_more: result.has_more ?? false,
		row_cap: result.row_cap ?? null,
		warnings: result.warnings ?? [],
		metrics: result.metrics ?? [],
		totals: result.totals ?? null,
		rows: result.rows ?? [],
		comparison: result.comparison ?? null,
		comparison_rows: result.comparison_rows ?? [],
		...(result.time_series_rows !== undefined ? { time_series_rows: result.time_series_rows } : {}),
		current: result.current ?? null,
	};
}
