'use strict';
// Unit tests against the built package (dist/). Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');

const G = require('../dist/nodes/Hitsteps/GenericFunctions.js');
const { Hitsteps } = require('../dist/nodes/Hitsteps/Hitsteps.node.js');
const { HitstepsTrigger } = require('../dist/nodes/HitstepsTrigger/HitstepsTrigger.node.js');
const { HitstepsReportApi } = require('../dist/credentials/HitstepsReportApi.credentials.js');

// 2026-11-06 10:00:00 UTC. With offset +02:00 the account-local "today" starts 2026-11-05 22:00 UTC.
const NOW = Date.UTC(2026, 10, 6, 10, 0, 0);
const TODAY_PLUS2 = Date.UTC(2026, 10, 5, 22, 0, 0) / 1000;
const DAY = 86400;

function withNow(ms, fn) {
	const real = Date.now;
	Date.now = () => ms;
	return Promise.resolve()
		.then(fn)
		.finally(() => {
			Date.now = real;
		});
}

function okBody(rows, extra = {}) {
	return {
		ok: true,
		version: 2,
		report_id: 42,
		report_revision: 3,
		result: {
			ok: true,
			version: 2,
			dataset: 'pages',
			timezone_offset: 7200,
			metrics: ['page_views', 'avg_time'],
			rows,
			totals: { page_views: '12', avg_time: '3.50' },
			comparison: null,
			comparison_rows: [],
			warnings: [],
			has_more: false,
			...extra,
		},
	};
}

const SAMPLE_ROWS = [
	{ dimension_1: { id: 'page.path', value: '/pricing', state: 'set' }, page_views: '10', avg_time: '3.25' },
	{ dimension_1: { id: 'page.path', value: null, state: 'missing' }, page_views: '2', avg_time: null },
];

function response(statusCode, body, headers = {}) {
	return { statusCode, body, headers };
}

function makeContext({ params = {}, credentials = {}, responses = [], items = 1, continueOnFail = false, mode = 'trigger', staticData = {} }) {
	const calls = [];
	const queue = [...responses];
	const creds = { apiKey: 'hsr2.test.secret', utcOffset: '+02:00', baseUrl: 'https://www.hitsteps.com', ...credentials };
	function send(options, credentialName) {
		calls.push({ credentialName, options });
		if (!queue.length) throw new Error('unexpected extra request');
		const reply = queue.shift();
		if (reply instanceof Error) throw reply;
		return reply;
	}
	const ctx = {
		calls,
		staticData,
		getInputData: () => Array.from({ length: items }, () => ({ json: {} })),
		getNodeParameter: (name, a, b) => {
			// execute: (name, itemIndex, fallback); poll: (name, fallback)
			const fallback = typeof a === 'number' ? b : a;
			return Object.prototype.hasOwnProperty.call(params, name) ? params[name] : fallback;
		},
		getCredentials: async () => creds,
		getNode: () => ({ id: '1', name: 'Hitsteps', type: 'n8n-nodes-hitsteps.hitsteps', typeVersion: 1, position: [0, 0], parameters: {} }),
		continueOnFail: () => continueOnFail,
		getMode: () => mode,
		logger: { warn: () => {} },
		getWorkflowStaticData: () => staticData,
		credentials: creds,
		credentialRequest: (options) => send(options),
		helpers: {
			httpRequestWithAuthentication: async function (credentialName, options) {
				return send(await new HitstepsReportApi().authenticate(creds, options), credentialName);
			},
			returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
		},
	};
	return ctx;
}

test('parseUtcOffset accepts account offsets and rejects bad ones', () => {
	assert.equal(G.parseUtcOffset('+02:00'), 7200);
	assert.equal(G.parseUtcOffset('-05:30'), -19800);
	assert.equal(G.parseUtcOffset('UTC+1'), 3600);
	assert.equal(G.parseUtcOffset('5.75'), 20700);
	assert.equal(G.parseUtcOffset('0'), 0);
	assert.equal(G.parseUtcOffset(''), 0);
	for (const bad of ['+15:00', '2:70', 'Europe/Berlin', '+02:10', '1e3']) {
		assert.throws(() => G.parseUtcOffset(bad), /Invalid account UTC offset/);
	}
	assert.equal(G.formatUtcOffset(-19800), '-05:30');
});

