import type {
	LoadOptions,
	ModelLoader,
	ModelSession,
	TranscribeResult,
} from "../types";

export class WhisperLoader implements ModelLoader {
	slug: string;
	type = "stt" as const;
	framework = "transformers-js" as const;

	private modelId: string;
	private dtype:
		| Record<
				string,
				"q8" | "fp32" | "q4" | "fp16" | "auto" | "int8" | "uint8" | "q4f16"
		  >
		| undefined;
	private pipeline: unknown = null;
	private session: ModelSession | null = null;
	private loadedBackend: "webgpu" | "wasm" = "wasm";

	constructor(
		slug: string,
		modelId: string,
		dtype?: Record<
			string,
			"q8" | "fp32" | "q4" | "fp16" | "auto" | "int8" | "uint8" | "q4f16"
		>,
	) {
		this.slug = slug;
		this.modelId = modelId;
		this.dtype = dtype;
	}

	async load(options: LoadOptions): Promise<ModelSession> {
		this.loadedBackend = options.backend === "webgpu" ? "webgpu" : "wasm";
		const { env, pipeline } = await import("@huggingface/transformers");
		const { configureOnnxWasmPaths } = await import("../onnx-config");
		configureOnnxWasmPaths(env);

		const transcriber = await pipeline(
			"automatic-speech-recognition",
			this.modelId,
			{
				device: options.backend === "wasm" ? "wasm" : "webgpu",
				...(this.dtype ? { dtype: this.dtype } : {}),
				progress_callback: options.onProgress
					? (progress: {
							status: string;
							file?: string;
							loaded?: number;
							total?: number;
						}) => {
							if (progress.status === "progress" && progress.file != null) {
								options.onProgress?.({
									status: "downloading",
									file: progress.file,
									loaded: progress.loaded ?? 0,
									total: progress.total ?? 0,
								});
							}
						}
					: undefined,
			},
		);

		this.pipeline = transcriber;
		this.session = {
			dispose: async () => {
				// Release the underlying ONNX session to free WASM/WebGPU memory
				const instance = this.pipeline as {
					model?: { dispose?: () => Promise<unknown> };
				} | null;
				if (instance?.model?.dispose) {
					await instance.model.dispose();
				}
				this.pipeline = null;
				this.session = null;
			},
		};

		return this.session;
	}

	async transcribe(
		audio: Float32Array,
		sampleRate: number,
	): Promise<TranscribeResult> {
		if (!this.pipeline) throw new Error("Model not loaded");

		const transcriber = this.pipeline as (
			audio: Float32Array,
			options: { sampling_rate: number; return_timestamps: boolean },
		) => Promise<{
			text: string;
			chunks?: Array<{ text: string; timestamp: [number, number] }>;
		}>;
		const start = performance.now();

		const result = await transcriber(audio, {
			sampling_rate: sampleRate,
			return_timestamps: true,
		});

		const totalMs = performance.now() - start;

		return {
			text: result.text,
			chunks: result.chunks,
			metrics: {
				totalMs: Math.round(totalMs),
				backend: this.loadedBackend,
			},
		};
	}

	getLanguages(): string[] {
		return ["en", "fr", "de", "es", "it", "ja", "ko", "zh", "pt", "ru"];
	}

	getSupportedBackends(): ("webgpu" | "wasm")[] {
		return ["webgpu", "wasm"];
	}
}
