/**
 * Repositório de auditoria (§10, §23, §31).
 *
 * Append-only. Este módulo não expõe `update` nem `remove` — não por disciplina,
 * mas porque não haveria o que chamar: o trigger `audit_logs_append_only` recusa
 * as duas operações mesmo com a chave de serviço, que é justamente quem ignora a
 * RLS.
 *
 * Não há poda aqui. §27 dá à auditoria retenção maior que a da telemetria, e o
 * volume previsto cabe no Free Tier sem podar nada. Quando fizer falta, o
 * caminho existe e é deliberadamente estreito: uma função SQL que declare
 * `set_config('app.audit_prune', 'on', true)` — veja a migration 005. Não há
 * atalho porque a única forma de podar a trilha deve ser escrever que se está
 * podando a trilha.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { AuditLog, Json } from '../supabase/types';
import { notConfigured, toPaginated, toRange, type Page, type Paginated } from './shared';

const TABLE = 'audit_logs';

/**
 * As ações previstas em §10.
 *
 * O tipo é uma união aberta (`| (string & {})`) de propósito: a coluna é `text`,
 * e uma ação nova não deve exigir migration. A união fecha o autocompletar sobre
 * as conhecidas sem transformar o registro de um evento novo em erro de
 * compilação — que é como se acaba não registrando o evento.
 */
export type AuditAction =
	| 'user.created'
	| 'user.updated'
	| 'organization.created'
	| 'organization.updated'
	| 'member.added'
	| 'member.removed'
	| 'member.role_changed'
	| 'project.created'
	| 'project.updated'
	| 'project.deleted'
	| 'workspace.created'
	| 'evaluation.started'
	| 'evaluation.completed'
	| 'healing.started'
	| 'healing.completed'
	| (string & {});

export interface RecordAuditInput {
	organizationId: string;
	action: AuditAction;
	resourceType: string;
	resourceId?: string | null;
	/** Nunca inclua token, senha ou chave aqui (§32, §33). */
	metadata?: Record<string, Json>;
}

/**
 * Registra um evento. **Nunca lança.**
 *
 * É a mesma decisão do `recordAudit` de `src/lib/auth/audit.ts`, e pelo mesmo
 * motivo: perder o registro de uma remoção de membro é ruim, mas manter o membro
 * porque o log falhou é pior. A falha vai para o console (§33) e a operação que
 * a originou segue.
 *
 * `user_id` fica a cargo do banco quando omitido — a policy
 * `audit_logs_insert_member` só aceita `null` ou o próprio `auth.uid()`, o que
 * torna impossível assinar um evento no nome de outro.
 */
export async function record(
	client: LunarSupabaseClient | null,
	input: RecordAuditInput
): Promise<void> {
	if (!client) return;

	try {
		const { data: auth } = await client.auth.getUser();

		const { error } = await client.from(TABLE).insert({
			organization_id: input.organizationId,
			user_id: auth.user?.id ?? null,
			action: input.action,
			resource_type: input.resourceType,
			resource_id: input.resourceId ?? null,
			metadata: (input.metadata ?? {}) as Json,
		});

		if (error) console.error('[audit] falha ao registrar evento:', error.message);
	} catch (error) {
		console.error('[audit] falha ao registrar evento:', (error as Error).message);
	}
}

export interface ListAuditOptions extends Page {
	action?: string;
	resourceType?: string;
	userId?: string;
	/** ISO 8601. Limita a janela — §31 pede histórico limitado. */
	since?: string;
	until?: string;
	/** Pede a contagem exata. Custa um scan a mais; use só onde a UI a mostra. */
	withCount?: boolean;
}

/**
 * Lista a auditoria de uma organização, paginada e do mais recente para o mais
 * antigo — a ordem em que auditoria é lida, e a que o índice
 * `audit_logs_organization_created_idx` serve.
 *
 * Só `owner` e `admin` recebem linhas: a policy `audit_logs_select_admin` devolve
 * lista vazia para os demais, sem erro. É o comportamento correto — um viewer
 * não deve descobrir que existe uma trilha olhando o código de status.
 */
export async function list(
	client: LunarSupabaseClient | null,
	organizationId: string,
	options: ListAuditOptions = {}
): Promise<Paginated<AuditLog>> {
	if (!client) throw notConfigured();

	const range = toRange(options);
	let query = client
		.from(TABLE)
		.select('*', options.withCount ? { count: 'exact' } : undefined)
		.eq('organization_id', organizationId);

	if (options.action) query = query.eq('action', options.action);
	if (options.resourceType) query = query.eq('resource_type', options.resourceType);
	if (options.userId) query = query.eq('user_id', options.userId);
	if (options.since) query = query.gte('created_at', options.since);
	if (options.until) query = query.lte('created_at', options.until);

	const response = await query.order('created_at', { ascending: false }).range(range.from, range.to);

	return toPaginated(response, range);
}

/** O evento mais recente da organização, ou `null` se não houver nenhum. */
export async function latest(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<AuditLog | null> {
	if (!client) throw notConfigured();

	const page = await list(client, organizationId, { pageSize: 1 });
	return page.items[0] ?? null;
}
