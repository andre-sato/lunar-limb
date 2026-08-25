/**
 * Abstração de provedor de modelo (§58) e adaptadores.
 *
 * O chatbot fala com a interface `ChatModel`; trocar de provedor não toca no
 * pipeline nem nos guardrails. Três adaptadores acompanham:
 *
 *  - `anthropicModel` — usa o SDK oficial, com a chave do próprio portal.
 *  - `geminiModel` — alternativa gratuita (Gemini API tem tier grátis), mesmo
 *    contrato `ChatModel`.
 *  - `retrievalOnlyModel` — sem chave configurada, devolve os trechos
 *    encontrados com as fontes, sem prosa gerada.
 *
 * O modo só-retrieval não é um stub: ele é o comportamento correto quando não
 * há credencial. Um chatbot de documentação que só sabe dizer "não configurado"
 * é inútil; um que devolve as passagens relevantes com link já responde à
 * maior parte das perguntas.
 */

import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import type { ChatProvider } from './config';
import type { ChatModel, ChatModelRequest, ChatModelResponse } from './types';

/**
 * Modelos que **rejeitam** `temperature` com 400.
 *
 * A família Claude 5 e Opus 4.7+ removeram os parâmetros de amostragem: enviar
 * `temperature` derruba a requisição. Como a tela de administração expõe o
 * campo (§68), o adaptador precisa decidir se ele vai no corpo — a alternativa
 * seria um erro em produção na primeira mensagem.
 */
const NO_SAMPLING_PARAMS = /^claude-(?:fable-5|mythos-5|opus-5|opus-4-(?:7|8)|sonnet-5)/;

export function acceptsTemperature(model: string): boolean {
	return !NO_SAMPLING_PARAMS.test(model);
}

export interface AnthropicModelOptions {
	apiKey: string;
	model: string;
	temperature?: number;
	/**
	 * Profundidade de raciocínio. Para perguntas sobre documentação, `low`
	 * responde bem e mantém a latência de uma conversa — o gargalo aqui é o
	 * retrieval, não o raciocínio.
	 */
	effort?: 'low' | 'medium' | 'high';
}

export function anthropicModel(options: AnthropicModelOptions): ChatModel {
	const configured = options.apiKey.trim() !== '';
	const client = configured ? new Anthropic({ apiKey: options.apiKey }) : null;

	return {
		name: options.model,

		isConfigured: () => configured,

		async generate(request: ChatModelRequest): Promise<ChatModelResponse> {
			if (!client) throw new Error('Modelo sem credencial configurada.');

			const body: Record<string, unknown> = {
				model: options.model,
				max_tokens: request.maxOutputTokens,
				system: request.systemPrompt,
				messages: request.messages.map((message) => ({
					role: message.role,
					content: message.content,
				})),
				output_config: { effort: options.effort ?? 'low' },
			};

			// Só envia amostragem para quem aceita (ver NO_SAMPLING_PARAMS).
			if (acceptsTemperature(options.model) && options.temperature !== undefined) {
				body.temperature = options.temperature;
			}

			const response = await client.messages.create(body as never);

			// A verificação de `refusal` vem **antes** de ler o conteúdo: numa
			// recusa o array pode estar vazio, e indexar `content[0]` quebraria.
			// É também uma camada de segurança a mais — o próprio modelo declina
			// pedidos que seus classificadores barram.
			if (response.stop_reason === 'refusal') {
				return {
					text: 'Não posso responder a esse pedido.',
					model: response.model,
					usage: {
						inputTokens: response.usage?.input_tokens ?? 0,
						outputTokens: response.usage?.output_tokens ?? 0,
					},
				};
			}

			// Blocos de raciocínio (`thinking`) também vêm no array e não têm
			// `text`; só os de texto entram na resposta.
			const text = response.content
				.filter((block) => block.type === 'text')
				.map((block) => block.text)
				.join('\n')
				.trim();

			return {
				text,
				model: response.model,
				usage: {
					inputTokens: response.usage?.input_tokens ?? 0,
					outputTokens: response.usage?.output_tokens ?? 0,
				},
			};
		},
	};
}

export interface GeminiModelOptions {
	apiKey: string;
	model: string;
	temperature?: number;
}

/**
 * Adaptador Gemini — alternativa gratuita ao Anthropic (§58).
 *
 * Duas diferenças de vocabulário com o resto do pipeline, ambas resolvidas
 * aqui e não vazadas para fora deste arquivo: o histórico usa o papel `model`
 * em vez de `assistant`, e não existe mensagem de sistema na conversa — a
 * instrução vai à parte, em `systemInstruction`.
 */
export function geminiModel(options: GeminiModelOptions): ChatModel {
	const configured = options.apiKey.trim() !== '';
	const client = configured ? new GoogleGenAI({ apiKey: options.apiKey }) : null;

	return {
		name: options.model,

		isConfigured: () => configured,

		async generate(request: ChatModelRequest): Promise<ChatModelResponse> {
			if (!client) throw new Error('Modelo sem credencial configurada.');

			const history = request.messages.slice(0, -1).map((message) => ({
				role: message.role === 'assistant' ? 'model' : 'user',
				parts: [{ text: message.content }],
			}));
			const question = request.messages.at(-1)?.content ?? '';

			const chat = client.chats.create({
				model: options.model,
				history,
				config: {
					systemInstruction: request.systemPrompt,
					maxOutputTokens: request.maxOutputTokens,
					temperature: options.temperature ?? request.temperature,
				},
			});

			const response = await chat.sendMessage({ message: question });

			// Bloqueio de segurança do próprio provedor: sem candidato, `response.text`
			// lança em vez de devolver string vazia. Checar antes evita que uma recusa
			// do Gemini vire erro 500 em vez de uma resposta educada — mesmo cuidado do
			// `stop_reason === 'refusal'` no adaptador Anthropic, acima.
			const blocked =
				response.promptFeedback?.blockReason != null || response.candidates?.[0]?.finishReason === 'SAFETY';
			if (blocked) {
				return { text: 'Não posso responder a esse pedido.', model: options.model };
			}

			return {
				text: (response.text ?? '').trim(),
				model: options.model,
				usage: {
					inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
					outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
				},
			};
		},
	};
}

export interface ChatModelOptions {
	apiKey: string;
	model: string;
	effort?: 'low' | 'medium' | 'high';
	temperature?: number;
}

/** Escolhe o adaptador pelo provedor resolvido em `resolveProvider` (config.ts). */
export function chatModelFor(provider: ChatProvider, options: ChatModelOptions): ChatModel {
	return provider === 'gemini'
		? geminiModel({ apiKey: options.apiKey, model: options.model, temperature: options.temperature })
		: anthropicModel(options);
}

/**
 * Modo só-retrieval.
 *
 * Nunca "gera" nada: monta a resposta a partir dos próprios trechos, que já
 * vêm higienizados. Isso o torna imune por construção a alucinação e a injeção
 * indireta — não há modelo para manipular.
 */
export function retrievalOnlyModel(): ChatModel {
	return {
		name: 'retrieval-only',
		isConfigured: () => true,
		async generate(): Promise<ChatModelResponse> {
			// O serviço monta o texto neste modo; o adaptador existe para o
			// pipeline ter sempre um `ChatModel` e nunca precisar de um ramo
			// especial "sem modelo".
			return { text: '', model: 'retrieval-only' };
		},
	};
}
