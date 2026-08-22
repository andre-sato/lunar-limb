/**
 * Repositório de avaliações de IA (§12, §13, §23).
 *
 * O banco guarda o **histórico** das corridas. Os conjuntos de avaliação
 * continuam versionados em `evals/`, no Git — é o que permite comparar duas
 * corridas sabendo que mediram a mesma coisa (ADR-0013).
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { EvaluationResult, EvaluationRun, Json, RunStatus } from '../supabase/types';
import {
	notConfigured,
	toPaginated,
	toRange,
	toRepositoryError,
	unwrap,
	type Page,
	type Paginated,
} from './shared';

const RUNS = 'evaluation_runs';
const RESULTS = 'evaluation_results';

export interface StartRunInput {
	projectId: string;
	model: string;
	dataset: string;
	metadata?: Record<string, Json>;
}

/** Abre uma corrida em `running`. O `started_at` é o `now()` do banco. */
export async function startRun(
	client: LunarSupabaseClient | null,
	input: StartRunInput
): Promise<EvaluationRun> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(RUNS)
			.insert({
				project_id: input.projectId,
				model: input.model,
				dataset: input.dataset,
				status: 'running',
				metadata: (input.metadata ?? {}) as Json,
			})
			.select()
			.single()
	);
}

export interface FinishRunInput {
	status: Extract<RunStatus, 'completed' | 'failed' | 'cancelled'>;
	/** `null` quando a corrida não produziu nota — falha ou cancelamento. */
	score?: number | null;
	metadata?: Record<string, Json>;
}

/**
 * Fecha uma corrida.
 *
 * `completed_at` é preenchido aqui porque o `check`
 * `evaluation_runs_completion` exige que status terminal e horário de término
 * andem juntos — uma corrida "completed" sem horário não permite calcular
 * duração nenhuma, e o banco recusa a linha.
 */
export async function finishRun(
	client: LunarSupabaseClient | null,
	runId: string,
	input: FinishRunInput
): Promise<EvaluationRun> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(RUNS)
			.update({
				status: input.status,
				score: input.score ?? null,
				completed_at: new Date().toISOString(),
				...(input.metadata ? { metadata: input.metadata as Json } : {}),
			})
			.eq('id', runId)
			.select()
			.single()
	);
}

export interface ListRunsOptions extends Page {
	status?: RunStatus;
	dataset?: string;
	withCount?: boolean;
}

/** Corridas de um projeto, mais recentes primeiro. */
export async function listRuns(
	client: LunarSupabaseClient | null,
	projectId: string,
	options: ListRunsOptions = {}
): Promise<Paginated<EvaluationRun>> {
	if (!client) throw notConfigured();

	const range = toRange(options);
	let query = client
		.from(RUNS)
		.select('*', options.withCount ? { count: 'exact' } : undefined)
		.eq('project_id', projectId);

	if (options.status) query = query.eq('status', options.status);
	if (options.dataset) query = query.eq('dataset', options.dataset);

	const response = await query.order('started_at', { ascending: false }).range(range.from, range.to);

	return toPaginated(response, range);
}

export async function getRun(
	client: LunarSupabaseClient | null,
	runId: string
): Promise<EvaluationRun | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(RUNS).select('*').eq('id', runId).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

export interface ResultInput {
	testId: string;
	passed: boolean;
	score?: number | null;
	latencyMs?: number | null;
	tokens?: number | null;
	metadata?: Record<string, Json>;
}

/**
 * Grava os resultados de uma corrida em lote.
 *
 * Um insert por teste faria uma ida ao banco por caso avaliado — num conjunto de
 * duzentos, duzentas requisições. O lote é uma só.
 */
export async function recordResults(
	client: LunarSupabaseClient | null,
	runId: string,
	results: readonly ResultInput[]
): Promise<number> {
	if (!client) throw notConfigured();
	if (results.length === 0) return 0;

	const rows = results.map((result) => ({
		run_id: runId,
		test_id: result.testId,
		passed: result.passed,
		score: result.score ?? null,
		latency_ms: result.latencyMs ?? null,
		tokens: result.tokens ?? null,
		metadata: (result.metadata ?? {}) as Json,
	}));

	const inserted = unwrap(await client.from(RESULTS).insert(rows).select('id'));
	return inserted.length;
}

export interface ListResultsOptions extends Page {
	/** `true` traz só os que falharam — a leitura mais frequente. */
	failedOnly?: boolean;
	withCount?: boolean;
}

/**
 * Resultados de uma corrida, paginados (§31).
 *
 * A ordem é a de inserção (`id` crescente), que é a ordem em que os testes
 * rodaram — é assim que se lê um relatório de avaliação.
 */
export async function listResults(
	client: LunarSupabaseClient | null,
	runId: string,
	options: ListResultsOptions = {}
): Promise<Paginated<EvaluationResult>> {
	if (!client) throw notConfigured();

	const range = toRange(options);
	let query = client
		.from(RESULTS)
		.select('*', options.withCount ? { count: 'exact' } : undefined)
		.eq('run_id', runId);

	if (options.failedOnly) query = query.eq('passed', false);

	const response = await query.order('id', { ascending: true }).range(range.from, range.to);

	return toPaginated(response, range);
}
