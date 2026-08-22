/**
 * Cliente com a chave de serviço — **uso excepcional** (§22).
 *
 * Esta chave ignora a RLS por completo. Todo o isolamento entre organizações
 * construído na migration 010 deixa de valer para qualquer consulta feita por
 * aqui: um `select` sem `where` devolve as linhas de todos os clientes.
 *
 * Os usos legítimos são poucos e nomeados, e cada um existe porque **não há**
 * usuário autenticado no caminho:
 *
 * 1. **Ingestão de telemetria.** O leitor da documentação é anônimo (ADR-0011),
 *    e a migration 010 deliberadamente não deu insert a `anon`.
 * 2. **Retenção.** `prune_telemetry_events` e a poda da auditoria rodam sem
 *    sessão, a partir do CI ou de um cron.
 * 3. **Seeds e manutenção.** Scripts, não requisições.
 *
 * Qualquer outro uso deve ser `server.ts`. A pergunta que decide é: *existe um
 * usuário logado nesta operação?* Se existe, ele é quem deve consultar o banco.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseEnv, getServiceRoleKey } from './env';
import type { Database } from './types';

export type LunarSupabaseClient = SupabaseClient<Database>;

let cached: LunarSupabaseClient | null = null;

/**
 * O cliente de serviço, ou `null` sem `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * Lança se chamado no navegador — a guarda vive em `getServiceRoleKey()`.
 */
export function getAdminClient(): LunarSupabaseClient | null {
	if (cached) return cached;

	const env = getSupabaseEnv();
	const serviceKey = getServiceRoleKey();
	if (!env || !serviceKey) return null;

	cached = createClient<Database>(env.url, serviceKey, {
		auth: {
			// Um cliente de serviço não tem sessão a persistir nem token a renovar;
			// a chave já é o credencial. Persistir aqui gravaria a chave de serviço
			// no armazenamento do processo sem necessidade nenhuma.
			persistSession: false,
			autoRefreshToken: false,
		},
	});

	return cached;
}

/** Só para os testes: descarta a instância memoizada. */
export function resetAdminClient(): void {
	cached = null;
}

/**
 * Aplica a retenção da telemetria (§27).
 *
 * Chamada pelo CI ou por um cron externo — não por pg_cron, que não existe no
 * Free Tier (§4). Devolve quantas linhas saíram, ou `null` se o Supabase não
 * estiver configurado.
 */
export async function pruneTelemetry(retentionDays = 30): Promise<number | null> {
	const client = getAdminClient();
	if (!client) return null;

	const { data, error } = await client.rpc('prune_telemetry_events', {
		retention_days: retentionDays,
	});

	if (error) {
		console.error('[supabase] falha ao aplicar retenção de telemetria:', error.message);
		return null;
	}

	return Number(data ?? 0);
}
