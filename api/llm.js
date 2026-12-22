import { createHash } from 'node:crypto';
import { mkdir, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';

const models = [
	['nvidia/nemotron-3.5-super-vl:free', 'Nemotron 3.5 Super VL · Free', ['None'], 8],
	['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', ['Default'], 600],
	['deepseek/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash', ['Default'], 600],
	['openai/gpt-6.2-sol', 'GPT-6.2 Sol', ['Low', 'Medium', 'High'], 1500],
	['google/gemini-4-carbon', 'Gemini 4 Carbon', ['Default', 'High'], 3000],
	['anthropic/claude-opus-5.5', 'Claude Opus 5.5', ['Low', 'Medium', 'High'], 600],
	['openai/gpt-6.3-astra', 'GPT-6.3 Astra', ['Low', 'Medium', 'High'], 1500],
].map(([route, label, efforts, maxImages]) => ({
	route, id: route.split('/')[1].split(':')[0], label, efforts,
	defaultEffort: efforts[0], maxImages, history: 'messages',
}));

export async function listLanguageModels(key = process.env.OPENROUTER_API_KEY) {
	return key ? models.map(({ route, ...model }) => model) : [];
}

function fail(httpStatus, message) {
	throw Object.assign(new Error(message), { httpStatus });
}

export function makeInput({ model, messages, system, effort, images = [], maxOutputTokens = 8192, tools, continuation }, prior) {
	const target = models.find(m => m.id === model);
	if (!target || !target.efforts.includes(effort) || typeof system !== 'string' ||
		!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192 ||
		!Array.isArray(messages) || messages.at(-1)?.role !== 'user' ||
		messages.some(m => !['assistant', 'user'].includes(m?.role) || typeof m.content !== 'string') ||
		!Array.isArray(images) || images.length > target.maxImages ||
		images.some(v => typeof v !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/]+=*$/.test(v))) {
		fail(400, 'Invalid Agent input');
	}

	const turns = [{ role: 'system', content: system }, ...messages.map(({ role, content }) => ({ role, content }))];
	if (images.length) {
		const last = turns.at(-1);
		last.content = [{ type: 'text', text: last.content },
			...images.map(url => ({ type: 'image_url', image_url: { url } }))];
	}
	const provider = { require_parameters: true };
	if (target.route.endsWith(':free')) provider.max_price = { prompt: 0, completion: 0 };
	const input = { model: target.route, messages: turns, max_tokens: maxOutputTokens, provider };
	if (tools !== undefined) {
		if (!Array.isArray(tools) || !tools.length || tools.length > 8 ||
			tools.some(t => t?.type !== 'function' || !/^[a-z_]{1,64}$/.test(t.function?.name || '') ||
				t.function?.parameters?.type !== 'object')) fail(400, 'Invalid tools');
		input.tools = tools;
	}
	if (continuation) {
		const results = continuation.results;
		if (!prior || prior.model !== model || !tools || !Array.isArray(results) ||
			results.length !== prior.message.tool_calls.length ||
			results.some((r,i) => r?.id !== prior.message.tool_calls[i].id || typeof r.content !== 'string')) {
			fail(400, 'Invalid tool continuation');
		}
		turns.push(prior.message, ...results.map(({id,content}) => ({role:'tool',tool_call_id:id,content})));
		const image = tools.find(t=>t.function.name==='generate_image');
		if (continuation.allowImage === true && image) input.tools = [image];
		else input.tool_choice = 'none';
	}
	if (effort !== 'Default') input.reasoning = { effort: effort.toLowerCase() };
	return input;
}

