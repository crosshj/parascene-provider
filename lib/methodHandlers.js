import { generateGradientCircle } from '../generators/gradientCircle.js';
import { generateTextImage } from '../generators/textImage.js';
import { generatePoeticImage } from '../generators/zydeco.js';
import {
	generateFluxImage,
	generatePoeticImageFlux,
	fluxImageEdit,
} from '../generators/flux.js';
import { uploadImage } from '../generators/imageEdit.js';
import { generateRetroDiffusionImage } from '../generators/retroDiffusion.js';
import { generatePixelLabImage } from '../generators/pixelLab.js';
import {
	generateHappyWan,
	generateNanoBanana3,
	generateReplicateImage,
	generateReplicateVideo,
	generateSeedance25,
} from '../generators/replicate.js';
import { generateSeedream5Pro, generateSeedream55 } from '../generators/seedream.js';
import {
	generateReplicateMusic,
	generateReplicateSpeech,
	generateReplicateVoiceTrain,
} from '../generators/replicateAudio.js';

export const methodHandlers = {
	gradientCircle: generateGradientCircle,
	centeredTextOnWhite: generateTextImage,
	poeticImage: generatePoeticImage,
	fluxImage: (args) => generateFluxImage({ ...args, model: 'flux2Pro' }),
	fluxImageFlex: (args) => generateFluxImage({ ...args, model: 'flux2Flex' }),
	fluxImageKlein: (args) => generateFluxImage({ ...args, model: 'fluxKlein' }),
	fluxPoeticImage: generatePoeticImageFlux,
	fluxImageEdit: fluxImageEdit,
	retroDiffusionImage: generateRetroDiffusionImage,
	pixelLabImage: generatePixelLabImage,
	uploadImage,
	replicate: generateReplicateImage,
	replicatePro: generateReplicateImage,
	seedream5Pro: generateSeedream5Pro,
	seedream55: generateSeedream55,
	replicateVideo: generateReplicateVideo,
	happywan: generateHappyWan,
	seedance25: generateSeedance25,
	nanoBanana3: generateNanoBanana3,
	replicateSpeech: generateReplicateSpeech,
	replicateMusic: generateReplicateMusic,
	replicateVoiceTrain: generateReplicateVoiceTrain,
};
