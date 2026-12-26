import { createLLMHandler, listLanguageModels } from './llm.js';
import { generationMethods } from '../config/generationMethods.js';
import { methodHandlers } from '../lib/methodHandlers.js';
import {
	getAdvancedQueryResponse,
	generateAdvancedImage,
} from '../generators/advanced.js';
import { exampleItems } from '../test/fixtures/advanced.items.js';

function validateAuth(req) {
	const authHeader = req.headers.authorization;
	if (!authHeader || !authHeader.startsWith('Bearer ')) {
		return false;
	}
	const token = authHeader.slice(7);
	return token === process.env.PARASCENE_API_KEY;
}

function sendImageResponse(res, result, credits) {
	if (result && result.videoBuffer) {
		res.setHeader('Content-Type', 'video/mp4');
		res.setHeader('Content-Length', result.videoBuffer.length);
		res.setHeader('Cache-Control', 'no-cache');
		res.setHeader('X-Credits', String(credits));
		return res.send(result.videoBuffer);
	}

	res.setHeader('Content-Type', 'image/png');
	res.setHeader('Content-Length', result.buffer.length);
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('X-Image-Color', result?.color ?? '#000000');
	res.setHeader('X-Image-Width', result.width.toString());
	res.setHeader('X-Image-Height', result.height.toString());
	res.setHeader('X-Credits', String(credits));
	return res.send(result.buffer);
}

function sendAudioResponse(res, result, credits) {
	const audioBuffer = result?.audioBuffer;
	if (!audioBuffer || !Buffer.isBuffer(audioBuffer)) {
		return res.status(500).json({
			error: 'Invalid audio buffer returned from generator',
		});
	}
	const contentType =
		typeof result.contentType === 'string' && result.contentType.startsWith('audio/')
			? result.contentType
			: 'audio/mpeg';
	res.setHeader('Content-Type', contentType);
	res.setHeader('Content-Length', audioBuffer.length);
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('X-Credits', String(credits));
	if (typeof result.voice_id === 'string' && result.voice_id.trim()) {
		res.setHeader('X-Voice-Id', result.voice_id.trim());
	}
	return res.send(audioBuffer);
}

function sendVideoResponse(res, result, credits) {
	const videoBuffer = result?.videoBuffer;
	if (!videoBuffer || !Buffer.isBuffer(videoBuffer)) {
		return res.status(500).json({
			error: 'Invalid video buffer returned from generator',
		});
	}
	res.setHeader('Content-Type', 'video/mp4');
	res.setHeader('Content-Length', videoBuffer.length);
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('X-Credits', String(credits));
	return res.send(videoBuffer);
}

function sendJsonResponse(res, result, credits, isAsync) {
	const statusText =
		result && typeof result.status === 'string' ? result.status : undefined;
	const httpStatus =
		isAsync && statusText && statusText !== 'succeeded' ? 202 : 200;

	res.setHeader('Content-Type', 'application/json');
	if (typeof credits === 'number') {
		res.setHeader('X-Credits', String(credits));
	}
	return res.status(httpStatus).json(result);
}

const llm = createLLMHandler();