async function complete(input, key, signal, request, job) {
	const response = await request('https://openrouter.ai/api/v1/chat/completions', {
		method: 'POST', redirect: 'error', signal,
		headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
		body: JSON.stringify(input),
	});
	if (!response.ok) return { status: 'failed', upstreamStatus: response.status };
	const { choices, usage } = await response.json();
	const choice = choices?.[0];
	const text = choice?.message?.content;
	const metrics = {
		usage: { inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens,
			reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens },
		cost: Number.isFinite(usage?.cost) ? usage.cost : undefined,
	};
	const calls = choice?.message?.tool_calls;
	if (choice?.finish_reason === 'tool_calls' && input.tools && !input.tool_choice &&
		Array.isArray(calls) && calls.length && calls.length <= 8 && new Set(calls.map(c=>c?.id)).size === calls.length &&
		calls.every(c => c?.type === 'function' && typeof c.id === 'string' && c.id && c.id.length <= 256 &&
			typeof c.function?.name === 'string' && typeof c.function.arguments === 'string' && c.function.arguments.length <= 4096)) {
		// Preserve signed reasoning for continuation only, never expose it in polling responses.
		job.message = { role:'assistant', content:text || null, tool_calls:calls,
			reasoning_details:choice.message.reasoning_details };
		return { status:'succeeded', toolCalls:calls.map(c=>({id:c.id,name:c.function.name,args:c.function.arguments})), ...metrics };
	}
	if (choice?.finish_reason !== 'stop' || typeof text !== 'string' || !text.trim()) {
		return { status: 'failed', ...metrics };
	}
	return { status: 'succeeded', text, ...metrics };
}

// Single VPS process. Keep replies in memory for the worker's 15-minute recovery
// window. A durable exclusive reservation prevents billing twice after restart.
export function createLLMHandler({ directory = '/var/lib/parascene-agent', request = fetch,
	getKey = () => process.env.OPENROUTER_API_KEY } = {}) {
	const jobs = new Map();
	return async (req, res) => {
		res.setHeader('Cache-Control', 'no-store');
		try {
			const env = req.headers['x-agent-environment'];
			if (!['local', 'beta', 'prod'].includes(env)) fail(400, 'Unknown deployment');
			const path = req.url.split('?')[0];
			const key = getKey();
			if (!key) fail(503, 'Inference unavailable');
			if (path === '/api/llm' && req.method === 'GET') {
				return res.json({ languageModels: await listLanguageModels(key) });
			}
			const match = /^\/api\/llm\/([a-f0-9]{64})(\/cancel)?$/.exec(path);
			const submit = req.method === 'POST' && path === '/api/llm';
			if (!submit && (!match || req.method !== (match[2] ? 'POST' : 'GET'))) fail(404, 'Unknown operation');
			if (submit && !/^[0-9a-f-]{36}$/.test(req.body?.key)) fail(400, 'Invalid request key');
			const id = submit ? createHash('sha256').update(env + ':' + req.body.key).digest('hex') : match[1];
			const file = join(directory, env + '-' + id);
			if (submit) {
				const parent = req.body.continuation?.parent;
				const prior = parent && jobs.get(join(directory, env + '-' + parent));
				if (req.body.continuation && (!/^[a-f0-9]{64}$/.test(parent) || !prior?.message)) fail(409, 'Continuation unavailable');
				const input = makeInput(req.body,prior);
				await mkdir(directory, { recursive: true, mode: 0o700 });
				const reserved = await writeFile(file, '', { flag: 'wx', mode: 0o600 }).then(() => true, error => {
					if (error.code !== 'EEXIST') throw error;
					return false;
				});
				if (reserved) {
					const controller = new AbortController();
					const job = { model:req.body.model, controller, result: { status: 'processing' } };
					jobs.set(file, job);
					setTimeout(() => jobs.delete(file), 20 * 60000).unref();
					const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12 * 60000)]);
					complete(input, key, signal, request, job).catch(() => ({ status: 'failed' })).then(result => {
						if (!controller.signal.aborted) job.result = result;
					});
					return res.status(202).json({ id, status: 'processing' });
				}
			}
			const job = jobs.get(file);
			if (!job) {
				await access(file).catch(() => fail(404, 'Unknown prediction'));
				fail(409, 'Submission unresolved');
			}
			if (match?.[2] && job.result.status === 'processing') {
				job.controller.abort();
				job.result = { status: 'canceled' };
			}
			return res.json({ id, ...job.result });
		} catch (e) {
			return res.status(e.httpStatus || 502).json({ error: e.httpStatus ? e.message : 'Inference unavailable' });
		}
	};
}