test('resolveRange uses complete account-local days and the 31-day limit', () => {
	const now = NOW / 1000;
	const day = G.resolveRange('lastDay', 7200, now);
	assert.deepEqual(day, { from: TODAY_PLUS2 - DAY, until: TODAY_PLUS2, firstDay: '2026-11-05', lastDay: '2026-11-05', days: 1 });
	const week = G.resolveRange('last7Days', 7200, now);
	assert.equal(week.until - week.from, 7 * DAY);
	assert.equal(week.firstDay, '2026-10-30');
	// Negative offset: 10:00 UTC is 05:00 local on Nov 6, so yesterday is Nov 5 starting 05:00 UTC.
	const ny = G.resolveRange('lastDay', -18000, now);
	assert.equal(ny.from, Date.UTC(2026, 10, 5, 5) / 1000);
	assert.equal(ny.firstDay, '2026-11-05');
	const custom = G.resolveRange('custom', 7200, now, { startDate: '2026-10-01', endDate: '2026-10-31T00:00:00.000+01:00' });
	assert.equal(custom.days, 31);
	assert.equal(custom.from, Date.UTC(2026, 8, 30, 22) / 1000);
	assert.throws(() => G.resolveRange('custom', 7200, now, { startDate: '2026-11-01', endDate: '2026-11-06' }), /complete day/);
	assert.throws(() => G.resolveRange('custom', 7200, now, { startDate: '2026-09-01', endDate: '2026-10-31' }), /at most 31 days/);
	assert.throws(() => G.resolveRange('custom', 7200, now, { startDate: '2026-02-30', endDate: '2026-03-01' }), /Invalid date/);
});

test('Get Data sends one POST with integer boundaries and returns simplified rows', () =>
	withNow(NOW, async () => {
		const ctx = makeContext({ params: { range: 'lastDay', output: 'rows', simplify: true, options: {} }, responses: [response(200, okBody(SAMPLE_ROWS))] });
		const [out] = await new Hitsteps().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		const { credentialName, options } = ctx.calls[0];
		assert.equal(credentialName, 'hitstepsReportApi');
		assert.equal(options.method, 'POST');
		assert.equal(options.url, 'https://www.hitsteps.com/api/reports-v2.php');
		assert.deepEqual(options.body, { from: TODAY_PLUS2 - DAY, until: TODAY_PLUS2 });
		assert.ok(Number.isInteger(options.body.from) && Number.isInteger(options.body.until));
		assert.equal(options.ignoreHttpStatusErrors, true);
		assert.equal(options.headers.Authorization, 'Bearer hsr2.test.secret');
		assert.equal(JSON.stringify(out).includes('hsr2.test.secret'), false);
		assert.equal(out.length, 2);
		assert.deepEqual(out[0].json, {
			report_id: 42, report_revision: 3, dataset: 'pages', period_start: '2026-11-05', period_end: '2026-11-05', timezone_offset: 7200,
			row_index: 0, dimension_1: '/pricing', dimension_1_field: 'page.path', dimension_1_state: 'set', page_views: '10', avg_time: '3.25',
		});
		assert.equal(out[1].json.dimension_1, null);
		assert.equal(out[1].json.dimension_1_state, 'missing');
		assert.equal(out[1].json.avg_time, null, 'null metric is kept, not turned into 0');
		assert.equal(typeof out[0].json.page_views, 'string', 'decimal strings are not converted to numbers');
		assert.deepEqual(out[0].pairedItem, { item: 0 });
	}));

test('Get Data whole-report output and raw rows', () =>
	withNow(NOW, async () => {
		const ctx = makeContext({ params: { range: 'last7Days', output: 'report', options: {} }, responses: [response(200, okBody(SAMPLE_ROWS, { row_cap: 25, has_more: true }))] });
		const [out] = await new Hitsteps().execute.call(ctx);
		assert.equal(out.length, 1);
		assert.equal(out[0].json.row_count, 2);
		assert.equal(out[0].json.has_more, true);
		assert.equal(out[0].json.row_cap, 25);
		assert.deepEqual(out[0].json.totals, { page_views: '12', avg_time: '3.50' });
		assert.equal(out[0].json.period_start, '2026-10-30');
		const raw = makeContext({ params: { range: 'lastDay', output: 'rows', simplify: false, options: {} }, responses: [response(200, okBody(SAMPLE_ROWS))] });
		const [rawOut] = await new Hitsteps().execute.call(raw);
		assert.deepEqual(rawOut[0].json.row, SAMPLE_ROWS[0]);
	}));

