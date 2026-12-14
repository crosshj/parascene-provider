import http from 'node:http';
import dotenv from 'dotenv';
import handler from './api/index.js';

dotenv.config();

const port = Number(process.env.PORT) || 3010;
const bodyLimit = 32 * 1024 * 1024;

function adaptResponse(res) {
	res.status = (code) => {
		res.statusCode = code;
		return res;
	};
	res.json = (value) => {
		const body = Buffer.from(JSON.stringify(value));
		if (!res.getHeader('Content-Type')) {
			res.setHeader('Content-Type', 'application/json; charset=utf-8');
		}
		if (!res.getHeader('Content-Length')) {
			res.setHeader('Content-Length', body.length);
		}
		res.end(body);
		return res;
	};
	res.send = (value) => {
		if (Buffer.isBuffer(value) || typeof value === 'string') {
			const body = Buffer.isBuffer(value) ? value : Buffer.from(value);
			if (!res.getHeader('Content-Length')) {
				res.setHeader('Content-Length', body.length);
			}
			res.end(body);
			return res;
		}
		return res.json(value);
	};
	return res;
}

function requestPath(req) {
	return (req.url || '/').split('?')[0];
}

async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > bodyLimit) {
			const error = new Error('Request body too large');
			error.statusCode = 413;
			throw error;
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
	adaptResponse(res);
	try {
		const path = requestPath(req);
		if (req.method === 'GET' && path === '/healthz') {
			res.statusCode = 200;
			res.setHeader('Content-Type', 'text/plain; charset=utf-8');
			res.end('ok\n');
			return;
		}
		const isLLM = path === '/api/llm' || path.startsWith('/api/llm/');
		if (!isLLM && path !== '/api' && path !== '/api/') {
			res.status(404).json({ error: 'Not found' });
			return;
		}
		const raw = await readBody(req);
		if (raw.length === 0) {
			req.body = {};
		} else {
			const text = raw.toString('utf8');
			try {
				req.body = JSON.parse(text);
			} catch {
				req.body = text;
			}
		}
		await handler(req, res);
		if (!res.writableEnded) res.end();
	} catch (error) {
		console.error(error);
		if (res.headersSent || res.writableEnded) return;
		const status = error.statusCode || 500;
		res.status(status).json({
			error: status === 413 ? 'Request body too large' : 'Failed to generate image',
		});
	}
});

server.requestTimeout = 660_000;
server.headersTimeout = 665_000;
server.listen(port, '0.0.0.0', () => {
	console.log(`provider listening on ${port}`);
	if (!process.env.PARASCENE_API_KEY) {
		console.error('PARASCENE_API_KEY is not set');
	}
});
