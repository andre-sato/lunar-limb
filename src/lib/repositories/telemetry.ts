/**
 * Repositório de telemetria (§11, §23, §27, §31).
 *
 * Duas regras governam este arquivo, e as duas vêm de fora dele:
 *
 * **Sem identidade** (ADR-0011, §11). Não há `user_id`. `anonymous_id` é
 * pseudônimo, opcional, e não deve ser derivado de e-mail, IP ou qualquer coisa
 * que reidentifique alguém.
 *
 * **Sem escrita pelo cliente.** A migration 010 revoga `insert` de `anon` e de
 * `authenticated`: a ingestão passa pelo servidor com a chave de serviço. É a
 * exceção nomeada de §22 para `admin.ts`.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { Json, TelemetryEvent } from '../supabase/types';
import { notConfigured, toPaginated, toRange, type Page, type Paginated } from './shared';

const TABLE = 'telemetry_events';

/** §11 — os tipos previstos. União aberta, pelo mesmo motivo de `AuditAction`. */
export type TelemetryEventType =
	| 'documentation.viewed'
	| 'documentation.searched'
	| 'documentation.search_failed'
	| 'api.requested'
	| 'lint.executed'
	| 'evaluation.executed'
	| 'healing.executed'
	| (string & {});

export interface TelemetryInput {
	projectId: string;
	eventType: TelemetryEventType;
	/** Pseudônimo e opcional. Ver o cabeçalho: não derive de dado identificável. */
	anonymousId?: string | null;
	metadata?: Record<string, Json>;
}

/**
 * Registra um evento. **Nunca lança** — e precisa ser assim.
 *
 * Telemetria é observação, não funcionalidade. Uma falha ao gravá-la que
 * derrubasse a requisição transformaria o banco em dependência do caminho
 * crítico da leitura de documentação, que é exatamente o que §30 e a ADR-0016
 * proíbem.
 *
 * Exige o **cliente de serviço** (`getAdminClient()`); com qualquer outro, o
 * insert é recusado pela falta de privilégio de tabela.
 */
export async function record(
	client: LunarSupabaseClient | null,
	input: TelemetryInput
): Promise<void> {
	if (!client) return;

	try {
		const { error } = await client.from(TABLE).insert({
			project_id: input.projectId,
			event_type: input.eventType,
			anonymous_id: input.anonymousId ?? null,
			metadata: (input.metadata ?? {}) as Json,
		});

		if (error) console.error('[telemetry] falha ao registrar evento:', error.message);
	} catch (error) {
		console.error('[telemetry] falha ao registrar evento:', (error as Error).message);
	}
}

/**
 * Registra vários eventos numa ida só.
 *
 * O caminho normal para o navegador: acumular eventos e enviá-los em lote
 * economiza requisições e linhas de log, o que importa no Free Tier (§4). O
 * teto de 100 existe porque um lote sem teto é um payload sem teto.
 */
export async function recordBatch(
	client: LunarSupabaseClient | null,
	inputs: readonly TelemetryInput[]
): Promise<void> {
	if (!client || inputs.length === 0) return;

	const rows = inputs.slice(0, 100).map((input) => ({
		project_id: input.projectId,
		event_type: input.eventType,
		anonymous_id: input.anonymousId ?? null,
		metadata: (input.metadata ?? {}) as Json,
	}));

	try {
		const { error } = await client.from(TABLE).insert(rows);
		if (error) console.error('[telemetry] falha ao registrar lote:', error.message);
	} catch (error) {
		console.error('[telemetry] falha ao registrar lote:', (error as Error).message);
	}
}

export interface ListTelemetryOptions extends Page {
	eventType?: string;
	since?: string;
	until?: string;
	withCount?: boolean;
}

/**
 * Lista os eventos de um projeto, paginados e por janela de tempo.
 *
 * Sempre filtrada por projeto e sempre paginada — §31 é explícito em não fazer
 * `SELECT *` sem filtro em tabela de eventos, e esta é a maior delas. O índice
 * `telemetry_events_project_created_idx` cobre exatamente esta forma de consulta.
 */
export async function list(
	client: LunarSupabaseClient | null,
	projectId: string,
	options: ListTelemetryOptions = {}
): Promise<Paginated<TelemetryEvent>> {
	if (!client) throw notConfigured();

	const range = toRange(options);
	let query = client
		.from(TABLE)
		.select('*', options.withCount ? { count: 'exact' } : undefined)
		.eq('project_id', projectId);

	if (options.eventType) query = query.eq('event_type', options.eventType);
	if (options.since) query = query.gte('created_at', options.since);
	if (options.until) query = query.lte('created_at', options.until);

	const response = await query.order('created_at', { ascending: false }).range(range.from, range.to);

	return toPaginated(response, range);
}

/**
 * Quantos eventos de um tipo caíram numa janela.
 *
 * `head: true` faz o PostgREST devolver só a contagem, sem as linhas. É a
 * diferença entre trazer um número e trazer trinta mil registros para contá-los
 * no cliente.
 */
export async function countInWindow(
	client: LunarSupabaseClient | null,
	projectId: string,
	since: string,
	eventType?: string
): Promise<number | null> {
	if (!client) throw notConfigured();

	let query = client
		.from(TABLE)
		.select('id', { count: 'exact', head: true })
		.eq('project_id', projectId)
		.gte('created_at', since);

	if (eventType) query = query.eq('event_type', eventType);

	const { count, error } = await query;
	if (error) {
		console.error('[telemetry] falha ao contar eventos:', error.message);
		// Não medido é `null`, nunca zero (ADR-0008): devolver 0 aqui faria uma
		// falha de consulta parecer ausência de tráfego.
		return null;
	}

	return count ?? null;
}
