import { planHappyWan, planNanoBanana3, planSeedance25 } from '../lib/replicateModelPlans.js';

describe('happywan request plan', () => {
	test('defaults to 5 seconds at 480p and prices every output second', () => {
		const planned = planHappyWan({ prompt: 'a fox in the rain' });
		expect(planned.model).toBe('alibaba/happywan');
		expect(planned.input).toMatchObject({
			resolution: '480p',
			duration: 5,
			aspect_ratio: '16:9',
			generate_audio: true,
		});
		expect(planned.input.first_frame_image).toBeUndefined();
		expect(planned.credits).toBe(25);
		expect(planHappyWan({ prompt: 'a fox', resolution: '720p', duration_seconds: 10 }).credits).toBe(90);
		expect(planHappyWan({ prompt: 'a fox', resolution: '1080p', duration_seconds: 45 }).credits).toBe(810);
	});

	test('a start image is the first frame and the ratio follows that image', () => {
		const planned = planHappyWan({
			prompt: 'she turns',
			image: 'https://example.com/start.png',
			aspect_ratio: '4:5',
			resolution: '720p',
		});
		expect(planned.input.first_frame_image).toBe('https://example.com/start.png');
		expect(planned.input.aspect_ratio).toBe('adaptive');
		expect(planned.input.image).toBeUndefined();
	});

	test('text-only 4:5 uses the nearest ratio the model accepts', () => {
		expect(planHappyWan({ prompt: 'a fox', aspect_ratio: '4:5' }).input.aspect_ratio).toBe('3:4');
	});

	test('refuses model-chosen length, reference video, and an unpriced resolution', () => {
		expect(() => planHappyWan({ prompt: 'a fox', duration_seconds: -1 })).toThrow(/between 2 and 45/);
		expect(() => planHappyWan({ prompt: 'a fox', duration_seconds: 1 })).toThrow(/between 2 and 45/);
		expect(planHappyWan({ prompt: 'a fox', duration_seconds: 1.2 }).input.duration).toBe(2);
		expect(planHappyWan({ prompt: 'a fox', duration_seconds: 1.2 }).credits).toBe(10);
		expect(() => planHappyWan({ prompt: 'a fox', resolution: '4k' })).toThrow(/480p, 720p, 1080p/);
		expect(() => planHappyWan({
			prompt: 'a fox',
			reference_videos: ['https://example.com/clip.mp4'],
		})).toThrow(/Reference video/);
	});
});

describe('seedance 2.5 request plan', () => {
	test('defaults below the model default so a bare request is not 720p', () => {
		const planned = planSeedance25({ prompt: 'a fox runs' });
		expect(planned.model).toBe('bytedance/seedance-2.5');
		expect(planned.input).toMatchObject({
			resolution: '480p',
			duration: 5,
			generate_audio: true,
			watermark: false,
			output_format: 'mp4',
		});
		expect(planned.credits).toBe(45);
		expect(planSeedance25({ prompt: 'a fox', resolution: '720p', duration_seconds: 4 }).credits).toBe(84);
	});

	test('a start image stays on the no-video-input rate', () => {
		const planned = planSeedance25({
			prompt: 'the fox looks up',
			image: { url: 'https://example.com/start.png' },
			aspect_ratio: '9:16',
		});
		expect(planned.input.image).toBe('https://example.com/start.png');
		expect(planned.input.aspect_ratio).toBe('adaptive');
		expect(planned.input.reference_videos).toBeUndefined();
		expect(planned.credits).toBe(45);
	});

	test('refuses video input and 4k, which Replicate bills much higher', () => {
		expect(() => planSeedance25({ prompt: 'a fox', resolution: '4k' })).toThrow(/480p, 720p/);
		expect(() => planSeedance25({ prompt: 'a fox', resolution: '1080p' })).toThrow(/480p, 720p/);
		expect(() => planSeedance25({ prompt: 'a fox', duration_seconds: 3 })).toThrow(/between 4 and 30/);
		expect(() => planSeedance25({ prompt: 'a fox', duration_seconds: -1 })).toThrow(/between 4 and 30/);
		expect(() => planSeedance25({
			prompt: 'a fox',
			input_video_urls: ['https://example.com/clip.mp4'],
		})).toThrow(/Reference video/);
	});
});

describe('nano banana 3 request plan', () => {
	test('defaults to 1K png and keeps 4:5, which this model supports', () => {
		const planned = planNanoBanana3({ prompt: 'a glass fox', aspect_ratio: '4:5' });
		expect(planned.model).toBe('google/nano-banana-3');
		expect(planned.input).toEqual({
			prompt: 'a glass fox',
			resolution: '1K',
			aspect_ratio: '4:5',
			output_format: 'png',
			thinking_level: 'high',
			transparent_background: false,
		});
	});

	test('passes reference images through and honors an explicit resolution', () => {
		const planned = planNanoBanana3({
			prompt: 'keep the fox',
			resolution: '8K',
			input_images: ['https://example.com/a.png', { url: 'https://example.com/b.png' }],
		});
		expect(planned.input.resolution).toBe('8K');
		expect(planned.input.image_input).toEqual([
			'https://example.com/a.png',
			'https://example.com/b.png',
		]);
	});

	test('refuses a resolution that is not in the price table', () => {
		expect(() => planNanoBanana3({ prompt: 'a fox', resolution: '512' })).toThrow(/1K, 2K, 4K, 8K/);
		const images = Array.from({ length: 15 }, (_, index) => `https://example.com/${index}.png`);
		expect(() => planNanoBanana3({ prompt: 'a fox', input_images: images })).toThrow(/14 reference/);
	});
});