test('Get Data reuses one response for items with the same range (rate limit 6/min per key)', () =>
	withNow(NOW, async () => {
		const ctx = makeContext({ items: 3, params: { range: 'lastDay', output: 'report', options: {} }, responses: [response(200, okBody([]))] });
		const [out] = await new Hitsteps().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		assert.equal(out.length, 3);
		assert.deepEqual(out.map((o) => o.pairedItem.item), [0, 1, 2]);
	}));

test('Get Data maps API errors to clear NodeApiErrors', () =>
	withNow(NOW, async () => {
		const cases = [
			[401, 'unauthorized', /not valid any more/],
			[403, 'not_available', /not available through the Reports API/],
			[404, 'not_found', /not found/],
			[422, 'report_unavailable', /no complete data/],
			[422, 'custom_comparison_not_supported', /custom comparison/],
		];
		for (const [status, code, message] of cases) {
			const ctx = makeContext({ params: { range: 'lastDay', output: 'rows', options: {} }, responses: [response(status, { ok: false, error: code })] });
			await assert.rejects(new Hitsteps().execute.call(ctx), (error) => {
				assert.equal(error.constructor.name, 'NodeApiError');
				assert.match(error.message, message);
				assert.equal(String(error.httpCode), String(status));
				assert.match(error.description, new RegExp(`error: ${code}`));
				return true;
			});
			assert.equal(ctx.calls.length, 1, `${code} is not retried`);
		}
		const soft = makeContext({ continueOnFail: true, params: { range: 'lastDay', output: 'rows', options: {} }, responses: [response(401, { ok: false, error: 'unauthorized' })] });
		const [out] = await new Hitsteps().execute.call(soft);
		assert.match(out[0].json.error, /not valid any more/);
	}));

test('Get Data rejects a bad offset or custom range before calling the API', () =>
	withNow(NOW, async () => {
		const ctx = makeContext({ credentials: { utcOffset: 'Berlin' }, params: { range: 'lastDay', output: 'rows', options: {} } });
		await assert.rejects(new Hitsteps().execute.call(ctx), /Invalid account UTC offset/);
		const today = makeContext({ params: { range: 'custom', startDate: '2026-11-06', endDate: '2026-11-06', output: 'rows', options: {} } });
		await assert.rejects(new Hitsteps().execute.call(today), /complete day/);
		assert.equal(ctx.calls.length + today.calls.length, 0);
	}));

test('Get Data honours Retry-After once on 429 and stops after that', () =>
	withNow(NOW, async () => {
		const limited = response(429, { ok: false, error: 'rate_limited' }, { 'retry-after': '0' });
		const ctx = makeContext({ params: { range: 'lastDay', output: 'report', options: {} }, responses: [limited, response(200, okBody([]))] });
		const [out] = await new Hitsteps().execute.call(ctx);
		assert.equal(ctx.calls.length, 2);
		assert.equal(out.length, 1);

		const twice = makeContext({ params: { range: 'lastDay', output: 'report', options: {} }, responses: [limited, limited] });
		await assert.rejects(new Hitsteps().execute.call(twice), /rate limit/);
		assert.equal(twice.calls.length, 2);

		const off = makeContext({ params: { range: 'lastDay', output: 'report', options: { waitOnRateLimit: false } }, responses: [limited] });
		await assert.rejects(new Hitsteps().execute.call(off), (e) => /Retry after 0 seconds/.test(e.description));
		assert.equal(off.calls.length, 1);

		const long = makeContext({ params: { range: 'lastDay', output: 'report', options: {} }, responses: [response(429, { ok: false, error: 'rate_limited' }, { 'Retry-After': '900' })] });
		await assert.rejects(new Hitsteps().execute.call(long), (e) => /Retry after 900 seconds/.test(e.description));
		assert.equal(long.calls.length, 1, 'does not sleep for long windows');
	}));

