/**
 * Repositório de membros de organização (§8, §23).
 *
 * Gerir membros é privilégio de `owner` e `admin` (§17). Isso não é checado
 * aqui: as policies `organization_members_*_admin` recusam a escrita de um
 * editor no banco. Uma checagem repetida neste arquivo daria a impressão de ser
 * ela a que protege — e uma rota nova que esquecesse de chamá-la pareceria
 * segura.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { OrganizationMember, OrganizationRole, Profile } from '../supabase/types';
import { notConfigured, toRepositoryError, unwrap } from './shared';

const TABLE = 'organization_members';

/** Membro com o profile embutido — é como a lista de membros é exibida. */
export interface MemberWithProfile extends OrganizationMember {
	profile: Pick<Profile, 'id' | 'display_name' | 'avatar_url'> | null;
}

/**
 * Os membros de uma organização.
 *
 * O profile vem no mesmo `select`, pelo relacionamento que o PostgREST deriva da
 * foreign key. Buscá-lo depois, por id, seria a consulta N+1 clássica: uma ida
 * ao banco por linha da lista (§31).
 */
export async function listForOrganization(
	client: LunarSupabaseClient | null,
	organizationId: string
): Promise<MemberWithProfile[]> {
	if (!client) throw notConfigured();

	const rows = unwrap(
		await client
			.from(TABLE)
			.select('organization_id, user_id, role, created_at, profile:profiles(id, display_name, avatar_url)')
			.eq('organization_id', organizationId)
			.order('created_at', { ascending: true })
	);

	return rows as unknown as MemberWithProfile[];
}

/** As filiações do usuário da sessão. A RLS já as limita às dele. */
export async function listForCurrentUser(
	client: LunarSupabaseClient | null
): Promise<OrganizationMember[]> {
	if (!client) throw notConfigured();

	const { data: auth } = await client.auth.getUser();
	if (!auth.user) return [];

	return unwrap(await client.from(TABLE).select('*').eq('user_id', auth.user.id));
}

export async function get(
	client: LunarSupabaseClient | null,
	organizationId: string,
	userId: string
): Promise<OrganizationMember | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client
		.from(TABLE)
		.select('*')
		.eq('organization_id', organizationId)
		.eq('user_id', userId)
		.maybeSingle();

	if (error) throw toRepositoryError(error);
	return data;
}

/**
 * Adiciona alguém à organização.
 *
 * Recebe o `userId` de um usuário que já existe no Auth. Não convida por
 * e-mail: convite exige envio de mensagem e um token de aceite, e §24 mantém
 * social login, SSO e afins fora desta primeira implementação.
 */
export async function add(
	client: LunarSupabaseClient | null,
	organizationId: string,
	userId: string,
	role: OrganizationRole = 'viewer'
): Promise<OrganizationMember> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(TABLE)
			.insert({ organization_id: organizationId, user_id: userId, role })
			.select()
			.single()
	);
}

/**
 * Troca o papel de um membro.
 *
 * Rebaixar o último `owner` falha no trigger `protect_last_owner` e chega aqui
 * como `RepositoryError('unknown')` com a mensagem do banco. É deliberado que a
 * regra viva lá: ela precisa valer também para quem escreve SQL à mão.
 */
export async function setRole(
	client: LunarSupabaseClient | null,
	organizationId: string,
	userId: string,
	role: OrganizationRole
): Promise<OrganizationMember> {
	if (!client) throw notConfigured();

	return unwrap(
		await client
			.from(TABLE)
			.update({ role })
			.eq('organization_id', organizationId)
			.eq('user_id', userId)
			.select()
			.single()
	);
}

export async function remove(
	client: LunarSupabaseClient | null,
	organizationId: string,
	userId: string
): Promise<void> {
	if (!client) throw notConfigured();

	const { error } = await client
		.from(TABLE)
		.delete()
		.eq('organization_id', organizationId)
		.eq('user_id', userId);

	if (error) throw toRepositoryError(error);
}
