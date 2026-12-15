import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import Replicate from 'replicate';

const models = [
	{ id: "gpt-oss-20b", owner: "openai", label: "GPT-OSS 20B", efforts: ["Default"], defaultEffort: "Default" },
	{ id: "gpt-5.6-luna", owner: "openai", label: "GPT-5.6 Luna", efforts: ["None", "Low", "Medium", "High", "Xhigh"], defaultEffort: "Medium" },
	{ id: "gemma-4-31b-it", owner: "lucataco", label: "Gemma 4 31B", efforts: ["Default"], defaultEffort: "Default" },
	{ id: "qwen3-32b", owner: "prunaai", label: "Qwen3 32B", efforts: ["Off", "On"], defaultEffort: "On" },
	{ id: "gpt-oss-120b", owner: "openai", label: "GPT-OSS 120B", efforts: ["Default"], defaultEffort: "Default" },
	{ id: "gpt-5.6-terra", owner: "openai", label: "GPT-5.6 Terra", efforts: ["None", "Low", "Medium", "High", "Xhigh"], defaultEffort: "Medium" },
	{ id: "gemini-3-pro", owner: "google", label: "Gemini 3 Pro", efforts: ["None", "Low", "High"], defaultEffort: "None" },
	{ id: "gpt-5.6-sol", owner: "openai", label: "GPT-5.6 Sol", efforts: ["None", "Low", "Medium", "High", "Xhigh"], defaultEffort: "High" },
];
const hash = s => createHash('sha256').update(s).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { httpStatus: status }); };
const cache = new Map();

export async function discover(api, model, timeout = 15000) {
	const cached = cache.get(model.id);
	if (cached?.expires > Date.now()) return cached.value;
	const info = await api.models.get(model.owner, model.id, { signal:AbortSignal.timeout(timeout) });
	const schema = info.latest_version?.openapi_schema?.components?.schemas;
	const fields = schema?.Input?.properties;
	if (!fields || (!fields.prompt && !fields.messages)) fail(503, 'Unavailable model schema');
	const effortKey = ["reasoning_effort","thinking_level","effort"].find(k => fields[k]);
	const thinkingKey = fields.enable_thinking ? "enable_thinking" : null;
	const imageKey = ["image_input","images","image"].find(k => fields[k]);
	const systemKey = ["system_prompt","system_instruction","system"].find(k => fields[k]);
	const field = fields[effortKey || thinkingKey];
	const options = field?.enum || schema[field?.allOf?.[0]?.$ref?.split("/").at(-1)]?.enum;
	const efforts = effortKey || thinkingKey ? model.efforts.filter(v => !options || options.includes(v.toLowerCase())) : ["Default"];
	if (!efforts.length) fail(503, "Unsupported effort");
	const value = { ...model, efforts, defaultEffort: efforts.includes(model.defaultEffort) ? model.defaultEffort : efforts[0],
		maxImages: imageKey ? 1 : 0, fields, effortKey, thinkingKey, imageKey, systemKey };
	cache.set(model.id, { value, expires: Date.now() + 600000 });
	return value;
}

function replicateClient() {
	return new Replicate({ auth: process.env.REPLICATE_API_TOKEN });
}

// Keep discovery within the app's 10-second provider check. Each schema can fail independently.
export async function listLanguageModels(api = replicateClient()) {
	const results = await Promise.allSettled(models.map(model => discover(api, model, 5000)));
	return results.filter(result => result.status === 'fulfilled').map(({ value }) => ({
		id: value.id,
		label: value.label,
		efforts: value.efforts,
		defaultEffort: value.defaultEffort,
		maxImages: value.maxImages,
		history: value.fields.messages ? 'messages' : 'prompt',
	}));
}

