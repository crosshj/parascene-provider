/**
 * Replicate prices checked 2026-12-08, and the credits a Founder second must cover.
 * A Founder credit is $12 / 700. Per-second credits are ceil(usd * 1.5 / (12/700)),
 * so the charge stays at least 1.5× Replicate after rounding up.
 *
 * HappyWan output second: 480p $0.05 → 5, 720p $0.10 → 9, 1080p $0.20 → 18.
 * Input video seconds bill at the same rate, so reference video is refused.
 * Seedance 2.5, no video input: 480p $0.1028 → 9, 720p $0.2312 → 21.
 * Video input is about 4× ($0.4304 / $0.9676) and 4K is $1.10 / $4.60, so both are refused.
 *
 * Nano Banana 3 per image: 1K $0.0336, 2K $0.0504, 4K $0.1134, 8K $0.3402.
 * 1K and 2K sit on the Nano Banana 2 / Pro shelves so the cheap default is not a 3-credit model.
 * 4K and 8K step up with the Replicate price. Parascene charges 1K 60/9, 2K 80/12, 4K 110/16, 8K 340/50.
 */

const HAPPYWAN_SECONDS = { '480p': 5, '720p': 9, '1080p': 18 };
const SEEDANCE_SECONDS = { '480p': 9, '720p': 21 };
const NANO_BANANA_3_RESOLUTIONS = new Set(['1K', '2K', '4K', '8K']);
const ASPECTS = {
	'1:1': '1:1',
	'16:9': '16:9',
	'9:16': '9:16',
	// Neither video model offers 4:5. 3:4 is the nearest ratio they both accept.
	'4:5': '3:4',
};

function mediaUrl(value) {
	if (typeof value === 'string') return value.trim();
	if (value && typeof value === 'object' && typeof value.url === 'string') return value.url.trim();
	return '';
}

function mediaList(value) {
	const list = Array.isArray(value) ? value : value ? [value] : [];
	return list.map(mediaUrl).filter(Boolean);
}

function wholeSeconds(raw, { min, max, fallback }) {
	if (raw == null || raw === '') return fallback;
	const number = Number(raw);
	if (!Number.isFinite(number)) throw new Error('Duration must be a number of seconds.');
	const seconds = Math.ceil(number);
	if (seconds < min || seconds > max) {
		throw new Error(`Duration must be between ${min} and ${max} seconds.`);
	}
	return seconds;
}

function aspectFor(raw, image) {
	if (image) return 'adaptive';
	const requested = String(raw || '16:9').trim() || '16:9';
	const mapped = ASPECTS[requested];
	if (!mapped) {
		throw new Error(`Unsupported aspect_ratio "${requested}". Allowed: ${Object.keys(ASPECTS).join(', ')}`);
	}
	return mapped;
}

function refuseVideoInput(args) {
	const videos = [
		...mediaList(args?.reference_videos),
		...mediaList(args?.input_video_urls),
		...mediaList(args?.video),
	];
	if (videos.length) {
		throw new Error('Reference video is not available for this model.');
	}
}

export function planHappyWan(args = {}) {
	refuseVideoInput(args);
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const resolution = String(args.resolution || '480p');
	const perSecond = HAPPYWAN_SECONDS[resolution];
	if (!perSecond) throw new Error('Unsupported resolution. Allowed: 480p, 720p, 1080p');
	const duration = wholeSeconds(args.duration_seconds ?? args.duration, { min: 2, max: 45, fallback: 5 });
	const image = mediaUrl(args.image);
	const input = {
		prompt,
		resolution,
		duration,
		generate_audio: true,
		aspect_ratio: aspectFor(args.aspect_ratio, image),
	};
	if (image) input.first_frame_image = image;
	return {
		model: 'alibaba/happywan',
		input,
		credits: perSecond * duration,
	};
}

export function planSeedance25(args = {}) {
	refuseVideoInput(args);
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const resolution = String(args.resolution || '480p');
	const perSecond = SEEDANCE_SECONDS[resolution];
	if (!perSecond) throw new Error('Unsupported resolution. Allowed: 480p, 720p');
	const duration = wholeSeconds(args.duration_seconds ?? args.duration, { min: 4, max: 30, fallback: 5 });
	const image = mediaUrl(args.image);
	const input = {
		prompt,
		resolution,
		duration,
		generate_audio: true,
		watermark: false,
		output_format: 'mp4',
		aspect_ratio: aspectFor(args.aspect_ratio, image),
	};
	if (image) input.image = image;
	return {
		model: 'bytedance/seedance-2.5',
		input,
		credits: perSecond * duration,
	};
}

export function planNanoBanana3(args = {}) {
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const resolution = String(args.resolution || '1K');
	if (!NANO_BANANA_3_RESOLUTIONS.has(resolution)) {
		throw new Error('Unsupported resolution. Allowed: 1K, 2K, 4K, 8K');
	}
	const requested = String(args.aspect_ratio || '1:1').trim() || '1:1';
	if (!ASPECTS[requested]) {
		throw new Error(`Unsupported aspect_ratio "${requested}". Allowed: ${Object.keys(ASPECTS).join(', ')}`);
	}
	const images = mediaList(args.input_images);
	if (images.length > 14) throw new Error('This model accepts up to 14 reference images.');
	const input = {
		prompt,
		resolution,
		aspect_ratio: requested,
		output_format: 'png',
		thinking_level: 'high',
		transparent_background: false,
	};
	if (images.length) input.image_input = images;
	return { model: 'google/nano-banana-3', input };
}
