import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

import {
	CREDENTIAL_NAME,
	type ApiResponse,
	type DayRange,
	invalidResponseError,
	isSuccess,
	outputProperties,
	parseUtcOffset,
	reportItem,
	reportMeta,
	reportRequest,
	resolveRange,
	rowItems,
	toApiError,
} from './GenericFunctions';

import { testReportCredential } from './testReportCredential';

/** Longest Retry-After the node waits for inside one execution. */
const MAX_WAIT_SECONDS = 120;

export class Hitsteps implements INodeType {
	methods = { credentialTest: { testReportCredential } };

	description: INodeTypeDescription = {
		displayName: 'Hitsteps',
		name: 'hitsteps',
		icon: { light: 'file:hitsteps.svg', dark: 'file:hitsteps.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle:
			'={{"Get report data: " + ({ lastDay: "last complete day", last7Days: "last 7 days", last30Days: "last 30 days", custom: "custom range" }[$parameter["range"]] || $parameter["range"])}}',
		description: 'Read a saved Hitsteps report (Pages, Referrers) through the Reports API',
		defaults: {
			name: 'Hitsteps',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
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
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Report', value: 'report' }],
				default: 'report',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['report'] } },
				options: [
					{
						name: 'Get Data',
						value: 'getData',
						description: 'Get the rows and totals of the saved report for complete days',
						action: 'Get report data',
					},
				],
				default: 'getData',
			},
			{
				displayName:
					'The credential\'s API key selects one saved report. Days follow your Hitsteps account time zone; today is never included because only complete days are available.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Date Range',
				name: 'range',
				type: 'options',
				displayOptions: { show: { resource: ['report'], operation: ['getData'] } },
				options: [
					{ name: 'Last Complete Day', value: 'lastDay' },
					{ name: 'Last 7 Complete Days', value: 'last7Days' },
					{ name: 'Last 30 Complete Days', value: 'last30Days' },
					{ name: 'Custom', value: 'custom' },
				],
				default: 'lastDay',
				description: 'Complete days in the Hitsteps account time zone. One request covers at most 31 days.',
			},
			{
				displayName: 'Start Date',
				name: 'startDate',
				type: 'string',
				placeholder: 'YYYY-MM-DD',
				required: true,
				displayOptions: { show: { resource: ['report'], operation: ['getData'], range: ['custom'] } },
				default: '',
				description: 'First included day (account-local date, YYYY-MM-DD)',
			},
			{
				displayName: 'End Date',
				name: 'endDate',
				type: 'string',
				placeholder: 'YYYY-MM-DD',
				required: true,
				displayOptions: { show: { resource: ['report'], operation: ['getData'], range: ['custom'] } },
				default: '',
				description: 'Last included day (account-local date, YYYY-MM-DD). Must be before today.',
			},
			...outputProperties.map((property) => ({
				...property,
				displayOptions: {
					show: {
						resource: ['report'],
						operation: ['getData'],
						...(property.displayOptions?.show ?? {}),
					},
				},
			})),
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['report'], operation: ['getData'] } },
				options: [
					{
						displayName: 'Wait When Rate Limited',
						name: 'waitOnRateLimit',
						type: 'boolean',
						default: true,
						description: `Whether to wait and retry once when Hitsteps asks to slow down (Retry-After up to ${MAX_WAIT_SECONDS} seconds) instead of failing`,
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials(CREDENTIAL_NAME);
		// Same range in the same run = one API call; each key allows only 6 calls per minute.
		const responses = new Map<string, ApiResponse>();

		for (let i = 0; i < items.length; i++) {
			try {
				const range = this.getNodeParameter('range', i) as string;
				const output = this.getNodeParameter('output', i) as string;
				const simplify = output === 'rows' ? (this.getNodeParameter('simplify', i, true) as boolean) : false;
				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				const waitOnRateLimit = options.waitOnRateLimit !== false;

				let offset: number;
				let days: DayRange;
				try {
					offset = parseUtcOffset(credentials.utcOffset);
					days = resolveRange(range, offset, Math.floor(Date.now() / 1000), {
						startDate: range === 'custom' ? this.getNodeParameter('startDate', i) : undefined,
						endDate: range === 'custom' ? this.getNodeParameter('endDate', i) : undefined,
					});
				} catch (error) {
					throw new NodeOperationError(this.getNode(), (error as Error).message, { itemIndex: i });
				}

				const cacheKey = `${days.from}:${days.until}`;
				let response = responses.get(cacheKey);
				if (!response) {
					response = await reportRequest(this, days.from, days.until);
					for (let attempt = 0; attempt < 2; attempt++) {
						const retryable = response.statusCode === 429 || response.statusCode === 503;
						const wait = response.retryAfter ?? (response.statusCode === 503 ? 30 : null);
						if (!retryable || !waitOnRateLimit || wait === null || wait > MAX_WAIT_SECONDS) break;
						if (response.statusCode === 429 && attempt > 0) break;
						await sleep((wait + 1) * 1000);
						response = await reportRequest(this, days.from, days.until);
					}
					responses.set(cacheKey, response);
				}

				if (!isSuccess(response)) {
					if (response.statusCode === 200) throw invalidResponseError(this.getNode(), i);
					throw toApiError(this.getNode(), response, i);
				}

				const meta = reportMeta(response.body, days);
				const json =
					output === 'report'
						? [reportItem(response.body, meta)]
						: rowItems(response.body, meta, simplify);
				for (const entry of json) {
					returnData.push({ json: entry, pairedItem: { item: i } });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				const nodeError =
					error instanceof NodeApiError || error instanceof NodeOperationError
						? error
						: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
				throw nodeError;
			}
		}

		return [returnData];
	}
}
