/**
 * Repositório de self-healing (§14, §23).
 *
 * `changes` guarda **metadado** da execução — quais arquivos, quantas linhas,
 * qual pull request. O texto produzido nunca entra aqui: ele vira commit e vai
 * para o Git, que é onde conteúdo mora (ADR-0002). Guardar o diff no banco
 * criaria a segunda fonte de verdade que §38 lista como não-objetivo.
 *
 * O `check` `healing_runs_changes_size` na migration 008 é o que impede isso de
 * acontecer por descuido.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { HealingRun, Json, RunStatus } from '../supabase/types';
import {
	notConfigured,
	toPaginated,
	toRange,
	toRepositoryError,
	unwrap,
	type Page,
	type Paginated,
} from './shared';

const TABLE = 'healing_runs';

/**
 * Uma alteração, descrita — não transcrita.
 *
 * `path` é o caminho no repositório; `pullRequest` é a URL onde o conteúdo
 * efetivamente está. Quem quiser ver o que mudou vai ao Git.
 */
export interface HealingChange {
	path: string;
	kind: 'created' | 'updated' | 'deleted';
	linesAdded?: number;
	linesRemoved?: number;
	pullRequest?: string;
}

export interface StartHealingInput {
	projectId: string;
	/** O que disparou: `schedule`, `manual`, `ci`, `gap`. */
	trigger: string;
	metadata?: Record<string, Json>;
}

export async function startRun(
	client: LunarSupabaseClient | null,
	input: StartHealingInput
): Promise<HealingRun> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(TABLE)
			.insert({
				project_id: input.projectId,
				trigger: input.trigger,
				status: 'running',
				metadata: (input.metadata ?? {}) as Json,
			})
			.select()
			.single()
	);
}

export interface FinishHealingInput {
	status: Extract<RunStatus, 'completed' | 'failed' | 'cancelled'>;
	changes?: readonly HealingChange[];
	metadata?: Record<string, Json>;
}

export async function finishRun(
	client: LunarSupabaseClient | null,
	runId: string,
	input: FinishHealingInput
): Promise<HealingRun> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(TABLE)
			.update({
				status: input.status,
				completed_at: new Date().toISOString(),
				changes: (input.changes ?? []) as unknown as Json,
				...(input.metadata ? { metadata: input.metadata as Json } : {}),
			})
			.eq('id', runId)
			.select()
			.single()
	);
}

export interface ListHealingOptions extends Page {
	status?: RunStatus;
	trigger?: string;
	withCount?: boolean;
}

export async function listRuns(
	client: LunarSupabaseClient | null,
	projectId: string,
	options: ListHealingOptions = {}
): Promise<Paginated<HealingRun>> {
	if (!client) throw notConfigured();

	const range = toRange(options);
	let query = client
		.from(TABLE)
		.select('*', options.withCount ? { count: 'exact' } : undefined)
		.eq('project_id', projectId);

	if (options.status) query = query.eq('status', options.status);
	if (options.trigger) query = query.eq('trigger', options.trigger);

	const response = await query.order('started_at', { ascending: false }).range(range.from, range.to);

	return toPaginated(response, range);
}

export async function getRun(
	client: LunarSupabaseClient | null,
	runId: string
): Promise<HealingRun | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('id', runId).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

/**
 * Lê `changes` como lista tipada.
 *
 * A coluna é `jsonb` e o `check` garante que é um array — mas não garante a
 * forma de cada item. Esta função é o único lugar que faz a asserção, para que
 * um formato antigo em linha velha apareça aqui e não espalhado pela UI.
 */
export function changesOf(run: HealingRun): HealingChange[] {
	return Array.isArray(run.changes) ? (run.changes as unknown as HealingChange[]) : [];
}
