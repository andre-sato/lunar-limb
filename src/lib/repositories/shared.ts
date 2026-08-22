/**
 * Peças comuns aos repositórios (§23, §31).
 *
 * A spec lista nove arquivos de repositório. Este décimo existe pelo mesmo
 * motivo que os nove: paginação, limite de página e tradução de erro do
 * PostgREST são decisões que precisam ser as mesmas em toda parte. Repetidas em
 * nove arquivos, elas divergem — e a que diverge primeiro é sempre o limite,
 * porque é a que alguém aumenta "só nesta tela".
 */

import type { PostgrestError } from '@supabase/supabase-js';

/** §31 — tamanho de página inicial recomendado. */
export const DEFAULT_PAGE_SIZE = 50;

/**
 * Teto absoluto de página.
 *
 * Existe porque o tamanho vem da requisição, e um `?limit=100000` numa tabela de
 * eventos é um `SELECT *` sem filtro escrito de outro jeito (§31) — exatamente o
 * que o Free Tier não aguenta (§4).
 */
export const MAX_PAGE_SIZE = 200;

export interface Page {
	/** Base 0. */
	page?: number;
	pageSize?: number;
}

export interface PageRange {
	from: number;
	to: number;
	page: number;
	pageSize: number;
}

/**
 * Converte página e tamanho no intervalo `[from, to]` que o PostgREST espera.
 *
 * Valores inválidos são corrigidos, não recusados: página negativa vira zero,
 * tamanho zero vira o padrão, tamanho absurdo vira o teto. Um parâmetro de
 * paginação malformado numa URL é ruído comum — devolver 400 para ele troca uma
 * lista ligeiramente diferente do pedido por uma tela de erro.
 */
export function toRange(options: Page = {}): PageRange {
	const requestedSize = Math.trunc(options.pageSize ?? DEFAULT_PAGE_SIZE);
	const pageSize =
		Number.isFinite(requestedSize) && requestedSize > 0
			? Math.min(requestedSize, MAX_PAGE_SIZE)
			: DEFAULT_PAGE_SIZE;

	const requestedPage = Math.trunc(options.page ?? 0);
	const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 0;

	const from = page * pageSize;
	// `to` é inclusivo no PostgREST — daí o `- 1`.
	return { from, to: from + pageSize - 1, page, pageSize };
}

export interface Paginated<T> {
	items: T[];
	page: number;
	pageSize: number;
	/** `null` quando a contagem não foi pedida — não medido nunca é zero (ADR-0008). */
	total: number | null;
	hasMore: boolean;
}

/** Códigos que a aplicação distingue. O resto é `unknown`. */
export type RepositoryErrorCode =
	| 'not_configured'
	| 'not_found'
	| 'forbidden'
	| 'conflict'
	| 'invalid_input'
	| 'unavailable'
	| 'unknown';

export class RepositoryError extends Error {
	constructor(
		readonly code: RepositoryErrorCode,
		message: string
	) {
		super(message);
		this.name = 'RepositoryError';
	}
}

/**
 * Traduz o erro do PostgREST para o vocabulário da aplicação.
 *
 * Sem esta tradução, cada chamador acabaria comparando `error.code === '23505'`
 * na mão — e o dia em que alguém escrever `'23506'` a checagem não falha, só
 * para de reconhecer a colisão.
 *
 * A mensagem original é preservada porque ela vem do banco e não contém
 * credencial. O objeto de erro inteiro, não: ele pode carregar o corpo da
 * requisição (§33).
 */
export function toRepositoryError(error: PostgrestError): RepositoryError {
	switch (error.code) {
		// Violação de unicidade: slug repetido, membro já existente.
		case '23505':
			return new RepositoryError('conflict', error.message);
		// Chave estrangeira: aponta para algo que não existe (ou que a RLS esconde).
		case '23503':
			return new RepositoryError('not_found', error.message);
		// `check` violado — os tetos de payload e os formatos de slug.
		case '23514':
			return new RepositoryError('invalid_input', error.message);
		// `.single()` sem linha. Do lado de fora da RLS, "não existe" e "existe e
		// não é seu" são indistinguíveis — e é assim que deve ser: distingui-los
		// confirmaria a existência de um recurso de outra organização.
		case 'PGRST116':
			return new RepositoryError('not_found', 'Recurso não encontrado.');
		// RLS recusou a escrita, ou faltou privilégio de tabela.
		case '42501':
		case 'PGRST301':
			return new RepositoryError('forbidden', 'Sem permissão para esta operação.');
		default:
			return new RepositoryError('unknown', error.message);
	}
}

/** Erro padrão de §30: sem Supabase, a operação não acontece — e diz isso. */
export function notConfigured(): RepositoryError {
	return new RepositoryError(
		'not_configured',
		'Supabase não configurado: defina SUPABASE_URL e SUPABASE_ANON_KEY.'
	);
}

/**
 * Desembrulha uma resposta do PostgREST, lançando `RepositoryError` no erro.
 *
 * Centraliza o `if (error) throw` que apareceria em cada método dos nove
 * repositórios.
 *
 * `data` nulo sem erro acontece quando um `.single()` não encontra a linha. Vira
 * `not_found` — e não `null` devolvido adiante — porque um método que promete
 * `Promise<Project>` no tipo não pode entregar `null` em silêncio.
 */
export function unwrap<T>(response: { data: T | null; error: PostgrestError | null }): T {
	if (response.error) throw toRepositoryError(response.error);
	if (response.data === null) throw new RepositoryError('not_found', 'Recurso não encontrado.');
	return response.data;
}

/** Monta o resultado paginado a partir da resposta e do intervalo pedido. */
export function toPaginated<T>(
	response: { data: T[] | null; error: PostgrestError | null; count?: number | null },
	range: PageRange
): Paginated<T> {
	const items = unwrap({ data: response.data ?? [], error: response.error });
	const total = typeof response.count === 'number' ? response.count : null;

	return {
		items,
		page: range.page,
		pageSize: range.pageSize,
		total,
		// Sem contagem, a única evidência de que há mais é a página ter vindo
		// cheia. Pedir `count: 'exact'` em toda listagem custaria um segundo
		// scan por consulta, que numa tabela de eventos é o caro (§31).
		hasMore: total === null ? items.length === range.pageSize : range.to + 1 < total,
	};
}
