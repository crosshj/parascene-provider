import { jest } from '@jest/globals';
import sharp from 'sharp';

test('a width or height in the request never reaches the third-party API', async () => {
	const saved = {
		fetch: globalThis.fetch,
		PARASCENE_API_KEY: process.env.PARASCENE_API_KEY,
		PIXEL_LAB_API_KEY: process.env.PIXEL_LAB_API_KEY,
	};
	const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } })
		.png()
		.toBuffer();
	try {
		process.env.PARASCENE_API_KEY = 'fixture';
		process.env.PIXEL_LAB_API_KEY = 'fixture';
		globalThis.fetch = jest.fn(async () => Response.json({ image: { base64: png.toString('base64') } }));
		// Imported late: the generator reads its key when it loads.
		const { default: handler } = await import('../api/index.js');
		const res = {
			code: 200,
			setHeader() {},
			status(code) { this.code = code; return this; },
			json(value) { this.value = value; return this; },
			send(value) { this.value = value; return this; },
			end(value) { this.value = value; return this; },
		};
		await handler({
			method: 'POST',
			url: '/api',
			headers: { authorization: 'Bearer fixture' },
			body: { method: 'pixelLabImage', args: { prompt: 'a cat', width: 333, height: 222 } },
		}, res);
		expect(res.code).toBe(200);
		expect(globalThis.fetch).toHaveBeenCalledTimes(1);
		const sent = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
		expect(sent.image_size).toEqual({ width: 64, height: 64 });
	} finally {
		globalThis.fetch = saved.fetch;
		for (const key of ['PARASCENE_API_KEY', 'PIXEL_LAB_API_KEY']) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	}
});
