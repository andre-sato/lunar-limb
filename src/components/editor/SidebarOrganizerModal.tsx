import { useEffect, useMemo, useState } from 'react';
import { validateSidebar, type SidebarGroup, type SidebarNode } from '../../lib/editor/sidebar-validate';
import {
	canMove,
	indent,
	movePage,
	nudge,
	outdent,
	type DropInvalidReason,
	type DropPosition,
	type DropTarget,
	type MoveResult,
} from '../../lib/editor/page-tree';

/**
 * Organizar a navegação (issue #11, opção A; aninhamento pela ADR-0023).
 *
 * Arrastar reordena **os dados da barra lateral**, não os arquivos. A diferença
 * é a razão de a tela existir assim: o caminho de uma página vem do disco, então
 * mover `guides/sdk.mdx` para outra pasta trocaria `/guides/sdk/` por outra URL
 * e quebraria links internos, links externos e as referências de conteúdo
 * reutilizável. Reordenar dados não muda URL nenhuma.
 *
 * O arraste tem três zonas: o terço de cima solta **antes**, o de baixo
 * **depois**, e o meio solta **dentro** — aninhando. A zona é decidida pela
 * posição do cursor dentro da linha, mas o resultado nunca fica só implícito
 * nela: a linha mostra qual das três vai acontecer, e diz o motivo quando a
 * operação é impossível.
 *
 * Arrastar é mouse. Cada item também tem botões de mover — subir, descer,
 * avançar e recuar um nível, e trocar de grupo —, porque um recurso que só
 * funciona arrastando exclui quem navega por teclado e quem usa leitor de tela.
 */

interface Issue {
	code: string;
	message: string;
	severity: 'error' | 'warning';
}

interface Payload {
	config: { guides: SidebarGroup[] };
	available: string[];
	hidden: string[];
	titles: Record<string, string>;
	validation: { valid: boolean; issues: Issue[]; orphans: string[] };
}

interface Props {
	onClose: () => void;
}

/** O que o cursor está sobrevoando agora, e o veredito daquele destino. */
interface Hover {
	target: DropTarget;
	reason: DropInvalidReason | null;
}

const POSITION_LABEL: Record<DropPosition, string> = {
	before: 'antes de',
	after: 'depois de',
	inside: 'dentro de',
};

/**
 * O motivo da recusa, dito no meio de uma frase.
 *
 * Não são as mensagens de `page-tree.ts`: aquelas são a regra («uma página não
 * pode ficar dentro dela mesma»), estas continuam a frase do que estava sendo
 * tentado. A regra explica o sistema; isto explica o gesto.
 */
const REJECTION: Record<DropInvalidReason, string> = {
	SELF_NESTING: 'é a própria página.',
	DESCENDANT_NESTING: 'é uma página que está dentro dela.',
	MAX_DEPTH_EXCEEDED: 'passaria do nível máximo da navegação.',
	INVALID_TARGET: 'o destino não existe mais.',
};

/**
 * Qual das três zonas o cursor está ocupando.
 *
 * O meio ganha metade da altura, e as bordas um quarto cada. Reordenar é o
 * gesto frequente e aninhar é o raro, mas reordenar tem duas zonas e aninhar
 * uma — dividir em três partes iguais deixaria as bordas estreitas demais para
 * acertar, e trocar de zona por dois pixels é o que faz um arraste parecer
 * quebrado.
 */
function zoneOf(event: { clientY: number }, element: HTMLElement): DropPosition {
	const box = element.getBoundingClientRect();
	const offset = (event.clientY - box.top) / box.height;
	if (offset < 0.25) return 'before';
	if (offset > 0.75) return 'after';
	return 'inside';
}

