import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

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
			default: 'https://www.hitsteps.com',
			description: 'Change only if Hitsteps support or your white-label dashboard gives you a different address',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Checks the key only (the API checks the key before the dates): a fixed one-day window from 1970 is
	// never available, so a valid key answers an error such as report_unavailable, while a wrong, expired or
	// revoked key answers 401 unauthorized. HTTP errors are read from the body instead of failing the test.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{ ($credentials.baseUrl || "https://www.hitsteps.com").replace(/\\/+$/, "") }}',
			url: '/api/reports-v2.php',
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: { from: 86400, until: 172800 },
			json: true,
			ignoreHttpStatusErrors: true,
		},
		rules: [
			{
				type: 'responseSuccessBody',
				properties: {
					key: 'error',
					value: 'unauthorized',
					message:
						'Hitsteps did not accept this key. It may be mistyped, expired or revoked, or the saved report was edited. Create a new key in the saved report.',
				},
			},
			{
				type: 'responseSuccessBody',
				properties: {
					key: 'error',
					value: 'not_found',
					message: 'The Hitsteps Reports API was not found at this Base URL.',
				},
			},
			{
				type: 'responseSuccessBody',
				properties: {
					key: 'ok',
					value: undefined,
					message: 'This address did not answer like the Hitsteps Reports API. Check the Base URL.',
				},
			},
		],
	};
}