test('Get Data retries 503 temporarily_unavailable at most twice', () =>
	withNow(NOW, async () => {
		const busy = response(503, { ok: false, error: 'temporarily_unavailable' }, { 'retry-after': '0' });
		const ctx = makeContext({ params: { range: 'lastDay', output: 'report', options: {} }, responses: [busy, busy, busy] });
		await assert.rejects(new Hitsteps().execute.call(ctx), /temporarily busy/);
		assert.equal(ctx.calls.length, 3);
	}));

function pollCtx(responses, staticData, extra = {}) {
	return makeContext({ params: { event: 'newCompletedDay', output: 'report' }, responses, staticData, ...extra });
}

test('Trigger emits the latest complete day once, deduped by day and revision', () =>
	withNow(NOW, async () => {
		const state = {};
		const first = pollCtx([response(200, okBody(SAMPLE_ROWS))], state);
		const out = await new HitstepsTrigger().poll.call(first);
		assert.equal(first.calls.length, 1);
		assert.deepEqual(first.calls[0].options.body, { from: TODAY_PLUS2 - DAY, until: TODAY_PLUS2 });
		assert.equal(out[0].length, 1);
		assert.equal(out[0][0].json.event_id, '2026-11-05:r3');
		assert.equal(out[0][0].json.period_start, '2026-11-05');
		assert.equal(state.nextDay, TODAY_PLUS2);
		// Same day again: no API call at all.
		const again = pollCtx([], state);
		assert.equal(await new HitstepsTrigger().poll.call(again), null);
		assert.equal(again.calls.length, 0);
	}));

test('Trigger emits the next day after local midnight', () =>
	withNow(NOW, async () => {
		const state = { offset: 7200, nextDay: TODAY_PLUS2 - DAY, notBefore: 0 };
		await new HitstepsTrigger().poll.call(pollCtx([response(200, okBody([]))], state));
		assert.equal(state.nextDay, TODAY_PLUS2);
	}).then(() =>
		withNow(NOW + DAY * 1000, async () => {
			const state = { offset: 7200, nextDay: TODAY_PLUS2, notBefore: 0 };
			const ctx = makeContext({ params: { event: 'newCompletedDay', output: 'rows', simplify: true }, responses: [response(200, okBody(SAMPLE_ROWS))], staticData: state });
			const out = await new HitstepsTrigger().poll.call(ctx);
			assert.deepEqual(ctx.calls[0].options.body, { from: TODAY_PLUS2, until: TODAY_PLUS2 + DAY });
			assert.equal(out[0].length, 2);
			assert.equal(out[0][0].json.event_id, '2026-11-06:r3');
			assert.equal(out[0][0].json.dimension_1, '/pricing');
		}),
	));

test('Trigger waits at least 15 minutes while a day is still processing', () =>
	withNow(NOW, async () => {
		const state = {};
		const ctx = pollCtx([response(422, { ok: false, error: 'report_unavailable' })], state);
		assert.equal(await new HitstepsTrigger().poll.call(ctx), null);
		assert.equal(state.nextDay, TODAY_PLUS2 - DAY, 'day not consumed');
		assert.ok(state.notBefore >= NOW / 1000 + 15 * 60 && state.notBefore <= NOW / 1000 + 20 * 60);
		const early = pollCtx([], state);
		assert.equal(await new HitstepsTrigger().poll.call(early), null);
		assert.equal(early.calls.length, 0, 'no API call inside the back-off window');
	}).then(() =>
		withNow(NOW + 21 * 60 * 1000, async () => {
			const state = { offset: 7200, nextDay: TODAY_PLUS2 - DAY, notBefore: NOW / 1000 + 16 * 60 };
			const ctx = pollCtx([response(200, okBody([]))], state);
			const out = await new HitstepsTrigger().poll.call(ctx);
			assert.equal(ctx.calls.length, 1);
			assert.equal(out[0][0].json.row_count, 0, 'whole-report output still announces an empty day');
		}),
	));

