import Replicate from 'replicate';
import sharp from 'sharp';
import { fal } from '@fal-ai/client';
import { fitImageToAspectRatio } from '../lib/aspectRatio.js';
import { seedreamFalRequest, seedreamReplicateInput } from '../lib/seedreamPlan.js';
import { getFirstImageUrl } from './replicate.js';
import { fetchImageBuffer, log } from './utils.js';

async function pngResult(buffer, cropTo) {
	let outBuffer = await sharp(buffer).png().toBuffer();
	let meta = await sharp(outBuffer).metadata();
	let width = typeof meta.width === 'number' ? meta.width : 1024;
	let height = typeof meta.height === 'number' ? meta.height : 1024;
	if (cropTo) {
		const fitted = await fitImageToAspectRatio(outBuffer, cropTo, { mode: 'crop' });
		outBuffer = fitted.buffer;
		width = fitted.width;
		height = fitted.height;
	}
	return { buffer: outBuffer, width, height };
}

export async function generateSeedream5Pro(args = {}) {
	const planned = seedreamReplicateInput(args);
	const token = process.env.REPLICATE_API_TOKEN;
	if (!token || typeof token !== 'string') throw new Error('REPLICATE_API_TOKEN is not set');
	const replicate = new Replicate({ auth: token });
	log('Seedream 5 Pro', { size: planned.input.size, aspect_ratio: planned.input.aspect_ratio, images: planned.input.image_input?.length || 0 });
	const output = await replicate.run(planned.model, { input: planned.input });
	const imageUrl = getFirstImageUrl(output);
	const { buffer } = await fetchImageBuffer(imageUrl);
	return pngResult(buffer, planned.cropTo);
}

export async function generateSeedream55(args = {}) {
	const planned = seedreamFalRequest(args);
	const key = process.env.FAL_KEY?.trim();
	if (!key) throw new Error('FAL_KEY is not set');
	fal.config({ credentials: key });
	log('Seedream 5.5', { endpoint: planned.endpoint, image_size: planned.input.image_size, images: planned.input.image_urls?.length || 0 });
	const result = await fal.subscribe(planned.endpoint, { input: planned.input });
	const imageUrl = result?.data?.images?.[0]?.url;
	if (!imageUrl) throw new Error('Seedream 5.5 returned no image');
	const { buffer } = await fetchImageBuffer(imageUrl);
	return pngResult(buffer, null);
}
