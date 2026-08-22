/**
 * Repositório de organizações (§7, §23).
 *
 * Toda leitura aqui já vem filtrada pela RLS: `organizations_select_member`
 * devolve apenas as organizações das quais o usuário da sessão é membro. Não há
 * `where organization_id = ...` nenhum neste arquivo, e isso é a garantia, não
 * um esquecimento.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { Organization, OrganizationRole } from '../supabase/types';
import { notConfigured, toRepositoryError, unwrap } from './shared';

const TABLE = 'organizations';

/**
 * As organizações do usuário da sessão.
 *
 * O `userId` do exemplo da spec (`projects.listForUser(userId)`) não aparece na
 * assinatura porque o usuário é o da sessão, e passá-lo sugeriria que informar
 * outro traria os dados dele. Não traria — a RLS ignoraria o parâmetro —, e uma
 * assinatura que promete o que não entrega é pior do que uma restrita.
 */
export async function listForCurrentUser(
	client: LunarSupabaseClient | null
): Promise<Organization[]> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).select('*').order('name', { ascending: true }));
}

export async function get(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<Organization | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('id', organizationId).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

/** Busca por slug — é o identificador que aparece na URL. */
export async function getBySlug(
	client: LunarSupabaseClient | null,
	slug: string
): Promise<Organization | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('slug', slug).maybeSingle();
	if (error) throw toRepositoryError(error);
	return data;
}

export interface CreateOrganizationInput {
	name: string;
	slug: string;
}

/**
 * Cria uma organização; quem cria vira `owner`.
 *
 * A posse é dada pelo trigger `on_organization_created`, na mesma transação do
 * insert. Fazê-lo aqui, em duas chamadas, deixaria uma organização sem dono se a
 * segunda falhasse — e uma organização sem dono é invisível para todos,
 * inclusive para quem a criou.
 */
export async function create(
	client: LunarSupabaseClient | null,
	input: CreateOrganizationInput
): Promise<Organization> {
	if (!client) throw notConfigured();

	return unwrap(await client.from(TABLE).insert(input).select().single());
}

export interface UpdateOrganizationInput {
	name?: string;
	slug?: string;
}

export async function update(
	client: LunarSupabaseClient | null,
	organizationId: string,
	patch: UpdateOrganizationInput
): Promise<Organization> {
	if (!client) throw notConfigured();

	return unwrap(
		await client.from(TABLE).update(patch).eq('id', organizationId).select().single()
	);
}

/**
 * Apaga a organização — e, por cascade, projetos, auditoria e telemetria dela.
 *
 * Só o `owner` passa pela policy `organizations_delete_owner`. É a operação mais
 * destrutiva do schema, e o Git não a desfaz: o conteúdo sobrevive porque está
 * versionado, o estado operacional não (§29).
 */
export async function remove(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<void> {
	if (!client) throw notConfigured();

	const { error } = await client.from(TABLE).delete().eq('id', organizationId);
	if (error) throw toRepositoryError(error);
}

/** O papel do usuário da sessão nesta organização, ou `null` se não for membro. */
export async function currentRole(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<OrganizationRole | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.rpc('current_organization_role', {
		org_id: organizationId,
	});
	if (error) throw toRepositoryError(error);
	return (data as OrganizationRole | null) ?? null;
}
