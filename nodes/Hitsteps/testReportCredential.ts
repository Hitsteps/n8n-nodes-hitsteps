import type { ICredentialTestFunction } from 'n8n-workflow';

import {
	authenticateReportRequest,
	readReportResponse,
	reportRequestOptions,
	TRANSPORT_ERROR,
} from './ReportsEndpoint';

export const testReportCredential: ICredentialTestFunction = async function (credential) {
	const data = credential.data ?? {};
	let options;
	try {
		// The API checks the key before the dates. A valid key cannot have data for this historical day.
		options = await authenticateReportRequest(data, reportRequestOptions(data.baseUrl, 86400, 172800));
	} catch (error) {
		return { status: 'Error', message: (error as Error).message };
	}

	let rawResponse: unknown;
	try {
		// n8n 2.46 CredentialTestContext exposes only the legacy request adapter.
		// eslint-disable-next-line @n8n/community-nodes/no-deprecated-workflow-functions
		rawResponse = await this.helpers.request({
			uri: options.url,
			method: options.method,
			headers: options.headers,
			body: options.body,
			json: true,
			resolveWithFullResponse: true,
			simple: false,
			followRedirect: false,
			maxRedirects: 0,
			strictSSL: true,
			timeout: options.timeout,
		});
	} catch {
		return { status: 'Error', message: TRANSPORT_ERROR };
	}
	const { statusCode, body } = readReportResponse(rawResponse);
	if (statusCode === 422 && body.ok === false && body.error === 'report_unavailable') {
		return { status: 'OK', message: 'Connection successful!' };
	}
	if (statusCode === 401 && body.ok === false && body.error === 'unauthorized') {
		return {
			status: 'Error',
			message: 'Hitsteps did not accept this key. Create a new API key in the saved report and update the credential.',
		};
	}
	if (statusCode === 429 || statusCode === 503) {
		return { status: 'Error', message: 'Hitsteps could not check the key right now. Try again in a few minutes.' };
	}
	if (statusCode === 403 && body.ok === false && body.error === 'not_available') {
		return { status: 'Error', message: 'Open the saved report in Hitsteps and check that its Reports API section is shown.' };
	}
	return { status: 'Error', message: 'The Hitsteps Reports API returned an unexpected response. Try again or contact Hitsteps support.' };
};
