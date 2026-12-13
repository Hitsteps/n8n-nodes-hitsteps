import type {
	Icon,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

import { authenticateReportRequest, REPORTS_ORIGIN } from '../nodes/Hitsteps/ReportsEndpoint';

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
}
