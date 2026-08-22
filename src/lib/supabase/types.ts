/**
 * Tipos do schema operacional — a superfície que a aplicação importa (§22).
 *
 * A separação em dois arquivos é o que torna `npm run db:types` seguro:
 *
 * - `database.types.ts` é **gerado** e reescrito inteiro a cada regeneração;
 * - este arquivo é **escrito à mão** e sobrevive a ela.
 *
 * Sem a separação, toda regeneração apagaria as constantes de papel e os
 * apelidos abaixo — e a reação previsível a isso é parar de regenerar, que é
 * como o tipo passa a discordar do banco em silêncio.
 */

import type { Database } from './database.types';

export type { Database, Json } from './database.types';

/**
 * Os enums vêm **derivados** do schema, não redigitados.
 *
 * Escrever `type OrganizationRole = 'owner' | ...` aqui criaria uma segunda
 * lista de papéis, e a segunda lista é a que esquece o papel novo. Derivando de
 * `Database['public']['Enums']`, acrescentar um valor na migration e regenerar
 * os tipos basta — o compilador aponta sozinho todo lugar que precisa tratá-lo.
 */
export type OrganizationRole = Database['public']['Enums']['organization_role'];
export type RunStatus = Database['public']['Enums']['run_status'];
export type WorkspaceStatus = Database['public']['Enums']['workspace_status'];

/** §8 — papéis dentro de uma organização, na ordem em que a UI os apresenta. */
export const ORGANIZATION_ROLES = ['owner', 'admin', 'editor', 'reviewer', 'viewer'] as const;

/** §12, §14 — ciclo de vida compartilhado por avaliações e self-healing. */
export const RUN_STATUSES = ['pending', 'running', 'completed', 'failed', 'cancelled'] as const;

/** §15 — estados de um workspace de agente. */
export const WORKSPACE_STATUSES = ['active', 'archived', 'completed', 'failed'] as const;

/**
 * Papéis que escrevem recursos de projeto (§17).
 *
 * Espelha `can_write_project` no banco. A duplicação é deliberada e tem um
 * limite claro: esta lista serve para a UI **esconder** um botão, nunca para
 * autorizar. Quem autoriza é a RLS — e é por isso que uma divergência entre as
 * duas nunca vira brecha, só vira botão inútil.
 */
export const WRITER_ROLES: readonly OrganizationRole[] = ['owner', 'admin', 'editor'];

/** Papéis que administram a organização: membros, projetos, auditoria (§17). */
export const ADMIN_ROLES: readonly OrganizationRole[] = ['owner', 'admin'];

export function isOrganizationRole(value: unknown): value is OrganizationRole {
	return typeof value === 'string' && (ORGANIZATION_ROLES as readonly string[]).includes(value);
}

/**
 * Tabelas cujo conteúdo nunca é alterado depois de escrito.
 *
 * A garantia real está no banco — o trigger `audit_logs_append_only` da
 * migration 005 e os `revoke update, delete` da 010. Esta lista existe para que
 * um teste possa verificar que ela e o schema continuam concordando.
 */
export const APPEND_ONLY_TABLES = ['audit_logs', 'telemetry_events', 'evaluation_results'] as const;

/** Atalhos de leitura, para os repositórios não repetirem o caminho completo. */
export type Tables<T extends keyof Database['public']['Tables']> =
	Database['public']['Tables'][T]['Row'];

export type Profile = Tables<'profiles'>;
export type Organization = Tables<'organizations'>;
export type OrganizationMember = Tables<'organization_members'>;
export type Project = Tables<'projects'>;
export type AuditLog = Tables<'audit_logs'>;
export type TelemetryEvent = Tables<'telemetry_events'>;
export type EvaluationRun = Tables<'evaluation_runs'>;
export type EvaluationResult = Tables<'evaluation_results'>;
export type HealingRun = Tables<'healing_runs'>;
export type Workspace = Tables<'workspaces'>;
