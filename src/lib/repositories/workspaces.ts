/**
 * Repositório de workspaces de agente (§15, §23).
 *
 * O banco responde "este workspace ainda está ativo, e de quem é?". Os rascunhos
 * continuam em disco e chegam ao repositório por pull request — a porta única
 * entre o workspace isolado e o Git (ADR-0010). Nada do conteúdo do workspace
 * passa por aqui.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { Workspace, WorkspaceStatus } from '../supabase/types';
import { notConfigured, toRepositoryError, unwrap } from './shared';

const TABLE = 'workspaces';

export interface ListWorkspacesOptions {
	status?: WorkspaceStatus;
	/** `true` restringe aos workspaces do usuário da sessão. */
	mineOnly?: boolean;
}

/**
 * Workspaces de um projeto.
 *
 * Sem paginação: §31 lista `audit_logs`, `telemetry_events` e
 * `evaluation_results` como as tabelas que precisam dela, e workspaces não é
 * tabela de eventos — são poucos por projeto e todos cabem numa tela. Se um dia
 * não couberem, o filtro por status é o corte natural antes de paginar.
 */
export async function listForProject(
	client: LunarSupabaseClient | null,
	projectId: string,
	options: ListWorkspacesOptions = {}
): Promise<Workspace[]> {
	if (!client) throw notConfigured();

	let query = client.from(TABLE).select('*').eq('project_id', projectId);

	if (options.status) query = query.eq('status', options.status);

	if (options.mineOnly) {
		const { data: auth } = await client.auth.getUser();
		if (!auth.user) return [];
		query = query.eq('owner_user_id', auth.user.id);
	}

	return unwrap(await query.order('updated_at', { ascending: false }));
}

export async function get(
	client: LunarSupabaseClient | null,
	workspaceId: string
): Promise<Workspace | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('id', workspaceId).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

export interface CreateWorkspaceInput {
	projectId: string;
	name: string;
}

/**
 * Cria um workspace pertencente ao usuário da sessão.
 *
 * O dono não é parâmetro: a policy `workspaces_insert_editor` só aceita
 * `auth.uid()` ou `null`, e criar um workspace no nome de outra pessoa é
 * atribuir trabalho a quem não pediu.
 */
export async function create(
	client: LunarSupabaseClient | null,
	input: CreateWorkspaceInput
): Promise<Workspace> {
	if (!client) throw notConfigured();

	const { data: auth } = await client.auth.getUser();

	return unwrap(
		await client
			.from(TABLE)
			.insert({
				project_id: input.projectId,
				owner_user_id: auth.user?.id ?? null,
				name: input.name,
				status: 'active',
			})
			.select()
			.single()
	);
}

/**
 * Muda o estado do workspace (§15).
 *
 * Os quatro estados não formam um fluxo linear — `active` vira `completed`,
 * `failed` ou `archived`, e um `archived` pode voltar a `active` quando o
 * trabalho é retomado. Por isso a função aceita qualquer estado em vez de expor
 * `archive()`, `complete()` e `fail()`: uma máquina de estados imposta aqui
 * discordaria da que o banco não impõe.
 */
export async function setStatus(
	client: LunarSupabaseClient | null,
	workspaceId: string,
	status: WorkspaceStatus
): Promise<Workspace> {
	if (!client) throw notConfigured();

	return unwrap(
		await client.from(TABLE).update({ status }).eq('id', workspaceId).select().single()
	);
}

export async function rename(
	client: LunarSupabaseClient | null,
	workspaceId: string,
	name: string
): Promise<Workspace> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).update({ name }).eq('id', workspaceId).select().single());
}

/**
 * Apaga o registro do workspace.
 *
 * Apaga o **estado**, não o trabalho: o que o agente escreveu está em disco e, se
 * já virou pull request, no Git. Só o dono ou um admin da organização passam pela
 * policy `workspaces_delete_owner_or_admin`.
 */
export async function remove(
	client: LunarSupabaseClient | null,
	workspaceId: string
): Promise<void> {
	if (!client) throw notConfigured();

	const { error } = await client.from(TABLE).delete().eq('id', workspaceId);
	if (error) throw toRepositoryError(error);
}
