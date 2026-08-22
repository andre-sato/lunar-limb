/**
 * Repositório de projetos (§9, §23).
 *
 * O projeto é o tenant efetivo das tabelas operacionais: telemetria, avaliações,
 * self-healing e workspaces penduram nele. `repository_url` é um **ponteiro**
 * para o Git — o conteúdo continua lá (ADR-0002), e nada neste módulo o lê.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { Project } from '../supabase/types';
import { notConfigured, toRepositoryError, unwrap } from './shared';

const TABLE = 'projects';

/**
 * Todos os projetos visíveis ao usuário da sessão, em todas as organizações
 * dele. É o `projects.listForUser(userId)` do exemplo de §23 — sem o `userId`,
 * porque quem o determina é a sessão, não o argumento.
 */
export async function listForCurrentUser(client: LunarSupabaseClient | null): Promise<Project[]> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).select('*').order('name', { ascending: true }));
}

/** Os projetos de uma organização. */
export async function listForOrganization(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<Project[]> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(TABLE)
			.select('*')
			.eq('organization_id', organizationId)
			.order('name', { ascending: true })
	);
}

export async function get(
	client: LunarSupabaseClient | null,
	projectId: string
): Promise<Project | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('id', projectId).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

/** O slug é único dentro da organização, não globalmente — daí os dois filtros. */
export async function getBySlug(
	client: LunarSupabaseClient | null,
	organizationId: string,
	slug: string
): Promise<Project | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client
		.from(TABLE)
		.select('*')
		.eq('organization_id', organizationId)
		.eq('slug', slug)
		.maybeSingle();

	if (error) throw toRepositoryError(error);
	return data;
}

export interface CreateProjectInput {
	organization_id: string;
	name: string;
	slug: string;
	repository_url?: string | null;
	default_branch?: string;
}

export async function create(
	client: LunarSupabaseClient | null,
	input: CreateProjectInput
): Promise<Project> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).insert(input).select().single());
}

export interface UpdateProjectInput {
	name?: string;
	slug?: string;
	repository_url?: string | null;
	default_branch?: string;
}

/**
 * Atualiza um projeto.
 *
 * `organization_id` não está no tipo de entrada: mover um projeto entre
 * organizações mudaria de dono toda a telemetria, auditoria e histórico
 * pendurados nele. A policy `projects_update_editor` também recusaria pelo
 * `with check`; deixar o campo fora do tipo faz o compilador recusar antes.
 */
export async function update(
	client: LunarSupabaseClient | null,
	projectId: string,
	patch: UpdateProjectInput
): Promise<Project> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).update(patch).eq('id', projectId).select().single());
}

export async function remove(
	client: LunarSupabaseClient | null,
	projectId: string
): Promise<void> {
	if (!client) throw notConfigured();

	const { error } = await client.from(TABLE).delete().eq('id', projectId);
	if (error) throw toRepositoryError(error);
}
