import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	apiErrorCode,
	CREDENTIAL_NAME,
	DAY,
	formatUtcOffset,
	invalidResponseError,
	isSuccess,
	localDateLabel,
	localDayStart,
	outputProperties,
	parseUtcOffset,
	reportItem,
	reportMeta,
	reportRequest,
	rowItems,
	toApiError,
} from '../Hitsteps/GenericFunctions';

import { testReportCredential } from '../Hitsteps/testReportCredential';

/** Minimum time between API checks while a day is still processing (plus random jitter). */
const RECHECK_SECONDS = 15 * 60;
const JITTER_SECONDS = 5 * 60;
/** After an outage, catch up at most this many missed days. */
const MAX_CATCH_UP_DAYS = 7;
/** A day still unavailable this long after it ended is logged as a warning. */
const STUCK_AFTER_SECONDS = 48 * 3600;

interface TriggerState {
	offset?: number;
	nextDay?: number;
	notBefore?: number;
	lastEventId?: string;
}

export class HitstepsTrigger implements INodeType {
	methods = { credentialTest: { testReportCredential } };

	description: INodeTypeDescription = {
		displayName: 'Hitsteps Trigger',
		name: 'hitstepsTrigger',
		icon: { light: 'file:../Hitsteps/hitsteps.svg', dark: 'file:../Hitsteps/hitsteps.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: 'New completed day',
		description: 'Starts the workflow once per day when a saved Hitsteps report has data for a new complete day',
		defaults: {
			name: 'Hitsteps Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'hitstepsReportApi',
				required: true,
				testedBy: 'testReportCredential',
			},
		],
		properties: [
			{
				displayName: 'Trigger On',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'New Completed Day',
						value: 'newCompletedDay',
						description:
							'Once per account-local day, when the saved report has data for the day that just ended',
					},
				],
				default: 'newCompletedDay',
			},
			{
				displayName:
					'Polling every few minutes is fine: the node only calls Hitsteps when a new day is due, and at most every 15 minutes while that day is still processing.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			...outputProperties,
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const credentials = await this.getCredentials(CREDENTIAL_NAME);
		let offset: number;
		try {
			offset = parseUtcOffset(credentials.utcOffset);
		} catch (error) {
			throw new NodeOperationError(this.getNode(), (error as Error).message);
		}
		const output = this.getNodeParameter('output') as string;
		const simplify = output === 'rows' ? (this.getNodeParameter('simplify', true) as boolean) : false;

		const now = Math.floor(Date.now() / 1000);
		const latestDay = localDayStart(now, offset) - DAY;
		const manual = this.getMode() === 'manual';
		const state = this.getWorkflowStaticData('node') as TriggerState;

		if (!manual) {
			if (state.offset !== offset || typeof state.nextDay !== 'number') {
				// First activation (or a new offset): start with the most recent complete day, no backfill.
				state.offset = offset;
				state.nextDay = latestDay;
				state.notBefore = 0;
			}
			if (state.nextDay < latestDay - (MAX_CATCH_UP_DAYS - 1) * DAY) {
				state.nextDay = latestDay - (MAX_CATCH_UP_DAYS - 1) * DAY;
			}
			if (state.nextDay > latestDay) return null;
			if (typeof state.notBefore === 'number' && now < state.notBefore) return null;
		}

		const day = manual ? latestDay : (state.nextDay as number);
		const label = localDateLabel(day, offset);
		const response = await reportRequest(this, day, day + DAY);

		if (!isSuccess(response)) {
			if (response.statusCode === 200) throw invalidResponseError(this.getNode());
			if (manual) throw toApiError(this.getNode(), response);
			const code = apiErrorCode(response);
			const jitter = Math.floor(Math.random() * JITTER_SECONDS);
			if (response.statusCode === 429 || response.statusCode === 503) {
				state.notBefore = now + Math.max(response.retryAfter ?? 60, 60) + jitter;
				return null;
			}
			if (code === 'report_unavailable' || code === 'report_calendar_changed') {
				// Day still processing. Do not throw: n8n discards static-data changes from a failed poll, so a
				// throw would lose this back-off and re-call the API on every poll.
				state.notBefore = now + RECHECK_SECONDS + jitter;
				if (now - (day + DAY) > STUCK_AFTER_SECONDS) {
					this.logger.warn(
						`Hitsteps Trigger: still no complete data for ${label} (account offset ${formatUtcOffset(offset)}). Check the credential's account UTC offset; use "Fetch Test Event" to see the API answer.`,
					);
				}
				return null;
			}
			// Invalid key, report not available, API missing: a configuration problem the user must fix.
			throw toApiError(this.getNode(), response);
		}

		const body = response.body;
		const meta = reportMeta(body, { firstDay: label, lastDay: label });
		const eventId = `${label}:r${String(body.report_revision ?? '')}`;
		if (!manual) {
			state.nextDay = day + DAY;
			state.notBefore = 0;
			state.lastEventId = eventId;
		}

		const json: IDataObject[] =
			output === 'report'
				? [{ event_id: eventId, ...reportItem(body, meta) }]
				: rowItems(body, meta, simplify).map((row) => ({ event_id: eventId, ...row }));
		if (json.length === 0) return manual ? [[{ json: { event_id: eventId, ...meta, row_count: 0 } }]] : null;
		return [this.helpers.returnJsonArray(json)];
	}
}