test('Trigger backs off on 429/503 using Retry-After', () =>
	withNow(NOW, async () => {
		const state = {};
		await new HitstepsTrigger().poll.call(pollCtx([response(429, { ok: false, error: 'rate_limited' }, { 'retry-after': '600' })], state));
		assert.ok(state.notBefore >= NOW / 1000 + 600);
		const s2 = {};
		await new HitstepsTrigger().poll.call(pollCtx([response(503, { ok: false, error: 'temporarily_unavailable' }, { 'retry-after': '5' })], s2));
		assert.ok(s2.notBefore >= NOW / 1000 + 60, 'minimum one minute');
	}));

test('Trigger throws configuration errors but only logs a day stuck for 48 hours', () =>
	withNow(NOW, async () => {
		await assert.rejects(new HitstepsTrigger().poll.call(pollCtx([response(401, { ok: false, error: 'unauthorized' })], {})), /not valid any more/);
		await assert.rejects(new HitstepsTrigger().poll.call(pollCtx([response(403, { ok: false, error: 'not_available' })], {})), /not available/);
		const warnings = [];
		const state = { offset: 7200, nextDay: TODAY_PLUS2 - 3 * DAY, notBefore: 0 };
		const ctx = pollCtx([response(422, { ok: false, error: 'report_unavailable' })], state);
		ctx.logger = { warn: (m) => warnings.push(m) };
		assert.equal(await new HitstepsTrigger().poll.call(ctx), null, 'no throw: n8n would drop the back-off state');
		assert.match(warnings[0], /still no complete data for 2026-11-03/);
		assert.equal(state.nextDay, TODAY_PLUS2 - 3 * DAY);
		assert.ok(state.notBefore > NOW / 1000);
	}));

test('Trigger caps catch-up after downtime and resets on a new offset', () =>
	withNow(NOW, async () => {
		const state = { offset: 7200, nextDay: TODAY_PLUS2 - 30 * DAY, notBefore: 0 };
		const ctx = pollCtx([response(200, okBody([]))], state);
		await new HitstepsTrigger().poll.call(ctx);
		assert.equal(ctx.calls[0].options.body.from, TODAY_PLUS2 - 7 * DAY);
		const moved = { offset: 3600, nextDay: 1, notBefore: 0 };
		const c2 = pollCtx([response(200, okBody([]))], moved);
		await new HitstepsTrigger().poll.call(c2);
		assert.equal(c2.calls[0].options.body.from, TODAY_PLUS2 - DAY);
	}));

test('Trigger manual test fetch does not change saved state and explains errors', () =>
	withNow(NOW, async () => {
		const state = { offset: 7200, nextDay: TODAY_PLUS2, notBefore: 0, lastEventId: 'x' };
		const snapshot = JSON.stringify(state);
		const ctx = pollCtx([response(200, okBody(SAMPLE_ROWS))], state, { mode: 'manual' });
		const out = await new HitstepsTrigger().poll.call(ctx);
		assert.equal(ctx.calls.length, 1, 'manual fetch ignores the dedupe');
		assert.equal(out[0][0].json.event_id, '2026-11-05:r3');
		assert.equal(JSON.stringify(state), snapshot);
		const busy = pollCtx([response(422, { ok: false, error: 'report_unavailable' })], {}, { mode: 'manual' });
		await assert.rejects(new HitstepsTrigger().poll.call(busy), /no complete data/);
	}));

// Mirrors n8n's declarative credential test (packages/cli credentials-tester.service.ts, n8n 2.50):
// RoutingNode sends test.request through httpRequestWithAuthentication (our authenticate hook decides the
// final options), the JSON body becomes the item, and the first responseSuccessBody rule whose key equals
// its value fails the test. A transport error fails it with n8n's own message.
async function checkCredential(ctx) {
	const type = new HitstepsReportApi();
	let options;
	try {
		options = await type.authenticate(ctx.credentials, { ...type.test.request, returnFullResponse: true, timeout: 300000 });
	} catch (error) {
		return { status: 'Error', message: error.message };
	}
	assert.equal(options.ignoreHttpStatusErrors, true, 'status answers must reach the body rules');
	let reply;
	try {
		reply = ctx.credentialRequest(options);
	} catch {
		return { status: 'Error', message: 'ECONNRESET' };
	}
	let body = reply.body;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {}
	}
	const json = Array.isArray(body) ? body[0] : body;
	for (const rule of type.test.rules) {
		assert.equal(rule.type, 'responseSuccessBody');
		const actual = json !== null && typeof json === 'object' ? json[rule.properties.key] : undefined;
		if (actual === rule.properties.value) return { status: 'Error', message: rule.properties.message };
	}
	return { status: 'OK', message: 'Connection successful!' };
}