export function makeInput(model, { messages, system, effort, images = [] }) {
	const { fields, effortKey, thinkingKey, systemKey, imageKey } = model;
	if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== 'user' ||
		messages.some(m => !['assistant','user'].includes(m?.role) || typeof m.content !== 'string') ||
		!model.efforts.includes(effort) || typeof system !== 'string' || !Array.isArray(images) ||
		images.length > model.maxImages || images.some(v => !/^data:image\/(jpeg|png|webp);base64,/.test(v))) fail(400, 'Invalid Agent input');
	const input = {};
	if (fields.messages && !images.length) {
		const list = [{ role: 'system', content: system }, ...messages];
		input.messages = fields.messages.type === 'string' ? JSON.stringify(list) : list;
	} else {
		if (!fields.prompt) fail(400, 'Unsupported prompt');
		const prompt = messages.length === 1 ? messages[0].content :
			'Prior conversation (JSON):\n' + JSON.stringify(messages.slice(0,-1)) + '\nCurrent user:\n' + messages.at(-1).content;
		if (systemKey) input[systemKey] = system;
		input.prompt = systemKey ? prompt : system + '\n\n' + prompt;
	}
	if (images.length) input[imageKey] = fields[imageKey].type === 'array' ? images : images[0];
	if (effortKey) input[effortKey] = effort.toLowerCase();
	else if (thinkingKey) input[thinkingKey] = effort !== "Off";
	for (const key of ['max_completion_tokens','max_output_tokens','max_tokens','max_new_tokens']) {
		if (fields[key]) { input[key] = Math.min(8192, fields[key].maximum || 8192); break; }
	}
	return input;
}

export function normalize(prediction, id) {
	const status = prediction.status === 'aborted' ? 'canceled' : prediction.status;
	if (status !== 'succeeded') return { id, status };
	const output = prediction.output;
	const text = Array.isArray(output) && output.every(t => typeof t === 'string') ? output.join('') : output;
	if (typeof text !== 'string' || !text.trim()) return { id, status: 'failed' };
	const { input_token_count, output_token_count } = prediction.metrics || {};
	return { id, status, text, usage: { inputTokens: input_token_count, outputTokens: output_token_count } };
}

// A persistent, exclusive reservation prevents double billing after a lost submit response.
// Only hashes and prediction IDs are retained. No prompt, image or reply is written here.
export function createLLMHandler({ directory = '/var/lib/parascene-agent',
	apiFactory = replicateClient } = {}) {
	return async (req,res) => {
		res.setHeader('Cache-Control','no-store');
		try {
			const env = req.headers['x-agent-environment'];
			if (!['local','beta','prod'].includes(env)) fail(400,'Unknown deployment');
			const api = apiFactory();
			const path = req.url.split('?')[0];
			if (path === '/api/llm' && req.method === 'GET') {
				const languageModels = await listLanguageModels(api);
				if (!languageModels.length) fail(503,'No available language models');
				return res.json({ languageModels });
			}
			const match = /^\/api\/llm\/([a-f0-9]{64})(\/cancel)?$/.exec(path);
			const submit = req.method === 'POST' && path === '/api/llm';
			if (!submit && (!match || req.method !== (match[2] ? 'POST' : 'GET'))) fail(404,'Unknown operation');
			if (submit && !/^[0-9a-f-]{36}$/.test(req.body?.key)) fail(400,'Invalid request key');
			const id = submit ? hash(env + ':' + req.body.key) : match[1];
			const file = join(directory,env + '-' + id);
			if (submit) {
				const model = models.find(m => m.id === req.body.model);
				if (!model) fail(400,'Unknown model');
				const input = makeInput(await discover(api,model), req.body);
				await mkdir(directory,{ recursive:true, mode:0o700 });
				const reserved = await writeFile(file,'',{ flag:'wx',mode:0o600 }).then(()=>true,e=>{
					if (e.code !== 'EEXIST') throw e;
					return false;
				});
				if (reserved) {
					const prediction = await api.predictions.create({ model:model.owner + '/' + model.id,input,signal:AbortSignal.timeout(25000) });
					await writeFile(file+'.new',prediction.id,{ mode:0o600 });
					await rename(file+'.new',file);
					return res.status(202).json({ id,status:'processing' });
				}
			}
			const predictionId = await readFile(file,'utf8').catch(e=>{ if(e.code==='ENOENT') fail(404,'Unknown prediction'); throw e; });
			if (!predictionId) fail(409,'Submission unresolved');
			const result = match?.[2] ? await api.predictions.cancel(predictionId) : await api.predictions.get(predictionId);
			return res.json(normalize(result,id));
		} catch (e) {
			return res.status(e.httpStatus || 502).json({ error:e.httpStatus ? e.message : 'Inference unavailable' });
		}
	};
}
