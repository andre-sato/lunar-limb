/**
 * Tipos do schema — **arquivo gerado**.
 *
 * `npm run db:types` o reescreve inteiro a partir do banco local
 * (`supabase gen types typescript --local`). Não edite à mão: um tipo que
 * discorda do schema é pior do que tipo nenhum, porque faz o compilador aprovar
 * uma consulta que o banco vai recusar.
 *
 * O que a aplicação deve importar é `./types`, que acrescenta os apelidos e as
 * constantes de domínio a este arquivo — e sobrevive a uma regeneração.
 *
 * A versão versionada no Git existe para que um clone limpo compile sem subir o
 * Supabase local — é a mesma razão pela qual o SDK gerado é commitado
 * (ADR-0005: camada derivada nunca é fonte de verdade, e ainda assim é
 * versionada para que um clone limpo detecte a divergência).
 *
 * Esta primeira versão foi escrita à mão a partir das migrations, porque o
 * ambiente onde ela nasceu não tinha Docker para subir o Supabase local. Rode
 * `npm run db:types` na primeira oportunidade: a saída canônica do gerador
 * substitui este arquivo, e a diferença entre as duas é a prova de que o schema
 * e o tipo concordam.
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

// Apelidos locais, para as colunas abaixo ficarem legíveis. O gerador do
// Supabase inlina os literais em vez de nomeá-los; nada fora deste arquivo
// depende destes nomes, e por isso a regeneração pode descartá-los sem quebrar
// nada. Quem precisa dos papéis importa `./types`.
type OrganizationRole = 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer';
type RunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
type WorkspaceStatus = 'active' | 'archived' | 'completed' | 'failed';

export interface Database {
	public: {
		Tables: {
			profiles: {
				Row: {
					id: string;
					display_name: string | null;
					avatar_url: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id: string;
					display_name?: string | null;
					avatar_url?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					display_name?: string | null;
					avatar_url?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: 'profiles_id_fkey';
						columns: ['id'];
						isOneToOne: true;
						referencedRelation: 'users';
						referencedColumns: ['id'];
					},
				];
			};
			organizations: {
				Row: {
					id: string;
					name: string;
					slug: string;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					name: string;
					slug: string;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					name?: string;
					slug?: string;
				};
				Relationships: [];
			};
			organization_members: {
				Row: {
					organization_id: string;
					user_id: string;
					role: OrganizationRole;
					created_at: string;
				};
				Insert: {
					organization_id: string;
					user_id: string;
					role?: OrganizationRole;
					created_at?: string;
				};
				Update: {
					role?: OrganizationRole;
				};
				Relationships: [
					{
						foreignKeyName: 'organization_members_organization_id_fkey';
						columns: ['organization_id'];
						isOneToOne: false;
						referencedRelation: 'organizations';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'organization_members_user_id_fkey';
						columns: ['user_id'];
						isOneToOne: false;
						referencedRelation: 'profiles';
						referencedColumns: ['id'];
					},
				];
			};
			projects: {
				Row: {
					id: string;
					organization_id: string;
					name: string;
					slug: string;
					repository_url: string | null;
					default_branch: string;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					organization_id: string;
					name: string;
					slug: string;
					repository_url?: string | null;
					default_branch?: string;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					name?: string;
					slug?: string;
					repository_url?: string | null;
					default_branch?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'projects_organization_id_fkey';
						columns: ['organization_id'];
						isOneToOne: false;
						referencedRelation: 'organizations';
						referencedColumns: ['id'];
					},
				];
			};
			audit_logs: {
				Row: {
					id: string;
					organization_id: string;
					user_id: string | null;
					action: string;
					resource_type: string;
					resource_id: string | null;
					metadata: Json;
					created_at: string;
				};
				Insert: {
					id?: string;
					organization_id: string;
					user_id?: string | null;
					action: string;
					resource_type: string;
					resource_id?: string | null;
					metadata?: Json;
					created_at?: string;
				};
				Update: {
					id?: string;
					organization_id?: string;
					user_id?: string | null;
					action?: string;
					resource_type?: string;
					resource_id?: string | null;
					metadata?: Json;
					created_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'audit_logs_organization_id_fkey';
						columns: ['organization_id'];
						isOneToOne: false;
						referencedRelation: 'organizations';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'audit_logs_user_id_fkey';
						columns: ['user_id'];
						isOneToOne: false;
						referencedRelation: 'profiles';
						referencedColumns: ['id'];
					},
				];
			};
			telemetry_events: {
				Row: {
					id: number;
					project_id: string;
					event_type: string;
					anonymous_id: string | null;
					metadata: Json;
					created_at: string;
				};
				Insert: {
					id?: number;
					project_id: string;
					event_type: string;
					anonymous_id?: string | null;
					metadata?: Json;
					created_at?: string;
				};
				Update: {
					id?: number;
					project_id?: string;
					event_type?: string;
					anonymous_id?: string | null;
					metadata?: Json;
					created_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'telemetry_events_project_id_fkey';
						columns: ['project_id'];
						isOneToOne: false;
						referencedRelation: 'projects';
						referencedColumns: ['id'];
					},
				];
			};
			evaluation_runs: {
				Row: {
					id: string;
					project_id: string;
					model: string;
					dataset: string;
					status: RunStatus;
					score: number | null;
					started_at: string;
					completed_at: string | null;
					metadata: Json;
				};
				Insert: {
					id?: string;
					project_id: string;
					model: string;
					dataset: string;
					status?: RunStatus;
					score?: number | null;
					started_at?: string;
					completed_at?: string | null;
					metadata?: Json;
				};
				Update: {
					status?: RunStatus;
					score?: number | null;
					completed_at?: string | null;
					metadata?: Json;
				};
				Relationships: [
					{
						foreignKeyName: 'evaluation_runs_project_id_fkey';
						columns: ['project_id'];
						isOneToOne: false;
						referencedRelation: 'projects';
						referencedColumns: ['id'];
					},
				];
			};
			evaluation_results: {
				Row: {
					id: number;
					run_id: string;
					test_id: string;
					score: number | null;
					passed: boolean;
					latency_ms: number | null;
					tokens: number | null;
					metadata: Json;
					created_at: string;
				};
				Insert: {
					id?: number;
					run_id: string;
					test_id: string;
					score?: number | null;
					passed: boolean;
					latency_ms?: number | null;
					tokens?: number | null;
					metadata?: Json;
					created_at?: string;
				};
				Update: {
					id?: number;
					run_id?: string;
					test_id?: string;
					score?: number | null;
					passed?: boolean;
					latency_ms?: number | null;
					tokens?: number | null;
					metadata?: Json;
					created_at?: string;
				};
				Relationships: [
					{
						foreignKeyName: 'evaluation_results_run_id_fkey';
						columns: ['run_id'];
						isOneToOne: false;
						referencedRelation: 'evaluation_runs';
						referencedColumns: ['id'];
					},
				];
			};
			healing_runs: {
				Row: {
					id: string;
					project_id: string;
					trigger: string;
					status: RunStatus;
					started_at: string;
					completed_at: string | null;
					changes: Json;
					metadata: Json;
				};
				Insert: {
					id?: string;
					project_id: string;
					trigger: string;
					status?: RunStatus;
					started_at?: string;
					completed_at?: string | null;
					changes?: Json;
					metadata?: Json;
				};
				Update: {
					status?: RunStatus;
					completed_at?: string | null;
					changes?: Json;
					metadata?: Json;
				};
				Relationships: [
					{
						foreignKeyName: 'healing_runs_project_id_fkey';
						columns: ['project_id'];
						isOneToOne: false;
						referencedRelation: 'projects';
						referencedColumns: ['id'];
					},
				];
			};
			workspaces: {
				Row: {
					id: string;
					project_id: string;
					owner_user_id: string | null;
					name: string;
					status: WorkspaceStatus;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					project_id: string;
					owner_user_id?: string | null;
					name: string;
					status?: WorkspaceStatus;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					name?: string;
					status?: WorkspaceStatus;
				};
				Relationships: [
					{
						foreignKeyName: 'workspaces_project_id_fkey';
						columns: ['project_id'];
						isOneToOne: false;
						referencedRelation: 'projects';
						referencedColumns: ['id'];
					},
					{
						foreignKeyName: 'workspaces_owner_user_id_fkey';
						columns: ['owner_user_id'];
						isOneToOne: false;
						referencedRelation: 'profiles';
						referencedColumns: ['id'];
					},
				];
			};
		};
		Views: Record<string, never>;
		Functions: {
			is_organization_member: { Args: { org_id: string }; Returns: boolean };
			is_organization_admin: { Args: { org_id: string }; Returns: boolean };
			has_organization_role: {
				Args: { org_id: string; roles: OrganizationRole[] };
				Returns: boolean;
			};
			current_organization_role: {
				Args: { org_id: string };
				Returns: OrganizationRole | null;
			};
			can_access_project: { Args: { project: string }; Returns: boolean };
			can_write_project: { Args: { project: string }; Returns: boolean };
			project_organization: { Args: { project: string }; Returns: string | null };
			evaluation_run_project: { Args: { run: string }; Returns: string | null };
			shares_organization_with: { Args: { other_user: string }; Returns: boolean };
			prune_telemetry_events: { Args: { retention_days?: number }; Returns: number };
		};
		Enums: {
			organization_role: 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer';
			run_status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
			workspace_status: 'active' | 'archived' | 'completed' | 'failed';
		};
		CompositeTypes: Record<string, never>;
	};
}