const probeAnswer = response(422, { ok: false, error: 'report_unavailable' });
const runAction = (ctx) => new Hitsteps().execute.call(ctx);
const runTrigger = (ctx) => new HitstepsTrigger().poll.call(ctx);
const nodeParams = { range: 'lastDay', output: 'report', options: {} };

test('all paths accept missing, blank and canonical legacy Base URLs', async () => {
	for (const baseUrl of [undefined, null, '', '  ', 'https://www.hitsteps.com', ' https://www.hitsteps.com/// ']) {
		for (const [run, reply] of [[checkCredential, probeAnswer], [runAction, response(200, okBody([]))], [runTrigger, response(200, okBody([]))]]) {
			const ctx = makeContext({ credentials: { baseUrl }, params: nodeParams, mode: 'manual', responses: [reply] });
			const result = await run(ctx);
			if (run === checkCredential) assert.equal(result.status, 'OK');
			assert.equal(ctx.calls.length, 1);
			const { options } = ctx.calls[0];
			assert.equal(options.url ?? options.uri, 'https://www.hitsteps.com/api/reports-v2.php');
			assert.equal(options.method, 'POST');
			assert.equal(options.headers.Authorization, 'Bearer hsr2.test.secret');
			assert.equal(options.maxRedirects, 0);
			if (run === checkCredential) assert.deepEqual(options.body, { from: 86400, until: 172800 });
		}
	}
});

test('legacy overrides fail before authentication or transport on all three paths', async () => {
	for (const baseUrl of [
		'https://other.invalid', 'http://www.hitsteps.com', 'https://hitsteps.com',
		'https://www.hitsteps.com:443', 'https://www.hitsteps.com/another-path', 'https://www.hitsteps.com?x=1',
		'https://www.hitsteps.com#x', 'https://www.hitsteps.com@other.invalid', '//', false,
	]) {
		const ctx = makeContext({ credentials: { baseUrl }, params: nodeParams, mode: 'manual' });
		const testResult = await checkCredential(ctx);
		assert.equal(testResult.status, 'Error');
		assert.match(testResult.message, /Set Base URL/);
		await assert.rejects(runAction(ctx), /Set Base URL/);
		await assert.rejects(runTrigger(ctx), /Set Base URL/);
		assert.equal(ctx.calls.length, 0);
	}
	const auth = new HitstepsReportApi().authenticate;
	await assert.rejects(auth({ apiKey: 'hsr2.test.secret' }, { method: 'POST', url: 'https://other.invalid' }), /Use POST/);
	const options = await auth({ apiKey: 'hsr2.test.secret' }, {
		method: 'POST', url: 'https://www.hitsteps.com/api/reports-v2.php', uri: 'https://other.invalid',
		headers: { Host: 'other.invalid' }, maxRedirects: 9, skipSslCertificateValidation: true,
	});
	assert.equal(options.uri, undefined);
	assert.equal(options.headers.Host, undefined);
	assert.equal(options.maxRedirects, 0);
	assert.equal(options.skipSslCertificateValidation, false);
});

