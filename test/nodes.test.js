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
		helpers: {
			httpRequestWithAuthentication: async function (credentialName, options) {
				calls.push({ credentialName, options });
				if (!queue.length) throw new Error('unexpected extra request');
				return queue.shift();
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
		assert.equal(JSON.stringify(options).includes('hsr2.test.secret'), false, 'key only goes through the credential');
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

test('Credential test checks the key without depending on the offset', () => {
	const cred = new HitstepsReportApi();
	assert.equal(cred.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
	const evalExpr = (expr, $credentials) => new Function('$credentials', `return (${expr.replace(/^=\{\{/, '').replace(/\}\}$/, '')});`)($credentials);
	assert.equal(evalExpr(cred.test.request.baseURL, { baseUrl: 'https://x.example/' }), 'https://x.example');
	assert.equal(evalExpr(cred.test.request.baseURL, { baseUrl: '' }), 'https://www.hitsteps.com');
	assert.deepEqual(cred.test.request.body, { from: 86400, until: 172800 });
	assert.equal(cred.test.request.ignoreHttpStatusErrors, true);
	const failing = cred.test.rules.map((r) => `${r.properties.key}=${String(r.properties.value)}`);
	assert.deepEqual(failing, ['error=unauthorized', 'error=not_found', 'ok=undefined']);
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
	const pkg = require('../package.json');
	assert.equal(pkg.dependencies, undefined, 'no run-time dependencies');
	assert.ok(pkg.keywords.includes('n8n-community-node-package'));
});
