import { jest } from '@jest/globals';
import handler from '../api/index.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLLMHandler, listLanguageModels, makeInput } from '../api/llm.js';

const input = { model:'deepseek-v4.1-flash-1214', effort:'Default', system:'help',
	messages:[{role:'user',content:'Hi'},{role:'assistant',content:'Hello'},{role:'user',content:'Next'}] };

async function fixture(request) {
	const directory = await mkdtemp(join(tmpdir(),'inference-'));
	const llm = createLLMHandler({directory,request,getKey:()=> 'fixture'});
	return async (method,suffix='',body,env='beta') => {
		const res = {code:200,setHeader(){},status(code){this.code=code; return this;},json(value){this.value=value;}};
		await llm({method,url:'/api/llm'+suffix,body,headers:{'x-agent-environment':env}},res);
		return res;
	};
}

test('Agent requests pass through existing API authentication', async () => {
	for (const method of ['GET','POST']) {
		const res = {status(value){this.code=value;return this;},json(){}};
		await handler({method,url:'/api/llm',headers:{}},res);
		expect(res.code).toBe(401);
	}
});

test('media discovery works when inference is unconfigured', async () => {
	const old = process.env.PARASCENE_API_KEY;
	const key = process.env.OPENROUTER_API_KEY;
	try {
		process.env.PARASCENE_API_KEY = 'fixture';
		delete process.env.OPENROUTER_API_KEY;
		const res = {status(){return this;},json(value){this.value=value;}};
		await handler({method:'GET',url:'/api',headers:{authorization:'Bearer fixture'}},res);
		expect(res.value.languageModels).toEqual([]);
		expect(Object.keys(res.value.methods).length).toBeGreaterThan(0);
	} finally {
		if (old === undefined) delete process.env.PARASCENE_API_KEY;
		else process.env.PARASCENE_API_KEY = old;
		if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
	}
});

test('scoped submit, replay, polling and usage for every model', async () => {
	const request = jest.fn(async () => Response.json({choices:[{finish_reason:'stop',message:{content:'Hi',reasoning:'hidden'}}],
		usage:{cost:0.001,prompt_tokens:20,completion_tokens:10}}));
	const invoke = await fixture(request);
	const models = (await invoke('GET')).value.languageModels;
	expect(models).toHaveLength(7);
	expect(models).toEqual(await listLanguageModels('fixture'));
	for (const model of models) {
		const payload = {...input,key:randomUUID(),model:model.id,effort:model.defaultEffort,maxOutputTokens:2048};
		const result = await invoke('POST','',payload);
		expect(result.code).toBe(202);
		expect((await invoke('POST','',payload)).value.id).toBe(result.value.id);
		const path = '/'+result.value.id;
		expect((await invoke('GET',path)).value).toMatchObject({status:'succeeded',text:'Hi',cost:0.001,usage:{inputTokens:20}});
		expect((await invoke('GET',path,null,'prod')).code).toBe(404);
		const [url,options] = request.mock.lastCall;
		expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
		expect(JSON.parse(options.body)).toMatchObject({max_tokens:2048,messages:[{role:'system',content:'help'},...input.messages]});
	}
	expect(request).toHaveBeenCalledTimes(7);
	expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({reasoning:{effort:'none'},provider:{max_price:{prompt:0,completion:0}}});
});

test('cancellation aborts in-flight requests', async () => {
	let signal;
	const invoke = await fixture((url,options)=>new Promise((resolve,reject)=>{
		signal=options.signal;
		signal.addEventListener('abort',()=>reject(Error('aborted')));
	}));
	const {value} = await invoke('POST','',{...input,key:randomUUID()});
	expect((await invoke('POST','/'+value.id+'/cancel')).value.status).toBe('canceled');
	expect(signal.aborted).toBe(true);
	expect((await invoke('GET','/'+value.id)).value.status).toBe('canceled');
});

test('reject truncated answers and invalid input, attach image only to final turn', async () => {
	const invoke = await fixture(async()=>Response.json({choices:[{finish_reason:'length',message:{content:'partial'}}]}));
	const {value} = await invoke('POST','',{...input,key:randomUUID()});
	await new Promise(resolve=>setImmediate(resolve));
	expect((await invoke('GET','/'+value.id)).value.status).toBe('failed');
	for (const extra of [{effort:'Bogus'},{model:'unknown'},{images:['https://example.com']},{maxOutputTokens:9000}]) {
		expect(()=>makeInput({...input,...extra})).toThrow();
	}
	const img='data:image/jpeg;base64,YQ==';
	const turns=makeInput({...input,images:[img]}).messages;
	expect(turns[1].content).toBe('Hi');
	expect(turns.at(-1).content[1].image_url.url).toBe(img);
});

test('each model accepts its image count and rejects one extra', async () => {
	for (const {id, defaultEffort, maxImages} of await listLanguageModels('fixture')) {
		const images = Array(maxImages).fill('data:image/jpeg;base64,YQ==');
		const payload = {...input, model:id, effort:defaultEffort, images};
		expect(makeInput(payload).messages.at(-1).content).toHaveLength(maxImages + 1);
		images.push(images[0]);
		expect(() => makeInput(payload)).toThrow();
	}
});

test('tool calls and private continuation replay on all routes',async()=>{
	const tools = [{type:'function',function:{name:'list_agent_models',parameters:{type:'object',properties:{}}}}];
	const message = {role:'assistant',content:null,reasoning_details:[{data:'private'}],
		tool_calls:[{type:'function',id:'test',function:{name:'list_agent_models',arguments:'{}'}}]};
	const request = jest.fn(async (_,options)=>{
		const body = JSON.parse(options.body);
		return Response.json({choices:[body.tool_choice === 'none' ?
			{finish_reason:'stop',message:{content:'done'}} : {finish_reason:'tool_calls',message}]});
	});
	const invoke = await fixture(request);
	for (const model of await listLanguageModels('fixture')) {
		const payload = {...input,key:randomUUID(),model:model.id,effort:model.defaultEffort,tools};
		const parent = (await invoke('POST','',payload)).value.id;
		await new Promise(resolve=>setImmediate(resolve));
		const result = (await invoke('GET','/'+parent)).value;
		expect(result.toolCalls).toEqual([{id:'test',name:'list_agent_models',args:'{}'}]);
		expect(JSON.stringify(result)).not.toContain('private');
		const next = {...payload,key:randomUUID(),continuation:{parent,results:[{id:'test',content:'[]'}]}};
		expect((await invoke('POST','',next,'prod')).code).toBe(409);
		const reply = await invoke('POST','',next);
		await new Promise(resolve=>setImmediate(resolve));
		expect((await invoke('POST','',next)).value.id).toBe(reply.value.id);
		expect((await invoke('GET','/'+reply.value.id)).value.text).toBe('done');
		const body = JSON.parse(request.mock.lastCall[1].body);
		expect(body.tools).toEqual(tools);
		expect(body.messages.slice(-2)).toEqual([message,{role:'tool',tool_call_id:'test',content:'[]'}]);
	}
	expect(request).toHaveBeenCalledTimes(14);
});
