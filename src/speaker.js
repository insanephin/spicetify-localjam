import { warn } from './log.js';
import { followNormalization } from './loudness.js';
import { followOutput } from './output.js';
import { player } from './player.js';

export class Speaker {
	#audio = new Audio();
	#normalization;
	#stopOutput;

	set muted(muted) {
		this.#audio.muted = muted;
	}

	open() {
		this.#stopOutput = followOutput(this.#audio);
		this.#normalization = followNormalization();
	}

	close() {
		this.#stopOutput?.();
		this.#normalization?.stop();
		this.clear();
	}

	play(track) {
		this.#audio.srcObject = new MediaStream([track]);
		this.#audio.play().catch(e => warn('stream did not start', e));
	}

	clear() {
		this.#audio.srcObject = null;
	}

	adjust(loudness) {
		this.#audio.volume = player.volume() * this.#normalization.gain(loudness);
	}
}