test('credential probe accepts only the documented historical result', async () => {
	const replies = [
		[probeAnswer, 'OK'],
		[response(422, '{ "ok": false, "error": "report_unavailable" }'), 'OK'],
		[response(200, okBody([])), 'Error', /unexpected response/],
		[response(422, { ok: true, error: 'report_unavailable' }), 'Error'],
		[response(422, { error: 'report_unavailable' }), 'Error'],
		[response(422, { ok: false }), 'Error', /unexpected response/],
		[response(422, { ok: false, error: 'report_calendar_changed' }), 'Error'],
		[response(422, { ok: false, error: 'custom_comparison_not_supported' }), 'Error'],
		[response(400, { ok: false, error: 'invalid_request' }), 'Error'],
		[response(404, { ok: false, error: 'not_found' }), 'Error'],
		[response(401, { ok: false, error: 'unauthorized' }), 'Error', /Create a new API key/],
		[response(403, { ok: false, error: 'not_available' }), 'Error', /Reports API section/],
		[response(429, { ok: false, error: 'rate_limited' }), 'Error', /few minutes/],
		[response(503, { ok: false, error: 'temporarily_unavailable' }), 'Error', /few minutes/],
		[response(503, { ok: false, error: 'service_unavailable' }), 'Error', /few minutes/],
		[response(200, '<html>Sign in</html>'), 'Error'],
		[response(200, []), 'Error'],
	];
	for (const [reply, status, guidance] of replies) {
		const ctx = makeContext({ credentials: { utcOffset: 'intentionally unused' }, responses: [reply] });
		const result = await checkCredential(ctx);
		assert.equal(result.status, status);
		if (guidance) assert.match(result.message, guidance);
	}
});

test('all paths refuse redirects and sanitize upstream and transport errors', async () => {
	const sensitive = 'hsr2.test.secret arbitrary upstream body';
	const headers = { location: 'https://redirect.invalid', authorization: sensitive };
	const transportError = Object.assign(new Error(sensitive), { config: { headers }, response: { data: sensitive } });
	function assertSafe(error) {
		assert.doesNotMatch(JSON.stringify(error) + String(error) + error.stack, /hsr2\.test\.secret|arbitrary upstream body|redirect\.invalid/);
		return true;
	}
	for (const reply of [
		response(307, { ok: false, error: sensitive, message: sensitive, headers }, headers),
		response(400, { ok: false, error: '__proto__', message: sensitive, headers }, headers),
		transportError,
	]) {
		for (const run of [checkCredential, runAction, runTrigger]) {
			const ctx = makeContext({ params: nodeParams, mode: 'manual', responses: [reply] });
			if (run === checkCredential) {
				// n8n's body rules cannot read the status code, so an unknown error code is not mapped;
				// the redirect is still refused and the result never repeats upstream text.
				const result = await run(ctx);
				if (reply instanceof Error) assert.equal(result.status, 'Error');
				assertSafe(result);
				assert.equal(ctx.calls[0].options.disableFollowRedirect, true);
				assert.equal(ctx.calls[0].options.maxRedirects, 0);
			} else {
				await assert.rejects(run(ctx), assertSafe);
				assert.equal(ctx.calls[0].options.disableFollowRedirect, true);
			}
			assert.equal(ctx.calls.length, 1);
		}
	}
});

test('Node descriptions follow n8n conventions', () => {
	const action = new Hitsteps().description;
	const trigger = new HitstepsTrigger().description;
	assert.equal(action.name, 'hitsteps');
	assert.equal(trigger.name, 'hitstepsTrigger');
	assert.equal(trigger.polling, true);
	assert.deepEqual(trigger.inputs, []);
	assert.deepEqual(action.credentials, [{ name: 'hitstepsReportApi', required: true }]);
	assert.deepEqual(trigger.credentials, [{ name: 'hitstepsReportApi', required: true }]);
	assert.equal(new Hitsteps().methods, undefined, 'no programmatic credential test (deprecated request helper)');
	assert.equal(new HitstepsTrigger().methods, undefined);
	const credentialTest = new HitstepsReportApi().test;
	assert.deepEqual(credentialTest.request, { method: 'POST', url: 'https://www.hitsteps.com/api/reports-v2.php', body: { from: 86400, until: 172800 } });
	assert.ok(!credentialTest.rules.some((rule) => rule.properties.value === 'report_unavailable'));
	const range = action.properties.find((property) => property.name === 'range');
	assert.equal(range.required, true);
	const pkg = require('../package.json');
	assert.equal(pkg.dependencies, undefined, 'no run-time dependencies');
	assert.ok(pkg.keywords.includes('n8n-community-node-package'));
});
