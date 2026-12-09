/**
 * Replicate prices checked 2026-12-08, and the credits a Founder second must cover.
 * A Founder credit is $12 / 700. Per-second credits are ceil(usd * 1.5 / (12/700)),
 * so the charge stays at least 1.5× Replicate after rounding up.
 *
 * HappyWan is fixed at 480p, the same size as Wan in the create pane. $0.05/s → 5 credits.
 * Higher resolutions are not offered. A requested resolution is ignored.
 * Input video seconds bill at the same rate, so reference video is refused.
 * Seedance 2.5 is fixed at 480p with no video input. $0.1028/s → 9 credits.
 * Video input is about 4× and 720p/4K cost more, so both stay off.
 *
 * Nano Banana 3 is fixed at 1K, the same size as Nano Banana 2 and Pro. $0.0336 → 60 credits, 9 for Founders.
 */

const HAPPYWAN_PER_SECOND = 5;
const SEEDANCE_PER_SECOND = 9;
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
	const duration = wholeSeconds(args.duration_seconds ?? args.duration, { min: 2, max: 15, fallback: 5 });
	const image = mediaUrl(args.image);
	const input = {
		prompt,
		resolution: '480p',
		duration,
		generate_audio: true,
		aspect_ratio: aspectFor(args.aspect_ratio, image),
	};
	if (image) input.first_frame_image = image;
	return {
		model: 'alibaba/happywan',
		input,
		credits: HAPPYWAN_PER_SECOND * duration,
	};
}

export function planSeedance25(args = {}) {
	refuseVideoInput(args);
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const duration = wholeSeconds(args.duration_seconds ?? args.duration, { min: 4, max: 15, fallback: 5 });
	const image = mediaUrl(args.image);
	const input = {
		prompt,
		resolution: '480p',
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
		credits: SEEDANCE_PER_SECOND * duration,
	};
}

export function planNanoBanana3(args = {}) {
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('Prompt is required');
	const requested = String(args.aspect_ratio || '1:1').trim() || '1:1';
	if (!ASPECTS[requested]) {
		throw new Error(`Unsupported aspect_ratio "${requested}". Allowed: ${Object.keys(ASPECTS).join(', ')}`);
	}
	const images = mediaList(args.input_images);
	if (images.length > 14) throw new Error('This model accepts up to 14 reference images.');
	const input = {
		prompt,
		resolution: '1K',
		aspect_ratio: requested,
		output_format: 'png',
		thinking_level: 'high',
		transparent_background: false,
	};
	if (images.length) input.image_input = images;
	return { model: 'google/nano-banana-3', input };
}