export default function SidebarOrganizerModal({ onClose }: Props) {
	const [groups, setGroups] = useState<SidebarGroup[] | null>(null);
	const [titles, setTitles] = useState<Record<string, string>>({});
	const [available, setAvailable] = useState<string[]>([]);
	const [hidden, setHidden] = useState<string[]>([]);
	const [issues, setIssues] = useState<Issue[]>([]);
	const [dragged, setDragged] = useState<string | null>(null);
	const [hover, setHover] = useState<Hover | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		fetch('/api/editor/sidebar')
			.then((response) => response.json() as Promise<Payload>)
			.then((data) => {
				setGroups(data.config.guides);
				setTitles(data.titles);
				setAvailable(data.available);
				setHidden(data.hidden ?? []);
				setIssues(data.validation.issues);
			})
			.catch(() => setStatus('Não foi possível carregar a navegação.'));
	}, []);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') onClose();
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [onClose]);

	/**
	 * O veredito do estado atual, pela **mesma função que o servidor roda**.
	 *
	 * Antes o formulário só olhava páginas órfãs, e por isso deixava clicar em
	 * Salvar com um grupo vazio — o `PUT` recusava, e a pessoa só descobria
	 * depois. Duas validações divergem; esta é uma só, rodando dos dois lados.
	 */
	const live = useMemo(
		() => (groups ? validateSidebar({ guides: groups }, available, new Set(hidden)) : null),
		[groups, available, hidden]
	);

	const orphans = live?.orphans ?? [];
	const errors = (live?.issues ?? issues).filter((issue) => issue.severity === 'error');
	const name = (slug: string) => titles[slug] ?? slug;

	/**
	 * Aplica um movimento e conta o que aconteceu.
	 *
	 * Recusa não altera nada e vira uma frase: a operação foi bloqueada **antes**
	 * do drop pelo feedback visual, mas quem usa os botões de teclado não passa
	 * por esse feedback — ali o motivo só existe se for dito aqui.
	 */
	function apply(result: MoveResult | null, describe: (result: MoveResult) => string) {
		if (!result) return;

		if (!result.ok) {
			setStatus(result.message);
			return;
		}

		setGroups(result.config.guides);
		setStatus(describe(result));
	}

	function move(slug: string, target: DropTarget) {
		if (!groups) return;

		apply(movePage({ guides: groups }, slug, target), () =>
			target.kind === 'group'
				? `“${name(slug)}” foi para o fim de “${groups[target.group]?.label['pt-BR'] ?? 'outro grupo'}”.`
				: `“${name(slug)}” ficou ${POSITION_LABEL[target.position]} “${name(target.slug)}”.`
		);
	}

	function renameGroup(index: number, locale: keyof SidebarGroup['label'], value: string) {
		setGroups(
			(current) =>
				current?.map((group, position) =>
					position === index ? { ...group, label: { ...group.label, [locale]: value } } : group
				) ?? current
		);
	}

	async function save() {
		if (!groups) return;
		setSaving(true);
		setStatus(null);

		try {
			const response = await fetch('/api/editor/sidebar', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ guides: groups }),
			});
			const data = await response.json();

			if (!response.ok) {
				setIssues(
					data.validation?.issues ?? [{ code: 'ERRO', message: 'Não foi possível salvar.', severity: 'error' }]
				);
				setStatus('Não salvo: corrija os problemas abaixo.');
				return;
			}

			setIssues(data.validation?.issues ?? []);
			setStatus(data.notice ?? 'Salvo.');
		} catch {
			setStatus('Falha de rede ao salvar.');
		} finally {
			setSaving(false);
		}
	}

	if (!groups) {
		return (
			<div className="modal-backdrop" onClick={onClose}>
				<div className="modal modal--wide" onClick={(event) => event.stopPropagation()}>
					<p className="modal-hint">{status ?? 'Carregando…'}</p>
				</div>
			</div>
		);
	}

	/** A frase que descreve o destino sobrevoado, para a região viva anunciar. */
	function hoverMessage(): string | null {
		if (!dragged || !hover) return null;
		if (hover.target.kind === 'group') return `Soltar no fim de “${groups![hover.target.group]?.label['pt-BR']}”.`;

		const where = `${POSITION_LABEL[hover.target.position]} “${name(hover.target.slug)}”`;
		if (!hover.reason) return `Soltar ${where}.`;

		return `Não dá para soltar ${where}: ${REJECTION[hover.reason]}`;
	}

	/** Uma página e as que estão sob ela. Recursivo — a árvore não tem forma fixa. */
	function renderNode(item: SidebarNode, groupIndex: number, siblings: SidebarNode[], at: number, depth: number) {
		const dropping = hover?.target.kind === 'page' && hover.target.slug === item.slug ? hover : null;
		const config = { guides: groups! };

		const classes = [
			'sidebar-organizer__row',
			dragged === item.slug ? 'is-dragging' : '',
			dropping ? `is-${dropping.target.kind === 'page' ? dropping.target.position : 'inside'}` : '',
			dropping?.reason ? 'is-rejected' : '',
		]
			.filter(Boolean)
			.join(' ');

		return (
			<li key={item.slug}>
				<div
					className={classes}
					style={{ paddingInlineStart: `${depth * 1.25}rem` }}
					draggable
					onDragStart={(event) => {
						// O Firefox só inicia o arraste quando há dado no `dataTransfer`.
						// O slug é o que faz sentido carregar, e `effectAllowed` é o que
						// deixa o `dropEffect` de cada destino valer.
						event.dataTransfer.setData('text/plain', item.slug);
						event.dataTransfer.effectAllowed = 'move';
						setDragged(item.slug);
						setStatus(null);
					}}
					onDragEnd={() => {
						setDragged(null);
						setHover(null);
					}}
					onDragOver={(event) => {
						if (!dragged) return;
						event.preventDefault();
						event.stopPropagation();

						const target: DropTarget = {
							kind: 'page',
							slug: item.slug,
							position: zoneOf(event, event.currentTarget),
						};
						// Só valida — nada de rede aqui. O `dragover` dispara a cada
						// movimento do cursor, e uma gravação por pixel percorrido
						// travaria o arraste.
						const reason = canMove(config, dragged, target);

						// `none` faz o cursor do navegador dizer «não pode» sozinho, o que
						// é a metade do feedback que não depende de CSS nenhum.
						event.dataTransfer.dropEffect = reason ? 'none' : 'move';
						setHover({ target, reason });
					}}
					onDragLeave={() =>
						// Só apaga o que era desta linha. `dragleave` da linha antiga
						// costuma chegar depois do `dragover` da nova, e apagar sem
						// conferir faria o indicador piscar a cada linha atravessada.
						setHover((current) =>
							current?.target.kind === 'page' && current.target.slug === item.slug ? null : current
						)
					}
					onDrop={(event) => {
						event.preventDefault();
						event.stopPropagation();

						const target: DropTarget = {
							kind: 'page',
							slug: item.slug,
							position: zoneOf(event, event.currentTarget),
						};

						// Validar de novo, e não confiar no que o `dragover` decidiu: o
						// estado pode ter mudado entre os dois, e `movePage` é quem tem a
						// palavra final de qualquer jeito.
						if (dragged) move(dragged, target);
						setDragged(null);
						setHover(null);
					}}
				>
					<span className="sidebar-organizer__handle" aria-hidden="true">
						⠿
					</span>
					<span className="sidebar-organizer__title">{name(item.slug)}</span>
					<code>{item.slug}</code>
					{item.children.length > 0 && (
						<span className="sidebar-organizer__count" title="Páginas aninhadas">
							{item.children.length}
						</span>
					)}

					{/* Arrastar é mouse. Estes botões são os mesmos movimentos por teclado.
					    Subir e descer mantêm o nível; avançar e recuar mudam só o nível. Um
					    botão que às vezes faz as duas coisas seria imprevisível justamente
					    para quem não vê o resultado antes de ele acontecer. */}
					<span className="sidebar-organizer__moves">
						<button
							type="button"
							disabled={at === 0}
							onClick={() => apply(nudge(config, item.slug, -1), () => `“${name(item.slug)}” subiu.`)}
							aria-label={`Subir ${name(item.slug)}`}
							title="Subir"
						>
							↑
						</button>
						<button
							type="button"
							disabled={at === siblings.length - 1}
							onClick={() => apply(nudge(config, item.slug, 1), () => `“${name(item.slug)}” desceu.`)}
							aria-label={`Descer ${name(item.slug)}`}
							title="Descer"
						>
							↓
						</button>
						<button
							type="button"
							disabled={depth === 0}
							onClick={() =>
								apply(outdent(config, item.slug), () => `“${name(item.slug)}” recuou para o nível ${depth}.`)
							}
							aria-label={`Recuar ${name(item.slug)} um nível`}
							title="Recuar um nível"
						>
							⇤
						</button>
						<button
							type="button"
							disabled={at === 0}
							onClick={() =>
								apply(
									indent(config, item.slug),
									() => `“${name(item.slug)}” entrou em “${name(siblings[at - 1]!.slug)}”.`
								)
							}
							aria-label={`Aninhar ${name(item.slug)} na página acima`}
							title="Avançar um nível: aninhar na página acima"
						>
							⇥
						</button>
						<select
							value={groupIndex}
							onChange={(event) => move(item.slug, { kind: 'group', group: Number(event.target.value) })}
							aria-label={`Mover ${name(item.slug)} para outro grupo`}
						>
							{groups!.map((target, index) => (
								<option key={index} value={index}>
									{target.label['pt-BR']}
								</option>
							))}
						</select>
					</span>
				</div>

				{item.children.length > 0 && (
					<ul>
						{item.children.map((child, index) =>
							renderNode(child, groupIndex, item.children, index, depth + 1)
						)}
					</ul>
				)}
			</li>
		);
	}

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="modal modal--wide sidebar-organizer"
				role="dialog"
				aria-modal="true"
				aria-labelledby="sidebar-organizer-title"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="modal-header">
					<h2 id="sidebar-organizer-title">Organizar a navegação</h2>
					<button type="button" className="icon-btn" onClick={onClose} title="Fechar" aria-label="Fechar">
						×
					</button>
				</div>

				<p className="modal-hint">
					Arrastar reordena a <strong>barra lateral</strong>, não os arquivos. Nenhuma URL muda — e é por
					isso que a organização vive em dados, e não em pastas. Soltar no <strong>meio</strong> de uma
					página aninha dentro dela; soltar na borda de cima ou de baixo reordena.
				</p>

				{/* O que o arraste está prestes a fazer, dito em palavras. Sem isto, a
				    operação existe só como cor e posição — e quem usa leitor de tela
				    não tem como saber se vai reordenar ou aninhar. */}
				<p className="sidebar-organizer__drophint" role="status" aria-live="polite">
					{hoverMessage() ?? ''}
				</p>

				{errors.length > 0 && (
					<ul className="modal-error sidebar-organizer__issues" role="alert">
						{errors.map((issue, index) => (
							<li key={`${issue.code}-${index}`}>
								<code>{issue.code}</code> {issue.message}
							</li>
						))}
					</ul>
				)}

				{orphans.length > 0 && (
					<p className="modal-error" role="status">
						{orphans.length} página(s) fora de qualquer grupo — elas sumiriam da navegação:{' '}
						{orphans.map((slug) => name(slug)).join(', ')}
					</p>
				)}

				<div className="modal-body sidebar-organizer__groups">
					{groups.map((group, groupIndex) => (
						<section key={groupIndex} className="sidebar-organizer__group">
							<header>
								<input
									value={group.label['pt-BR']}
									onChange={(event) => renameGroup(groupIndex, 'pt-BR', event.target.value)}
									aria-label={`Nome do grupo ${groupIndex + 1} em português`}
								/>
								<label>
									<input
										type="checkbox"
										checked={!group.collapsed}
										onChange={(event) =>
											setGroups(
												(current) =>
													current?.map((entry, position) =>
														position === groupIndex
															? { ...entry, collapsed: !event.target.checked }
															: entry
													) ?? current
											)
										}
									/>{' '}
									aberto
								</label>
								<span className="sidebar-organizer__count">{group.items.length}</span>
							</header>

							<ul
								onDragOver={(event) => {
									if (!dragged) return;
									event.preventDefault();
									setHover({ target: { kind: 'group', group: groupIndex }, reason: null });
								}}
								onDrop={(event) => {
									event.preventDefault();
									if (dragged) move(dragged, { kind: 'group', group: groupIndex });
									setDragged(null);
									setHover(null);
								}}
							>
								{group.items.map((item, index) =>
									renderNode(item, groupIndex, group.items, index, 0)
								)}
							</ul>
						</section>
					))}
				</div>

				{status && (
					<p className="modal-hint sidebar-organizer__status" role="status" aria-live="polite">
						{status}
					</p>
				)}

				<div className="modal-actions">
					<button type="button" onClick={onClose}>
						Fechar
					</button>
					<button
						type="button"
						className="primary"
						onClick={save}
						disabled={saving || live?.valid === false}
						title={live?.valid === false ? 'Corrija os problemas antes de salvar.' : undefined}
					>
						{saving ? 'Salvando…' : 'Salvar'}
					</button>
				</div>
			</div>
		</div>
	);
}
