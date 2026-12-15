import { jest } from '@jest/globals';
import Replicate from 'replicate';
import handler from '../api/index.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLLMHandler, makeInput, normalize } from '../api/llm.js';

async function capabilities() {
	const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
	const previous = process.env.PARASCENE_API_KEY;
	try {
		process.env.PARASCENE_API_KEY = 'fixture';
		await handler({ method:'GET', url:'/api', headers:{ authorization:'Bearer fixture' } }, res);
	} finally {
		if (previous === undefined) delete process.env.PARASCENE_API_KEY;
		else process.env.PARASCENE_API_KEY = previous;
	}
	expect(res.code).toBe(200);
	expect(res.body.status).toBe('operational');
	expect(Object.keys(res.body.methods).length).toBeGreaterThan(0);
	return res.body.languageModels;
}

test('media discovery stays available during a Replicate outage', async () => {
	const spy = jest.spyOn(Replicate.prototype, 'request').mockRejectedValue(new Error('unavailable'));
	try {
		expect(await capabilities()).toEqual([]);
		expect(spy).toHaveBeenCalledTimes(8);
	} finally { spy.mockRestore(); }
});

test('Agent catalog, scoped submit, replay, polling and cancellation', async () => {
	const directory = await mkdtemp(join(tmpdir(),'inference-'));
	const calls = [];
	const api = {
		models: { async get(owner,id) {
			let fields = {};
			if (id === "gemini-3-pro") fields = { thinking_level:{enum:["none","low","high"]},system_instruction:{},images:{type:"array"} };
			else if (id === "qwen3-32b") fields = { enable_thinking:{type:"boolean"} };
			else if (id === "gemma-4-31b-it") fields = { system_prompt:{},image:{type:"string"} };
			else if (["gpt-5.6-luna","gpt-5.6-terra","gpt-5.6-sol"].includes(id)) fields = { reasoning_effort:{},messages:{type:"array"},system_prompt:{} };
			return {latest_version:{openapi_schema:{components:{schemas:{Input:{properties:{prompt:{},...fields}}}}}}};
		} },
		predictions: {
			async create(args) { calls.push(args); return {id:'internal'}; },
			async get(id) { expect(id).toBe('internal'); return {status:'succeeded',output:['Hi',' there']}; },
			async cancel() { return {status:'canceled'}; },
		},
	};
	const handler = createLLMHandler({directory,apiFactory:()=>api});
	async function invoke(method,suffix='',body,env='beta',token='test') {
		const res = {code:200,setHeader(){},status(code){this.code=code; return this;},json(value){this.value=value;}};
		await handler({method,url:'/api/llm'+suffix,body,headers:{authorization:'Bearer '+token,'x-agent-environment':env}},res);
		return res;
	}
	const models = (await invoke('GET')).value.languageModels;
	expect(models).toHaveLength(8);
	expect(await capabilities()).toEqual(models);
	for (const model of models) {
		const payload = {key:randomUUID(),model:model.id,effort:model.defaultEffort,system:'help',
			messages:[{role:'user',content:'Hi'},{role:'assistant',content:'Hello'},{role:'user',content:'Next'}]};
		const result = await invoke('POST','',payload);
		expect(result.code).toBe(202);
		expect((await invoke('POST','',payload)).value.id).toBe(result.value.id);
		const path = '/'+result.value.id;
		expect((await invoke('GET',path)).value.text).toBe('Hi there');
		expect((await invoke('GET',path,null,'prod')).code).toBe(404);
		expect((await invoke('POST',path+'/cancel')).value.status).toBe('canceled');
	}
	expect(calls).toHaveLength(8);
	expect(calls[1].input.messages[0].role).toBe('system');
	expect(calls[3].input.enable_thinking).toBe(true);
	expect(calls[6].input.system_instruction).toBe("help");
	expect(calls[6].input.thinking_level).toBe("none");
});
test('Agent requests pass through the existing API authentication', async () => {
	for (const method of ['GET','POST']) {
		const res = {status(value){this.code=value;return this;},json(){}};
		await handler({method,url:'/api/llm',headers:{}},res);
		expect(res.code).toBe(401);
	}
});
test('reject unavailable effort, empty output and external image URLs', () => {
	const model = { fields:{prompt:{}},efforts:['Low'],maxImages:1 };
	const body = {messages:[{role:'user',content:'hi'}],system:'help',effort:'High'};
	expect(()=>makeInput(model,body)).toThrow();
	expect(()=>makeInput(model,{...body,effort:'Low',images:['https://example.com/image.jpg']})).toThrow();
	expect(normalize({status:'succeeded',output:[]},'abc').status).toBe('failed');
});
