import type {
	Icon,
	IAuthenticateRuleResponseSuccessBody,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

import { authenticateReportRequest, REPORTS_ENDPOINT, REPORTS_ORIGIN } from '../nodes/Hitsteps/ReportsEndpoint';

const UNEXPECTED = 'The Hitsteps Reports API returned an unexpected response. Try again or contact Hitsteps support.';
const NEW_KEY = 'Hitsteps did not accept this key. Create a new API key in the saved report and update the credential.';
const RETRY = 'Hitsteps could not check the key right now. Try again in a few minutes.';
const NOT_SHOWN = 'Open the saved report in Hitsteps and check that its Reports API section is shown.';

const failWhen = (key: string, value: unknown, message: string): IAuthenticateRuleResponseSuccessBody => ({
	type: 'responseSuccessBody',
	properties: { key, value, message },
});

/**
 * The API checks the key before the dates, so a valid key answers this historical day with
 * {"ok":false,"error":"report_unavailable"} and every other documented answer is a failure.
 * n8n fails the test when a rule's body value matches; the authenticate hook pins the endpoint,
 * keeps HTTP status answers readable and refuses redirects.
 */
const credentialTestRules: IAuthenticateRuleResponseSuccessBody[] = [
	failWhen('ok', undefined, UNEXPECTED),
	failWhen('ok', true, UNEXPECTED),
	failWhen('error', undefined, UNEXPECTED),
	failWhen('error', 'unauthorized', NEW_KEY),
	failWhen('error', 'rate_limited', RETRY),
	failWhen('error', 'temporarily_unavailable', RETRY),
	failWhen('error', 'service_unavailable', RETRY),
	failWhen('error', 'not_available', NOT_SHOWN),
	...[
		'not_found',
		'method_not_allowed',
		'request_too_large',
		'unsupported_media_type',
		'invalid_request',
		'custom_comparison_not_supported',
		'report_calendar_changed',
	].map((code) => failWhen('error', code, UNEXPECTED)),
];

export class HitstepsReportApi implements ICredentialType {
	name = 'hitstepsReportApi';

	displayName = 'Hitsteps Reports API';

	icon: Icon = { light: 'file:../nodes/Hitsteps/hitsteps.svg', dark: 'file:../nodes/Hitsteps/hitsteps.dark.svg' };

	documentationUrl = 'https://www.hitsteps.com/api/reports-guide.html';

	properties: INodeProperties[] = [
		{
			displayName:
				'In Hitsteps, open a saved Pages or Referrers report, expand "Reports API" and click "Create API key". One key reads one saved report; editing the report or the key expiring makes it stop working.',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Report API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'hsr2.…',
			description: 'The key shown once when you created it in the saved report\'s Reports API section',
		},
		{
			displayName: 'Account UTC Offset',
			name: 'utcOffset',
			type: 'string',
			required: true,
			default: '+00:00',
			placeholder: '+02:00',
			description:
				'The fixed time zone offset of your Hitsteps account (Account settings), for example +02:00 or -05:00. Report days start at this local midnight; a wrong value makes every day look unavailable.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: REPORTS_ORIGIN,
			description: 'Leave this blank or use https://www.hitsteps.com. Replace any address saved by an earlier version.',
		},
	];

	authenticate = authenticateReportRequest;

	test: ICredentialTestRequest = {
		request: {
			method: 'POST',
			url: REPORTS_ENDPOINT,
			body: { from: 86400, until: 172800 },
		},
		rules: credentialTestRules,
	};
}