export default async function handler(req, res) {
	const inference = /^\/api\/llm(?:[/?]|$)/.test(req.url || '');
	if (req.method === 'GET') {
		if (!validateAuth(req)) {
			return res.status(401).json({
				error: 'Unauthorized',
				message: 'Valid API key required. Use Authorization: Bearer <key>',
			});
		}

		if (inference) return llm(req, res);

		// Return mock items for advanced_generate UI (test fixture in place)
		const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
		if (url.searchParams.get('mockItems') === '1') {
			return res.status(200).json({ items: exampleItems });
		}

		const capabilities = {
			status: 'operational',
			last_check_at: new Date().toISOString(),
			methods: generationMethods,
			languageModels: await listLanguageModels().catch(() => []),
		};
		return res.status(200).json(capabilities);
	}

	if (req.method === 'POST') {
		if (!validateAuth(req)) {
			return res.status(401).json({
				error: 'Unauthorized',
				message: 'Valid API key required. Use Authorization: Bearer <key>',
			});
		}

		if (inference) return llm(req, res);

		try {
			let body;
			try {
				body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
			} catch (parseError) {
				return res.status(400).json({
					error: 'Invalid JSON in request body',
					message: parseError.message,
				});
			}

			if (!body.method) {
				return res.status(400).json({
					error: 'Missing required field: method',
					available_methods: Object.keys(generationMethods),
				});
			}

			// Special methods not listed in config
			if (body.method === 'advanced_query') {
				return res.status(200).json(getAdvancedQueryResponse(body));
			}
			if (body.method === 'advanced_generate') {
				const result = await generateAdvancedImage(body);
				return sendImageResponse(res, result, result.credits ?? 0);
			}

			if (!generationMethods[body.method]) {
				return res.status(400).json({
					error: `Unknown generation method: ${body.method}`,
					available_methods: Object.keys(generationMethods),
				});
			}

			const methodDef = generationMethods[body.method];
			// Callers send an aspect ratio, never pixels. Each generator turns the
			// ratio into the size its own API needs.
			const { width: _width, height: _height, ...args } = body.args || {};

			const isAsyncRequested = body.async === true;
			const isAsyncCapable = methodDef.async === true;
			const isAsyncPoll =
				isAsyncRequested &&
				isAsyncCapable &&
				args &&
				typeof args.job_id === 'string' &&
				args.job_id.trim() !== '';

			// Only apply defaulting and required-field validation for non-poll requests.
			if (!isAsyncPoll) {
				const fields = methodDef.fields || {};
				for (const [fieldName, fieldDef] of Object.entries(fields)) {
					if (!(fieldName in args) && fieldDef.default !== undefined) {
						args[fieldName] = fieldDef.default;
					}
				}

				const missingFields = [];
				for (const [fieldName, fieldDef] of Object.entries(fields)) {
					if (fieldDef.required && !(fieldName in args)) {
						missingFields.push(fieldName);
					}
				}

				if (missingFields.length > 0) {
					return res.status(400).json({
						error: `Missing required arguments: ${missingFields.join(', ')}`,
						method: body.method,
						missing_fields: missingFields,
					});
				}

				const tooLong = [];
				for (const [fieldName, fieldDef] of Object.entries(fields)) {
					const max = Number(fieldDef.max_length);
					if (!Number.isFinite(max) || max <= 0) continue;
					const value = args[fieldName];
					if (typeof value === 'string' && value.length > max) {
						tooLong.push(`${fieldName} (max ${max})`);
					}
				}
				if (tooLong.length > 0) {
					return res.status(400).json({
						error: `Argument too long: ${tooLong.join(', ')}`,
						method: body.method,
					});
				}
			}

			const generator = methodHandlers[body.method];
			if (!generator) {
				return res.status(500).json({
					error: `No handler registered for method: ${body.method}`,
				});
			}

			const result = await generator({
				...args,
				_method: body.method,
				_async: isAsyncCapable && isAsyncRequested,
			});
			const credits =
				typeof result?.credits === 'number'
					? result.credits
					: typeof methodDef.credits === 'number'
						? methodDef.credits
						: 0;

			// 1) Video response: presence of videoBuffer
			if (result && result.videoBuffer) {
				return sendVideoResponse(res, result, credits);
			}

			// 2) Audio response: presence of audioBuffer (voice train may also include JSON voice_id)
			if (result && result.audioBuffer && result.voice_id) {
				res.setHeader('X-Voice-Id', String(result.voice_id));
				return sendAudioResponse(res, result, credits);
			}
			if (result && result.audioBuffer) {
				return sendAudioResponse(res, result, credits);
			}

			// 3) Image response: presence of buffer
			if (result && result.buffer) {
				return sendImageResponse(res, result, credits);
			}

			// 3) JSON response (polling or other structured data)
			const isAsync = methodDef.async === true && isAsyncRequested;
			return sendJsonResponse(res, result, credits, isAsync);
		} catch (error) {
			console.error('Error generating image:', error);
			const message = error?.message || String(error);
			return res.status(500).json({
				error: message || 'Failed to generate image',
				message,
			});
		}
	}

	return res.status(405).json({
		error:
			'Method not allowed. Use GET for capabilities or POST for generation.',
	});
}
