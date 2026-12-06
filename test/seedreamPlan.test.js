import { seedreamFalRequest, seedreamReplicateInput } from '../lib/seedreamPlan.js';

describe('seedream request plans', () => {
	test('replicate stays at 1K and crops 4:5 from 3:4', () => {
		const square = seedreamReplicateInput({ prompt: 'a fox', aspect_ratio: '1:1' });
		expect(square.model).toBe('bytedance/seedream-5-pro');
		expect(square.input.size).toBe('1K');
		expect(square.input.aspect_ratio).toBe('1:1');
		expect(square.cropTo).toBeNull();
		const portrait = seedreamReplicateInput({
			prompt: 'a fox',
			size: '2048',
			aspect_ratio: '4:5',
			input_images: ['https://example.com/a.png'],
		});
		expect(portrait.input.size).toBe('1K');
		expect(portrait.input.aspect_ratio).toBe('3:4');
		expect(portrait.input.image_input).toEqual(['https://example.com/a.png']);
		expect(portrait.cropTo).toBe('4:5');
	});

	test('fal uses text-to-image until a reference is attached', () => {
		const text = seedreamFalRequest({ prompt: 'a fox', aspect_ratio: '1:1' });
		expect(text.endpoint).toBe('bytedance/seedream/v5.5/text-to-image');
		expect(text.input.image_size).toEqual({ width: 1536, height: 1536 });
		expect(text.input.image_urls).toBeUndefined();
		const edit = seedreamFalRequest({
			prompt: 'a fox',
			size: '2048',
			aspect_ratio: '9:16',
			input_images: ['https://example.com/a.png', { url: 'https://example.com/b.png' }],
		});
		expect(edit.endpoint).toBe('bytedance/seedream/v5.5/edit');
		expect(edit.input.image_urls).toEqual(['https://example.com/a.png', 'https://example.com/b.png']);
		expect(edit.input.image_size.width * edit.input.image_size.height).toBeLessThanOrEqual(1536 * 1536);
		expect(edit.input.image_size.width / edit.input.image_size.height).toBeCloseTo(9 / 16, 2);
	});

	test('more than ten references is rejected before a call', () => {
		const images = Array.from({ length: 11 }, (_, index) => 'https://example.com/' + index + '.png');
		expect(() => seedreamReplicateInput({ prompt: 'a fox', input_images: images })).toThrow(/10 reference/);
	});
});
