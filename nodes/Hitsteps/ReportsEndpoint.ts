import type { ICredentialDataDecryptedObject, IDataObject, IHttpRequestOptions } from 'n8n-workflow';

export const REPORTS_ORIGIN = 'https://www.hitsteps.com';
export const REPORTS_ENDPOINT = `${REPORTS_ORIGIN}/api/reports-v2.php`;
const LEGACY_URL_ERROR =
	'Set Base URL to https://www.hitsteps.com or leave it blank, then save and retest this credential. Contact Hitsteps support if your report key needs replacing.';
export const TRANSPORT_ERROR = "Could not reach the Hitsteps Reports API. Try again or check your n8n instance's connectivity.";

const reportTransportOptions = {
	method: 'POST',
	url: REPORTS_ENDPOINT,
	json: true,
	returnFullResponse: true,
	ignoreHttpStatusErrors: true,
	disableFollowRedirect: true,
	maxRedirects: 0,
	skipSslCertificateValidation: false,
	timeout: 30000,
} satisfies IHttpRequestOptions;

function validateLegacyBaseUrl(baseUrl: unknown): void {
	if (baseUrl == null) return;
	if (typeof baseUrl === 'string') {
		const value = baseUrl.trim();
		if (value === '' || value.replace(/\/+$/, '') === REPORTS_ORIGIN) return;
	}
	throw new Error(LEGACY_URL_ERROR);
}

export function reportRequestOptions(baseUrl: unknown, from: number, until: number): IHttpRequestOptions {
	validateLegacyBaseUrl(baseUrl);
	return { ...reportTransportOptions, body: { from, until } };
}

export async function authenticateReportRequest(
	credentials: ICredentialDataDecryptedObject,
	options: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	validateLegacyBaseUrl(credentials.baseUrl);
	// n8n can also call this through its predefined credential integration.
	if (options.method !== 'POST' || options.url !== REPORTS_ENDPOINT || options.baseURL) {
		throw new Error('Use POST https://www.hitsteps.com/api/reports-v2.php with this credential.');
	}
	if (typeof credentials.apiKey !== 'string' || credentials.apiKey.trim() === '' || /[\r\n]/.test(credentials.apiKey)) {
		throw new Error('Enter the API key from your saved Hitsteps report.');
	}
	return {
		...reportTransportOptions,
		body: options.body,
		abortSignal: options.abortSignal,
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			Authorization: `Bearer ${credentials.apiKey}`,
		},
	};
}

export function readReportResponse(raw: unknown) {
	const response = (raw ?? {}) as { statusCode?: number; headers?: unknown; body?: unknown };
	let body = response.body;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			body = undefined;
		}
	}
	const { statusCode, headers } = response;
	return {
		statusCode: typeof statusCode === 'number' && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
			? statusCode
			: 0,
		body: body && typeof body === 'object' && !Array.isArray(body) ? (body as IDataObject) : {},
		headers,
	};
}
