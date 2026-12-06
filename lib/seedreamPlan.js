import { dimensionsForAspectRatioArea } from './aspectRatio.js';

const AREA = 1536 * 1536;

const ASPECTS = new Set(['1:1', '4:5', '9:16', '16:9']);

export function seedreamAspect(raw) {
	const aspect = String(raw || '1:1').trim() || '1:1';
	if (!ASPECTS.has(aspect)) {
		throw new Error(`Unsupported aspect_ratio "${aspect}". Allowed: ${[...ASPECTS].join(', ')}`);
	}
	return aspect;
}

export function seedreamFalSize(aspectRatio) {
	const aspect = seedreamAspect(aspectRatio);
	return dimensionsForAspectRatioArea(aspect === '4:5' ? '4:5' : aspect, AREA);
}

export function seedreamImageUrls(raw) {
	const list = Array.isArray(raw) ? raw : [];
	const urls = list.map((item) => {
		if (typeof item === 'string') return item.trim();
		if (item && typeof item === 'object' && typeof item.url === 'string') return item.url.trim();
		return '';
	}).filter(Boolean);
	if (urls.length > 10) throw new Error('This model accepts up to 10 reference images.');
	return urls;
}

export function seedreamReplicateInput(args = {}) {
	const aspect = seedreamAspect(args.aspect_ratio);
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const images = seedreamImageUrls(args.input_images);
	const input = {
		prompt,
		size: '1K',
		aspect_ratio: aspect === '4:5' ? '3:4' : aspect,
		output_format: 'png',
	};
	if (images.length) input.image_input = images;
	return {
		model: 'bytedance/seedream-5-pro',
		input,
		cropTo: aspect === '4:5' ? '4:5' : null,
	};
}

export function seedreamFalRequest(args = {}) {
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const images = seedreamImageUrls(args.input_images);
	const image_size = seedreamFalSize(args.aspect_ratio);
	const input = {
		prompt,
		image_size,
		num_images: 1,
		output_format: 'png',
		watermark: false,
		enable_safety_checker: false,
	};
	if (images.length) input.image_urls = images;
	return {
		endpoint: images.length
			? 'bytedance/seedream/v5.5/edit'
			: 'bytedance/seedream/v5.5/text-to-image',
		input,
	};
}
